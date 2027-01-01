/**
 * Pure parser for incoming Ethiopian bank & mobile money SMS alerts.
 * Only incoming credit/received notifications produce a parsed transaction;
 * debits, withdrawals, OTPs, and balance-only alerts are safely ignored.
 */

export type BankSmsProvider =
  | "cbe"
  | "telebirr"
  | "cbe-birr"
  | "awash"
  | "dashen"
  | "boa"
  | "other";

export interface ParsedBankSms {
  provider: BankSmsProvider;
  transactionId: string;
  amount: number;
  currency: "ETB";
  senderName: string | null;
  accountHint: string | null;
  balance: number | null;
  receiptUrl: string | null;
}

export type BankSmsParseResult =
  | { ok: true; data: ParsedBankSms }
  | { ok: false; reason: string };

export const BANK_PROVIDER_LABELS: Record<BankSmsProvider, string> = {
  cbe: "CBE",
  telebirr: "Telebirr",
  "cbe-birr": "CBE Birr",
  awash: "Awash Bank",
  dashen: "Dashen Bank",
  boa: "BOA",
  other: "Bank",
};

export function labelForBankProvider(provider: string): string {
  const key = provider.toLowerCase() as BankSmsProvider;
  return BANK_PROVIDER_LABELS[key] ?? provider.toUpperCase();
}

function parseAmount(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/,/g, "").replace(/\s+/g, "").trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

function cleanText(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\s+/g, " ").replace(/[.,;:]+$/, "").trim();
  return cleaned.length > 0 ? cleaned : null;
}

function extractReceiptUrl(message: string): string | null {
  const m = /https?:\/\/[^\s"'<>)]+/i.exec(message);
  if (!m) return null;
  return m[0].replace(/[.,;:]+$/, "");
}

function extractBalance(message: string): number | null {
  const patterns = [
    /(?:current|new|avail(?:able)?)\s+balance(?:\s+is)?\s*(?:ETB|Birr)?\s*([\d,]+(?:\.\d{1,2})?)/i,
    /balance(?:\s+is)?\s*(?:ETB|Birr)\s*([\d,]+(?:\.\d{1,2})?)/i,
    /ETB\s*([\d,]+(?:\.\d{1,2})?)\s*(?:available|current)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(message);
    const val = parseAmount(m?.[1]);
    if (val !== null) return val;
  }
  return null;
}

function extractAccountHint(message: string): string | null {
  const m = /(?:account|acct\.?|a\/c)\s*(?:no\.?|number)?\s*([*\dXx-]{4,})/i.exec(
    message,
  );
  return cleanText(m?.[1]);
}

function normalizeTxId(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[.,;:)]+$/, "").toUpperCase();
  if (cleaned.length < 4 || cleaned.length > 64) return null;
  if (!/^[A-Z0-9_-]+$/.test(cleaned)) return null;
  return cleaned;
}

function isDebitOrNonPayment(message: string): string | null {
  const lower = message.toLowerCase();
  if (
    /\b(?:otp|one[- ]time password|verification code|pin code|security code)\b/.test(
      lower,
    )
  ) {
    return "OTP / verification message";
  }
  const hasCredit =
    /\b(?:credited|received|deposited|transferred to you|you have received)\b/.test(
      lower,
    );
  const hasDebit =
    /\b(?:debited|withdrawn|you have transferred|you transferred|you paid|sent to)\b/.test(
      lower,
    );
  if (hasDebit && !hasCredit) {
    return "Outgoing debit/withdrawal message";
  }
  if (!hasCredit) {
    return "Not an incoming credit/payment alert";
  }
  return null;
}

function detectProvider(sender: string, message: string): BankSmsProvider {
  const hay = `${sender} ${message}`.toLowerCase();
  if (hay.includes("cbebirr") || hay.includes("cbe birr")) return "cbe-birr";
  if (hay.includes("telebirr") || hay.includes("ethiotelecom"))
    return "telebirr";
  if (
    hay.includes("cbe") ||
    hay.includes("commercial bank of ethiopia") ||
    /\bft[a-z0-9]{8,}\b/i.test(message)
  ) {
    return "cbe";
  }
  if (hay.includes("awash")) return "awash";
  if (hay.includes("dashen") || hay.includes("amole")) return "dashen";
  if (hay.includes("abyssinia") || /\bboa\b/i.test(sender)) return "boa";
  return "other";
}

function parseCbe(message: string): ParsedBankSms | null {
  const amountMatch =
    /credited\s+with\s+(?:ETB|Birr)\s*([\d,]+(?:\.\d{1,2})?)/i.exec(message) ||
    /received\s+(?:ETB|Birr)\s*([\d,]+(?:\.\d{1,2})?)/i.exec(message);
  const amount = parseAmount(amountMatch?.[1]);
  if (amount === null) return null;

  const txMatch =
    /\b(FT[A-Z0-9]{8,})\b/i.exec(message) ||
    /(?:ref(?:erence)?\s*(?:no\.?|#|id)?|txn\s*id)[:\s#-]*([A-Z0-9-]{6,})/i.exec(
      message,
    );
  const transactionId = normalizeTxId(txMatch?.[1]);
  if (!transactionId) return null;

  const senderMatch =
    /\bfrom\s+([A-Za-z][A-Za-z\s.'-]{1,60}?)(?:\s+to\b|\s+on\b|\s+with\b|,|\.|$)/i.exec(
      message,
    );

  return {
    provider: "cbe",
    transactionId,
    amount,
    currency: "ETB",
    senderName: cleanText(senderMatch?.[1]),
    accountHint: extractAccountHint(message),
    balance: extractBalance(message),
    receiptUrl: extractReceiptUrl(message),
  };
}

function parseTelebirr(message: string): ParsedBankSms | null {
  const amountMatch =
    /(?:received|credited\s+with)\s+(?:ETB|Birr)\s*([\d,]+(?:\.\d{1,2})?)/i.exec(
      message,
    );
  const amount = parseAmount(amountMatch?.[1]);
  if (amount === null) return null;

  const txMatch =
    /transaction\s+(?:number|no\.?|id)\s*(?:is|:)?\s*([A-Z0-9]{6,})/i.exec(
      message,
    ) || /(?:ref(?:erence)?\s*(?:no\.?|#|id)?)[:\s#-]*([A-Z0-9]{6,})/i.exec(message);
  const transactionId = normalizeTxId(txMatch?.[1]);
  if (!transactionId) return null;

  const senderMatch =
    /\bfrom\s+([A-Za-z0-9][A-Za-z0-9\s().'+-]{1,60}?)(?:\s+on\b|\s*\(|\s*your\b|,|\.|$)/i.exec(
      message,
    );

  return {
    provider: "telebirr",
    transactionId,
    amount,
    currency: "ETB",
    senderName: cleanText(senderMatch?.[1]),
    accountHint: extractAccountHint(message),
    balance: extractBalance(message),
    receiptUrl: extractReceiptUrl(message),
  };
}

function parseGenericCredit(
  provider: BankSmsProvider,
  message: string,
): ParsedBankSms | null {
  const amountMatch =
    /(?:credited(?:\s+with)?|received|deposited)\s+(?:ETB|Birr)\s*([\d,]+(?:\.\d{1,2})?)/i.exec(
      message,
    ) ||
    /(?:ETB|Birr)\s*([\d,]+(?:\.\d{1,2})?)\s+(?:has been\s+)?(?:credited|received|deposited)/i.exec(
      message,
    );
  const amount = parseAmount(amountMatch?.[1]);
  if (amount === null) return null;

  const txMatch =
    /(?:ref(?:erence)?\s*(?:no\.?|#|id)?|txn\s*(?:no\.?|#|id)?|transaction\s*(?:no\.?|number|id)|ft\s*(?:no\.?|#)?)\s*(?:is|:|#|-)?\s*([A-Z0-9-]{5,})/i.exec(
      message,
    ) || /\b(FT[A-Z0-9]{8,})\b/i.exec(message);
  const transactionId = normalizeTxId(txMatch?.[1]);
  if (!transactionId) return null;

  const senderMatch =
    /\bfrom\s+([A-Za-z][A-Za-z\s.'-]{1,60}?)(?:\s+to\b|\s+on\b|\s+with\b|,|\.|$)/i.exec(
      message,
    );

  return {
    provider,
    transactionId,
    amount,
    currency: "ETB",
    senderName: cleanText(senderMatch?.[1]),
    accountHint: extractAccountHint(message),
    balance: extractBalance(message),
    receiptUrl: extractReceiptUrl(message),
  };
}

/**
 * Parse an incoming bank SMS into a structured transaction.
 */
export function parseBankSms(
  sender: string | undefined | null,
  rawMessage: string | undefined | null,
): BankSmsParseResult {
  const message = (rawMessage ?? "").trim();
  if (!message) {
    return { ok: false, reason: "Empty SMS message" };
  }

  const reject = isDebitOrNonPayment(message);
  if (reject) {
    return { ok: false, reason: reject };
  }

  const cleanSender = (sender ?? "").trim();
  const provider = detectProvider(cleanSender, message);

  let parsed: ParsedBankSms | null = null;
  if (provider === "cbe") {
    parsed = parseCbe(message) ?? parseGenericCredit("cbe", message);
  } else if (provider === "telebirr") {
    parsed = parseTelebirr(message) ?? parseGenericCredit("telebirr", message);
  } else {
    parsed = parseGenericCredit(provider, message);
  }

  if (!parsed) {
    return {
      ok: false,
      reason: "Could not extract amount and transaction reference ID",
    };
  }

  return { ok: true, data: parsed };
}
