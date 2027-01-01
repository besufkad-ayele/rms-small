import { NextResponse } from "next/server";
import { parseBankSms } from "@/lib/bank-sms-parser";
import {
  extractWebhookToken,
  hashWebhookToken,
  tokensMatchHash,
} from "@/lib/sms-webhook-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type IncomingSmsBody = {
  sender?: unknown;
  from?: unknown;
  address?: unknown;
  message?: unknown;
  text?: unknown;
  body?: unknown;
  content?: unknown;
  timestamp?: unknown;
  received_at?: unknown;
  time?: unknown;
};

function firstString(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === "string" && v.trim().length > 0) return v.trim();
  }
  return "";
}

function parseTimestamp(body: IncomingSmsBody): string {
  const raw = body.timestamp ?? body.received_at ?? body.time;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const asNum = Number(raw.trim());
    if (Number.isFinite(asNum)) {
      const ms = asNum < 1e12 ? asNum * 1000 : asNum;
      const d = new Date(ms);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    const d = new Date(raw.trim());
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

export async function POST(request: Request) {
  const token = extractWebhookToken(request);
  if (!token) {
    return NextResponse.json(
      { ok: false, error: "Missing Authorization: Bearer <TOKEN> header" },
      { status: 401 },
    );
  }

  let body: IncomingSmsBody;
  try {
    body = (await request.json()) as IncomingSmsBody;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON payload" },
      { status: 400 },
    );
  }

  const admin = createAdminClient();
  const tokenHash = hashWebhookToken(token);

  const { data: hook, error: hookErr } = await admin
    .from("org_sms_webhooks")
    .select("organization_id, token_hash, enabled")
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (hookErr) {
    return NextResponse.json(
      { ok: false, error: "Webhook lookup failed" },
      { status: 500 },
    );
  }

  if (!hook || !tokensMatchHash(token, hook.token_hash)) {
    return NextResponse.json(
      { ok: false, error: "Invalid webhook token" },
      { status: 401 },
    );
  }

  if (!hook.enabled) {
    return NextResponse.json(
      { ok: false, error: "SMS webhook is disabled for this business" },
      { status: 403 },
    );
  }

  const smsSender = firstString(body.sender, body.from, body.address);
  const rawMessage = firstString(
    body.message,
    body.text,
    body.body,
    body.content,
  );
  const receivedAt = parseTimestamp(body);

  // Record phone heartbeat so the owner sees the forwarder is connected.
  await admin
    .from("org_sms_webhooks")
    .update({
      last_seen_at: new Date().toISOString(),
      last_sender: smsSender || null,
      updated_at: new Date().toISOString(),
    })
    .eq("organization_id", hook.organization_id);

  const parsed = parseBankSms(smsSender, rawMessage);
  if (!parsed.ok) {
    // Return 200 so the Android forwarder does not retry OTPs or debit alerts.
    return NextResponse.json({
      ok: true,
      ignored: true,
      reason: parsed.reason,
    });
  }

  const tx = parsed.data;
  const { data: inserted, error: insertErr } = await admin
    .from("bank_transactions")
    .upsert(
      {
        organization_id: hook.organization_id,
        provider: tx.provider,
        transaction_id: tx.transactionId,
        amount: tx.amount,
        currency: tx.currency,
        sender_name: tx.senderName,
        account_hint: tx.accountHint,
        balance: tx.balance,
        receipt_url: tx.receiptUrl,
        sms_sender: smsSender || null,
        raw_message: rawMessage.slice(0, 2000),
        received_at: receivedAt,
        status: "unclaimed",
      },
      {
        onConflict: "organization_id,provider,transaction_id",
        ignoreDuplicates: true,
      },
    )
    .select("id, provider, transaction_id, amount, status, received_at")
    .maybeSingle();

  if (insertErr) {
    return NextResponse.json(
      { ok: false, error: insertErr.message },
      { status: 500 },
    );
  }

  if (!inserted) {
    return NextResponse.json({
      ok: true,
      duplicate: true,
      provider: tx.provider,
      transaction_id: tx.transactionId,
    });
  }

  return NextResponse.json({
    ok: true,
    duplicate: false,
    transaction: inserted,
  });
}
