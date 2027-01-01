-- Bank SMS webhook receiver & transaction matching for multi-tenant POS.
-- Enables each organization to pair a dedicated Android SMS forwarder phone
-- and verify Ethiopian bank / Telebirr transfers (CBE, Telebirr, Awash, Dashen, BOA, CBE Birr)
-- atomically against unpaid sale_orders.

-- ═══════════════════════════════════════
-- Per-org SMS webhook configuration
-- ═══════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.org_sms_webhooks (
  organization_id UUID PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  token_hint TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_seen_at TIMESTAMPTZ,
  last_sender TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.org_sms_webhooks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS org_sms_webhooks_select ON public.org_sms_webhooks;
CREATE POLICY org_sms_webhooks_select ON public.org_sms_webhooks FOR SELECT
  USING (public.is_org_owner(organization_id) OR public.is_platform_admin());

-- Writes are performed server-side via service_role (token hashing & rotation)
-- so token_hash is never generated or modified directly by untrusted clients.

-- ═══════════════════════════════════════
-- Incoming bank SMS transactions
-- ═══════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.bank_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL DEFAULT 'ETB',
  sender_name TEXT,
  account_hint TEXT,
  balance NUMERIC(14, 2),
  receipt_url TEXT,
  sms_sender TEXT,
  raw_message TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'unclaimed'
    CHECK (status IN ('unclaimed', 'claimed', 'ignored')),
  sale_order_id UUID REFERENCES public.sale_orders(id) ON DELETE SET NULL,
  claimed_at TIMESTAMPTZ,
  claimed_by TEXT,
  claimed_by_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  match_method TEXT CHECK (match_method IS NULL OR match_method IN ('reference', 'manual', 'auto_amount')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS bank_transactions_org_provider_tx_uidx
  ON public.bank_transactions (organization_id, provider, transaction_id);

CREATE INDEX IF NOT EXISTS bank_transactions_org_status_received_idx
  ON public.bank_transactions (organization_id, status, received_at DESC);

CREATE INDEX IF NOT EXISTS bank_transactions_org_tx_upper_idx
  ON public.bank_transactions (organization_id, upper(transaction_id));

ALTER TABLE public.bank_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS bank_transactions_select ON public.bank_transactions;
CREATE POLICY bank_transactions_select ON public.bank_transactions FOR SELECT
  USING (public.org_feature_ok(organization_id, 'order', 'finance'));

-- Prevent direct client inserts/deletes or tampering with parsed financial fields.
-- All claims and ignore/restore actions go through SECURITY DEFINER RPCs below.

-- ═══════════════════════════════════════
-- Atomic claim RPC (prevents double-spending)
-- ═══════════════════════════════════════

CREATE OR REPLACE FUNCTION public.claim_bank_transaction(
  p_org_id UUID,
  p_order_id UUID,
  p_transaction_id TEXT DEFAULT NULL,
  p_bank_tx_id UUID DEFAULT NULL,
  p_claimed_by TEXT DEFAULT NULL,
  p_match_method TEXT DEFAULT 'reference'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tx public.bank_transactions%ROWTYPE;
  v_order public.sale_orders%ROWTYPE;
  v_ref TEXT;
  v_actor TEXT;
  v_method TEXT;
  v_now TIMESTAMPTZ := now();
  v_order_method TEXT;
BEGIN
  IF p_org_id IS NULL OR p_order_id IS NULL THEN
    RAISE EXCEPTION 'Organization and order are required';
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF NOT public.org_feature_ok(p_org_id, 'order', 'finance') THEN
      RAISE EXCEPTION 'Not authorized to verify payments for this business';
    END IF;
  END IF;

  v_ref := nullif(upper(trim(COALESCE(p_transaction_id, ''))), '');
  IF p_bank_tx_id IS NULL AND v_ref IS NULL THEN
    RAISE EXCEPTION 'Enter a Transaction Reference ID';
  END IF;

  v_method := COALESCE(nullif(trim(p_match_method), ''), 'reference');
  IF v_method NOT IN ('reference', 'manual', 'auto_amount') THEN
    v_method := 'reference';
  END IF;

  -- Lock the target sale_order first (consistent lock ordering avoids deadlocks).
  SELECT * INTO v_order
  FROM public.sale_orders
  WHERE id = p_order_id AND organization_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF v_order.status = 'canceled' THEN
    RAISE EXCEPTION 'Cannot mark a canceled order as paid';
  END IF;

  IF v_order.payment_status = 'paid' THEN
    RAISE EXCEPTION 'Order % is already paid', v_order.receipt_number;
  END IF;

  -- Lock the matching bank transaction.
  IF p_bank_tx_id IS NOT NULL THEN
    SELECT * INTO v_tx
    FROM public.bank_transactions
    WHERE id = p_bank_tx_id AND organization_id = p_org_id
    FOR UPDATE;
  ELSE
    SELECT * INTO v_tx
    FROM public.bank_transactions
    WHERE organization_id = p_org_id
      AND upper(transaction_id) = v_ref
    ORDER BY (status = 'unclaimed') DESC, received_at DESC
    LIMIT 1
    FOR UPDATE;
  END IF;

  IF NOT FOUND THEN
    IF v_ref IS NOT NULL THEN
      RAISE EXCEPTION 'No incoming bank SMS found for reference %', v_ref;
    END IF;
    RAISE EXCEPTION 'Bank transaction not found';
  END IF;

  IF v_tx.status = 'claimed' THEN
    RAISE EXCEPTION 'Reference % was already used on another order', v_tx.transaction_id;
  END IF;

  IF v_tx.status = 'ignored' THEN
    RAISE EXCEPTION 'Reference % is marked ignored — restore it in Bank SMS first', v_tx.transaction_id;
  END IF;

  -- Allow a 0.01 ETB rounding tolerance between bank SMS and computed VAT total.
  IF v_tx.amount < (COALESCE(v_order.total, 0) - 0.01) THEN
    RAISE EXCEPTION 'Transfer amount (% ETB) is less than order total (% ETB)',
      to_char(v_tx.amount, 'FM999999990.00'),
      to_char(COALESCE(v_order.total, 0), 'FM999999990.00');
  END IF;

  v_actor := COALESCE(
    nullif(trim(COALESCE(p_claimed_by, '')), ''),
    'Staff'
  );

  -- Map provider id cleanly onto sale_orders.payment_method.
  v_order_method := CASE
    WHEN v_tx.provider IN ('cbe', 'telebirr') THEN v_tx.provider
    WHEN nullif(trim(COALESCE(v_order.payment_method, '')), '') IS NOT NULL
         AND v_order.payment_method <> 'cash' THEN v_order.payment_method
    ELSE v_tx.provider
  END;

  UPDATE public.bank_transactions
  SET status = 'claimed',
      sale_order_id = v_order.id,
      claimed_at = v_now,
      claimed_by = v_actor,
      claimed_by_user_id = auth.uid(),
      match_method = v_method
  WHERE id = v_tx.id
  RETURNING * INTO v_tx;

  UPDATE public.sale_orders
  SET payment_status = 'paid'::public.sale_payment_status,
      payment_method = v_order_method,
      payment_reference = v_tx.transaction_id,
      paid_at = v_now,
      paid_by = v_actor
  WHERE id = v_order.id;

  RETURN jsonb_build_object(
    'ok', true,
    'transaction', to_jsonb(v_tx),
    'order', public.sale_order_json(v_order.id)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_bank_transaction(UUID, UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_bank_transaction(UUID, UUID, TEXT, UUID, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.claim_bank_transaction(UUID, UUID, TEXT, UUID, TEXT, TEXT) TO service_role;

-- ═══════════════════════════════════════
-- Ignore / restore unmatched SMS RPC
-- ═══════════════════════════════════════

CREATE OR REPLACE FUNCTION public.set_bank_transaction_status(
  p_org_id UUID,
  p_bank_tx_id UUID,
  p_status TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tx public.bank_transactions%ROWTYPE;
BEGIN
  IF p_status NOT IN ('unclaimed', 'ignored') THEN
    RAISE EXCEPTION 'Status must be unclaimed or ignored';
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF NOT public.org_feature_ok(p_org_id, 'order', 'finance') THEN
      RAISE EXCEPTION 'Not authorized';
    END IF;
  END IF;

  SELECT * INTO v_tx
  FROM public.bank_transactions
  WHERE id = p_bank_tx_id AND organization_id = p_org_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Bank transaction not found';
  END IF;

  IF v_tx.status = 'claimed' THEN
    RAISE EXCEPTION 'Claimed transactions cannot be ignored or reset';
  END IF;

  UPDATE public.bank_transactions
  SET status = p_status
  WHERE id = v_tx.id
  RETURNING * INTO v_tx;

  RETURN to_jsonb(v_tx);
END;
$$;

REVOKE ALL ON FUNCTION public.set_bank_transaction_status(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_bank_transaction_status(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_bank_transaction_status(UUID, UUID, TEXT) TO service_role;

-- ═══════════════════════════════════════
-- Realtime for live SMS confirmations
-- ═══════════════════════════════════════

ALTER TABLE public.bank_transactions REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'bank_transactions'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.bank_transactions;
  END IF;
END $$;
