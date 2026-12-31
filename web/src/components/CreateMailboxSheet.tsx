import {
  ArrowUpRight,
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  X,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { admin, type AdminDomain, type BatchMailboxDto } from "../lib/admin";
import type { CreatedMailboxDto } from "../lib/api";
import { CopyButton, IconButton } from "./ui";

const TTL_OPTIONS = [
  { value: "never", label: "Never expires" },
  { value: "3600", label: "1 hour" },
  { value: "86400", label: "24 hours" },
  { value: "604800", label: "7 days" },
];

export function CreateMailboxSheet({
  domains,
  onClose,
  onCreated,
}: {
  domains: AdminDomain[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [domain, setDomain] = useState("random");
  const [sub, setSub] = useState("");
  const [local, setLocal] = useState("");
  const [ttl, setTtl] = useState("never");
  const [label, setLabel] = useState("");
  const [batch, setBatch] = useState(false);
  const [batchMode, setBatchMode] = useState<"range" | "random">("range");
  const [start, setStart] = useState("1");
  const [end, setEnd] = useState("100");
  const [count, setCount] = useState("10");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedMailboxDto | BatchMailboxDto | null>(null);
  const [revealed, setRevealed] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      let bodyDomain: string | undefined;
      const subLabel = sub.trim().toLowerCase().replace(/\.$/, "");
      if (subLabel) {
        if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subLabel)) {
          setError("Sub only letters, numbers and hyphens");
          setBusy(false);
          return;
        }
        if (domain === "random") {
          setError("Pick a domain to add a sub");
          setBusy(false);
          return;
        }
        bodyDomain = `${subLabel}.${domain}`;
        await admin.routeDomain(bodyDomain);
      } else {
        bodyDomain = domain;
      }

      const ttlSeconds = ttl === "never" ? undefined : Number(ttl);
      const labelValue = label.trim() || undefined;

      if (batch) {
        const result = await admin.batchMailbox({
          domain: bodyDomain,
          mode: batchMode,
          ...(batchMode === "range"
            ? { start: Number(start) || 1, end: Number(end) || 1 }
            : { count: Number(count) || 10 }),
          label: labelValue,
          ttl: ttlSeconds,
        });
        setCreated(result);
        setRevealed(false);
        onCreated();
      } else {
        const mailbox = await admin.createMailbox({
          domain: bodyDomain,
          local: local.trim() || undefined,
          label: labelValue,
          ttl: ttlSeconds,
        });
        setCreated(mailbox);
        setRevealed(false);
        onCreated();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the mailbox");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center animate-fade sm:items-center">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-[2px] dark:bg-black/60" onClick={onClose} aria-hidden />
      <div className="relative w-full max-w-[520px] animate-sheet rounded-t-[28px] border border-hairline bg-surface p-5 pb-safe card-shadow sm:rounded-ios">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-[18px] font-semibold tracking-tight">New mailbox</h2>
            <p className="mt-0.5 text-[12px] text-secondary">Create a new address to receive mail</p>
          </div>
          <IconButton aria-label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </div>

        {created ? (
          <div className="mt-4 animate-fade">
            <div className="rounded-2xl border border-accent/25 bg-accent-soft p-4">
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-accent">Mailbox ready</div>
              <div className="mt-1.5 flex items-center gap-1">
                <code className="min-w-0 truncate font-mono text-[15px] font-semibold">{created.address}</code>
                <CopyButton value={created.address} />
              </div>
            </div>

            {"addresses" in created && created.addresses.length > 1 ? (
              <div className="mt-3 rounded-2xl border border-hairline bg-canvas p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
                    All addresses <span className="font-normal normal-case tracking-normal text-tertiary">· {created.addresses.length}</span>
                  </span>
                  <CopyButton
                    value={created.addresses.join("\n")}
                    label="All copied"
                    text="Copy all"
                    className="rounded-full border border-hairline bg-surface px-2.5 py-0.5 text-[11px]"
                  />
                </div>
                <div className="mt-2 max-h-40 space-y-1 overflow-y-auto pr-1">
                  {created.addresses.map((address) => (
                    <div key={address} className="flex items-center gap-1 rounded-lg bg-surface px-2 py-1">
                      <code className="min-w-0 flex-1 truncate font-mono text-[12px]">{address}</code>
                      <CopyButton value={address} />
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="mt-3 rounded-2xl border border-hairline bg-canvas p-3">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
                <span className="flex items-center gap-1.5">
                  <KeyRound className="size-3.5" /> API key
                </span>
                <span className="font-normal normal-case tracking-normal text-tertiary">shown once</span>
              </div>
              <div className="mt-1.5 flex items-center gap-1">
                <code className="min-w-0 flex-1 truncate font-mono text-[12px]">
                  {revealed ? created.apiKey : `${created.apiKeyPrefix}${"•".repeat(16)}`}
                </code>
                <button
                  type="button"
                  aria-label={revealed ? "Hide API key" : "Show API key"}
                  onClick={() => setRevealed((value) => !value)}
                  className="rounded-full p-1.5 text-secondary transition hover:text-label"
                >
                  {revealed ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
                <CopyButton value={created.apiKey} label="API key copied" />
              </div>
            </div>

            <div className="mt-4 space-y-2.5">
              <div className="flex items-stretch gap-2">
                <button
                  type="button"
                  onClick={() => window.open(created.accessUrl, "_blank", "noopener")}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-accent px-4 py-2.5 text-[13.5px] font-semibold text-white transition active:scale-[0.99]"
                >
                  Open inbox <ArrowUpRight className="size-4" />
                </button>
                <CopyButton
                  value={created.accessUrl}
                  label="Link copied"
                  text="Copy link"
                  className="rounded-xl border border-hairline bg-canvas px-3.5"
                />
              </div>
              <div className="flex items-center justify-between px-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setCreated(null);
                    setLocal("");
                    setLabel("");
                    setSub("");
                    setStart("1");
                    setEnd("100");
                    setCount("10");
                  }}
                  className="rounded-full px-2 py-1 text-[12.5px] font-medium text-secondary"
                >
                  Create another
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-full px-2 py-1 text-[12.5px] font-semibold text-accent"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-4 space-y-3">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">Mode</span>
              <div className="flex rounded-xl border border-hairline bg-canvas p-0.5">
                <button
                  type="button"
                  onClick={() => setBatch(false)}
                  className={`rounded-[10px] px-3 py-1.5 text-[12.5px] font-semibold transition ${
                    !batch ? "bg-accent text-white" : "text-secondary hover:text-label"
                  }`}
                >
                  Single
                </button>
                <button
                  type="button"
                  onClick={() => setBatch(true)}
                  className={`rounded-[10px] px-3 py-1.5 text-[12.5px] font-semibold transition ${
                    batch ? "bg-accent text-white" : "text-secondary hover:text-label"
                  }`}
                >
                  Batch
                </button>
              </div>
              {batch ? (
                <span className="ml-auto text-[11px] text-tertiary">One inbox · one key</span>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
                  Domain
                </span>
                <div className="relative">
                  <select
                    value={domain}
                    onChange={(event) => setDomain(event.target.value)}
                    className="w-full appearance-none rounded-xl border border-hairline bg-canvas px-3 py-2.5 pr-9 text-[14px] outline-none focus:border-accent"
                  >
                    <option value="random">Random domain</option>
                    {domains
                      .filter((entry) => entry.active)
                      .map((entry) => (
                        <option key={entry.domain} value={entry.domain}>
                          {entry.domain}
                        </option>
                      ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-secondary" />
                </div>
                <div className="mt-2 flex items-center gap-1.5">
                  <input
                    value={sub}
                    onChange={(event) => setSub(event.target.value)}
                    placeholder="sub"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="min-w-0 flex-1 rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none placeholder:text-tertiary focus:border-accent"
                  />
                  <span className="shrink-0 text-[13px] text-tertiary">
                    .{domain === "random" ? "domain" : domain}
                  </span>
                </div>
                <p className="mt-1 px-1 text-[11px] text-tertiary">Add a subdomain — optional. Leave empty for the base domain.</p>
              </label>

              {batch ? (
                <div className="block">
                  <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
                    Batch type
                  </span>
                  <div className="flex rounded-xl border border-hairline bg-canvas p-0.5">
                    <button
                      type="button"
                      onClick={() => setBatchMode("range")}
                      className={`flex-1 rounded-[10px] px-2 py-1.5 text-[12.5px] font-semibold transition ${
                        batchMode === "range" ? "bg-accent text-white" : "text-secondary hover:text-label"
                      }`}
                    >
                      Range
                    </button>
                    <button
                      type="button"
                      onClick={() => setBatchMode("random")}
                      className={`flex-1 rounded-[10px] px-2 py-1.5 text-[12.5px] font-semibold transition ${
                        batchMode === "random" ? "bg-accent text-white" : "text-secondary hover:text-label"
                      }`}
                    >
                      Random
                    </button>
                  </div>
                  {batchMode === "range" ? (
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        value={start}
                        onChange={(event) => setStart(event.target.value)}
                        placeholder="1"
                        inputMode="numeric"
                        className="min-w-0 flex-1 rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none focus:border-accent"
                      />
                      <span className="text-[13px] text-tertiary">to</span>
                      <input
                        value={end}
                        onChange={(event) => setEnd(event.target.value)}
                        placeholder="100"
                        inputMode="numeric"
                        className="min-w-0 flex-1 rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none focus:border-accent"
                      />
                    </div>
                  ) : (
                    <div className="mt-2">
                      <input
                        value={count}
                        onChange={(event) => setCount(event.target.value)}
                        placeholder="10"
                        inputMode="numeric"
                        className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none focus:border-accent"
                      />
                    </div>
                  )}
                  <p className="mt-1 px-1 text-[11px] text-tertiary">
                    {batchMode === "range" ? "e.g. 1 to 100 → 1@…100@ all in one inbox" : "generate random addresses"}
                  </p>
                </div>
              ) : (
                <label className="block">
                  <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
                    Address <span className="font-normal normal-case tracking-normal text-tertiary">· optional</span>
                  </span>
                  <input
                    value={local}
                    onChange={(event) => setLocal(event.target.value)}
                    placeholder="budi.santoso"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none placeholder:text-tertiary focus:border-accent"
                  />
                </label>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
                  Lifetime
                </span>
                <div className="relative">
                  <select
                    value={ttl}
                    onChange={(event) => setTtl(event.target.value)}
                    className="w-full appearance-none rounded-xl border border-hairline bg-canvas px-3 py-2.5 pr-9 text-[14px] outline-none focus:border-accent"
                  >
                    {TTL_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-secondary" />
                </div>
              </label>

              <label className="block">
                <span className="mb-1 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
                  {batch ? "Batch name" : "Label"}{" "}
                  <span className="font-normal normal-case tracking-normal text-tertiary">· optional</span>
                </span>
                <input
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder={batch ? "signup-run-1" : "qa-run-42"}
                  className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[14px] outline-none placeholder:text-tertiary focus:border-accent"
                />
              </label>
            </div>

            {error ? <p className="px-1 text-[13px] text-danger">{error}</p> : null}

            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-3 text-[15px] font-semibold text-white transition active:scale-[0.99] disabled:opacity-50"
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              {busy ? "Provisioning…" : "Create mailbox"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}