import { timingSafeEqual } from "node:crypto";

/** SHA-256 of a token as lowercase hex. Only this ever reaches the database. */
export function hashToken(token: string): string {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

/** Constant-time string equality (length differences are not secret for fixed-size hashes). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
