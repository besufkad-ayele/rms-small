import { NextResponse } from "next/server";
import { generateWebhookToken } from "@/lib/sms-webhook-auth";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

async function requireOrgOwner(orgId: string) {
  if (!orgId) {
    return { error: "organization_id is required", status: 400 as const };
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { error: "Unauthorized", status: 401 as const };
  }

  const { data: membership, error } = await supabase
    .from("memberships")
    .select("role, active")
    .eq("organization_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (error || !membership || membership.active === false || membership.role !== "owner") {
    return { error: "Only the business owner can manage the SMS webhook", status: 403 as const };
  }

  return { userId: user.id };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const orgId = url.searchParams.get("organization_id")?.trim() ?? "";
  const auth = await requireOrgOwner(orgId);
  if ("error" in auth) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("org_sms_webhooks")
    .select("organization_id, token_hint, enabled, last_seen_at, last_sender, updated_at")
    .eq("organization_id", orgId)
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ config: data ?? null });
}

/** Generate or rotate the org's webhook bearer token. Returns plaintext once. */
export async function POST(request: Request) {
  let body: { organization_id?: string };
  try {
    body = (await request.json()) as { organization_id?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const orgId = body.organization_id?.trim() ?? "";
  const auth = await requireOrgOwner(orgId);
  if ("error" in auth) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { token, tokenHash, tokenHint } = generateWebhookToken();
  const admin = createAdminClient();
  const now = new Date().toISOString();

  const { data, error } = await admin
    .from("org_sms_webhooks")
    .upsert(
      {
        organization_id: orgId,
        token_hash: tokenHash,
        token_hint: tokenHint,
        enabled: true,
        updated_at: now,
      },
      { onConflict: "organization_id" },
    )
    .select("organization_id, token_hint, enabled, last_seen_at, last_sender, updated_at")
    .single();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ config: data, token });
}

export async function PATCH(request: Request) {
  let body: { organization_id?: string; enabled?: boolean };
  try {
    body = (await request.json()) as { organization_id?: string; enabled?: boolean };
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const orgId = body.organization_id?.trim() ?? "";
  const auth = await requireOrgOwner(orgId);
  if ("error" in auth) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  if (typeof body.enabled !== "boolean") {
    return NextResponse.json({ error: "enabled boolean is required" }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("org_sms_webhooks")
    .update({ enabled: body.enabled, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .select("organization_id, token_hint, enabled, last_seen_at, last_sender, updated_at")
    .maybeSingle();

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ error: "Generate a webhook token first" }, { status: 404 });
  }

  return NextResponse.json({ config: data });
}
