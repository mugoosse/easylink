/** What the owner can do with shares. Used by the CLI's API and by the MCP tools. */
import { generatePassword, hashPassword, ID_LENGTH, randomString } from "./crypto";
import { ATTACHMENT_NAME, contentKey, deleteOldVersions, getShare, type Share, shareUrl, VERSION_PATTERN } from "./shares";

export const MAX_DOC = 2 * 1024 * 1024;
const MIN_PASSWORD = 6;
const HOUR = 60 * 60 * 1000;
export const MIME_TYPE = /^[\w.+-]+\/[\w.+-]+$/;

export const DEFAULT_EXPIRY_FALLBACK = "7d";
export const DEFAULT_EXPIRY_OPTIONS = [
  { value: "24h", label: "24 hours" },
  { value: "7d", label: "7 days (default)" },
  { value: "30d", label: "30 days" },
  { value: "90d", label: "90 days" },
  { value: "never", label: "Never expire" },
] as const;
const VALID_DEFAULT_EXPIRIES = new Set<string>(DEFAULT_EXPIRY_OPTIONS.map((option) => option.value));

export async function getDefaultExpiry(env: Env): Promise<string> {
  const row = await env.DB.prepare("SELECT default_expiry FROM site_settings WHERE id = 1").first<{ default_expiry: string | null }>();
  const value = row?.default_expiry;
  return value && VALID_DEFAULT_EXPIRIES.has(value) ? value : DEFAULT_EXPIRY_FALLBACK;
}

export async function saveDefaultExpiry(env: Env, value: string): Promise<string> {
  const clean = value.trim();
  if (!VALID_DEFAULT_EXPIRIES.has(clean)) {
    throw new BadRequest("Default expiry must be 24h, 7d, 30d, 90d, or never.");
  }
  await env.DB.prepare(
    `INSERT INTO site_settings (id, default_expiry, updated_at)
     VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       default_expiry = excluded.default_expiry,
       updated_at = excluded.updated_at`,
  )
    .bind(clean, Date.now())
    .run();
  return clean;
}

/** 12h, 7d, 4w, a date (lasts through that day, UTC) or never, as epoch milliseconds. */
export function parseExpiry(value: string, now = Date.now()): number | null {
  if (value === "never") return null;
  const [, amount, unit] = /^(\d{1,5})([hdw])$/.exec(value) ?? [];
  if (amount && unit) return now + Number(amount) * { h: 1, d: 24, w: 168 }[unit as "h" | "d" | "w"] * HOUR;
  const end = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T23:59:59Z`) : Number.NaN;
  // Date.parse rolls 31 February over to March; a real date survives the round trip.
  if (Number.isNaN(end) || !new Date(end).toISOString().startsWith(value)) {
    throw new BadRequest("expires takes 12h, 7d, 4w, a date like 2027-01-31, or never");
  }
  return end;
}

export class BadRequest extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const slugify = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");

/** What the owner sees: everything except the password material. */
export function present(origin: string, share: Share) {
  const { password_hash, password_salt, failed_attempts, ready, version, deleted, dimensions, ...rest } = share;
  return { ...rest, ready: ready === 1, protected: password_hash !== null, url: shareUrl(origin, share) };
}

type Fields = Partial<
  Pick<Share, "slug" | "title" | "description" | "filename" | "content_type" | "expires_at" | "password_hash" | "password_salt">
>;

/** Validates the fields create and update share. Returns the plain password once, for the reply. */
async function readFields(body: Record<string, unknown>): Promise<{ fields: Fields; password?: string }> {
  const fields: Fields = {};
  const text = (name: string, max: number) => {
    const value = body[name];
    if (value === undefined) return undefined;
    if (typeof value !== "string") throw new BadRequest(`${name} must be a string`);
    return value.trim().slice(0, max);
  };

  const title = text("title", 200);
  if (title === "") throw new BadRequest("title is empty");
  if (title) Object.assign(fields, { title, slug: slugify(title) });
  const description = text("description", 300);
  if (description !== undefined) fields.description = description;
  const filename = text("filename", 200);
  if (filename) fields.filename = filename.replace(/[/\\\p{Cc}]/gu, "_");
  const contentType = text("content_type", 100);
  if (contentType !== undefined) {
    if (!MIME_TYPE.test(contentType)) throw new BadRequest("content_type is invalid");
    fields.content_type = contentType.toLowerCase();
  }

  if (body.expires_at !== undefined) {
    const expires = body.expires_at;
    if (expires !== null && !(Number.isSafeInteger(expires) && (expires as number) > Date.now())) {
      throw new BadRequest("expires_at must be null or a future time in epoch milliseconds");
    }
    fields.expires_at = expires as number | null;
  }

  // `true` generates one, a string sets one, `null` removes it.
  let password: string | undefined;
  if (body.password === null) {
    Object.assign(fields, { password_hash: null, password_salt: null });
  } else if (body.password !== undefined) {
    password = body.password === true ? generatePassword() : typeof body.password === "string" ? body.password.trim() : "";
    if (password.length < MIN_PASSWORD) throw new BadRequest(`password must be at least ${MIN_PASSWORD} characters`);
    if (password.length > 200) throw new BadRequest("password is too long");
    const salt = randomString(24);
    Object.assign(fields, { password_hash: await hashPassword(password, salt), password_salt: salt });
  }
  return { fields, password };
}

/** Media sizes come from the CLI. They go into page markup, so only plain numbers pass. */
function readDimensions(value: unknown = {}): string {
  const valid =
    value !== null &&
    typeof value === "object" &&
    Object.entries(value).every(
      ([name, size]) =>
        new RegExp(`^(${ATTACHMENT_NAME})?$`).test(name) &&
        Array.isArray(size) &&
        size.length === 2 &&
        size.every((side) => Number.isSafeInteger(side) && side > 0 && side <= 100_000),
    );
  if (!valid) throw new BadRequest("dimensions are invalid");
  return JSON.stringify(value);
}

export async function createShare(env: Env, origin: string, body: Record<string, unknown>) {
  const { fields, password } = await readFields(body);
  const kind = body.kind;
  if (kind !== "doc" && kind !== "page" && kind !== "file") throw new BadRequest("kind must be doc, page or file");
  if (!fields.title || !fields.filename || !fields.content_type) throw new BadRequest("title, filename and content_type are required");
  const now = Date.now();
  const expiresAt = "expires_at" in fields ? (fields.expires_at ?? null) : parseExpiry(await getDefaultExpiry(env), now);
  const share = await env.DB.prepare(
    `INSERT INTO shares (id, slug, kind, title, description, filename, content_type, password_hash, password_salt, created_at, updated_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  )
    .bind(
      randomString(ID_LENGTH),
      fields.slug ?? "",
      kind,
      fields.title,
      fields.description ?? "",
      fields.filename,
      fields.content_type,
      fields.password_hash ?? null,
      fields.password_salt ?? null,
      now,
      now,
      expiresAt,
    )
    .first<Share>();
  return { ...present(origin, share!), password };
}

/**
 * Changes everything at once: with `version`, uploaded content goes live together with its password, expiry and title. `null` when the share does not exist.
 * `basedOn` is the version the new content was made from, when the caller read it earlier.
 */
export async function updateShare(env: Env, origin: string, id: string, body: Record<string, unknown>, basedOn?: string) {
  const { fields, password } = await readFields(body);
  const changes: Record<string, string | number | null> = { ...fields, updated_at: Date.now() };
  const { version } = body;
  const before = await getShare(env, id);
  if (!before) return null;
  if (version !== undefined) {
    if (typeof version !== "string" || !new RegExp(`^${VERSION_PATTERN}$`).test(version)) throw new BadRequest("version is invalid");
    const content = await env.FILES.head(contentKey({ id, version }));
    if (!content) throw new BadRequest("this version has no content yet");
    Object.assign(changes, { version, size: content.size, ready: 1, dimensions: readDimensions(body.dimensions) });
  }
  // A new or removed password also clears an old lockout.
  if ("password_hash" in fields) Object.assign(changes, { failed_attempts: 0, locked_until: null });
  // Column names come from readFields, never from the request.
  const share = await env.DB.prepare(`UPDATE shares SET ${Object.keys(changes).map((key) => `${key} = ?`).join(", ")} WHERE id = ? AND deleted = 0${version === undefined ? "" : " AND version = ?"} RETURNING *`)
    .bind(...Object.values(changes), id, ...(version === undefined ? [] : [basedOn ?? before.version]))
    .first<Share>();
  if (!share) {
    // Two switches at once: the second would otherwise undo the first without anyone noticing.
    if (await getShare(env, id)) throw new BadRequest("this link was changed at the same moment, so nothing was saved. Try again", 409);
    return null;
  }
  if (version !== undefined && version !== before.version) {
    // The change is live. Failing now would hide that, and lose a generated password.
    await deleteOldVersions(env, share, before.version).catch((error) =>
      console.error(JSON.stringify({ message: "old version not cleaned up", id, error: String(error) })),
    );
  }
  return { ...present(origin, share), password };
}

export async function listShares(env: Env, origin: string) {
  const { results } = await env.DB.prepare(
    `SELECT s.*, COALESCE(SUM(e.kind = 'view'), 0) AS views, COALESCE(SUM(e.kind = 'download'), 0) AS downloads
     FROM shares s LEFT JOIN events e ON e.share_id = s.id AND e.bot = 0
     WHERE s.ready = 1 AND s.deleted = 0 GROUP BY s.id ORDER BY s.created_at DESC LIMIT 200`,
  ).all<Share & { views: number; downloads: number }>();
  return results.map((share) => ({ ...present(origin, share), views: share.views, downloads: share.downloads }));
}

export type AdminShareSummary = ReturnType<typeof present> & {
  views: number;
  visitors: number;
  downloads: number;
  last_view_at: number | null;
};

export async function listAdminShares(env: Env, origin: string): Promise<AdminShareSummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT s.*,
            COALESCE(SUM(e.kind = 'view'), 0) AS views,
            COUNT(DISTINCT CASE WHEN e.kind = 'view' THEN e.visitor END) AS visitors,
            COALESCE(SUM(e.kind = 'download'), 0) AS downloads,
            MAX(CASE WHEN e.kind = 'view' THEN e.at END) AS last_view_at
     FROM shares s LEFT JOIN events e ON e.share_id = s.id AND e.bot = 0
     WHERE s.ready = 1 AND s.deleted = 0 GROUP BY s.id ORDER BY s.created_at DESC`,
  ).all<Share & { views: number; visitors: number; downloads: number; last_view_at: number | null }>();
  return results.map((share) => ({
    ...present(origin, share),
    views: share.views,
    visitors: share.visitors,
    downloads: share.downloads,
    last_view_at: share.last_view_at,
  }));
}
