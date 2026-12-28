import { ID_LENGTH } from "./crypto";

export interface Share {
  id: string;
  slug: string;
  kind: "doc" | "page" | "file";
  title: string;
  description: string;
  filename: string;
  content_type: string;
  size: number;
  ready: number;
  version: string;
  deleted: number;
  /** JSON, see `mediaSizes`. */
  dimensions: string;
  password_hash: string | null;
  password_salt: string | null;
  failed_attempts: number;
  locked_until: number | null;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
}

/** One upload of a share. A version never changes once it is served: an update uploads a new one, then switches. */
type Version = Pick<Share, "id" | "version">;
export const versionPrefix = ({ id, version }: Version) => `${id}/${version}/`;
export const contentKey = (share: Version) => `${versionPrefix(share)}content`;
export const attachmentKey = (share: Version, name: string) => `${versionPrefix(share)}a/${name}`;
export const ID_PATTERN = `[a-z0-9]{${ID_LENGTH}}`;
export const VERSION_PATTERN = "[a-f0-9]{16}";
export const ATTACHMENT_NAME = "[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}";

/** Display size of the media in a share, by attachment name. The empty name is the shared file itself. */
export type Sizes = Partial<Record<string, [width: number, height: number]>>;
export const mediaSizes = (share: Share): Sizes => JSON.parse(share.dimensions);

const DAY = 24 * 60 * 60 * 1000;
/** Expired content is kept this long, so an expired link can still be extended. */
const GRACE = 30 * DAY;

export const getShare = (env: Env, id: string) =>
  env.DB.prepare("SELECT * FROM shares WHERE id = ? AND deleted = 0").bind(id).first<Share>();

export const isLive = (share: Share | null): share is Share =>
  share !== null && share.ready === 1 && (share.expires_at === null || share.expires_at > Date.now());

/** The slug names the content, so a protected link leaves it out. */
export function shareUrl(origin: string, share: Pick<Share, "id" | "slug" | "password_hash">): string {
  return `${origin}/${share.id}${share.slug && !share.password_hash ? `-${share.slug}` : ""}`;
}

/** Deletes the files under a prefix that `when` picks, or all of them. */
export async function deleteFiles(env: Env, prefix: string, when: (file: R2Object) => boolean = () => true): Promise<void> {
  let cursor: string | undefined;
  do {
    const listed = await env.FILES.list({ prefix, cursor });
    const keys = listed.objects.filter(when).map((file) => file.key);
    if (keys.length) await env.FILES.delete(keys);
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
}

/** After a switch to `share`'s version: removes the one it replaced, and uploads that never went live. A newer upload may still be on its way in. */
export async function deleteOldVersions(env: Env, share: Version, replaced: string): Promise<void> {
  const [live, old] = [versionPrefix(share), versionPrefix({ id: share.id, version: replaced })];
  const abandoned = Date.now() - DAY;
  await deleteFiles(env, `${share.id}/`, ({ key, uploaded }) => !key.startsWith(live) && (key.startsWith(old) || uploaded.getTime() < abandoned));
}

/** Takes the link down first; the row goes last, so a failed file cleanup is retried by the daily job. */
export async function deleteShare(env: Env, id: string): Promise<void> {
  await env.DB.prepare("UPDATE shares SET deleted = 1 WHERE id = ?").bind(id).run();
  await deleteFiles(env, `${id}/`);
  await env.DB.prepare("DELETE FROM shares WHERE id = ?").bind(id).run(); // Its events go with it.
}

/** Daily: long-expired shares, plus uploads and deletes that never finished. */
export async function cleanUp(env: Env): Promise<void> {
  const now = Date.now();
  await env.DB.prepare("DELETE FROM admin_links WHERE expires_at <= ?").bind(now).run();
  // Marked in one statement, so a share renewed a moment earlier is not caught by a stale list.
  await env.DB.prepare("UPDATE shares SET deleted = 1 WHERE expires_at < ? OR (ready = 0 AND updated_at < ?)")
    .bind(now - GRACE, now - DAY)
    .run();
  const { results } = await env.DB.prepare("SELECT id FROM shares WHERE deleted = 1 LIMIT 200").all<{ id: string }>();
  let deleted = 0;
  for (const { id } of results) {
    try {
      await deleteShare(env, id);
      deleted++;
    } catch (error) {
      console.error(JSON.stringify({ message: "share not cleaned up", id, error: String(error) }));
    }
  }
  console.log(JSON.stringify({ message: "clean-up finished", deleted, found: results.length }));
}
