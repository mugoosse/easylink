/** Owner browser sign-in, password management, brute-force lockout, and single-use setup/login links. */
import {
  ADMIN_COOKIE,
  adminCookie,
  csrfToken,
  hashPassword,
  hmac,
  isSameOriginPost,
  randomString,
  randomToken,
  readAdminCookie,
  secretsEqual,
  sha256Hex,
  tokenMark,
} from "./crypto";
import { BadRequest } from "./manage";

export const MIN_ADMIN_PASSWORD = 12;
const MAX_ADMIN_PASSWORD = 200;
const ADMIN_MAX_FAILURES = 5;
const ADMIN_LOCKOUT = 15 * 60 * 1000;
const SETUP_LINK_TTL = 15 * 60 * 1000;
const LOGIN_LINK_TTL = 10 * 60 * 1000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export interface AdminRow {
  id: number;
  password_hash: string;
  password_salt: string;
  failed_attempts: number;
  locked_until: number | null;
  updated_at: number;
}

export interface AdminSession {
  csrf: string;
  hasPassword: boolean;
}

export const getAdmin = (env: Env) => env.DB.prepare("SELECT * FROM admin WHERE id = 1").first<AdminRow>();

const passwordVersion = (admin: AdminRow | null) => admin?.password_hash ?? "unset";

/** Mixes the current API token mark into the PBKDF2 salt so rotating API_TOKEN invalidates any attacker-set password too. */
async function hashAdminPassword(env: Env, password: string, salt: string): Promise<string> {
  const mark = await tokenMark(env);
  return hashPassword(password, `${mark}:${salt}`);
}

/** Keyed scope tying one-time links to the current API token and admin password state. */
async function adminLinkScope(env: Env, admin?: AdminRow | null): Promise<string> {
  const [row, mark] = await Promise.all([admin === undefined ? getAdmin(env) : admin, tokenMark(env)]);
  return hmac(env.SIGNING_SECRET, `link-scope:${mark}:${passwordVersion(row)}`);
}

/** Fast path: skips D1 completely when no admin cookie is present on the request. */
export async function getAdminSession(request: Request, env: Env): Promise<AdminSession | null> {
  if (!env.API_TOKEN || !(request.headers.get("cookie") ?? "").includes(`${ADMIN_COOKIE}=`)) return null;
  const [admin, mark] = await Promise.all([getAdmin(env), tokenMark(env)]);
  const parsed = await readAdminCookie(request, env.SIGNING_SECRET, mark, passwordVersion(admin));
  if (!parsed) return null;
  return {
    csrf: await csrfToken(env.SIGNING_SECRET, parsed.nonce),
    hasPassword: admin !== null,
  };
}

export async function issueAdminSession(env: Env, admin: AdminRow | null): Promise<string> {
  const mark = await tokenMark(env);
  return adminCookie(env.SIGNING_SECRET, mark, passwordVersion(admin));
}

export type PasswordCheck =
  | { status: "ok"; admin: AdminRow }
  | { status: "wrong" | "locked" | "unset" };

/** Counts every password guess before checking it, in one SQL statement: five wrong tries lock sign-in for 15 minutes. */
export async function verifyAdminPassword(env: Env, submitted: string): Promise<PasswordCheck> {
  const trimmed = submitted.trim().slice(0, MAX_ADMIN_PASSWORD);
  const existing = await getAdmin(env);
  if (!existing) return { status: "unset" };
  if (!trimmed) return { status: "wrong" };
  const now = Date.now();
  const reserved = await env.DB.prepare(
    `UPDATE admin SET
       failed_attempts = CASE WHEN locked_until IS NULL THEN failed_attempts + 1 ELSE 1 END,
       locked_until = CASE WHEN locked_until IS NULL AND failed_attempts + 1 >= ?1 THEN ?2 ELSE NULL END
     WHERE id = 1 AND (locked_until IS NULL OR locked_until <= ?3)
     RETURNING *`,
  )
    .bind(ADMIN_MAX_FAILURES, now + ADMIN_LOCKOUT, now)
    .first<AdminRow>();
  if (!reserved) return { status: "locked" };

  if (!(await secretsEqual(await hashAdminPassword(env, trimmed, reserved.password_salt), reserved.password_hash))) {
    return { status: reserved.locked_until ? "locked" : "wrong" };
  }

  await env.DB.prepare("UPDATE admin SET failed_attempts = 0, locked_until = NULL WHERE id = 1 AND password_hash = ?")
    .bind(reserved.password_hash)
    .run();
  return { status: "ok", admin: { ...reserved, failed_attempts: 0, locked_until: null } };
}

export function validateAdminPassword(password: string): string {
  const trimmed = password.trim();
  if (trimmed.length < MIN_ADMIN_PASSWORD) throw new BadRequest(`Password must be at least ${MIN_ADMIN_PASSWORD} characters.`);
  if (trimmed.length > MAX_ADMIN_PASSWORD) throw new BadRequest("Password is too long.");
  return trimmed;
}

/**
 * Saves a new admin password conditionally:
 * - `expectedHash === null`: initial setup, fails if another request already created the row.
 * - `expectedHash === string`: password change/reset, fails if the row changed concurrently.
 * Returns `null` on a concurrent conflict.
 */
export async function saveAdminPassword(env: Env, rawPassword: string, expectedHash: string | null): Promise<AdminRow | null> {
  const password = validateAdminPassword(rawPassword);
  const salt = randomString(24);
  const hash = await hashAdminPassword(env, password, salt);
  const now = Date.now();
  if (expectedHash === null) {
    return env.DB.prepare(
      `INSERT OR IGNORE INTO admin (id, password_hash, password_salt, failed_attempts, locked_until, updated_at)
       VALUES (1, ?, ?, 0, NULL, ?) RETURNING *`,
    )
      .bind(hash, salt, now)
      .first<AdminRow>();
  }
  return env.DB.prepare(
    `UPDATE admin
     SET password_hash = ?, password_salt = ?, failed_attempts = 0, locked_until = NULL, updated_at = ?
     WHERE id = 1 AND password_hash = ?
     RETURNING *`,
  )
    .bind(hash, salt, now, expectedHash)
    .first<AdminRow>();
}

export type AdminLinkPurpose = "setup" | "login";

/** Creates a 256-bit, short-lived, single-use link bound to the current token and password state. */
export async function createAdminLink(env: Env, origin: string, purpose: AdminLinkPurpose): Promise<{ url: string; expires_at: number }> {
  const now = Date.now();
  const expiresAt = now + (purpose === "setup" ? SETUP_LINK_TTL : LOGIN_LINK_TTL);
  const token = randomToken();
  const [hash, scope] = await Promise.all([sha256Hex(token), adminLinkScope(env)]);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM admin_links WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO admin_links (token_hash, scope_hash, purpose, expires_at) VALUES (?, ?, ?, ?)").bind(
      hash,
      scope,
      purpose,
      expiresAt,
    ),
  ]);
  return { url: `${origin}/admin/enter/${token}`, expires_at: expiresAt };
}

/** Checks a one-time link without consuming it (safe for GET requests and link previewers). */
export async function peekAdminLink(env: Env, token: string): Promise<AdminLinkPurpose | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const [hash, scope] = await Promise.all([sha256Hex(token), adminLinkScope(env)]);
  const row = await env.DB.prepare("SELECT purpose FROM admin_links WHERE token_hash = ? AND scope_hash = ? AND expires_at > ?")
    .bind(hash, scope, Date.now())
    .first<{ purpose: AdminLinkPurpose }>();
  return row?.purpose ?? null;
}

/** Atomically consumes a one-time link on POST, verifying it still matches the current credential scope. */
export async function consumeAdminLink(
  env: Env,
  token: string,
  admin?: AdminRow | null,
): Promise<AdminLinkPurpose | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const [hash, scope] = await Promise.all([sha256Hex(token), adminLinkScope(env, admin)]);
  const row = await env.DB.prepare("DELETE FROM admin_links WHERE token_hash = ? AND scope_hash = ? AND expires_at > ? RETURNING purpose")
    .bind(hash, scope, Date.now())
    .first<{ purpose: AdminLinkPurpose }>();
  return row?.purpose ?? null;
}

export async function verifyAdminCsrf(request: Request, url: URL, session: AdminSession, form: FormData): Promise<boolean> {
  if (!isSameOriginPost(request, url)) return false;
  const token = form.get("_csrf");
  return typeof token === "string" && secretsEqual(token, session.csrf);
}

export interface SiteSettingsRow {
  owner_name: string | null;
  owner_first_name: string | null;
  owner_url: string | null;
}

/** Merges any profile overrides saved in /admin/settings on top of Worker env vars. */
export async function withSiteSettings<T extends Env>(env: T): Promise<T> {
  const row = await env.DB.prepare("SELECT owner_name, owner_first_name, owner_url FROM site_settings WHERE id = 1").first<SiteSettingsRow>();
  if (!row) return env;
  return {
    ...env,
    OWNER_NAME: row.owner_name ?? env.OWNER_NAME,
    OWNER_FIRST_NAME: row.owner_first_name ?? env.OWNER_FIRST_NAME,
    OWNER_URL: row.owner_url ?? env.OWNER_URL,
  };
}

export async function saveSiteProfile(
  env: Env,
  input: { ownerName: string; ownerFirstName: string; ownerUrl: string },
): Promise<{ ownerName: string; ownerFirstName: string; ownerUrl: string }> {
  const ownerName = input.ownerName.trim().slice(0, 100);
  if (!ownerName) throw new BadRequest("Display name is required.");
  const ownerFirstName = (input.ownerFirstName.trim() || ownerName.split(/\s+/)[0] || ownerName).slice(0, 60);
  let ownerUrl = input.ownerUrl.trim().slice(0, 300);
  if (ownerUrl) {
    const parsed = URL.parse(ownerUrl.includes("://") ? ownerUrl : `https://${ownerUrl}`);
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
      throw new BadRequest("Website must be a valid http or https address.");
    }
    ownerUrl = parsed.href;
  }
  await env.DB.prepare(
    `INSERT INTO site_settings (id, owner_name, owner_first_name, owner_url, updated_at)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       owner_name = excluded.owner_name,
       owner_first_name = excluded.owner_first_name,
       owner_url = excluded.owner_url,
       updated_at = excluded.updated_at`,
  )
    .bind(ownerName, ownerFirstName, ownerUrl, Date.now())
    .run();
  return { ownerName, ownerFirstName, ownerUrl };
}

/** Ensures redirects stay strictly on this origin, rejecting control characters and protocol-relative tricks. */
export function safeReturnPath(value: string | null | undefined, origin: string, fallback = "/admin"): string {
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return fallback;
  const resolved = URL.parse(value, origin);
  if (!resolved || resolved.origin !== origin || !resolved.pathname.startsWith("/") || resolved.pathname.startsWith("//")) return fallback;
  return `${resolved.pathname}${resolved.search}`;
}
