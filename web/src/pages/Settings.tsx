import {
  ChevronLeft,
  Cloud as CloudIcon,
  Loader2,
  LogOut,
  Plus,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CloudflarePanel } from "../components/CloudflareSheet";
import { ThemeToggle } from "../components/ThemeToggle";
import { useToast } from "../components/Toast";
import { IconButton } from "../components/ui";
import {
  admin,
  type RelayDto,
  type RelayType,
} from "../lib/admin";
import { cx } from "../lib/cx";

const RELAY_TYPES: Array<{ value: RelayType; label: string; hint: string }> = [
  { value: "resend", label: "Resend", hint: "api.resend.com — API key" },
  { value: "postmark", label: "Postmark", hint: "Server token" },
  { value: "mailgun", label: "Mailgun", hint: "API key + sending domain" },
  { value: "smtp2go", label: "SMTP2GO", hint: "API key" },
  { value: "generic", label: "Generic HTTP", hint: "your own relay endpoint" },
];

function RelaysPanel({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const [relays, setRelays] = useState<RelayDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // form state
  const [type, setType] = useState<RelayType>("generic");
  const [name, setName] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [domain, setDomain] = useState("");
  const [fromName, setFromName] = useState("");
  const [fromAddress, setFromAddress] = useState("");

  const load = useCallback(async () => {
    try {
      setRelays((await admin.relays()).data);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load relays");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy("save");
    setError(null);
    try {
      await admin.addRelay({
        name: name.trim() || undefined,
        type,
        apiKey: apiKey.trim() || undefined,
        endpoint: endpoint.trim() || undefined,
        domain: domain.trim() || undefined,
        fromName: fromName.trim() || undefined,
        fromAddress: fromAddress.trim(),
      });
      setName("");
      setApiKey("");
      setEndpoint("");
      setDomain("");
      setFromName("");
      setFromAddress("");
      setAdding(false);
      toast("Relay added");
      await load();
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add relay");
    } finally {
      setBusy(null);
    }
  };

  const test = async (relay: RelayDto) => {
    if (busy) return;
    setBusy(`test:${relay.id}`);
    setError(null);
    try {
      const result = await admin.testRelay(relay.id);
      toast(`Test sent to ${result.to}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Test failed");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (relay: RelayDto) => {
    if (busy) return;
    setBusy(`delete:${relay.id}`);
    setError(null);
    try {
      await admin.deleteRelay(relay.id);
      toast("Relay removed");
      await load();
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove relay");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-semibold tracking-tight">Outbound relays</h2>
        <button
          type="button"
          onClick={() => setAdding((value) => !value)}
          className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-[12.5px] font-semibold text-white transition active:scale-95"
        >
          <Plus className="size-3.5" /> {adding ? "Close form" : "Add relay"}
        </button>
      </div>

      {adding ? (
        <form onSubmit={submit} className="space-y-3 rounded-xl border border-hairline bg-surface p-4">
          <label className="block">
            <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">Relay type</span>
            <select
              value={type}
              onChange={(event) => setType(event.target.value as RelayType)}
              className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none focus:border-accent"
            >
              {RELAY_TYPES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label} — {option.hint}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">Name (optional)</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Primary Resend"
              className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none placeholder:text-tertiary focus:border-accent"
            />
          </label>

          <label className="block">
            <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
              API key{type === "generic" ? " (optional)" : ""}
            </span>
            <input
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={type === "postmark" ? "Server token" : "API key"}
              autoCapitalize="none"
              spellCheck={false}
              className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none placeholder:text-tertiary focus:border-accent"
            />
          </label>

          {type === "generic" ? (
            <label className="block">
              <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">Endpoint URL</span>
              <input
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
                placeholder="https://your-relay.example.com/send"
                autoCapitalize="none"
                spellCheck={false}
                className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none placeholder:text-tertiary focus:border-accent"
              />
            </label>
          ) : null}

          {type === "mailgun" ? (
            <label className="block">
              <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">Sending domain</span>
              <input
                value={domain}
                onChange={(event) => setDomain(event.target.value)}
                placeholder="mail.example.com"
                autoCapitalize="none"
                spellCheck={false}
                className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none placeholder:text-tertiary focus:border-accent"
              />
            </label>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">From name (optional)</span>
              <input
                value={fromName}
                onChange={(event) => setFromName(event.target.value)}
                placeholder="AgentMail"
                className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none placeholder:text-tertiary focus:border-accent"
              />
            </label>
            <label className="block">
              <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">From address</span>
              <input
                value={fromAddress}
                onChange={(event) => setFromAddress(event.target.value)}
                placeholder="no-reply@example.com"
                autoCapitalize="none"
                spellCheck={false}
                className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none placeholder:text-tertiary focus:border-accent"
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={busy === "save" || fromAddress.trim() === ""}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-4 py-2.5 text-[13px] font-semibold text-white disabled:opacity-50"
          >
            {busy === "save" ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
            Add relay
          </button>
        </form>
      ) : null}

      {error ? <p className="break-words text-[12.5px] text-danger">{error}</p> : null}

      {loading ? (
        <p className="py-6 text-center text-[12.5px] text-tertiary">Loading relays…</p>
      ) : relays.length === 0 ? (
        <p className="py-6 text-center text-[13px] text-secondary">
          No relays yet. Add one to enable sending from the webmail Compose.
        </p>
      ) : (
        <div className="divide-y divide-hairline overflow-hidden rounded-xl border border-hairline">
          {relays.map((relay) => (
            <div key={relay.id} className="flex items-center gap-2 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 truncate text-[13px] font-medium">
                  {relay.name}
                  <span className="shrink-0 rounded-full bg-hairline/60 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-secondary">
                    {relay.type}
                  </span>
                </div>
                <div className="truncate text-[11px] text-tertiary">
                  {relay.fromAddress}
                  {relay.hasKey ? ` · key ${relay.keyHint}` : " · no key"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void test(relay)}
                disabled={busy !== null}
                className="inline-flex items-center gap-1 rounded-full border border-hairline px-2.5 py-1 text-[11.5px] font-medium text-secondary transition hover:text-label disabled:opacity-50"
              >
                {busy === `test:${relay.id}` ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />}
                Test
              </button>
              <button
                type="button"
                onClick={() => void remove(relay)}
                disabled={busy !== null}
                aria-label={`Remove ${relay.name}`}
                className="rounded-full p-1 text-tertiary transition hover:text-danger disabled:opacity-50"
              >
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Settings({
  onLogin,
  onMail,
}: {
  onLogin: () => void;
  onMail: () => void;
}) {
  const [section, setSection] = useState<"cloudflare" | "relays">("cloudflare");

  const logout = async () => {
    try {
      await admin.logout();
    } catch {
      // Clearing the cookie can fail offline; navigate away regardless.
    }
    onLogin();
  };

  return (
    <div className="flex h-dvh flex-col">
      <header className="glass sticky top-0 z-20 border-b border-hairline">
        <div
          className="flex items-center gap-1 px-2"
          style={{ paddingTop: "max(env(safe-area-inset-top), 0.5rem)", paddingBottom: "0.5rem" }}
        >
          <button
            type="button"
            onClick={onMail}
            className="flex items-center rounded-full py-1.5 pl-0.5 pr-2 text-accent transition active:opacity-60"
            aria-label="Back to webmail"
          >
            <ChevronLeft className="size-6" strokeWidth={2.4} />
            <span className="text-[15px] font-medium">Webmail</span>
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[15px] font-semibold tracking-tight">Settings</span>
              <span className="rounded-full bg-hairline/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-secondary">
                {section === "cloudflare" ? "Cloudflare" : "Relays"}
              </span>
            </div>
          </div>
          <ThemeToggle />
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
              onClick={() => setSection("cloudflare")}
              className={cx(
                "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13.5px] transition",
                section === "cloudflare" ? "bg-accent-soft font-medium text-accent" : "text-secondary hover:bg-hairline/50 hover:text-label",
              )}
            >
              <CloudIcon className="size-4" />
              <span className="flex-1 text-left">Cloudflare</span>
            </button>
            <button
              type="button"
              onClick={() => setSection("relays")}
              className={cx(
                "mt-0.5 flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-[13.5px] transition",
                section === "relays" ? "bg-accent-soft font-medium text-accent" : "text-secondary hover:bg-hairline/50 hover:text-label",
              )}
            >
              <Send className="size-4" />
              <span className="flex-1 text-left">Relays</span>
            </button>
          </nav>
        </aside>

        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto max-w-[720px] px-4 py-6">
            {section === "cloudflare" ? (
              <>
                <h1 className="text-[20px] font-semibold tracking-tight">Cloudflare</h1>
                <p className="mt-1 text-[13px] text-secondary">
                  Connect your Cloudflare account, then turn zones on to route their mail into AgentMail.
                </p>
                <div className="mt-5">
                  <CloudflarePanel onChanged={() => {}} />
                </div>
              </>
            ) : (
              <>
                <h1 className="text-[20px] font-semibold tracking-tight">Relays</h1>
                <p className="mt-1 text-[13px] text-secondary">
                  Add outbound relays so the webmail can send mail through them. Multiple relays are supported.
                </p>
                <div className="mt-5">
                  <RelaysPanel onChanged={() => {}} />
                </div>
              </>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}