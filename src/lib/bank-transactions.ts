import { createClient } from "@/lib/supabase/client";
import type { CloudSaleOrder } from "@/lib/cloud-sales";

export type BankTransactionStatus = "unclaimed" | "claimed" | "ignored";

export interface BankTransaction {
  id: string;
  organization_id: string;
  provider: string;
  transaction_id: string;
  amount: number;
  currency: string;
  sender_name: string | null;
  account_hint: string | null;
  balance: number | null;
  receipt_url: string | null;
  sms_sender: string | null;
  raw_message: string;
  received_at: string;
  status: BankTransactionStatus;
  sale_order_id: string | null;
  claimed_at: string | null;
  claimed_by: string | null;
  match_method: "reference" | "manual" | "auto_amount" | null;
  created_at: string;
}

const DEBOUNCE_MS = 250;
const FALLBACK_POLL_MS = 15_000;

export async function listBankTransactions(
  orgId: string,
  options?: { status?: BankTransactionStatus | "all"; limit?: number },
): Promise<BankTransaction[]> {
  const supabase = createClient();
  let query = supabase
    .from("bank_transactions")
    .select("*")
    .eq("organization_id", orgId)
    .order("received_at", { ascending: false })
    .limit(options?.limit ?? 100);

  if (options?.status && options.status !== "all") {
    query = query.eq("status", options.status);
  }

  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as BankTransaction[];
}

export async function claimBankTransaction(input: {
  orgId: string;
  orderId: string;
  transactionId?: string | null;
  bankTxId?: string | null;
  claimedBy: string;
  matchMethod?: "reference" | "manual" | "auto_amount";
}): Promise<{ transaction: BankTransaction; order: CloudSaleOrder }> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("claim_bank_transaction", {
    p_org_id: input.orgId,
    p_order_id: input.orderId,
    p_transaction_id: input.transactionId?.trim() || null,
    p_bank_tx_id: input.bankTxId || null,
    p_claimed_by: input.claimedBy.trim() || "Staff",
    p_match_method: input.matchMethod ?? "reference",
  });
  if (error) throw new Error(error.message);
  const res = data as {
    ok?: boolean;
    transaction?: BankTransaction;
    order?: CloudSaleOrder;
  };
  if (!res?.transaction || !res?.order) {
    throw new Error("Could not verify bank transaction.");
  }
  return { transaction: res.transaction, order: res.order };
}

export async function setBankTransactionStatus(
  orgId: string,
  bankTxId: string,
  status: "unclaimed" | "ignored",
): Promise<BankTransaction> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("set_bank_transaction_status", {
    p_org_id: orgId,
    p_bank_tx_id: bankTxId,
    p_status: status,
  });
  if (error) throw new Error(error.message);
  return data as BankTransaction;
}

/** Subscribe to live incoming bank SMS transactions for an org. */
export function subscribeBankTransactions(
  orgId: string,
  onChange: () => void,
): () => void {
  const supabase = createClient();
  let debounceTimer: number | null = null;

  const schedule = () => {
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => {
      debounceTimer = null;
      onChange();
    }, DEBOUNCE_MS);
  };

  const channel = supabase
    .channel(`bank-tx:${orgId}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "bank_transactions",
        filter: `organization_id=eq.${orgId}`,
      },
      schedule,
    );

  try {
    channel.subscribe();
  } catch {
    // Realtime may be disabled until migration is applied.
  }

  const poll = window.setInterval(onChange, FALLBACK_POLL_MS);
  onChange();

  return () => {
    if (debounceTimer !== null) window.clearTimeout(debounceTimer);
    window.clearInterval(poll);
    void supabase.removeChannel(channel);
  };
}
