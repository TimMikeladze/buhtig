/**
 * XChaCha20-Poly1305, in TypeScript, because there is nowhere else to get it: Bun's `node:crypto`
 * carries no ChaCha cipher and WebCrypto has none either. So this is ChaCha20 (RFC 8439), Poly1305
 * (RFC 8439) and HChaCha20 (draft-irtf-cfrg-xchacha), which is exactly what XChaCha20-Poly1305 is
 * defined as: derive a subkey from the first 16 bytes of the 24-byte nonce, then run the ordinary
 * AEAD with `00000000 || nonce[16..24]`.
 *
 * The 24-byte nonce is the point: a random nonce per secret needs no counter and no coordination,
 * which a 12-byte nonce could not safely give us.
 *
 * `test/actions-secrets.test.ts` checks this against the RFC 8439 §2.8.2 and
 * draft-irtf-cfrg-xchacha §A.3 vectors.
 */
import { createHash, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/** Any byte view: a Buffer or a TextEncoder result may carry either kind of backing buffer. */
export type Bytes = Uint8Array<ArrayBufferLike>;

const SIGMA = new Uint32Array([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);

function rotl(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}

function quarterRound(state: Uint32Array, a: number, b: number, c: number, d: number): void {
  state[a] = (state[a]! + state[b]!) >>> 0;
  state[d] = rotl(state[d]! ^ state[a]!, 16);
  state[c] = (state[c]! + state[d]!) >>> 0;
  state[b] = rotl(state[b]! ^ state[c]!, 12);
  state[a] = (state[a]! + state[b]!) >>> 0;
  state[d] = rotl(state[d]! ^ state[a]!, 8);
  state[c] = (state[c]! + state[d]!) >>> 0;
  state[b] = rotl(state[b]! ^ state[c]!, 7);
}

function rounds(state: Uint32Array): void {
  for (let i = 0; i < 10; i++) {
    quarterRound(state, 0, 4, 8, 12);
    quarterRound(state, 1, 5, 9, 13);
    quarterRound(state, 2, 6, 10, 14);
    quarterRound(state, 3, 7, 11, 15);
    quarterRound(state, 0, 5, 10, 15);
    quarterRound(state, 1, 6, 11, 12);
    quarterRound(state, 2, 7, 8, 13);
    quarterRound(state, 3, 4, 9, 14);
  }
}

function words(bytes: Bytes, offset: number, count: number): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Array.from({ length: count }, (_, i) => view.getUint32(offset + i * 4, true));
}

function initialState(key: Bytes, counter: number, nonce: Bytes): Uint32Array {
  const state = new Uint32Array(16);
  state.set(SIGMA, 0);
  state.set(words(key, 0, 8), 4);
  state[12] = counter >>> 0;
  state.set(words(nonce, 0, 3), 13);
  return state;
}

/** One 64-byte ChaCha20 keystream block. */
export function chacha20Block(key: Bytes, counter: number, nonce: Bytes): Bytes {
  const state = initialState(key, counter, nonce);
  const working = state.slice();
  rounds(working);
  const out = new Uint8Array(64);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 16; i++) view.setUint32(i * 4, (working[i]! + state[i]!) >>> 0, true);
  return out;
}

/** ChaCha20 over `data`, starting at `counter` (encryption and decryption are the same operation). */
export function chacha20(key: Bytes, counter: number, nonce: Bytes, data: Bytes): Bytes {
  const out = new Uint8Array(data.length);
  for (let offset = 0; offset < data.length; offset += 64) {
    const block = chacha20Block(key, counter + offset / 64, nonce);
    const size = Math.min(64, data.length - offset);
    for (let i = 0; i < size; i++) out[offset + i] = data[offset + i]! ^ block[i]!;
  }
  return out;
}

/**
 * HChaCha20: 20 rounds with no feed-forward, keeping the first and last four words. This is the
 * whole of what makes the nonce 24 bytes wide.
 */
export function hchacha20(key: Bytes, nonce16: Bytes): Bytes {
  const state = new Uint32Array(16);
  state.set(SIGMA, 0);
  state.set(words(key, 0, 8), 4);
  state.set(words(nonce16, 0, 4), 12);
  rounds(state);
  const out = new Uint8Array(32);
  const view = new DataView(out.buffer);
  for (let i = 0; i < 4; i++) view.setUint32(i * 4, state[i]!, true);
  for (let i = 0; i < 4; i++) view.setUint32(16 + i * 4, state[12 + i]!, true);
  return out;
}

const P130_5 = (1n << 130n) - 5n;
const MASK128 = (1n << 128n) - 1n;

function toBigIntLE(bytes: Bytes): bigint {
  let value = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]!);
  return value;
}

/** Poly1305 over `message` with a 32-byte one-time key. Short inputs only, so bigint is fast enough. */
export function poly1305(key: Bytes, message: Bytes): Bytes {
  const r = toBigIntLE(key.subarray(0, 16)) & 0x0ffffffc0ffffffc0ffffffc0fffffffn;
  const s = toBigIntLE(key.subarray(16, 32));
  let acc = 0n;
  for (let i = 0; i < message.length; i += 16) {
    const chunk = message.subarray(i, Math.min(i + 16, message.length));
    acc = ((acc + (toBigIntLE(chunk) + (1n << BigInt(8 * chunk.length)))) * r) % P130_5;
  }
  const tag = (acc + s) & MASK128;
  const out = new Uint8Array(16);
  let value = tag;
  for (let i = 0; i < 16; i++) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

function pad16(length: number): Bytes {
  return new Uint8Array((16 - (length % 16)) % 16);
}

function lengths(aadLength: number, cipherLength: number): Bytes {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  view.setBigUint64(0, BigInt(aadLength), true);
  view.setBigUint64(8, BigInt(cipherLength), true);
  return out;
}

function concat(parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function aeadTag(key: Bytes, nonce12: Bytes, ciphertext: Bytes, aad: Bytes): Bytes {
  const polyKey = chacha20Block(key, 0, nonce12).subarray(0, 32);
  return poly1305(polyKey, concat([aad, pad16(aad.length), ciphertext, pad16(ciphertext.length), lengths(aad.length, ciphertext.length)]));
}

/** ChaCha20-Poly1305 (RFC 8439), 12-byte nonce. */
export function aeadEncrypt(key: Bytes, nonce12: Bytes, plaintext: Bytes, aad: Bytes = new Uint8Array()): { ciphertext: Bytes; tag: Bytes } {
  const ciphertext = chacha20(key, 1, nonce12, plaintext);
  return { ciphertext, tag: aeadTag(key, nonce12, ciphertext, aad) };
}

export function aeadDecrypt(key: Bytes, nonce12: Bytes, ciphertext: Bytes, tag: Bytes, aad: Bytes = new Uint8Array()): Bytes | null {
  const expected = aeadTag(key, nonce12, ciphertext, aad);
  if (tag.length !== 16 || !timingSafeEqual(expected, tag)) return null;
  return chacha20(key, 1, nonce12, ciphertext);
}

export const XNONCE_BYTES = 24;

function xchachaParts(key: Bytes, nonce24: Bytes): { subkey: Bytes; nonce12: Bytes } {
  const subkey = hchacha20(key, nonce24.subarray(0, 16));
  const nonce12 = new Uint8Array(12);
  nonce12.set(nonce24.subarray(16, 24), 4);
  return { subkey, nonce12 };
}

/** XChaCha20-Poly1305: returns the nonce and `ciphertext || tag`. */
export function seal(key: Bytes, plaintext: Bytes, aad: Bytes = new Uint8Array()): { nonce: Bytes; box: Bytes } {
  const nonce = new Uint8Array(randomBytes(XNONCE_BYTES));
  const { subkey, nonce12 } = xchachaParts(key, nonce);
  const { ciphertext, tag } = aeadEncrypt(subkey, nonce12, plaintext, aad);
  return { nonce, box: concat([ciphertext, tag]) };
}

/** Opens a sealed box. Returns null when the key, nonce, aad or ciphertext do not agree. */
export function open(key: Bytes, nonce24: Bytes, box: Bytes, aad: Bytes = new Uint8Array()): Bytes | null {
  if (nonce24.length !== XNONCE_BYTES || box.length < 16) return null;
  const { subkey, nonce12 } = xchachaParts(key, nonce24);
  return aeadDecrypt(subkey, nonce12, box.subarray(0, box.length - 16), box.subarray(box.length - 16), aad);
}

/**
 * Accepts a key as 64 hex characters, as base64 of 32 bytes, or as a passphrase, and always ends up
 * with 32 bytes: a hex or base64 key is used as it is, anything else is stretched with HKDF-SHA256.
 */
export function deriveKey(raw: string): Bytes {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return new Uint8Array(Buffer.from(trimmed, "hex"));
  if (/^[A-Za-z0-9+/]{43}=?$/.test(trimmed)) {
    const decoded = Buffer.from(trimmed, "base64");
    if (decoded.length === 32) return new Uint8Array(decoded);
  }
  const salt = createHash("sha256").update("buhtig actions secrets").digest();
  return new Uint8Array(hkdfSync("sha256", Buffer.from(trimmed, "utf8"), salt, Buffer.from("buhtig-secret-key"), 32));
}
