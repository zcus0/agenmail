import { requireAdmin } from "../admin";
import { accessTokenSlug, apiKeyPrefix, hashSecret, newAccessToken, newApiKey, timingSafeEqual } from "../lib/crypto";
import { ulid } from "../lib/ids";
import { randomHumanLocal } from "../lib/names";
import {
  enableEmailRouting,
  findZone,
  findZoneForDomain,
  listZones,
  resolveCloudflareConfig,
  routeSubdomainMx,
  setCatchAll,
} from "../lib/cloudflare";
import {
  CF_ACCOUNT_ID_KEY,
  CF_EMAIL_WORKER_KEY,
  CF_TOKEN_KEY,
  deleteSetting,
  setSetting,
} from "../lib/settings";
import { extractAll } from "../lib/extract";
import { mailboxView, messageDetail, messageSummary, listEnvelope, type DetailExtras } from "../lib/envelope";
import { ApiError, CORS_HEADERS, clampInt, json, readJson } from "../lib/http";
import { normalizeSnippet, parseRawEmail } from "../lib/mime";
import { getRelay, listRelays, publicRelay, removeRelay, sendEmail, upsertRelay, type Relay, type RelayType } from "../lib/relay";
import { guardAuthFailures } from "../ratelimit";
import { clearSession, isSecureRequest, issueSession } from "../session";
import { deletePrefix } from "../retention";
import type { RouteContext } from "../router";
import type { AttachmentRow, DomainRow, Env, MailboxRow, MessageRow } from "../types";

const DOMAIN_PATTERN = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function normalizeDomain(raw: unknown): string {
  if (typeof raw !== "string") throw new ApiError(400, "invalid_domain", "domain must be a string");
  const domain = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!DOMAIN_PATTERN.test(domain)) throw new ApiError(400, "invalid_domain", `"${raw}" is not a valid domain`);
  return domain;
}

function domainView(row: DomainRow, mailboxes?: number) {
  return {
    object: "domain" as const,
    domain: row.domain,
    label: row.label,
    active: row.active === 1,
    createdAt: new Date(row.created_at).toISOString(),
    mailboxes: mailboxes ?? null,
  };
}

// ---------------------------------------------------------------- session

export async function getAdminSession(context: RouteContext): Promise<Response> {
  const mode = await requireAdmin(context.env, context.request);
  return json({ authenticated: true, mode });
}

interface LoginBody {
  token?: string;
  username?: string;
  password?: string;
}

export async function loginAdminSession(context: RouteContext): Promise<Response> {
  const body = await readJson<LoginBody>(context.request);
  const username = typeof body.username === "string" ? body.username.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const token = typeof body.token === "string" ? body.token.trim() : "";

  let ok = false;
  if (username !== "" || password !== "") {
    // Username+password path: both must be configured and match.
    const expectedUser = (context.env.ADMIN_USERNAME ?? "").trim();
    const expectedPass = context.env.ADMIN_PASSWORD ?? "";
    if (expectedUser === "" || expectedPass === "") {
      throw new ApiError(503, "admin_disabled", "ADMIN_USERNAME/ADMIN_PASSWORD are not configured");
    }
    ok = timingSafeEqual(username, expectedUser) && timingSafeEqual(password, expectedPass);
  } else {
    // Bare token path: legacy / scripted login against ADMIN_TOKEN.
    if (!context.env.ADMIN_TOKEN) {
      throw new ApiError(503, "admin_disabled", "ADMIN_TOKEN is not configured");
    }
    ok = token !== "" && timingSafeEqual(token, context.env.ADMIN_TOKEN);
  }

  if (!ok) {
    await guardAuthFailures(context.env, context.request);
    throw new ApiError(401, "invalid_admin_credentials", "Invalid username or password");
  }

  return json(
    { authenticated: true, mode: "cookie", expiresIn: 7 * 24 * 3600 },
    { headers: { "set-cookie": await issueSession(context.env, isSecureRequest(context.request)) } },
  );
}

export async function logoutAdminSession(context: RouteContext): Promise<Response> {
  const secure = isSecureRequest(context.request);
  return json({ authenticated: false }, { headers: { "set-cookie": clearSession(secure) } });
}

// ---------------------------------------------------------------- domains

export async function listAdminDomains(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);
  const { results } = await context.env.DB.prepare(
    `SELECT d.*, (SELECT COUNT(*) FROM mailboxes m WHERE m.domain = d.domain) AS mailbox_count
       FROM domains d ORDER BY d.created_at ASC`,
  ).all<DomainRow & { mailbox_count: number }>();

  return json({ object: "list", data: results.map((row) => domainView(row, row.mailbox_count)) });
}

interface CreateDomainBody {
  domain?: string;
  label?: string;
  active?: boolean;
}

export async function createAdminDomain(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const body = await readJson<CreateDomainBody>(context.request);
  const domain = normalizeDomain(body.domain);
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) || null : null;
  const active = body.active === false ? 0 : 1;
  const now = Date.now();

  try {
    await context.env.DB.prepare("INSERT INTO domains (domain, label, active, created_at) VALUES (?1,?2,?3,?4)")
      .bind(domain, label, active, now)
      .run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/UNIQUE constraint failed/i.test(message)) {
      throw new ApiError(409, "domain_exists", `${domain} is already registered`);
    }
    throw error;
  }

  return json(domainView({ domain, label, active, created_at: now }, 0), { status: 201 });
}

interface PatchDomainBody {
  label?: string | null;
  active?: boolean;
}

export async function patchAdminDomain(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const domain = normalizeDomain(context.params.domain);
  const body = await readJson<PatchDomainBody>(context.request);

  const assignments: string[] = [];
  const bindings: unknown[] = [];

  if ("label" in body) {
    const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) || null : null;
    bindings.push(label);
    assignments.push(`label = ?${bindings.length}`);
  }
  if ("active" in body) {
    bindings.push(body.active === false ? 0 : 1);
    assignments.push(`active = ?${bindings.length}`);
  }
  if (assignments.length === 0) throw new ApiError(400, "nothing_to_update", "Provide label and/or active");

  bindings.push(domain);
  const result = await context.env.DB.prepare(
    `UPDATE domains SET ${assignments.join(", ")} WHERE domain = ?${bindings.length}`,
  )
    .bind(...bindings)
    .run();
  if (result.meta.changes === 0) throw new ApiError(404, "domain_not_found", `${domain} is not registered`);

  const row = await context.env.DB.prepare("SELECT * FROM domains WHERE domain = ?1").bind(domain).first<DomainRow>();
  if (!row) throw new ApiError(404, "domain_not_found", `${domain} is not registered`);
  return json(domainView(row));
}

export async function deleteAdminDomain(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const domain = normalizeDomain(context.params.domain);

  const usage = await context.env.DB.prepare("SELECT COUNT(*) AS total FROM mailboxes WHERE domain = ?1")
    .bind(domain)
    .first<{ total: number }>();
  if ((usage?.total ?? 0) > 0) {
    throw new ApiError(409, "domain_in_use", `${domain} still has ${usage?.total} mailbox(es); deactivate it instead`);
  }

  const result = await context.env.DB.prepare("DELETE FROM domains WHERE domain = ?1").bind(domain).run();
  if (result.meta.changes === 0) throw new ApiError(404, "domain_not_found", `${domain} is not registered`);
  return json({ deleted: true, domain });
}

const EMAIL_ADDR = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface ConfigureDomainBody {
  /** When set, route the catch-all to these addresses instead of the Worker. */
  forward?: string[];
}

/** Turn on Email Routing in Cloudflare and point the catch-all at this Worker (or forward). */
export async function configureAdminDomain(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const domain = normalizeDomain(context.params.domain);

  const existing = await context.env.DB.prepare("SELECT domain FROM domains WHERE domain = ?1")
    .bind(domain)
    .first<{ domain: string }>();
  if (!existing) throw new ApiError(404, "domain_not_found", `${domain} is not registered`);

  const cf = await resolveCloudflareConfig(context.env);
  if (!cf) throw new ApiError(503, "cloudflare_not_configured", "Set CF_API_TOKEN to auto-configure Cloudflare");

  const body = await readJson<ConfigureDomainBody>(context.request);
  const forward = Array.isArray(body.forward)
    ? body.forward.map((value) => String(value).trim()).filter(Boolean)
    : [];

  for (const address of forward) {
    if (!EMAIL_ADDR.test(address)) throw new ApiError(400, "invalid_forward", `"${address}" is not a valid email address`);
  }

  const zone = await findZone(domain, cf.token, cf.accountId);
  if (!zone) throw new ApiError(404, "zone_not_found", `No Cloudflare zone found for ${domain}`);

  const enabled = await enableEmailRouting(zone.id, cf.token);
  const action: { type: "worker"; value: string[] } | { type: "forward"; value: string[] } =
    forward.length > 0 ? { type: "forward", value: forward } : { type: "worker", value: [cf.emailWorker] };
  const catchAll = await setCatchAll(zone.id, cf.token, action);

  return json({
    domain,
    zoneId: zone.id,
    mode: forward.length > 0 ? "forward" : "worker",
    forwardTo: forward,
    dnsRecords: enabled.dns_records ?? [],
    catchAll,
  });
}

// ---------------------------------------------------------------- cloudflare

/** Connect status for the Cloudflare integration: connected when any token resolves. */
export async function getAdminCloudflare(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);
  const cf = await resolveCloudflareConfig(context.env);
  return json({
    connected: cf !== null,
    accountId: cf?.accountId ?? "",
    emailWorker: cf?.emailWorker ?? "agentmail",
  });
}

interface SetCloudflareBody {
  token?: string;
  accountId?: string;
  emailWorker?: string;
}

/** Persist Cloudflare credentials in the settings table so the dashboard can connect. */
export async function setAdminCloudflare(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const body = await readJson<SetCloudflareBody>(context.request);
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
  const emailWorker = typeof body.emailWorker === "string" ? body.emailWorker.trim() : "";

  if (token === "") throw new ApiError(400, "missing_token", "Provide a Cloudflare API token");

  // Verify the token before storing it so a bad credential is never persisted.
  let zones = 0;
  try {
    zones = (await listZones(token, accountId)).length;
  } catch (error) {
    throw new ApiError(502, "cloudflare_invalid", `Token check failed: ${error instanceof Error ? error.message : "unknown error"}`);
  }

  await setSetting(context.env, CF_TOKEN_KEY, token);
  await setSetting(context.env, CF_ACCOUNT_ID_KEY, accountId);
  if (emailWorker !== "") await setSetting(context.env, CF_EMAIL_WORKER_KEY, emailWorker);
  else await deleteSetting(context.env, CF_EMAIL_WORKER_KEY);

  return json({
    connected: true,
    accountId,
    emailWorker: emailWorker || "agentmail",
    zones,
  });
}

export async function deleteAdminCloudflare(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  await deleteSetting(context.env, CF_TOKEN_KEY);
  await deleteSetting(context.env, CF_ACCOUNT_ID_KEY);
  await deleteSetting(context.env, CF_EMAIL_WORKER_KEY);
  return json({ connected: false });
}

interface ZoneRow {
  domain: string;
  active: number;
}

/** List the Cloudflare account's zones, merged with AgentMail registration/active state. */
export async function listAdminCloudflareZones(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);
  const cf = await resolveCloudflareConfig(context.env);
  if (!cf) throw new ApiError(503, "cloudflare_not_configured", "Connect Cloudflare first");

  const zones = await listZones(cf.token, cf.accountId);
  const { results } = await context.env.DB.prepare("SELECT domain, active FROM domains").all<ZoneRow>();
  const registered = new Map(results.map((row) => [row.domain, row.active === 1]));

  return json({
    object: "list",
    data: zones.map((zone) => ({
      id: zone.id,
      name: zone.name,
      status: zone.status,
      nameServers: zone.name_servers ?? [],
      paused: zone.paused ?? false,
      registered: registered.has(zone.name),
      active: registered.get(zone.name) ?? false,
    })),
  });
}

/** Turn on Email Routing + catch-all → Worker, and register the domain as active. */
export async function connectAdminCloudflareZone(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const domain = normalizeDomain(context.params.domain);
  const cf = await resolveCloudflareConfig(context.env);
  if (!cf) throw new ApiError(503, "cloudflare_not_configured", "Connect Cloudflare first");

  const zone = await findZone(domain, cf.token, cf.accountId);
  if (!zone) throw new ApiError(404, "zone_not_found", `No Cloudflare zone found for ${domain}`);

  const enabled = await enableEmailRouting(zone.id, cf.token);
  const catchAll = await setCatchAll(zone.id, cf.token, { type: "worker", value: [cf.emailWorker] });

  await context.env.DB.prepare(
    `INSERT INTO domains (domain, label, active, created_at) VALUES (?1, NULL, 1, ?2)
     ON CONFLICT(domain) DO UPDATE SET active = 1`,
  )
    .bind(domain, Date.now())
    .run();

  return json({ domain, zoneId: zone.id, active: true, dnsRecords: enabled.dns_records ?? [], catchAll });
}

/** Point the catch-all at "drop" and mark the domain inactive. */
export async function disconnectAdminCloudflareZone(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const domain = normalizeDomain(context.params.domain);
  const cf = await resolveCloudflareConfig(context.env);
  if (!cf) throw new ApiError(503, "cloudflare_not_configured", "Connect Cloudflare first");

  const zone = await findZone(domain, cf.token, cf.accountId);
  if (zone) await setCatchAll(zone.id, cf.token, { type: "drop", value: [] });

  await context.env.DB.prepare("UPDATE domains SET active = 0 WHERE domain = ?1").bind(domain).run();

  return json({ domain, active: false, zoneId: zone?.id ?? null });
}
/** Register + route any domain (apex or subdomain) into AgentMail via Cloudflare Email Routing. */
export async function routeAdminDomain(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const domain = normalizeDomain(context.params.domain);
  const cf = await resolveCloudflareConfig(context.env);
  if (!cf) throw new ApiError(503, "cloudflare_not_configured", "Connect Cloudflare first");
  const found = await findZoneForDomain(domain, cf.token, cf.accountId);
  if (!found) throw new ApiError(404, "zone_not_found", `No Cloudflare zone found for ${domain} or its parent`);
  let dnsRecords: Array<{ type: string; name: string; content: string; priority?: number; ttl?: number }> = [];
  try {
    const enabled = await enableEmailRouting(found.zone.id, cf.token);
    dnsRecords = enabled.dns_records ?? [];
  } catch {
    // Email Routing may already be enabled; the catch-all below is idempotent.
  }
  const catchAll = await setCatchAll(found.zone.id, cf.token, { type: "worker", value: [cf.emailWorker] });
  const subdomainMx = found.subdomain
    ? await routeSubdomainMx(found.zone.id, cf.token, found.apex, found.subdomain)
    : [];
  await context.env.DB.prepare(
    `INSERT INTO domains (domain, label, active, created_at) VALUES (?1, NULL, 1, ?2)
     ON CONFLICT(domain) DO UPDATE SET active = 1`,
  )
    .bind(domain, Date.now())
    .run();
  return json({
    domain,
    zoneId: found.zone.id,
    apex: found.apex,
    subdomain: found.subdomain,
    active: true,
    dnsRecords,
    subdomainMx,
    catchAll,
  });
}

// ---------------------------------------------------------------- relays

/** List configured outbound relays (secrets masked). */
export async function listAdminRelays(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);
  const relays = await listRelays(context.env);
  return json({ object: "list", data: relays.map(publicRelay) });
}

interface RelayBody {
  name?: string;
  type?: string;
  apiKey?: string;
  endpoint?: string;
  domain?: string;
  fromName?: string;
  fromAddress?: string;
}

/** Add a new outbound relay. */
export async function createAdminRelay(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const body = await readJson<RelayBody>(context.request);
  const relay = await upsertRelay(context.env, { ...body, type: body.type as RelayType | undefined, id: undefined });
  return json(publicRelay(relay), { status: 201 });
}

/** Update an existing relay; omit apiKey to keep the stored one. */
export async function updateAdminRelay(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = String(context.params.id ?? "");
  const body = await readJson<RelayBody>(context.request);

  const existing = await getRelay(context.env, id);
  if (!existing) throw new ApiError(404, "relay_not_found", "Relay not found");

  const relay = await upsertRelay(context.env, {
    ...body,
    type: (body.type ?? existing.type) as RelayType,
    id,
    apiKey: typeof body.apiKey === "string" && body.apiKey.trim() !== "" ? body.apiKey.trim() : "",
  });
  return json(publicRelay(relay));
}

export async function deleteAdminRelay(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const ok = await removeRelay(context.env, String(context.params.id ?? ""));
  if (!ok) throw new ApiError(404, "relay_not_found", "Relay not found");
  return json({ deleted: true });
}

interface RelaySendBody {
  to?: string[];
  subject?: string;
  text?: string;
  html?: string;
}

/** Send a message through a specific relay (used by the webmail Compose). */
export async function sendAdminRelay(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = String(context.params.id ?? "");
  const body = await readJson<RelaySendBody>(context.request);

  const relay = await getRelay(context.env, id);
  if (!relay) throw new ApiError(404, "relay_not_found", "Relay not found");

  const to = Array.isArray(body.to) ? body.to.map((v) => String(v).trim()).filter(Boolean) : [];
  if (to.length === 0) throw new ApiError(400, "missing_recipient", "Provide at least one recipient");
  for (const address of to) {
    if (!EMAIL_ADDR.test(address)) throw new ApiError(400, "invalid_recipient", `"${address}" is not a valid email address`);
  }
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  if (!subject) throw new ApiError(400, "missing_subject", "Provide a subject");

  const messageId = await sendEmail(relay, {
    to,
    subject,
    text: typeof body.text === "string" ? body.text : "",
    html: typeof body.html === "string" ? body.html : "",
  });

  return json({ sent: true, relayId: relay.id, messageId: messageId || null });
}

/** Send a test message to a relay's own from-address (or an explicit recipient). */
export async function testAdminRelay(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = String(context.params.id ?? "");
  const body = await readJson<{ to?: string }>(context.request);

  const relay = await getRelay(context.env, id);
  if (!relay) throw new ApiError(404, "relay_not_found", "Relay not found");

  const to = typeof body.to === "string" && body.to.trim() ? body.to.trim() : relay.fromAddress;
  if (!EMAIL_ADDR.test(to)) throw new ApiError(400, "invalid_recipient", `"${to}" is not a valid email address`);

  const messageId = await sendEmail(relay, {
    to: [to],
    subject: "AgentMail relay test",
    text: "This is a test message sent through an AgentMail outbound relay.\n",
  });

  return json({ sent: true, relayId: relay.id, to, messageId: messageId || null });
}

// ---------------------------------------------------------------- mailboxes

interface AdminMailboxRow extends MailboxRow {
  message_count: number;
  unread_count: number;
  last_message_at: number | null;
}

export async function listAdminMailboxes(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);

  const limit = clampInt(context.url.searchParams.get("limit"), 1, 200, 50);
  const domain = (context.url.searchParams.get("domain") ?? "").trim().toLowerCase();
  const query = (context.url.searchParams.get("q") ?? "").trim().toLowerCase();

  const { results } = await context.env.DB.prepare(
    `SELECT m.*,
            (SELECT COUNT(*) FROM messages ms WHERE ms.mailbox_id = m.id) AS message_count,
            (SELECT COUNT(*) FROM messages ms WHERE ms.mailbox_id = m.id AND ms.seen_at IS NULL) AS unread_count,
            (SELECT MAX(ms.received_at) FROM messages ms WHERE ms.mailbox_id = m.id) AS last_message_at
       FROM mailboxes m
      WHERE (?1 = '' OR m.address LIKE ?2)
        AND (?3 = '' OR m.domain = ?3)
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ?4`,
  )
    .bind(query, `%${query}%`, domain, limit)
    .all<AdminMailboxRow>();

  return json({
    object: "list",
    data: results.map((row) => ({
      ...mailboxView(row, context.origin, {
        messageCount: row.message_count,
        unreadCount: row.unread_count,
        lastMessageAt: row.last_message_at,
      }),
      apiKeyPrefix: row.api_key_prefix,
    })),
  });
}

export async function deleteAdminMailbox(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = context.params.id ?? "";

  const row = await context.env.DB.prepare("SELECT id FROM mailboxes WHERE id = ?1").bind(id).first<{ id: string }>();
  if (!row) throw new ApiError(404, "mailbox_not_found", "Mailbox not found");

  const objects = await deletePrefix(context.env, `m/${id}/`);
  await context.env.DB.prepare("DELETE FROM mailboxes WHERE id = ?1").bind(id).run();
  return json({ deleted: true, id, objectsDeleted: objects });
}

async function countsFor(env: Env, mailboxId: string) {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN seen_at IS NULL THEN 1 ELSE 0 END), 0) AS unread,
            MAX(received_at) AS last
       FROM messages WHERE mailbox_id = ?1`,
  )
    .bind(mailboxId)
    .first<{ total: number; unread: number; last: number | null }>();

  return {
    messageCount: row?.total ?? 0,
    unreadCount: row?.unread ?? 0,
    lastMessageAt: row?.last ?? null,
  };
}

interface PatchAdminMailboxBody {
  label?: string | null;
  ttl?: number | null;
  status?: "active" | "paused";
}

/** Operator edit: rename or move the expiry without touching mailbox credentials. */
export async function patchAdminMailbox(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = context.params.id ?? "";
  const body = await readJson<PatchAdminMailboxBody>(context.request);

  const assignments: string[] = [];
  const bindings: unknown[] = [];

  if ("label" in body) {
    const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) || null : null;
    bindings.push(label);
    assignments.push(`label = ?${bindings.length}`);
  }
  if ("ttl" in body) {
    const ttl =
      body.ttl === null || body.ttl === undefined
        ? null
        : clampInt(body.ttl, 60, 30 * 24 * 3600, 60);
    bindings.push(ttl === null ? null : Date.now() + ttl * 1000);
    assignments.push(`expires_at = ?${bindings.length}`);
  }
  if ("status" in body) {
    if (body.status !== "active" && body.status !== "paused") {
      throw new ApiError(400, "invalid_status", 'status must be "active" or "paused"');
    }
    bindings.push(body.status);
    assignments.push(`status = ?${bindings.length}`);
  }
  if (assignments.length === 0) throw new ApiError(400, "nothing_to_update", "Provide label, ttl and/or status");

  bindings.push(id);
  const result = await context.env.DB.prepare(
    `UPDATE mailboxes SET ${assignments.join(", ")} WHERE id = ?${bindings.length}`,
  )
    .bind(...bindings)
    .run();
  if (result.meta.changes === 0) throw new ApiError(404, "mailbox_not_found", "Mailbox not found");

  const row = await context.env.DB.prepare("SELECT * FROM mailboxes WHERE id = ?1").bind(id).first<MailboxRow>();
  if (!row) throw new ApiError(404, "mailbox_not_found", "Mailbox not found");
  return json(mailboxView(row, context.origin, await countsFor(context.env, id)));
}

const MAX_BATCH = 500;

interface BatchMailboxBody {
  domain?: string;
  mode?: "range" | "random";
  start?: number;
  end?: number;
  count?: number;
  label?: string;
  ttl?: number | null;
}

/**
 * Batch create: many addresses (a numeric range or random locals) that all land in
 * one mailbox, one key. The canonical mailbox.address becomes the first address;
 * the rest are inserted as mailbox_aliases.
 */
export async function batchAdminMailbox(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const body = await readJson<BatchMailboxBody>(context.request);

  const requested = typeof body.domain === "string" ? body.domain.trim() : "";
  const domain = await resolveBatchDomain(context.env, requested);

  const mode = body.mode === "random" ? "random" : "range";
  const label = typeof body.label === "string" ? body.label.trim().slice(0, 80) || null : null;
  const ttl = body.ttl === null || body.ttl === undefined ? null : clampInt(body.ttl, 60, 30 * 24 * 3600, 60);

  // Build the candidate local list.
  const locals: string[] = [];
  if (mode === "range") {
    const start = typeof body.start === "number" && Number.isFinite(body.start) ? Math.floor(body.start) : 1;
    const end = typeof body.end === "number" && Number.isFinite(body.end) ? Math.floor(body.end) : start;
    if (end < start) throw new ApiError(400, "invalid_range", "end must be >= start");
    if (end - start + 1 > MAX_BATCH) throw new ApiError(400, "batch_too_large", `at most ${MAX_BATCH} addresses`);
    for (let n = start; n <= end; n += 1) locals.push(String(n));
  } else {
    const count = typeof body.count === "number" && Number.isFinite(body.count) ? Math.floor(body.count) : 10;
    if (count < 1 || count > MAX_BATCH) throw new ApiError(400, "batch_too_large", `count must be 1..${MAX_BATCH}`);
    const seen = new Set<string>();
    while (locals.length < count) {
      const candidate = randomHumanLocal();
      if (!seen.has(candidate)) {
        seen.add(candidate);
        locals.push(candidate);
      }
    }
  }

  // Filter out addresses that already exist (mailbox or alias) on this domain.
  const candidates = locals.map((local) => `${local}@${domain.domain}`);
  const existing = new Set<string>();
  for (const address of candidates) {
    const hit = await context.env.DB.prepare(
      "SELECT 1 AS found FROM mailboxes WHERE address = ?1 UNION ALL SELECT 1 FROM mailbox_aliases WHERE address = ?1 LIMIT 1",
    )
      .bind(address)
      .first<{ found: number }>();
    if (hit) existing.add(address);
  }
  const fresh = candidates.filter((address) => !existing.has(address));
  if (fresh.length === 0) throw new ApiError(409, "address_taken", "All requested addresses already exist");

  const now = Date.now();
  const expiresAt = ttl === null ? null : now + ttl * 1000;
  const apiKey = newApiKey();
  const accessToken = newAccessToken();
  const apiKeyHash = await hashSecret(apiKey, context.env.TOKEN_PEPPER);

  const primary = fresh[0]!;
  const at = primary.lastIndexOf("@");
  const primaryLocal = primary.slice(0, at);
  const id = `mb_${ulid(now)}`;

  await context.env.DB.prepare(
    `INSERT INTO mailboxes (
       id, local, domain, address, api_key_hash, api_key_prefix, access_token,
       label, meta, created_at, expires_at, last_seen_at, status
     ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,NULL,?9,?10,NULL,'active')`,
  )
    .bind(id, primaryLocal, domain.domain, primary, apiKeyHash, apiKeyPrefix(apiKey), accessToken, label, now, expiresAt)
    .run();

  if (fresh.length > 1) {
    const statements = fresh.slice(1).map((address) =>
      context.env.DB.prepare("INSERT OR IGNORE INTO mailbox_aliases (address, mailbox_id, created_at) VALUES (?1, ?2, ?3)")
        .bind(address, id, now),
    );
    await context.env.DB.batch(statements);
  }

  const mailbox: MailboxRow = {
    id,
    local: primaryLocal,
    domain: domain.domain,
    address: primary,
    api_key_hash: apiKeyHash,
    api_key_prefix: apiKeyPrefix(apiKey),
    access_token: accessToken,
    label,
    meta: null,
    created_at: now,
    expires_at: expiresAt,
    last_seen_at: null,
    status: "active",
  };

  return json(
    {
      ...mailboxView(mailbox, context.origin, { messageCount: 0, unreadCount: 0, lastMessageAt: null }),
      apiKey,
      apiKeyPrefix: mailbox.api_key_prefix,
      accessToken: accessTokenSlug(accessToken),
      addresses: fresh,
      skipped: existing.size,
    },
    { status: 201 },
  );
}

async function resolveBatchDomain(env: Env, requested: string): Promise<DomainRow> {
  const preferred = env.DEFAULT_DOMAIN?.trim().toLowerCase();
  const requestedDomain =
    requested !== "" && !/^(random|any|auto|\*)$/i.test(requested) ? requested.toLowerCase().replace(/\.$/, "") : "";
  if (requestedDomain !== "") {
    const row = await env.DB.prepare("SELECT * FROM domains WHERE domain = ?1 AND active = 1")
      .bind(requestedDomain)
      .first<DomainRow>();
    if (row) return row;
    throw new ApiError(400, "unknown_domain", `Domain "${requestedDomain}" is not available`);
  }
  if (preferred) {
    const row = await env.DB.prepare("SELECT * FROM domains WHERE domain = ?1 AND active = 1")
      .bind(preferred)
      .first<DomainRow>();
    if (row) return row;
  }
  const row = await env.DB.prepare("SELECT * FROM domains WHERE active = 1 ORDER BY RANDOM() LIMIT 1").first<DomainRow>();
  if (!row) throw new ApiError(503, "no_domains", "No active domain configured");
  return row;
}

export async function rotateAdminMailboxToken(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = context.params.id ?? "";

  const row = await context.env.DB.prepare("SELECT id FROM mailboxes WHERE id = ?1").bind(id).first<{ id: string }>();
  if (!row) throw new ApiError(404, "mailbox_not_found", "Mailbox not found");

  const token = newAccessToken();
  await context.env.DB.prepare("UPDATE mailboxes SET access_token = ?1 WHERE id = ?2").bind(token, id).run();
  const slug = accessTokenSlug(token);
  return json({ id, accessToken: slug, accessUrl: `${context.origin}/m/${slug}` });
}

/** Revokes the current API key; the new one is returned exactly once. */
export async function rotateAdminMailboxKey(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = context.params.id ?? "";

  const row = await context.env.DB.prepare("SELECT id FROM mailboxes WHERE id = ?1").bind(id).first<{ id: string }>();
  if (!row) throw new ApiError(404, "mailbox_not_found", "Mailbox not found");

  const apiKey = newApiKey();
  const prefix = apiKeyPrefix(apiKey);
  const hash = await hashSecret(apiKey, context.env.TOKEN_PEPPER);
  await context.env.DB.prepare("UPDATE mailboxes SET api_key_hash = ?1, api_key_prefix = ?2 WHERE id = ?3")
    .bind(hash, prefix, id)
    .run();

  return json({ id, apiKey, apiKeyPrefix: prefix });
}

/** Re-runs parsing on the stored raw MIME so old rows pick up parser fixes. */
export async function reparseAdminMessage(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = context.params.id ?? "";

  const row = await context.env.DB.prepare("SELECT * FROM messages WHERE id = ?1").bind(id).first<MessageRow>();
  if (!row) throw new ApiError(404, "message_not_found", "Message not found");

  const object = await context.env.MAIL.get(row.raw_key);
  if (!object) throw new ApiError(410, "raw_unavailable", "Raw message is no longer stored");

  const parsed = await parseRawEmail(await object.arrayBuffer());
  const extracted = extractAll(parsed.text, parsed.html, parsed.subject);
  if (parsed.otpCode && !extracted.otp.includes(parsed.otpCode)) {
    extracted.otp = [parsed.otpCode, ...extracted.otp].slice(0, 5);
  }

  await context.env.DB.prepare(
    `UPDATE messages
        SET from_name = ?1, from_addr = ?2, subject = ?3, snippet = ?4, text_body = ?5,
            headers_json = ?6, extracted_json = ?7, spf = ?8, dkim = ?9, dmarc = ?10
      WHERE id = ?11`,
  )
    .bind(
      parsed.from.name,
      parsed.from.address.toLowerCase(),
      parsed.subject,
      normalizeSnippet(parsed.text !== "" ? parsed.text : parsed.subject),
      parsed.text === "" ? null : parsed.text,
      JSON.stringify(parsed.headers),
      JSON.stringify(extracted),
      parsed.spf,
      parsed.dkim,
      parsed.dmarc,
      id,
    )
    .run();

  return json({ id, updated: true, subject: parsed.subject, extracted });
}

export async function adminStats(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);
  const totals = await context.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM mailboxes) AS mailboxes,
            (SELECT COUNT(*) FROM mailboxes WHERE expires_at IS NOT NULL AND expires_at <= ?1) AS expired,
            (SELECT COUNT(*) FROM messages) AS messages,
            (SELECT COUNT(*) FROM messages WHERE seen_at IS NULL) AS unread,
            (SELECT COUNT(*) FROM messages WHERE received_at > ?2) AS recent,
            (SELECT COUNT(*) FROM attachments) AS attachments,
            (SELECT COALESCE(SUM(size), 0) FROM messages) AS bytes`,
  )
    .bind(Date.now(), Date.now() - 24 * 3_600_000)
    .first<{
      mailboxes: number;
      expired: number;
      messages: number;
      unread: number;
      recent: number;
      attachments: number;
      bytes: number;
    }>();

  const { results } = await context.env.DB.prepare(
    `SELECT d.domain,
            (SELECT COUNT(*) FROM mailboxes m WHERE m.domain = d.domain) AS mailboxes,
            (SELECT COUNT(*) FROM messages ms JOIN mailboxes m ON m.id = ms.mailbox_id WHERE m.domain = d.domain) AS messages
       FROM domains d ORDER BY d.created_at ASC`,
  ).all<{ domain: string; mailboxes: number; messages: number }>();

  return json({
    object: "stats",
    totals: {
      mailboxes: totals?.mailboxes ?? 0,
      expired: totals?.expired ?? 0,
      messages: totals?.messages ?? 0,
      unread: totals?.unread ?? 0,
      recentMessages: totals?.recent ?? 0,
      attachments: totals?.attachments ?? 0,
      storedBytes: totals?.bytes ?? 0,
    },
    domains: results,
  });
}

// ---------------------------------------------------------------- messages

interface AdminMessageRow extends MessageRow {
  mailbox_address: string;
}

function parseSince(raw: string | null): number | null {
  if (!raw) return null;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : parsed;
}

function adminMessageSummary(row: AdminMessageRow) {
  return {
    ...messageSummary(row),
    mailboxAddress: row.mailbox_address,
    urls: {
      self: `/api/v1/admin/messages/${row.id}`,
      raw: `/api/v1/admin/messages/${row.id}/raw`,
    },
  };
}

function adminMessageDetail(row: AdminMessageRow, extras: DetailExtras) {
  const base = messageDetail(row, extras);
  return {
    ...base,
    mailboxAddress: row.mailbox_address,
    urls: {
      self: `/api/v1/admin/messages/${row.id}`,
      raw: `/api/v1/admin/messages/${row.id}/raw`,
    },
    attachments: base.attachments.map((attachment) => ({
      ...attachment,
      url: `/api/v1/admin/messages/${row.id}/attachments/${attachment.id}`,
    })),
  };
}

/** Unified inbox: every message across all mailboxes. */
export async function listAdminMessages(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);

  const limit = clampInt(context.url.searchParams.get("limit"), 1, 100, 50);
  const mailboxId = (context.url.searchParams.get("mailbox") ?? "").trim();
  const unreadOnly = /^(1|true|yes)$/i.test(context.url.searchParams.get("unread") ?? "");
  const cursor = context.url.searchParams.get("cursor");
  const since = parseSince(context.url.searchParams.get("since"));

  const { results } = await context.env.DB.prepare(
    `SELECT ms.*, m.address AS mailbox_address
       FROM messages ms
       JOIN mailboxes m ON m.id = ms.mailbox_id
      WHERE (?1 = '' OR ms.mailbox_id = ?1)
        AND (?2 IS NULL OR ms.id < ?2)
        AND (?3 = 0 OR ms.seen_at IS NULL)
        AND (?4 IS NULL OR ms.received_at > ?4)
      ORDER BY ms.id DESC
      LIMIT ?5`,
  )
    .bind(mailboxId, cursor, unreadOnly ? 1 : 0, since, limit + 1)
    .all<AdminMessageRow>();

  const hasMore = results.length > limit;
  const page = hasMore ? results.slice(0, limit) : results;
  return json(listEnvelope(page.map(adminMessageSummary), hasMore, hasMore ? (page.at(-1)?.id ?? null) : null));
}

export async function getAdminMessage(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);
  const id = context.params.id ?? "";
  const row = await context.env.DB.prepare(
    `SELECT ms.*, m.address AS mailbox_address
       FROM messages ms JOIN mailboxes m ON m.id = ms.mailbox_id
      WHERE ms.id = ?1`,
  )
    .bind(id)
    .first<AdminMessageRow>();
  if (!row) throw new ApiError(404, "message_not_found", "Message not found");

  const attachments = await context.env.DB.prepare("SELECT * FROM attachments WHERE message_id = ?1 ORDER BY id ASC")
    .bind(id)
    .all<AttachmentRow>();

  let html: string | null = null;
  if (row.html_key) {
    const object = await context.env.MAIL.get(row.html_key);
    html = object ? await object.text() : null;
  }

  return json(adminMessageDetail(row, { html, attachments: attachments.results }));
}

export async function getAdminMessageRaw(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);
  const id = context.params.id ?? "";
  const row = await context.env.DB.prepare("SELECT raw_key, subject FROM messages WHERE id = ?1")
    .bind(id)
    .first<{ raw_key: string; subject: string }>();
  if (!row) throw new ApiError(404, "message_not_found", "Message not found");

  const object = await context.env.MAIL.get(row.raw_key);
  if (!object) throw new ApiError(410, "raw_unavailable", "Raw message is no longer stored");

  const filename = `${row.subject.replace(/[^\w.-]+/g, "_").slice(0, 60) || id}.eml`;
  const headers = new Headers(CORS_HEADERS);
  headers.set("content-type", "message/rfc822");
  headers.set("content-disposition", `attachment; filename="${filename}"`);
  headers.set("cache-control", "no-store");
  return new Response(object.body, { headers });
}

export async function getAdminAttachment(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);
  const attachment = await context.env.DB.prepare(
    "SELECT a.* FROM attachments a WHERE a.id = ?1 AND a.message_id = ?2",
  )
    .bind(context.params.attachmentId ?? "", context.params.id ?? "")
    .first<AttachmentRow>();
  if (!attachment) throw new ApiError(404, "attachment_not_found", "Attachment not found");

  const object = await context.env.MAIL.get(attachment.r2_key);
  if (!object) throw new ApiError(410, "attachment_unavailable", "Attachment is no longer stored");

  const filename = attachment.filename ?? "attachment";
  const asciiName = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const headers = new Headers(CORS_HEADERS);
  headers.set("content-type", attachment.mime ?? "application/octet-stream");
  headers.set("content-disposition", `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  headers.set("content-length", String(attachment.size));
  headers.set("cache-control", "private, max-age=3600");
  return new Response(object.body, { headers });
}

export async function markAdminMessageSeen(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = context.params.id ?? "";
  const row = await context.env.DB.prepare(
    `SELECT ms.*, m.address AS mailbox_address
       FROM messages ms JOIN mailboxes m ON m.id = ms.mailbox_id
      WHERE ms.id = ?1`,
  )
    .bind(id)
    .first<AdminMessageRow>();
  if (!row) throw new ApiError(404, "message_not_found", "Message not found");

  if (row.seen_at === null) {
    row.seen_at = Date.now();
    await context.env.DB.prepare("UPDATE messages SET seen_at = ?1 WHERE id = ?2 AND seen_at IS NULL")
      .bind(row.seen_at, row.id)
      .run();
  }
  return json(adminMessageSummary(row));
}

export async function deleteAdminMessage(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request, { mutate: true });
  const id = context.params.id ?? "";

  const row = await context.env.DB.prepare("SELECT mailbox_id FROM messages WHERE id = ?1")
    .bind(id)
    .first<{ mailbox_id: string }>();
  if (!row) throw new ApiError(404, "message_not_found", "Message not found");

  const removed = await deletePrefix(context.env, `m/${row.mailbox_id}/${id}`);
  await context.env.DB.prepare("DELETE FROM messages WHERE id = ?1").bind(id).run();
  return json({ deleted: true, id, objectsDeleted: removed });
}

/** Lists every address (primary + aliases) that lands in one mailbox. */
export async function listAdminMailboxAddresses(context: RouteContext): Promise<Response> {
  await requireAdmin(context.env, context.request);
  const id = context.params.id ?? "";
  const row = await context.env.DB.prepare("SELECT address FROM mailboxes WHERE id = ?1")
    .bind(id)
    .first<{ address: string }>();
  if (!row) throw new ApiError(404, "mailbox_not_found", "Mailbox not found");
  const aliases = await context.env.DB.prepare("SELECT address FROM mailbox_aliases WHERE mailbox_id = ?1 ORDER BY address")
    .bind(id)
    .all<{ address: string }>();
  const addresses = [row.address, ...aliases.results.map((entry) => entry.address)];
  return json({ id, count: addresses.length, addresses });
}
