"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  EyeOff,
  Link2,
  RotateCcw,
  Search,
  Smartphone,
} from "lucide-react";
import { useAuth } from "@/components/auth/AuthProvider";
import { labelForBankProvider } from "@/lib/bank-sms-parser";
import {
  claimBankTransaction,
  listBankTransactions,
  setBankTransactionStatus,
  subscribeBankTransactions,
  type BankTransaction,
  type BankTransactionStatus,
} from "@/lib/bank-transactions";
import {
  isOrderPaid,
  listCloudOrders,
  type CloudSaleOrder,
} from "@/lib/cloud-sales";
import { cn, formatDateTime, formatMoney } from "@/lib/utils";

type StatusFilter = "unclaimed" | "claimed" | "ignored" | "all";

const FILTERS: { id: StatusFilter; label: string }[] = [
  { id: "unclaimed", label: "Pending" },
  { id: "claimed", label: "Matched" },
  { id: "ignored", label: "Ignored" },
  { id: "all", label: "All" },
];

export function BankTransactionsPanel({
  compact = false,
  onOrderPaid,
  initialFilter = "unclaimed",
}: {
  compact?: boolean;
  onOrderPaid?: () => void;
  initialFilter?: StatusFilter;
}) {
  const { tenant } = useAuth();
  const orgId = tenant!.organization.id;
  const actorName = tenant!.profile.full_name || "Staff";

  const [txs, setTxs] = useState<BankTransaction[]>([]);
  const [openOrders, setOpenOrders] = useState<CloudSaleOrder[]>([]);
  const [filter, setFilter] = useState<StatusFilter>(initialFilter);
  const [query, setQuery] = useState("");
  const [selectedOrderByTx, setSelectedOrderByTx] = useState<
    Record<string, string>
  >({});
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [rows, orders] = await Promise.all([
        listBankTransactions(orgId, { status: "all", limit: 150 }),
        listCloudOrders(orgId, { limit: 100 }),
      ]);
      setTxs(rows);
      setOpenOrders(
        orders.filter((o) => !isOrderPaid(o) && o.status !== "canceled"),
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not load bank SMS transactions",
      );
    } finally {
      setLoading(false);
    }
  }, [orgId]);

  useEffect(() => {
    return subscribeBankTransactions(orgId, () => {
      void reload();
    });
  }, [orgId, reload]);

  const counts = useMemo(() => {
    const c = { unclaimed: 0, claimed: 0, ignored: 0, all: txs.length };
    for (const tx of txs) {
      c[tx.status] += 1;
    }
    return c;
  }, [txs]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return txs.filter((tx) => {
      if (filter !== "all" && tx.status !== filter) return false;
      if (!q) return true;
      return (
        tx.transaction_id.toLowerCase().includes(q) ||
        (tx.sender_name || "").toLowerCase().includes(q) ||
        tx.provider.toLowerCase().includes(q) ||
        tx.raw_message.toLowerCase().includes(q)
      );
    });
  }, [txs, filter, query]);

  async function linkToOrder(tx: BankTransaction) {
    const orderId = selectedOrderByTx[tx.id];
    if (!orderId) {
      setError("Choose an unpaid order to link this transfer to.");
      return;
    }
    setBusyId(tx.id);
    setError(null);
    setMessage(null);
    try {
      const res = await claimBankTransaction({
        orgId,
        orderId,
        bankTxId: tx.id,
        claimedBy: actorName,
        matchMethod: "manual",
      });
      setMessage(
        `Matched ${tx.transaction_id} (${formatMoney(Number(tx.amount))}) → ${res.order.receipt_number}.`,
      );
      setSelectedOrderByTx((prev) => {
        const next = { ...prev };
        delete next[tx.id];
        return next;
      });
      await reload();
      onOrderPaid?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not link transfer");
    } finally {
      setBusyId(null);
    }
  }

  async function toggleIgnore(
    tx: BankTransaction,
    nextStatus: Extract<BankTransactionStatus, "unclaimed" | "ignored">,
  ) {
    setBusyId(tx.id);
    setError(null);
    setMessage(null);
    try {
      await setBankTransactionStatus(orgId, tx.id, nextStatus);
      setMessage(
        nextStatus === "ignored"
          ? `${tx.transaction_id} moved to Ignored.`
          : `${tx.transaction_id} restored to Pending.`,
      );
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not update status");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      className={cn(
        "rounded-3xl border border-ink/8 bg-paper/90",
        compact ? "p-3.5 sm:p-4" : "p-4 sm:p-5",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-teal" />
            <h3 className={cn("font-display", compact ? "text-lg" : "text-xl")}>
              Incoming Bank SMS
            </h3>
            {counts.unclaimed > 0 ? (
              <span className="rounded-full bg-gold/25 px-2.5 py-0.5 text-xs font-semibold text-ink">
                {counts.unclaimed} pending
              </span>
            ) : null}
          </div>
          {!compact ? (
            <p className="mt-1 text-sm text-ink/55">
              Live feed from your paired Android phone. Link unmatched transfers
              to unpaid receipts if a guest mistypes a reference code.
            </p>
          ) : null}
        </div>
      </div>

      {/* Filters & search */}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={cn(
                "rounded-full px-3 py-1.5 text-xs font-semibold transition",
                filter === f.id
                  ? "bg-ink text-stone"
                  : "bg-stone/60 text-ink/65 hover:bg-stone",
              )}
            >
              {f.label} ({counts[f.id]})
            </button>
          ))}
        </div>
        <div className="relative sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink/40" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search ref, sender, bank…"
            className="w-full rounded-xl border border-ink/10 bg-white py-2 pl-8 pr-3 text-xs outline-none"
          />
        </div>
      </div>

      {message ? (
        <p className="mt-3 rounded-xl bg-teal/15 px-3 py-2 text-xs font-medium text-teal">
          {message}
        </p>
      ) : null}
      {error ? (
        <p className="mt-3 rounded-xl bg-coral/15 px-3 py-2 text-xs font-medium text-coral">
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="mt-4 text-sm text-ink/50">Loading bank SMS alerts…</p>
      ) : visible.length === 0 ? (
        <div className="mt-4 rounded-2xl border border-dashed border-ink/15 bg-stone/20 p-5 text-center text-sm text-ink/55">
          {filter === "unclaimed"
            ? "No pending bank transfers right now. New SMS alerts appear here automatically."
            : "No bank SMS records match this filter."}
        </div>
      ) : (
        <div className="mt-4 space-y-2.5">
          {visible.map((tx) => {
            const busy = busyId === tx.id;
            const expanded = expandedId === tx.id;
            return (
              <div
                key={tx.id}
                className={cn(
                  "rounded-2xl border bg-white/95 p-3.5 shadow-sm",
                  tx.status === "unclaimed"
                    ? "border-gold/40"
                    : tx.status === "claimed"
                      ? "border-teal/30"
                      : "border-ink/10 opacity-75",
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-lg bg-ink/8 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-ink/75">
                        {labelForBankProvider(tx.provider)}
                      </span>
                      <span className="font-mono text-sm font-semibold">
                        {tx.transaction_id}
                      </span>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase",
                          tx.status === "unclaimed"
                            ? "bg-gold/25 text-ink"
                            : tx.status === "claimed"
                              ? "bg-teal/15 text-teal"
                              : "bg-ink/10 text-ink/55",
                        )}
                      >
                        {tx.status === "unclaimed"
                          ? "Pending"
                          : tx.status === "claimed"
                            ? "Matched"
                            : "Ignored"}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-ink/55">
                      {tx.sender_name ? `${tx.sender_name} · ` : ""}
                      {formatDateTime(tx.received_at)}
                    </p>
                  </div>
                  <p className="shrink-0 font-display text-lg font-semibold text-teal tabular-nums">
                    {formatMoney(Number(tx.amount))}
                  </p>
                </div>

                {tx.status === "claimed" && tx.claimed_by ? (
                  <p className="mt-2 inline-flex items-center gap-1 text-xs text-teal">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Verified by {tx.claimed_by}
                    {tx.claimed_at ? ` · ${formatDateTime(tx.claimed_at)}` : ""}
                  </p>
                ) : null}

                {tx.status === "unclaimed" ? (
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <select
                      value={selectedOrderByTx[tx.id] ?? ""}
                      onChange={(e) =>
                        setSelectedOrderByTx((prev) => ({
                          ...prev,
                          [tx.id]: e.target.value,
                        }))
                      }
                      disabled={busy}
                      className="min-w-0 flex-1 rounded-xl border border-ink/12 bg-white px-3 py-2 text-xs outline-none"
                    >
                      <option value="">Select unpaid receipt to link…</option>
                      {openOrders.map((o) => {
                        const exact =
                          Math.abs(Number(o.total) - Number(tx.amount)) <= 0.01;
                        return (
                          <option key={o.id} value={o.id}>
                            {o.receipt_number}
                            {o.place_label ? ` (${o.place_label})` : ""} —{" "}
                            {formatMoney(Number(o.total))}
                            {exact ? " ★ exact match" : ""}
                          </option>
                        );
                      })}
                    </select>
                    <button
                      type="button"
                      disabled={busy || !selectedOrderByTx[tx.id]}
                      onClick={() => void linkToOrder(tx)}
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-teal px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      Link & mark paid
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void toggleIgnore(tx, "ignored")}
                      className="inline-flex shrink-0 items-center justify-center gap-1 rounded-xl border border-ink/12 bg-white px-3 py-2 text-xs font-medium text-ink/65 disabled:opacity-50"
                    >
                      <EyeOff className="h-3.5 w-3.5" />
                      Ignore
                    </button>
                  </div>
                ) : null}

                {tx.status === "ignored" ? (
                  <div className="mt-2.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void toggleIgnore(tx, "unclaimed")}
                      className="inline-flex items-center gap-1 rounded-xl border border-ink/12 bg-white px-3 py-1.5 text-xs font-medium text-ink/70 disabled:opacity-50"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Restore to pending
                    </button>
                  </div>
                ) : null}

                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : tx.id)}
                    className="font-medium text-ink/55 hover:text-ink"
                  >
                    {expanded ? "Hide raw SMS" : "View raw SMS"}
                  </button>
                  {tx.receipt_url ? (
                    <a
                      href={tx.receipt_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-medium text-teal"
                    >
                      Official receipt <ExternalLink className="h-3 w-3" />
                    </a>
                  ) : null}
                </div>

                {expanded ? (
                  <pre className="mt-2 whitespace-pre-wrap break-words rounded-xl bg-stone/50 p-2.5 font-mono text-[11px] text-ink/75">
                    {tx.raw_message}
                  </pre>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
