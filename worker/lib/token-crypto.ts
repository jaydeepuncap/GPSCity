/**
 * Encryption at rest for Shopify Admin API tokens.
 *
 * The `shops` table holds each store's offline access + refresh tokens (full
 * read/write on the store within the granted scopes). They are encrypted with
 * AES-GCM (256-bit) under the Worker secret `TOKEN_ENC_KEY`, so any read of
 * the database (a dump, a backup, a SQL bug) yields ciphertext, not live
 * credentials. AES-GCM also authenticates: tampered ciphertext fails to
 * decrypt instead of producing a wrong token.
 *
 * Same scheme as Uncap Quotes (worker/lib/token-crypto.ts there), with two
 * deliberate differences — GPS City has no legacy plaintext rows, so it
 * fails closed:
 *  - no TOKEN_ENC_KEY  → throw (Quotes stores plaintext)
 *  - stored value without the `v1:` prefix → throw (Quotes returns it as-is)
 *
 * Stored format: "v1:" + base64(12-byte random IV ‖ ciphertext+tag).
 * The sentinel "REVOKED" (set by app/uninstalled) and null/empty pass through.
 */
import type { Env } from "../env";

const PREFIX = "v1:";
export const REVOKED = "REVOKED";

type KeyEnv = Pick<Env, "TOKEN_ENC_KEY">;

export class TokenCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenCryptoError";
  }
}

let keyPromise: Promise<CryptoKey> | null = null;
let keyForRaw: string | undefined;

async function getKey(env: KeyEnv): Promise<CryptoKey> {
  const raw = env.TOKEN_ENC_KEY;
  if (!raw) {
    throw new TokenCryptoError("TOKEN_ENC_KEY is not set; refusing to store or read Shopify tokens");
  }
  // Cache the imported key per raw secret for the isolate's lifetime.
  if (keyPromise && keyForRaw === raw) return keyPromise;
  keyForRaw = raw;
  keyPromise = (async () => {
    // Derive a 256-bit key from the secret via SHA-256 (accepts any-length secret).
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
    return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  })();
  return keyPromise;
}

const b64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Encrypt a token for storage. null/empty/REVOKED pass through unchanged. */
export async function encryptToken<T extends string | null | undefined>(env: KeyEnv, plain: T): Promise<T> {
  if (!plain || plain === REVOKED) return plain;
  const key = await getKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain)),
  );
  const packed = new Uint8Array(iv.length + ct.length);
  packed.set(iv, 0);
  packed.set(ct, iv.length);
  return (PREFIX + b64(packed)) as T;
}

/**
 * Decrypt a stored token. null/empty/REVOKED pass through unchanged.
 * Throws TokenCryptoError for an unencrypted value, a missing key, or a value
 * that can't be decrypted (wrong key or tampered data).
 */
export async function decryptToken<T extends string | null | undefined>(env: KeyEnv, stored: T): Promise<T> {
  if (!stored || stored === REVOKED) return stored;
  if (!stored.startsWith(PREFIX)) {
    throw new TokenCryptoError("Stored token is not encrypted; refusing to use it");
  }
  const key = await getKey(env);
  try {
    const packed = unb64(stored.slice(PREFIX.length));
    const iv = packed.slice(0, 12);
    const ct = packed.slice(12);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
    return new TextDecoder().decode(pt) as T;
  } catch {
    // Never include the stored value in the error.
    throw new TokenCryptoError("Stored token could not be decrypted (wrong TOKEN_ENC_KEY or corrupted value)");
  }
}
