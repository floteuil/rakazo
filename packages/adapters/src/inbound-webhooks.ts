import { createHmac, timingSafeEqual } from "node:crypto";
import { WEBHOOK_MAX_AGE_SECONDS } from "@rakazo/contracts";

/**
 * Calcule la signature HMAC-SHA256 canonique pour un corps JSON et un horodatage Unix.
 * Format signé : `${timestampSec}.${rawBody}`.
 */
export function computeInboundWebhookSignature(
  secret: string,
  timestampSec: number | string,
  rawBody: string,
): string {
  return createHmac("sha256", secret)
    .update(`${String(timestampSec)}.${rawBody}`, "utf8")
    .digest("hex");
}

/**
 * Parse l'en-tête `X-Rakazo-Signature: t=1700000000,v1=<hex64>` et vérifie en temps constant :
 *  - la fraîcheur anti-replay (`|now - t| <= 300s`),
 *  - l'authenticité cryptographique HMAC-SHA256 via `timingSafeEqual`.
 */
export function verifyInboundWebhookSignature(params: {
  secret: string;
  signatureHeader: string | undefined;
  rawBody: string;
  nowMs?: number;
  maxAgeSeconds?: number;
}): { valid: true; timestampSec: number } | { valid: false; reason: string } {
  const { secret, signatureHeader, rawBody } = params;
  if (!secret || !signatureHeader) {
    return { valid: false, reason: "missing_signature_or_secret" };
  }

  const parts = new Map<string, string>();
  for (const segment of signatureHeader.split(",")) {
    const idx = segment.indexOf("=");
    if (idx <= 0) continue;
    parts.set(segment.slice(0, idx).trim(), segment.slice(idx + 1).trim());
  }

  const tRaw = parts.get("t");
  const v1 = parts.get("v1");
  if (!tRaw || !v1 || !/^\d+$/.test(tRaw) || !/^[0-9a-fA-F]{64}$/.test(v1)) {
    return { valid: false, reason: "malformed_signature_header" };
  }

  const timestampSec = Number.parseInt(tRaw, 10);
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const maxAge = params.maxAgeSeconds ?? WEBHOOK_MAX_AGE_SECONDS;
  if (Math.abs(nowSec - timestampSec) > maxAge) {
    return { valid: false, reason: "replay_window_expired" };
  }

  const expectedHex = computeInboundWebhookSignature(secret, timestampSec, rawBody);
  const a = Buffer.from(v1.toLowerCase(), "hex");
  const b = Buffer.from(expectedHex.toLowerCase(), "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { valid: false, reason: "hmac_mismatch" };
  }

  return { valid: true, timestampSec };
}
