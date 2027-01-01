import { NextResponse } from "next/server";
import { parseBankSms } from "@/lib/bank-sms-parser";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Authenticated owner test endpoint to insert a sample parsed bank SMS. */
export async function POST(request: Request) {
  let body: { organization_id?: string; sender?: string; message?: string };
  try {
    body = (await request.json()) as {
      organization_id?: string;
      sender?: string;
      message?: string;
    };
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const orgId = body.organization_id?.trim() ?? "";
  if (!orgId) {
    return NextResponse.json({ error: "organization_id is required" }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: membership } = await supabase
    .from("memberships")
    .select("role, active")
    .eq("organization_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!membership || membership.active === false || membership.role !== "owner") {
    return NextResponse.json(
      { error: "Only the business owner can send a test SMS" },
      { status: 403 },
    );
  }

  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  const sender = body.sender?.trim() || "CBE";
  const message =
    body.message?.trim() ||
    `Dear Customer, Your Account 1000*****1234 has been Credited with ETB 500.00 from TEST CUSTOMER on ${new Date().toLocaleDateString("en-GB")}. Ref No FTTEST${suffix}. Your Current Balance is ETB 12,500.00.`;

  const parsed = parseBankSms(sender, message);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: `Could not parse SMS: ${parsed.reason}` },
      { status: 400 },
    );
  }

  const admin = createAdminClient();
  const tx = parsed.data;
  const { data: inserted, error } = await admin
    .from("bank_transactions")
    .upsert(
      {
        organization_id: orgId,
        provider: tx.provider,
        transaction_id: tx.transactionId,
        amount: tx.amount,
        currency: tx.currency,
        sender_name: tx.senderName,
        account_hint: tx.accountHint,
        balance: tx.balance,
        receipt_url: tx.receiptUrl,
        sms_sender: sender,
        raw_message: message.slice(0, 2000),
        received_at: new Date().toISOString(),
        status: "unclaimed",
      },
      {
        onConflict: "organization_id,provider,transaction_id",
        ignoreDuplicates: true,
      },
    )
    .select("*")
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    duplicate: !inserted,
    transaction: inserted ?? null,
    parsed: tx,
  });
}
