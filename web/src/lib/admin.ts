import { ApiError, parseJsonResponse, saveBlob, type AttachmentDto, type CreatedMailboxDto, type MailboxDto, type ListDto, type MessageDetailDto, type MessageSummaryDto } from "./api";

export interface AdminDomain {
  domain: string;
  label: string | null;
  active: boolean;
  createdAt: string;
  mailboxes: number | null;
}

export interface ConfigureDomainResult {
  domain: string;
  zoneId: string;
  mode: "worker" | "forward";
  forwardTo: string[];
  dnsRecords: Array<{ type: string; name: string; content: string; priority?: number }>;
  catchAll: { actions: Array<{ type: string; value: string[] }> };
}

export interface CloudflareStatus {
  connected: boolean;
  accountId: string;
  emailWorker: string;
}

export interface CloudflareZone {
  id: string;
  name: string;
  status: string;
  nameServers: string[];
  paused: boolean;
  registered: boolean;
  active: boolean;
}

export interface ConnectZoneResult {
  domain: string;
  zoneId: string;
  active: boolean;
  dnsRecords: Array<{ type: string; name: string; content: string; priority?: number }>;
  catchAll: { actions: Array<{ type: string; value: string[] }> };
}

export type RelayType = "resend" | "postmark" | "mailgun" | "smtp2go" | "generic";

export interface RelayDto {
  id: string;
  name: string;
  type: RelayType;
  endpoint?: string;
  domain?: string;
  fromName?: string;
  fromAddress: string;
  hasKey: boolean;
  keyHint: string;
}

export interface RelayInput {
  name?: string;
  type: RelayType;
  apiKey?: string;
  endpoint?: string;
  domain?: string;
  fromName?: string;
  fromAddress: string;
}

export interface AdminMailbox extends MailboxDto {
  apiKeyPrefix: string;
}

export interface AdminStats {
  totals: {
    mailboxes: number;
    expired: number;
    messages: number;
    unread: number;
    recentMessages: number;
    attachments: number;
    storedBytes: number;
  };
  domains: Array<{ domain: string; mailboxes: number; messages: number }>;
}

export interface BatchMailboxDto extends CreatedMailboxDto {
  addresses: string[];
  skipped: number;
}

export interface BatchMailboxInput {
  domain?: string;
  mode?: "range" | "random";
  start?: number;
  end?: number;
  count?: number;
  label?: string;
  ttl?: number;
}

export interface SessionInfo {
  authenticated: boolean;
  mode: "token" | "cookie";
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (method !== "GET") headers["x-agentmail-csrf"] = "1";

  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
  });
  return parseJsonResponse<T>(response);
}

async function downloadBlob(url: string): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new ApiError(response.status, "download_failed", payload?.error?.message ?? "Download failed");
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "attachment";
  return { blob: await response.blob(), filename };
}

export const admin = {
  session: () => request<SessionInfo>("/api/v1/admin/session"),
  login: (credentials: { username?: string; password?: string; token?: string }) =>
    request<SessionInfo>("/api/v1/admin/session", { method: "POST", body: JSON.stringify(credentials) }),
  logout: () => request<{ authenticated: boolean }>("/api/v1/admin/session", { method: "DELETE" }),

  stats: () => request<AdminStats>("/api/v1/admin/stats"),

  domains: () => request<{ data: AdminDomain[] }>("/api/v1/admin/domains"),
  addDomain: (domain: string) =>
    request<AdminDomain>("/api/v1/admin/domains", { method: "POST", body: JSON.stringify({ domain }) }),
  setDomainActive: (domain: string, active: boolean) =>
    request<AdminDomain>(`/api/v1/admin/domains/${encodeURIComponent(domain)}`, {
      method: "PATCH",
      body: JSON.stringify({ active }),
    }),
  removeDomain: (domain: string) =>
    request<{ deleted: boolean }>(`/api/v1/admin/domains/${encodeURIComponent(domain)}`, { method: "DELETE" }),

  configureDomain: (domain: string, forward: string[] = []) =>
    request<ConfigureDomainResult>(
      `/api/v1/admin/domains/${encodeURIComponent(domain)}/configure`,
      { method: "POST", body: JSON.stringify(forward.length > 0 ? { forward } : {}) },
    ),

  routeDomain: (domain: string) =>
    request<{ domain: string; active: boolean; subdomain: string | null }>(
      `/api/v1/admin/domains/${encodeURIComponent(domain)}/route`,
      { method: "POST" },
    ),

  cloudflareStatus: () => request<CloudflareStatus>("/api/v1/admin/cloudflare"),
  setCloudflare: (body: { token: string; accountId?: string; emailWorker?: string }) =>
    request<CloudflareStatus & { zones: number }>("/api/v1/admin/cloudflare", { method: "PUT", body: JSON.stringify(body) }),
  disconnectCloudflare: () => request<{ connected: boolean }>("/api/v1/admin/cloudflare", { method: "DELETE" }),
  cloudflareZones: () => request<{ data: CloudflareZone[] }>("/api/v1/admin/cloudflare/zones"),
  connectZone: (domain: string) =>
    request<ConnectZoneResult>(`/api/v1/admin/cloudflare/zones/${encodeURIComponent(domain)}/connect`, { method: "POST" }),
  disconnectZone: (domain: string) =>
    request<{ domain: string; active: boolean; zoneId: string | null }>(
      `/api/v1/admin/cloudflare/zones/${encodeURIComponent(domain)}/disconnect`,
      { method: "POST" },
    ),

  relays: () => request<{ data: RelayDto[] }>("/api/v1/admin/relays"),
  addRelay: (body: RelayInput) => request<RelayDto>("/api/v1/admin/relays", { method: "POST", body: JSON.stringify(body) }),
  updateRelay: (id: string, body: Partial<RelayInput>) =>
    request<RelayDto>(`/api/v1/admin/relays/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(body) }),
  deleteRelay: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/admin/relays/${encodeURIComponent(id)}`, { method: "DELETE" }),
  testRelay: (id: string, to?: string) =>
    request<{ sent: boolean; to: string; messageId: string | null }>(
      `/api/v1/admin/relays/${encodeURIComponent(id)}/test`,
      { method: "POST", body: JSON.stringify(to ? { to } : {}) },
    ),
  sendRelay: (id: string, body: { to: string[]; subject: string; text?: string; html?: string }) =>
    request<{ sent: boolean; messageId: string | null }>(
      `/api/v1/admin/relays/${encodeURIComponent(id)}/send`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  mailboxes: (params: { q?: string; domain?: string; limit?: number } = {}) => {
    const search = new URLSearchParams();
    if (params.q) search.set("q", params.q);
    if (params.domain) search.set("domain", params.domain);
    search.set("limit", String(params.limit ?? 100));
    return request<{ data: AdminMailbox[] }>(`/api/v1/admin/mailboxes?${search.toString()}`);
  },
  createMailbox: (body: { domain?: string; local?: string; label?: string; ttl?: number }) =>
    request<CreatedMailboxDto>("/api/v1/mailboxes", { method: "POST", body: JSON.stringify(body) }),
  batchMailbox: (body: BatchMailboxInput) =>
    request<BatchMailboxDto>("/api/v1/admin/mailboxes/batch", { method: "POST", body: JSON.stringify(body) }),
  mailboxAddresses: (id: string) =>
    request<{ id: string; count: number; addresses: string[] }>(
      `/api/v1/admin/mailboxes/${encodeURIComponent(id)}/addresses`,
    ),
  updateMailbox: (id: string, body: { label?: string | null; ttl?: number | null; status?: "active" | "paused" }) =>
    request<AdminMailbox>(`/api/v1/admin/mailboxes/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),
  rotateMailboxKey: (id: string) =>
    request<{ id: string; apiKey: string; apiKeyPrefix: string }>(
      `/api/v1/admin/mailboxes/${encodeURIComponent(id)}/rotate-key`,
      { method: "POST" },
    ),
  rotateMailboxToken: (id: string) =>
    request<{ id: string; accessToken: string; accessUrl: string }>(
      `/api/v1/admin/mailboxes/${encodeURIComponent(id)}/rotate-token`,
      { method: "POST" },
    ),
  deleteMailbox: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/admin/mailboxes/${encodeURIComponent(id)}`, { method: "DELETE" }),

  messages: (params: { mailbox?: string; unread?: boolean; limit?: number; cursor?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.mailbox) search.set("mailbox", params.mailbox);
    if (params.unread) search.set("unread", "1");
    if (params.cursor) search.set("cursor", params.cursor);
    search.set("limit", String(params.limit ?? 50));
    return request<ListDto<MessageSummaryDto>>(`/api/v1/admin/messages?${search.toString()}`);
  },
  message: (id: string) => request<MessageDetailDto>(`/api/v1/admin/messages/${encodeURIComponent(id)}`),
  markSeen: (id: string) =>
    request<MessageSummaryDto>(`/api/v1/admin/messages/${encodeURIComponent(id)}/seen`, { method: "POST" }),
  deleteMessage: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/admin/messages/${encodeURIComponent(id)}`, { method: "DELETE" }),
  downloadRaw: async (id: string, subject: string) => {
    const { blob } = await downloadBlob(`/api/v1/admin/messages/${encodeURIComponent(id)}/raw`);
    const name = `${subject.replace(/[^\w.-]+/g, "_").slice(0, 60) || id}.eml`;
    saveBlob(blob, name);
  },
  downloadAttachment: async (attachment: AttachmentDto) => {
    const { blob, filename } = await downloadBlob(attachment.url);
    saveBlob(blob, attachment.filename ?? filename);
  },
};

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}
