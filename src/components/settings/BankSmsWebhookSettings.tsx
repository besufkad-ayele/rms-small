"use client";

import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  KeyRound,
  RefreshCw,
  Send,
  Smartphone,
} from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { cn, formatDateTime } from "@/lib/utils";

type WebhookConfig = {
  organization_id: string;
  token_hint: string;
  enabled: boolean;
  last_seen_at: string | null;
  last_sender: string | null;
  updated_at: string;
};

export function BankSmsWebhookSettings() {
  const { tenant } = useAuth();
  const orgId = tenant!.organization.id;
  const [config, setConfig] = useState<WebhookConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copied, setCopied] = useState<"url" | "token" | "payload" | null>(
    null,
  );
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const webhookUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/webhooks/sms`
      : "/api/webhooks/sms";

  const samplePayload = JSON.stringify(
    {
      sender: "%from%",
      message: "%text%",
      timestamp: "%timestamp%",
    },
    null,
    2,
  );

  useEffect(() => {
    let cancelled = false;
    fetch(
      `/api/sms-webhook/config?organization_id=${encodeURIComponent(orgId)}`,
      { cache: "no-store" },
    )
      .then(async (res) => {
        const json = (await res.json()) as {
          config?: WebhookConfig | null;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(json.error || "Could not load webhook settings");
        }
        return json.config ?? null;
      })
      .then((cfg) => {
        if (!cancelled) setConfig(cfg);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(
            e instanceof Error ? e.message : "Could not load webhook settings",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  async function copyText(kind: "url" | "token" | "payload", value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setError("Could not copy automatically — please copy manually.");
    }
  }

  async function rotateToken() {
    if (
      config &&
      !window.confirm(
        "Rotate webhook token? Your Android SMS forwarder will need the new token to keep sending alerts.",
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/sms-webhook/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organization_id: orgId }),
      });
      const json = (await res.json()) as {
        config?: WebhookConfig;
        token?: string;
        error?: string;
      };
      if (!res.ok || !json.config || !json.token) {
        throw new Error(json.error || "Could not generate token");
      }
      setConfig(json.config);
      setNewToken(json.token);
      setMessage(
        "Token generated. Copy it now — it will not be shown again.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not generate token");
    } finally {
      setBusy(false);
    }
  }

  async function toggleEnabled() {
    if (!config) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/sms-webhook/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organization_id: orgId,
          enabled: !config.enabled,
        }),
      });
      const json = (await res.json()) as {
        config?: WebhookConfig;
        error?: string;
      };
      if (!res.ok || !json.config) {
        throw new Error(json.error || "Could not update status");
      }
      setConfig(json.config);
      setMessage(
        json.config.enabled
          ? "SMS webhook enabled."
          : "SMS webhook paused — incoming alerts will be rejected until re-enabled.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update status");
    } finally {
      setBusy(false);
    }
  }

  async function sendTestSms() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/sms-webhook/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organization_id: orgId }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        parsed?: { transactionId: string; amount: number; provider: string };
        error?: string;
      };
      if (!res.ok) throw new Error(json.error || "Test SMS failed");
      setMessage(
        `Test SMS inserted (${json.parsed?.transactionId ?? "OK"} · ${json.parsed?.amount?.toFixed(2) ?? "500.00"} ETB). Check Pending Bank SMS on Orders or Finance → Bank SMS.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Test SMS failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-3xl border border-ink/8 bg-paper/90 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Smartphone className="h-5 w-5 text-teal" />
            <h3 className="font-display text-xl">Bank SMS Auto-Verification</h3>
          </div>
          <p className="mt-1 text-sm text-ink/55">
            Pair a dedicated Android phone receiving CBE, Telebirr, Awash,
            Dashen, or BOA alerts. Incoming transfers appear instantly for
            one-tap verification against unpaid orders.
          </p>
        </div>
        {config ? (
          <span
            className={cn(
              "rounded-full px-3 py-1 text-xs font-semibold",
              config.enabled
                ? "bg-teal/15 text-teal"
                : "bg-gold/20 text-ink/70",
            )}
          >
            {config.enabled ? "Active" : "Paused"}
          </span>
        ) : (
          <span className="rounded-full bg-ink/10 px-3 py-1 text-xs font-semibold text-ink/60">
            Not configured
          </span>
        )}
      </div>

      {loading ? (
        <p className="mt-4 text-sm text-ink/50">Loading webhook settings…</p>
      ) : (
        <div className="mt-4 space-y-4">
          {/* Status summary */}
          {config ? (
            <div className="grid gap-3 rounded-2xl border border-ink/8 bg-stone/35 p-3 text-xs sm:grid-cols-3">
              <div>
                <p className="uppercase tracking-wide text-ink/45">Token</p>
                <p className="mt-1 font-mono text-sm font-semibold">
                  ••••••{config.token_hint}
                </p>
              </div>
              <div>
                <p className="uppercase tracking-wide text-ink/45">
                  Last SMS received
                </p>
                <p className="mt-1 text-sm font-medium">
                  {config.last_seen_at
                    ? formatDateTime(config.last_seen_at)
                    : "Waiting for first SMS"}
                </p>
              </div>
              <div>
                <p className="uppercase tracking-wide text-ink/45">
                  Last sender
                </p>
                <p className="mt-1 text-sm font-medium">
                  {config.last_sender || "—"}
                </p>
              </div>
            </div>
          ) : null}

          {/* Plaintext newly generated token */}
          {newToken ? (
            <div className="rounded-2xl border border-teal/40 bg-teal/10 p-3">
              <p className="text-xs font-semibold text-teal">
                Copy your new Bearer Token now (shown once):
              </p>
              <div className="mt-2 flex items-center gap-2">
                <code className="min-w-0 flex-1 overflow-x-auto rounded-xl bg-white px-3 py-2 font-mono text-xs text-ink">
                  {newToken}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText("token", newToken)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-teal px-3 py-2 text-xs font-semibold text-white"
                >
                  {copied === "token" ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copied === "token" ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          ) : null}

          {/* Actions */}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void rotateToken()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-teal px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {config ? (
                <RefreshCw className="h-4 w-4" />
              ) : (
                <KeyRound className="h-4 w-4" />
              )}
              {config ? "Rotate token" : "Generate webhook token"}
            </button>
            {config ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void toggleEnabled()}
                className="rounded-xl border border-ink/15 bg-white px-4 py-2.5 text-sm font-semibold text-ink disabled:opacity-50"
              >
                {config.enabled ? "Pause webhook" : "Enable webhook"}
              </button>
            ) : null}
            <button
              type="button"
              disabled={busy}
              onClick={() => void sendTestSms()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-teal/30 bg-teal/10 px-4 py-2.5 text-sm font-semibold text-teal disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              Send test SMS
            </button>
          </div>

          {/* Setup guide */}
          <div className="space-y-3 rounded-2xl border border-dashed border-ink/15 bg-stone/20 p-3.5 text-xs text-ink/75">
            <p className="font-semibold uppercase tracking-wide text-ink/50">
              Android SMS Forwarder / Tasker Setup
            </p>
            <div>
              <p className="mb-1 font-medium text-ink/70">1. Webhook URL (POST)</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 overflow-x-auto rounded-xl border border-ink/10 bg-white px-3 py-2 font-mono text-[11px]">
                  {webhookUrl}
                </code>
                <button
                  type="button"
                  onClick={() => void copyText("url", webhookUrl)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-ink/12 bg-white px-2.5 py-2 font-semibold"
                >
                  {copied === "url" ? (
                    <Check className="h-3.5 w-3.5 text-teal" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copied === "url" ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
            <div>
              <p className="mb-1 font-medium text-ink/70">2. HTTP Header</p>
              <code className="block overflow-x-auto rounded-xl border border-ink/10 bg-white px-3 py-2 font-mono text-[11px]">
                Authorization: Bearer {"<YOUR_TOKEN>"}
              </code>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <p className="font-medium text-ink/70">3. JSON Body</p>
                <button
                  type="button"
                  onClick={() => void copyText("payload", samplePayload)}
                  className="inline-flex items-center gap-1 font-semibold text-teal"
                >
                  {copied === "payload" ? "Copied" : "Copy JSON"}
                </button>
              </div>
              <pre className="overflow-x-auto rounded-xl border border-ink/10 bg-white px-3 py-2 font-mono text-[11px]">
                {samplePayload}
              </pre>
            </div>
            <p className="text-ink/55">
              Filter only bank sender IDs (e.g., <strong>CBE</strong>,{" "}
              <strong>telebirr</strong>, <strong>AwashBank</strong>,{" "}
              <strong>DashenBank</strong>, <strong>BOA</strong>) and enable
              automatic retries for offline moments. Debit alerts and OTPs are
              ignored automatically.
            </p>
          </div>
        </div>
      )}

      {message ? (
        <p className="mt-3 rounded-xl bg-teal/15 px-3 py-2 text-sm text-teal">
          {message}
        </p>
      ) : null}
      {error ? (
        <p className="mt-3 rounded-xl bg-coral/15 px-3 py-2 text-sm text-coral">
          {error}
        </p>
      ) : null}
    </section>
  );
}
