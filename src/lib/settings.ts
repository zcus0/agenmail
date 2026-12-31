import type { Env } from "../types";

// Operator settings stored in D1 so admins can configure Cloudflare credentials
// from the dashboard without re-deploying the Worker.

export const CF_TOKEN_KEY = "cf_token";
export const CF_ACCOUNT_ID_KEY = "cf_account_id";
export const CF_EMAIL_WORKER_KEY = "cf_email_worker";

export async function getSetting(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?1")
    .bind(key)
    .first<{ value: string }>();
  return row?.value ?? null;
}

export async function setSetting(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  )
    .bind(key, value)
    .run();
}

export async function deleteSetting(env: Env, key: string): Promise<void> {
  await env.DB.prepare("DELETE FROM settings WHERE key = ?1").bind(key).run();
}