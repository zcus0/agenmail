import { ApiError } from "./http";
import { ulid } from "./ids";
import { getSetting, setSetting } from "./settings";
import type { Env } from "../types";

const RELAYS_KEY = "relays";

export type RelayType = "resend" | "postmark" | "mailgun" | "smtp2go" | "generic";

export interface Relay {
  id: string;
  name: string;
  type: RelayType;
  /** Secret API key/token for the provider. Never echoed back in full. */
  apiKey: string;
  /** generic: full send URL · mailgun: optional base override */
  endpoint?: string;
  /** mailgun: sending domain (the `v3/{domain}` part) */
  domain?: string;
  fromName?: string;
  fromAddress: string;
}

export interface OutgoingMail {
  to: string[];
  subject: string;
  text?: string;
  html?: string;
}

function formatFrom(relay: Relay): string {
  if (relay.fromName) return `${relay.fromName} <${relay.fromAddress}>`;
  return relay.fromAddress;
}

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function postForm(url: string, headers: Record<string, string>, form: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(form).toString(),
  });
}

async function throwOnError(response: Response, provider: string): Promise<Record<string, unknown>> {
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    let message = "";
    const messageStr = payload.message ?? payload.error ?? payload.ErrorMessage;
    if (typeof messageStr === "string") message = messageStr;
    else if (Array.isArray(payload.errors)) message = (payload.errors as Array<{ message?: string }>).map((e) => e.message ?? "").join("; ");
    const detail = message || `status ${response.status}`;
    throw new ApiError(502, "relay_send_failed", `${provider}: ${detail}`);
  }
  return payload;
}

async function sendVia(relay: Relay, mail: OutgoingMail): Promise<string> {
  const from = formatFrom(relay);
  switch (relay.type) {
    case "resend": {
      const body = { from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html };
      const payload = await throwOnError(
        await postJson("https://api.resend.com/emails", { authorization: `Bearer ${relay.apiKey}` }, body),
        "Resend",
      );
      return typeof payload.id === "string" ? payload.id : "";
    }
    case "postmark": {
      const body = { From: from, To: mail.to.join(", "), Subject: mail.subject, TextBody: mail.text, HtmlBody: mail.html };
      const payload = await throwOnError(
        await postJson("https://api.postmarkapp.com/email", { "x-postmark-server-token": relay.apiKey, accept: "application/json" }, body),
        "Postmark",
      );
      return typeof payload.MessageID === "string" ? payload.MessageID : "";
    }
    case "mailgun": {
      const domain = relay.domain ?? "";
      if (!domain) throw new ApiError(400, "relay_requires_domain", "Mailgun relay needs a sending domain");
      const base = relay.endpoint?.replace(/\/$/, "") ?? "https://api.mailgun.net/v3";
      const payload = await throwOnError(
        await postForm(
          `${base}/${domain}/messages`,
          { authorization: `Basic ${btoa(`api:${relay.apiKey}`)}` },
          { from, to: mail.to.join(", "), subject: mail.subject, text: mail.text ?? "", html: mail.html ?? "" },
        ),
        "Mailgun",
      );
      return typeof payload.id === "string" ? payload.id : "";
    }
    case "smtp2go": {
      const body = { to: mail.to, sender: from, subject: mail.subject, text_body: mail.text, html_body: mail.html };
      const payload = await throwOnError(
        await postJson("https://api.smtp2go.com/v3/email/send", { "x-smtp2go-api-key": relay.apiKey }, body),
        "SMTP2GO",
      );
      const data = payload.data as { email_id?: string } | undefined;
      return data?.email_id ?? "";
    }
    case "generic": {
      const endpoint = relay.endpoint ?? "";
      if (!endpoint) throw new ApiError(400, "relay_requires_endpoint", "Generic relay needs an endpoint URL");
      const body = {
        from,
        to: mail.to,
        subject: mail.subject,
        text: mail.text ?? "",
        html: mail.html ?? "",
      };
      const password = relay.apiKey ? `Bearer ${relay.apiKey}` : "";
      const headers: Record<string, string> = {};
      if (password) headers.authorization = password;
      const payload = await throwOnError(await postJson(endpoint, headers, body), "Relay");
      return typeof payload.id === "string" ? payload.id : "";
    }
  }
}

/** Send one message through the given relay; returns a provider message id when available. */
export async function sendEmail(relay: Relay, mail: OutgoingMail): Promise<string> {
  return sendVia(relay, mail);
}

// --------------------------------------------------------------------- storage

export async function listRelays(env: Env): Promise<Relay[]> {
  const raw = await getSetting(env, RELAYS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as Relay[]) : [];
  } catch {
    return [];
  }
}

async function saveRelays(env: Env, relays: Relay[]): Promise<void> {
  await setSetting(env, RELAYS_KEY, JSON.stringify(relays));
}

export function newRelayId(): string {
  return `rl_${ulid()}`;
}

/** A relay safe to return over the API: full apiKey is replaced with a prefix hint. */
export function publicRelay(relay: Relay) {
  const { apiKey, ...rest } = relay;
  return { ...rest, hasKey: apiKey !== "", keyHint: apiKey ? `••••${apiKey.slice(-4)}` : "" };
}

export function validateRelay(input: Partial<Relay>): Relay {
  const name = (typeof input.name === "string" ? input.name.trim() : "").slice(0, 60) || "Relay";
  const type = input.type ?? "generic";
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  const endpoint = typeof input.endpoint === "string" ? input.endpoint.trim() : "";
  const domain = typeof input.domain === "string" ? input.domain.trim() : "";
  const fromName = typeof input.fromName === "string" ? input.fromName.trim() : "";
  const fromAddress = typeof input.fromAddress === "string" ? input.fromAddress.trim() : "";

  if (!["resend", "postmark", "mailgun", "smtp2go", "generic"].includes(type))
    throw new ApiError(400, "invalid_relay_type", `Unknown relay type "${type}"`);
  if (type === "generic" && !endpoint)
    throw new ApiError(400, "relay_requires_endpoint", "Generic relay needs an endpoint URL");
  if (type === "mailgun" && !domain)
    throw new ApiError(400, "relay_requires_domain", "Mailgun relay needs a sending domain");
  if (!fromAddress || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromAddress))
    throw new ApiError(400, "invalid_from", "Provide a valid sender 'from' address");

  return {
    id: typeof input.id === "string" && input.id ? input.id : newRelayId(),
    name,
    type,
    apiKey,
    endpoint: endpoint || undefined,
    domain: domain || undefined,
    fromName: fromName || undefined,
    fromAddress,
  };
}

export async function upsertRelay(env: Env, input: Partial<Relay>): Promise<Relay> {
  const relays = await listRelays(env);
  const incoming = validateRelay(input);

  let updated: Relay;
  const existing = relays.find((r) => r.id === incoming.id);

  if (existing) {
    updated = {
      ...existing,
      ...incoming,
      // Preserve the stored key when the client omits one on an update.
      apiKey: incoming.apiKey ? incoming.apiKey : existing.apiKey,
    };
    const next = relays.map((r) => (r.id === existing.id ? updated : r));
    await saveRelays(env, next);
  } else {
    updated = incoming;
    await saveRelays(env, [...relays, updated]);
  }
  return updated;
}

export async function removeRelay(env: Env, id: string): Promise<boolean> {
  const relays = await listRelays(env);
  const next = relays.filter((r) => r.id !== id);
  if (next.length === relays.length) return false;
  await saveRelays(env, next);
  return true;
}

export async function getRelay(env: Env, id: string): Promise<Relay | null> {
  const relays = await listRelays(env);
  return relays.find((r) => r.id === id) ?? null;
}