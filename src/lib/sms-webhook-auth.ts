import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** Generate a new high-entropy webhook bearer token and its SHA-256 hash. */
export function generateWebhookToken(): {
  token: string;
  tokenHash: string;
  tokenHint: string;
} {
  const token = `arms_${randomBytes(24).toString("base64url")}`;
  return {
    token,
    tokenHash: hashWebhookToken(token),
    tokenHint: token.slice(-6),
  };
}

export function hashWebhookToken(token: string): string {
  return createHash("sha256").update(token.trim()).digest("hex");
}

export function tokensMatchHash(token: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashWebhookToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

/** Extract bearer token from Authorization or X-Webhook-Token header. */
export function extractWebhookToken(request: Request): string | null {
  const auth = request.headers.get("authorization") ?? "";
  const bearer = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (bearer?.[1]?.trim()) return bearer[1].trim();
  const alt = request.headers.get("x-webhook-token")?.trim();
  return alt && alt.length > 0 ? alt : null;
}
