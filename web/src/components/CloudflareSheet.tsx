import {
  Cloud as CloudIcon,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  Settings2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  admin,
  type CloudflareStatus,
  type CloudflareZone,
  type ConnectZoneResult,
} from "../lib/admin";
import { cx } from "../lib/cx";
import { useToast } from "./Toast";
import { CopyButton, IconButton } from "./ui";

/** The Cloudflare connect form + zone toggle list, rendered full-width by any host. */
export function CloudflarePanel({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const [status, setStatus] = useState<CloudflareStatus | null>(null);
  const [zones, setZones] = useState<CloudflareZone[]>([]);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState("");
  const [accountId, setAccountId] = useState("");
  const [emailWorker, setEmailWorker] = useState("");
  const [reveal, setReveal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoneBusy, setZoneBusy] = useState<string | null>(null);
  const [connectResult, setConnectResult] = useState<ConnectZoneResult | null>(null);

  const load = useCallback(async () => {
    try {
      const statusData = await admin.cloudflareStatus();
      setStatus(statusData);
      if (statusData.accountId) setAccountId(statusData.accountId);
      if (statusData.emailWorker && statusData.emailWorker !== "agentmail") setEmailWorker(statusData.emailWorker);
      setZones(statusData.connected ? (await admin.cloudflareZones()).data : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load Cloudflare");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await admin.setCloudflare({ token: token.trim(), accountId: accountId.trim(), emailWorker: emailWorker.trim() });
      setToken("");
      toast("Cloudflare connected");
      setLoading(true);
      await load();
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not connect Cloudflare");
    } finally {
      setSaving(false);
    }
  };

  const disconnect = async () => {
    if (disconnecting) return;
    setDisconnecting(true);
    setError(null);
    try {
      await admin.disconnectCloudflare();
      setStatus(null);
      setZones([]);
      setAccountId("");
      toast("Cloudflare disconnected");
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not disconnect");
    } finally {
      setDisconnecting(false);
    }
  };

  const toggleZone = async (zone: CloudflareZone) => {
    if (zoneBusy) return;
    setZoneBusy(zone.name);
    setError(null);
    setConnectResult(null);
    try {
      if (zone.active) {
        await admin.disconnectZone(zone.name);
        toast(`${zone.name} turned off`);
      } else {
        const res = await admin.connectZone(zone.name);
        setConnectResult(res);
        toast(`${zone.name} connected to AgentMail`);
      }
      await load();
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Update failed");
    } finally {
      setZoneBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      {status?.connected ? (
        <>
          <div className="flex items-center justify-between gap-2 rounded-xl border border-success/30 bg-success/5 px-3 py-2.5 text-[13px] text-success">
            <div className="flex items-center gap-2">
              <span className="size-1.5 shrink-0 rounded-full bg-success" />
              Connected{status.accountId ? ` · account ${status.accountId}` : ""}
            </div>
            <button
              type="button"
              onClick={() => void disconnect()}
              disabled={disconnecting}
              className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] font-medium transition hover:text-danger disabled:opacity-50"
            >
              {disconnecting ? <Loader2 className="size-3.5 animate-spin" /> : null}
              Disconnect
            </button>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[12px] font-semibold uppercase tracking-[0.1em] text-secondary">Your zones</h3>
              <button type="button" onClick={() => void load()} className="p-1 text-tertiary transition hover:text-label">
                <RefreshCw className="size-3.5" />
              </button>
            </div>

            {loading ? (
              <p className="py-6 text-center text-[12.5px] text-tertiary">Loading zones…</p>
            ) : zones.length === 0 ? (
              <p className="py-4 text-center text-[12.5px] text-secondary">
                No zones returned. Check the token has Zone Read scope, or set an account id.
              </p>
            ) : (
              <div className="divide-y divide-hairline overflow-hidden rounded-xl border border-hairline">
                {zones.map((zone) => {
                  const busy = zoneBusy === zone.name;
                  return (
                    <div key={zone.id} className="flex items-center gap-2 px-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13px] font-medium">{zone.name}</div>
                        <div className="text-[11px] text-tertiary">
                          {zone.registered ? (zone.active ? "routed to AgentMail" : "registered · off") : "not registered"}
                        </div>
                      </div>
                      {busy ? <Loader2 className="size-4 shrink-0 animate-spin text-tertiary" /> : null}
                      <button
                        type="button"
                        role="switch"
                        aria-checked={zone.active}
                        aria-label={`${zone.active ? "Turn off" : "Turn on"} ${zone.name}`}
                        onClick={() => void toggleZone(zone)}
                        disabled={busy}
                        className={cx(
                          "relative h-6 w-10 shrink-0 rounded-full transition",
                          zone.active ? "bg-success" : "bg-hairline",
                        )}
                      >
                        <span
                          className={cx(
                            "absolute top-0.5 size-5 rounded-full bg-white shadow transition-all",
                            zone.active ? "left-[18px]" : "left-0.5",
                          )}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      ) : (
        <form onSubmit={connect} className="space-y-3">
          <label className="block">
            <span className="mb-1.5 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
              Cloudflare API token
            </span>
            <div className="flex items-center gap-1 rounded-xl border border-hairline bg-canvas focus-within:border-accent">
              <input
                type={reveal ? "text" : "password"}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="Paste an API token with Zone Read + Email Routing permissions"
                autoCapitalize="none"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent px-3 py-2.5 text-[13px] outline-none placeholder:text-tertiary"
              />
              <button type="button" onClick={() => setReveal((value) => !value)} className="px-2 text-tertiary" aria-label="Reveal token">
                {reveal ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </label>

          <label className="block">
            <span className="mb-1.5 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
              Account id (optional)
            </span>
            <input
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
              placeholder="Scope zone lookups to one account"
              autoCapitalize="none"
              spellCheck={false}
              className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[13px] outline-none placeholder:text-tertiary focus:border-accent"
            />
          </label>

          <label className="block">
            <span className="mb-1.5 block px-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-secondary">
              Email Worker name (optional)
            </span>
            <input
              value={emailWorker}
              onChange={(event) => setEmailWorker(event.target.value)}
              placeholder="agentmail"
              autoCapitalize="none"
              spellCheck={false}
              className="w-full rounded-xl border border-hairline bg-canvas px-3 py-2.5 text-[13px] outline-none placeholder:text-tertiary focus:border-accent"
            />
          </label>

          <button
            type="submit"
            disabled={saving || token.trim() === ""}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-accent px-3.5 py-2.5 text-[13px] font-semibold text-white disabled:opacity-50"
          >
            {saving ? <Loader2 className="size-4 animate-spin" /> : <CloudIcon className="size-4" />}
            Connect Cloudflare
          </button>
        </form>
      )}

      {error ? <p className="break-words text-[12.5px] text-danger">{error}</p> : null}

      {connectResult ? (
        <div className="rounded-2xl border border-success/30 bg-success/5 p-3.5">
          <div className="text-[12px] font-semibold text-success">{connectResult.domain} connected to AgentMail</div>
          {connectResult.dnsRecords.length > 0 ? (
            <div className="mt-2.5 space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-secondary">DNS records</div>
              {connectResult.dnsRecords.map((record, index) => (
                <div key={index} className="flex items-center gap-2 rounded-lg border border-hairline bg-canvas px-2.5 py-2">
                  <span className="shrink-0 rounded bg-hairline/60 px-1.5 py-0.5 font-mono text-[10px] text-secondary">
                    {record.type}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-[12px]">{record.name}</div>
                    <div className="truncate font-mono text-[11px] text-tertiary">{record.content}</div>
                  </div>
                  <CopyButton value={`${record.type} ${record.name} ${record.content}`} label="Copied" />
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Modal wrapper around CloudflarePanel (quick access from headers). */
export function CloudflareSheet({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center animate-fade sm:items-center">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-[2px] dark:bg-black/60" onClick={onClose} aria-hidden />
      <div className="relative flex max-h-[90dvh] w-full max-w-[560px] flex-col animate-sheet rounded-t-[28px] border border-hairline bg-surface p-5 pb-safe card-shadow sm:rounded-ios">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="flex items-center gap-1.5 text-[18px] font-semibold tracking-tight">
              <Settings2 className="size-4 text-accent" /> Cloudflare
            </h2>
            <p className="mt-0.5 text-[12px] text-secondary">Connect to your account and route zones into AgentMail</p>
          </div>
          <IconButton aria-label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </div>
        <div className="mt-4 min-h-0 flex-1 overflow-y-auto pr-0.5">
          <CloudflarePanel onChanged={onChanged} />
        </div>
      </div>
    </div>
  );
}