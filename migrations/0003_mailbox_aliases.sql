-- Aliases let many addresses land in one mailbox (batch create).
-- A mailbox still has one canonical `address` (mailboxes.address); every extra
-- address that should route into it lives here.
CREATE TABLE mailbox_aliases (
  address    TEXT PRIMARY KEY,
  mailbox_id TEXT NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE INDEX mailbox_aliases_mailbox_idx ON mailbox_aliases(mailbox_id);