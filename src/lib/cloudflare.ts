import { ApiError } from "./http";
import {
  CF_ACCOUNT_ID_KEY,
  CF_EMAIL_WORKER_KEY,
  CF_TOKEN_KEY,
  getSetting,
} from "./settings";
import type { Env } from "../types";

const API_BASE = "https://api.cloudflare.com/client/v4";

export interface CloudflareConfig {
  token: string;
  accountId: string;
  emailWorker: string;
}

/** Returns Cloudflare creds solely from Worker bindings (CF_API_TOKEN); null otherwise. */
export function cloudflareConfig(env: Env): CloudflareConfig | null {
  const token = (env.CF_API_TOKEN ?? "").trim();
  if (token === "") return null;
  const accountId = (env.CF_ACCOUNT_ID ?? "").trim();
  return { token, accountId, emailWorker: (env.CF_EMAIL_WORKER ?? "agentmail").trim() };
}

/**
 * Resolves Cloudflare creds from either bindings or the D1 settings table, so an
 * admin can connect Cloudflare from the dashboard without re-deploying. The token
 * is never persisted to settings when already available as a binding.
 */
export async function resolveCloudflareConfig(env: Env): Promise<CloudflareConfig | null> {
  const token = (
    (env.CF_API_TOKEN ?? "").trim() ||
    ((await getSetting(env, CF_TOKEN_KEY)) ?? "").trim()
  ).trim();
  if (token === "") return null;
  const accountId = (
    (env.CF_ACCOUNT_ID ?? "").trim() ||
    ((await getSetting(env, CF_ACCOUNT_ID_KEY)) ?? "").trim()
  ).trim();
  const emailWorker = (
    (env.CF_EMAIL_WORKER ?? "").trim() ||
    ((await getSetting(env, CF_EMAIL_WORKER_KEY)) ?? "").trim() ||
    "agentmail"
  ).trim() || "agentmail";
  return { token, accountId, emailWorker };
}

interface CfError {
  errors?: Array<{ code?: number; message?: string }>;
  messages?: Array<{ message?: string }>;
}

async function cf<T = unknown>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
  });
  const body = (await response.json().catch(() => ({}))) as CfError & { result?: T };
  if (!response.ok) {
    const message =
      body.errors?.map((entry) => entry.message ?? `code ${entry.code}`).join("; ") ||
      body.messages?.map((entry) => entry.message).join("; ") ||
      `status ${response.status}`;
    throw new ApiError(response.status, "cloudflare_error", `Cloudflare: ${message}`);
  }
  return body.result as T;
}

interface Zone {
  id: string;
  name: string;
}

export async function findZone(domain: string, token: string, accountId?: string): Promise<Zone | null> {
  const accountQuery = accountId && accountId.trim() !== "" ? `&account.id=${encodeURIComponent(accountId.trim())}` : "";
  const zones = await cf<Zone[]>(`/zones?name=${encodeURIComponent(domain)}${accountQuery}`, token);
  return zones.find((zone) => zone.name === domain) ?? zones[0] ?? null;
}

export interface ZoneInfo {
  id: string;
  name: string;
  status: string;
  account?: { id: string; name: string };
  name_servers?: string[];
  paused?: boolean;
}

/** List the account's zones (up to 100; the account id scopes results when set). */
export async function listZones(token: string, accountId?: string): Promise<ZoneInfo[]> {
  const accountQuery = accountId && accountId.trim() !== "" ? `&account.id=${encodeURIComponent(accountId.trim())}` : "";
  return cf<ZoneInfo[]>(`/zones?per_page=100${accountQuery}`, token);
}

export interface EnableResult {
  dns_records?: Array<{ type: string; name: string; content: string; priority?: number; ttl?: number }>;
}

/** Enable Email Routing for the zone. Cloudflare creates the MX records and returns DNS to add. */
export async function enableEmailRouting(zoneId: string, token: string): Promise<EnableResult> {
  return cf<EnableResult>(`/zones/${zoneId}/email/routing/enable`, token, { method: "POST" });
}

export type CatchAllAction =
  | { type: "worker"; value: string[] }
  | { type: "drop"; value: string[] }
  | { type: "forward"; value: string[] };

function catchAllBody(action: CatchAllAction) {
  return {
    name: "catch_all",
    enabled: true,
    matchers: [{ type: "all" }],
    actions: [action],
  };
}

export interface RouteRule {
  actions: Array<{ type: string; value: string[] }>;
}

/** Point the zone catch-all at the Worker (action "worker") or forward to addresses. */
export async function setCatchAll(zoneId: string, token: string, action: CatchAllAction): Promise<RouteRule> {
  return cf<RouteRule>(`/zones/${zoneId}/email/routing/rules/catch_all`, token, {
    method: "PUT",
    body: JSON.stringify(catchAllBody(action)),
  });
}

export interface DnsRecord {
  id?: string;
  type: string;
  name: string;
  content: string;
  priority?: number;
  ttl?: number;
}

/** List DNS records for a zone, optionally filtered by type. */
export async function listDnsRecords(zoneId: string, token: string, type?: string): Promise<DnsRecord[]> {
  const query = type ? `?type=${encodeURIComponent(type)}` : "";
  return cf<DnsRecord[]>(`/zones/${zoneId}/dns_records${query}`, token);
}

/** Create a DNS record in the zone. */
export async function createDnsRecord(zoneId: string, token: string, record: DnsRecord): Promise<DnsRecord> {
  return cf<DnsRecord>(`/zones/${zoneId}/dns_records`, token, {
    method: "POST",
    body: JSON.stringify(record),
  });
}

/** Locate the Cloudflare zone that owns `domain`, walking up labels to handle subdomains. */
export async function findZoneForDomain(
  domain: string,
  token: string,
  accountId?: string,
): Promise<{ zone: Zone; apex: string; subdomain: string | null } | null> {
  const labels = domain.toLowerCase().split(".");
  for (let kept = labels.length; kept >= 2; kept -= 1) {
    const candidate = labels.slice(labels.length - kept).join(".");
    if (candidate.length < 3) continue;
    const zone = await findZone(candidate, token, accountId);
    if (zone) {
      const subdomain = kept === labels.length ? null : labels.slice(0, labels.length - kept).join(".");
      return { zone, apex: candidate, subdomain };
    }
  }
  return null;
}

/** Clone the apex zone's MX records onto a subdomain so Cloudflare Email Routing serves it too. */
export async function routeSubdomainMx(
  zoneId: string,
  token: string,
  apex: string,
  subdomain: string,
): Promise<DnsRecord[]> {
  const records = await listDnsRecords(zoneId, token, "MX");
  const created: DnsRecord[] = [];
  for (const mx of records) {
    if (mx.name !== apex) continue;
    created.push(
      await createDnsRecord(zoneId, token, {
        type: "MX",
        name: `${subdomain}.${apex}`,
        content: mx.content,
        priority: mx.priority,
        ttl: mx.ttl ?? 1,
      }),
    );
  }
  return created;
}