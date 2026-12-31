-- Operator settings (e.g. Cloudflare API credentials set from the dashboard).
-- Values are small JSON blobs; the CF token is stored here so admins can connect
-- Cloudflare without re-deploying. It is never echoed back in full.

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);