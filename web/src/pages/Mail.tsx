import {
  ChevronLeft,
  Inbox as InboxIcon,
  Loader2,
  LogOut,
  MailOpen,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Settings,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { MessageDetail } from "../components/MessageDetail";
import { CreateMailboxSheet } from "../components/CreateMailboxSheet";
import { ThemeToggle } from "../components/ThemeToggle";
import { useToast } from "../components/Toast";
import { Avatar, IconButton, SkeletonList } from "../components/ui";
import { admin, isUnauthorized, type AdminDomain, type AdminMailbox, type RelayDto } from "../lib/admin";
import type { MessageClient, MessageSummaryDto } from "../lib/api";
import { cx } from "../lib/cx";
import { relativeTime } from "../lib/format";

type Scope = { type: "all" } | { type: "unread" } | { type: "mailbox"; id: string };

function scopeKey(scope: Scope): string {
  return scope.type === "mailbox" ? `mailbox:${scope.id}` : scope.type;
}

export function Mail({
  onLogin,
  onDashboard,
  onSettings,
}: {
  onLogin: () => void;
  onDashboard: () => void;
  onSettings: () => void;
}) {
  const toast = useToast();
  const [mailboxes, setMailboxes] = useState<AdminMailbox[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [scope, setScope] = useState<Scope>({ type: "all" });
  const [messages, setMessages] = useState<MessageSummaryDto[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState("");
  const [openMessage, setOpenMessage] = useState<MessageSummaryDto | null>(null);
  const [domains, setDomains] = useState<AdminDomain[]>([]);
  const [adding, setAdding] = useState(false);
  const [relays, setRelays] = useState<RelayDto[]>([]);
  const [composing, setComposing] = useState(false);

  const client = useMemo<MessageClient>(
    () => ({
      message: (id) => admin.message(id),
      markSeen: (id) => admin.markSeen(id),
      deleteMessage: async (id) => {
        await admin.deleteMessage(id);
      },
      downloadRaw: (id, subject) => admin.downloadRaw(id, subject),
      downloadAttachment: (attachment) => admin.downloadAttachment(attachment),
    }),
    [],
  );

  const load = useCallback(
    async (quiet = false) => {
      try {
        const messageOptions =
          scope.type === "mailbox"
            ? { mailbox: scope.id, limit: 100 }
            : scope.type === "unread"
              ? { unread: true, limit: 100 }
              : { limit: 100 };
        const [mailboxData, messageData] = await Promise.all([
          admin.mailboxes({ limit: 200 }),
          admin.messages(messageOptions),
        ]);
        setMailboxes(mailboxData.data);
        setMessages(messageData.data);
        setPhase("ready");
      } catch (cause) {
        if (isUnauthorized(cause)) {
          onLogin();
          return;
        }
        setPhase((previous) => (previous === "loading" ? "error" : previous));
        if (!quiet) toast(cause instanceof Error ? cause.message : "Failed to load mail", "error");
      }
    },
    [scope, onLogin, toast],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    admin
      .domains()
      .then((result) => setDomains(result.data))
      .catch(() => {});
    admin
      .relays()
      .then((result) => setRelays(result.data))
      .catch(() => {});
  }, []);

  const refreshRelays = useCallback(() => {
    admin
      .relays()
      .then((result) => setRelays(result.data))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") void load(true);
    };
    const timer = window.setInterval(tick, 5000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([load(true), new Promise((resolve) => setTimeout(resolve, 400))]);
    setRefreshing(false);
  };

  const logout = async () => {
    try {
      await admin.logout();
    } catch {
      // Clearing the cookie server-side can fail offline; navigate away regardless.
    }
    onLogin();
  };

  const handleSeen = useCallback((id: string) => {
    setMessages((previous) => previous.map((message) => (message.id === id ? { ...message, seen: true } : message)));
  }, []);

  const handleDeleted = useCallback((id: string) => {
    setMessages((previous) => previous.filter((message) => message.id !== id));
    setOpenMessage(null);
  }, []);

  const totalUnread = useMemo(() => mailboxes.reduce((sum, mailbox) => sum + (mailbox.unreadCount ?? 0), 0), [mailboxes]);

  const needle = query.trim().toLowerCase();
  const visible = needle === "" ? messages : messages.filter((message) => message.subject.toLowerCase().includes(needle));

  const scopeLabel =
    scope.type === "all" ? "All mail" : scope.type === "unread" ? "Unread" : (mailboxes.find((m) => m.id === scope.id)?.address ?? "Inbox");

  return (
    <div className="flex h-dvh flex-col">
      <header className="glass sticky top-0 z-20 border-b border-hairline">
        <div
          className="flex items-center gap-1 px-2"
          style={{ paddingTop: "max(env(safe-area-inset-top), 0.5rem)", paddingBottom: "0.5rem" }}
        >
          <button
            type="button"
            onClick={onDashboard}
            className="flex items-center rounded-full py-1.5 pl-0.5 pr-2 text-accent transition active:opacity-60"
            aria-label="Back to dashboard"
          >
            <ChevronLeft className="size-6" strokeWidth={2.4} />
            <span className="text-[15px] font-medium">Dashboard</span>
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[15px] font-semibold tracking-tight">{scopeLabel}</span>
              <span className="rounded-full bg-hairline/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-secondary">
                Webmail
              </span>
            </div>
          </div>
          <IconButton aria-label="Compose" onClick={() => setComposing(true)} title="Compose">
            <Send className="size-4" />
          </IconButton>
          <IconButton aria-label="Add account" onClick={() => setAdding(true)} title="Add account">
            <UserPlus className="size-4" />
          </IconButton>
          <IconButton aria-label="Settings" onClick={onSettings} title="Settings">
            <Settings className="size-4" />
          </IconButton>
          <ThemeToggle />
          <IconButton aria-label="Refresh" onClick={refresh} disabled={refreshing}>
            <RefreshCw className={cx("size-4", refreshing && "animate-spin")} />
          </IconButton>
          <IconButton aria-label="Sign out" onClick={logout} className="mr-1">
            <LogOut className="size-4" />
          </IconButton>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-60 shrink-0 flex-col border-r border-hairline md:flex">
          <nav className="flex-1 overflow-y-auto p-2">
            <button
              type="button"
              onClick={() => setComposing(true)}
              className="mb-2 flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-3 py-2.5 text-[13.5px] font-semibold text-white transition active:scale-[0.99]"
            >
              <Send className="size-4" /> Compose
            </button>
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="mb-2 flex w-full items-center justify-center gap-2 rounded-xl border border-hairline px-3 py-2 text-[13px] font-medium text-secondary transition hover:text-label active:scale-[0.99]"
            >
              <UserPlus className="size-4" /> Add account
            </button>
            <SidebarItem
              active={scope.type === "all"}
              icon={<InboxIcon className="size-4" />}
              label="All mail"
              onClick={() => setScope({ type: "all" })}
            />
            <SidebarItem
              active={scope.type === "unread"}
              icon={<MailOpen className="size-4" />}
              label="Unread"
              count={totalUnread}
              onClick={() => setScope({ type: "unread" })}
            />

            <div className="mt-4 flex items-center gap-2 px-2.5 pb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-tertiary">
              <Users className="size-3.5" /> Accounts
            </div>
            <div className="space-y-0.5">
              {mailboxes.map((mailbox) => (
                <MailboxSidebarItem
                  key={mailbox.id}
                  mailbox={mailbox}
                  active={scope.type === "mailbox" && scope.id === mailbox.id}
                  onClick={() => setScope({ type: "mailbox", id: mailbox.id })}
                />
              ))}
            </div>
          </nav>
        </aside>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
            <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-hairline bg-canvas px-3">
              <Search className="size-3.5 shrink-0 text-tertiary" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter messages"
                className="min-w-0 flex-1 bg-transparent py-2 text-[13px] outline-none placeholder:text-tertiary"
              />
            </div>
            {/* Mobile scope switcher */}
            <select
              value={scopeKey(scope)}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "all") setScope({ type: "all" });
                else if (value === "unread") setScope({ type: "unread" });
                else setScope({ type: "mailbox", id: value.slice("mailbox:".length) });
              }}
              className="rounded-xl border border-hairline bg-canvas px-2 py-2 text-[13px] outline-none md:hidden"
            >
              <option value="all">All mail</option>
              <option value="unread">Unread</option>
              {mailboxes.map((mailbox) => (
                <option key={mailbox.id} value={`mailbox:${mailbox.id}`}>
                  {mailbox.address}
                </option>
              ))}
            </select>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="px-2 py-2">
              {phase === "loading" ? (
                <SkeletonList rows={6} />
              ) : visible.length === 0 ? (
                <EmptyState scope={scope} />
              ) : (
                <div className="divide-y divide-hairline overflow-hidden rounded-ios border border-hairline bg-surface card-shadow">
                  {visible.map((message) => (
                    <button
                      key={message.id}
                      type="button"
                      onClick={() => setOpenMessage(message)}
                      className="flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-accent-soft/30"
                    >
                      <div className="pt-0.5">
                        <Avatar name={message.from.name} address={message.from.address} size={40} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline gap-2">
                          <span className={cx("truncate text-[14px]", message.seen ? "text-label" : "font-semibold")}>
                            {message.from.name ?? message.from.address}
                          </span>
                          {scope.type !== "mailbox" && message.mailboxAddress ? (
                            <span className="min-w-0 shrink-0 truncate rounded-full bg-hairline/60 px-2 py-0.5 text-[10px] text-secondary">
                              {message.mailboxAddress}
                            </span>
                          ) : null}
                          <span className="ml-auto shrink-0 text-[11.5px] text-tertiary">
                            {relativeTime(message.receivedAt)}
                          </span>
                        </div>
                        <div className={cx("mt-0.5 truncate text-[13.5px]", message.seen ? "text-secondary" : "font-medium text-label")}>
                          {message.subject || "(no subject)"}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-tertiary">
                          <span className="line-clamp-1">{message.snippet || "No preview"}</span>
                          {message.hasAttachments ? (
                            <Paperclip className="size-3 shrink-0 text-secondary" />
                          ) : null}
                        </div>
                      </div>
                      {!message.seen ? <span className="mt-2 size-2 shrink-0 rounded-full bg-accent" aria-label="Unread" /> : null}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </main>
      </div>

      {openMessage ? (
        <MessageDetail
          client={client}
          summary={openMessage}
          onClose={() => setOpenMessage(null)}
          onDeleted={handleDeleted}
          onSeen={handleSeen}
        />
      ) : null}

      {adding ? (
        <CreateMailboxSheet
          domains={domains}
          onClose={() => setAdding(false)}
          onCreated={() => void load(true)}
        />
      ) : null}

      {composing ? (
        <ComposeSheet
          relays={relays}
          onClose={() => setComposing(false)}
          onOpenSettings={onSettings}
          onRefreshRelays={refreshRelays}
        />
      ) : null}
    </div>
  );
}

function ComposeSheet({
  relays,
  onClose,
  onOpenSettings,
  onRefreshRelays,
}: {
  relays: RelayDto[];
  onClose: () => void;
  onOpenSettings: () => void;
  onRefreshRelays: () => void;
}) {
  const toast = useToast();
  const [relayId, setRelayId] = useState(relays[0]?.id ?? "");
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const recipients = to.split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean);
    if (recipients.length === 0) {
      setError("Enter at least one recipient");
      return;
    }
    if (!relayId) {
      setError("Choose a relay");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await admin.sendRelay(relayId, { to: recipients, subject: subject.trim(), text: body });
      toast("Message sent");
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center animate-fade sm:items-center">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-[2px] dark:bg-black/60" onClick={onClose} aria-hidden />
      <div className="relative w-full max-w-[560px] animate-sheet rounded-t-[28px] border border-hairline bg-surface p-5 pb-safe card-shadow sm:rounded-ios">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-[18px] font-semibold tracking-tight">New message</h2>
            <p className="mt-0.5 text-[12px] text-secondary">Send through an outbound relay</p>
          </div>
          <IconButton aria-label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </div>

        {relays.length === 0 ? (
          <div className="mt-4 rounded-xl border border-hairline bg-canvas p-4 text-center">
            <p className="text-[13px] text-secondary">No relay configured. Add one in Settings to send mail.</p>
            <button
              type="button"
              onClick={onOpenSettings}
              className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-[12.5px] font-semibold text-white"
            >
              <Settings className="size-3.5" /> Open Settings
            </button>
          </div>
        ) : (
          <form onSubmit={send} className="mt-4 space-y-3">
            <label className="flex items-center gap-2">
              <span className="w-14 shrink-0 px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">From</span>
              <select
                value={relayId}
                onChange={(event) => setRelayId(event.target.value)}
                className="min-w-0 flex-1 rounded-xl border border-hairline bg-canvas px-3 py-2 text-[13px] outline-none focus:border-accent"
              >
                {relays.map((relay) => (
                  <option key={relay.id} value={relay.id}>
                    {relay.name || relay.fromAddress} · {relay.type}
                  </option>
                ))}
              </select>
              <button type="button" onClick={onRefreshRelays} className="p-1 text-tertiary hover:text-label" aria-label="Refresh relays">
                <RefreshCw className="size-3.5" />
              </button>
            </label>

            <label className="flex items-center gap-2">
              <span className="w-14 shrink-0 px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">To</span>
              <input
                value={to}
                onChange={(event) => setTo(event.target.value)}
                placeholder="someone@example.com"
                autoCapitalize="none"
                spellCheck={false}
                className="min-w-0 flex-1 rounded-xl border border-hairline bg-canvas px-3 py-2 text-[13px] outline-none placeholder:text-tertiary focus:border-accent"
              />
            </label>

            <label className="flex items-center gap-2">
              <span className="w-14 shrink-0 px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">Subject</span>
              <input
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                placeholder="Subject"
                className="min-w-0 flex-1 rounded-xl border border-hairline bg-canvas px-3 py-2 text-[13px] outline-none placeholder:text-tertiary focus:border-accent"
              />
            </label>

            <textarea
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="Write your message…"
              rows={8}
              className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[13px] outline-none placeholder:text-tertiary focus:border-accent"
            />

            {error ? <p className="px-1 text-[12.5px] text-danger">{error}</p> : null}

            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-4 py-2.5 text-[13.5px] font-semibold text-white disabled:opacity-50"
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
              {busy ? "Sending…" : "Send"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

function SidebarItem({
  active,
  icon,
  label,
  count,
  onClick,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  count?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13.5px] transition",
        active ? "bg-accent-soft font-medium text-accent" : "text-secondary hover:bg-hairline/50 hover:text-label",
      )}
    >
      {icon}
      <span className="flex-1 text-left">{label}</span>
      {count !== undefined && count > 0 ? (
        <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-accent">{count}</span>
      ) : null}
    </button>
  );
}

function MailboxSidebarItem({
  mailbox,
  active,
  onClick,
}: {
  mailbox: AdminMailbox;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        "flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left transition",
        active ? "bg-accent-soft" : "hover:bg-hairline/50",
      )}
    >
      <span className="relative flex size-7 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold text-white">
        <Avatar name={mailbox.label} address={mailbox.address} size={28} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12.5px] font-medium text-label">{mailbox.label ?? mailbox.address}</span>
        {mailbox.label ? <span className="block truncate text-[10.5px] text-tertiary">{mailbox.address}</span> : null}
      </span>
      {(mailbox.unreadCount ?? 0) > 0 ? (
        <span className="shrink-0 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10.5px] font-semibold tabular-nums text-accent">
          {mailbox.unreadCount}
        </span>
      ) : null}
    </button>
  );
}

function EmptyState({ scope }: { scope: Scope }) {
  return (
    <div className="flex flex-col items-center rounded-ios border border-hairline bg-surface px-6 py-16 text-center card-shadow">
      <div className="flex size-16 items-center justify-center rounded-2xl bg-accent-soft text-accent">
        {scope.type === "unread" ? <MailOpen className="size-7" /> : <InboxIcon className="size-7" />}
      </div>
      <h2 className="mt-4 text-[16px] font-semibold tracking-tight">
        {scope.type === "unread" ? "No unread mail" : scope.type === "mailbox" ? "Inbox empty" : "No mail yet"}
      </h2>
      <p className="mt-1 max-w-[40ch] text-[13px] leading-relaxed text-secondary">
        {scope.type === "unread"
          ? "Everything has been opened across all accounts."
          : "Incoming messages will appear here shortly, across every mailbox."}
      </p>
    </div>
  );
}