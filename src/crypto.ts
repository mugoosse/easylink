/** Passwords, unlock cookies, admin sessions and IDs. */

// No 0/1/i/l/o, so an ID or password survives being read aloud.
const ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
export const ID_LENGTH = 10;
const PBKDF2_ITERATIONS = 100_000; // The most Workers allows.
const UNLOCK_TTL_SECONDS = 7 * 24 * 60 * 60;
export const ADMIN_COOKIE = "__Host-admin";
const ADMIN_TTL_SECONDS = 30 * 24 * 60 * 60;
const encoder = new TextEncoder();

export function randomString(length: number): string {
  const limit = 256 - (256 % ALPHABET.length);
  let out = "";
  while (out.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (byte < limit && out.length < length) out += ALPHABET[byte % ALPHABET.length];
    }
  }
  return out;
}

/** 256-bit random token safe for URLs. */
export function randomToken(): string {
  return crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: "base64url", omitPadding: true });
}

export function generatePassword(): string {
  return `${randomString(4)}-${randomString(4)}-${randomString(4)}`;
}

export async function sha256Hex(value: string): Promise<string> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))).toHex();
}

/** Hashing first gives both sides a fixed size, so neither length nor content leaks through timing. */
export async function secretsEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(x, y);
}

export async function hashPassword(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: encoder.encode(salt), iterations: PBKDF2_ITERATIONS },
    key,
    256,
  );
  return new Uint8Array(bits).toHex();
}

export async function hmac(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload))).toHex();
}

/** Names the current API token without revealing it. Connections and admin cookies carry it, so a new token ends them all. */
export const tokenMark = (env: Pick<Env, "SIGNING_SECRET" | "API_TOKEN">) => hmac(env.SIGNING_SECRET, `connection:${env.API_TOKEN}`);

const readCookie = (request: Request, name: string) => {
  const prefix = `${name}=`;
  return (request.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
};

const cookieName = (id: string) => `__Host-share_${id}`;

/** Signed over the current password hash, so changing the password signs everyone out. */
const unlockSignature = (secret: string, id: string, passwordHash: string, expires: number) =>
  hmac(secret, `unlock:${id}:${passwordHash}:${expires}`);

export async function unlockCookie(secret: string, id: string, passwordHash: string): Promise<string> {
  const expires = Math.floor(Date.now() / 1000) + UNLOCK_TTL_SECONDS;
  const signature = await unlockSignature(secret, id, passwordHash, expires);
  return `${cookieName(id)}=${expires}.${signature}; Path=/; Max-Age=${UNLOCK_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export async function hasUnlockCookie(request: Request, secret: string, id: string, passwordHash: string): Promise<boolean> {
  const value = readCookie(request, cookieName(id));
  const [expires = "", signature = ""] = value?.split(".") ?? [];
  if (!/^\d+$/.test(expires) || Number(expires) < Date.now() / 1000) return false;
  return secretsEqual(signature, await unlockSignature(secret, id, passwordHash, Number(expires)));
}

/** Signed over the API token mark and current admin password hash, so changing either ends every browser session. */
const adminSignature = (secret: string, mark: string, passwordVersion: string, expires: number, nonce: string) =>
  hmac(secret, `admin:${mark}:${passwordVersion}:${expires}:${nonce}`);

export async function adminCookie(secret: string, mark: string, passwordVersion: string): Promise<string> {
  const expires = Math.floor(Date.now() / 1000) + ADMIN_TTL_SECONDS;
  const nonce = randomString(16);
  const signature = await adminSignature(secret, mark, passwordVersion, expires, nonce);
  return `${ADMIN_COOKIE}=${expires}.${nonce}.${signature}; Path=/; Max-Age=${ADMIN_TTL_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export const clearAdminCookie = () => `${ADMIN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;

export async function readAdminCookie(
  request: Request,
  secret: string,
  mark: string,
  passwordVersion: string,
): Promise<{ nonce: string } | null> {
  const value = readCookie(request, ADMIN_COOKIE);
  if (!value) return null;
  const [expires = "", nonce = "", signature = ""] = value.split(".");
  if (!/^\d+$/.test(expires) || !/^[a-z0-9]{16}$/.test(nonce) || !signature || Number(expires) < Date.now() / 1000) return null;
  const valid = await secretsEqual(signature, await adminSignature(secret, mark, passwordVersion, Number(expires), nonce));
  return valid ? { nonce } : null;
}

export const csrfToken = (secret: string, nonce: string) => hmac(secret, `csrf:${nonce}`);

/** Blocks cross-site form posts before CSRF token checks run. */
export function isSameOriginPost(request: Request, url: URL): boolean {
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) return false;
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") return false;
  return true;
}
