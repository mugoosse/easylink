/** The token-protected API behind the `easylink` command. */
import { createAdminLink, getAdmin } from "./admin-auth";
import { stats } from "./analytics";
import { secretsEqual } from "./crypto";
import { BadRequest, createShare, listShares, MAX_DOC, MIME_TYPE, present, updateShare } from "./manage";
import { ATTACHMENT_NAME, attachmentKey, contentKey, deleteShare, getShare, ID_PATTERN, VERSION_PATTERN } from "./shares";

const MAX_UPLOAD = 95 * 1024 * 1024; // Cloudflare rejects request bodies over 100 MB.

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("expected a JSON object");
  return body as Record<string, unknown>;
}

async function store(request: Request, env: Env, id: string, key: string, limit: number, contentType: string): Promise<Response> {
  const header = request.headers.get("content-length") ?? "";
  if (!/^\d+$/.test(header)) throw new BadRequest("a content-length is required", 411);
  const length = Number(header);
  if (length > limit) throw new BadRequest(`larger than the ${Math.round(limit / 1024 / 1024)} MB limit`, 413);
  // Only when nothing is there yet, so content that is live cannot be replaced behind its share's back.
  const stored = await env.FILES.put(key, request.body ?? "", { httpMetadata: { contentType }, onlyIf: new Headers({ "if-none-match": "*" }) });
  if (!stored) throw new BadRequest("this version already has that file", 409);
  if (!(await getShare(env, id))) {
    // Deleted during the upload, so its clean-up may have missed this file.
    await env.FILES.delete(key);
    return json({ error: "not found" }, 404);
  }
  return json({ stored: key });
}

async function route(request: Request, env: Env, url: URL): Promise<Response> {
  const { method } = request;
  if (url.pathname === "/api/admin/link") {
    if (method !== "POST") return json({ error: "method not allowed" }, 405);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const purpose = body?.purpose === "setup" ? "setup" : body?.purpose === undefined || body?.purpose === "login" ? "login" : null;
    if (!purpose) throw new BadRequest("purpose must be setup or login");
    if (body?.only_if_unset === true && (await getAdmin(env)) !== null) {
      return json({ setup: false, admin_url: `${url.origin}/admin` });
    }
    const created = await createAdminLink(env, url.origin, purpose);
    return json({ setup: purpose === "setup", admin_url: `${url.origin}/admin`, ...created }, 201);
  }
  if (url.pathname === "/api/shares") {
    if (method === "GET") return json({ shares: await listShares(env, url.origin) });
    if (method === "POST") return json(await createShare(env, url.origin, await readJson(request)), 201);
  }

  const match = new RegExp(`^/api/shares/(${ID_PATTERN})(?:/(stats|v/(${VERSION_PATTERN})/(?:content|a/(${ATTACHMENT_NAME}))))?$`).exec(url.pathname);
  const share = match?.[1] ? await getShare(env, match[1]) : null;
  if (!match || !share) return json({ error: "not found" }, 404);
  const [, id = "", action, version, attachment] = match;

  if (!action) {
    if (method === "GET") return json(present(url.origin, share));
    if (method === "PATCH") {
      const updated = await updateShare(env, url.origin, id, await readJson(request));
      return updated ? json(updated) : json({ error: "not found" }, 404);
    }
    if (method === "DELETE") {
      await deleteShare(env, id);
      return json({ deleted: id });
    }
  } else if (action === "stats" && method === "GET") {
    return json({ share: present(url.origin, share), ...(await stats(env, id)) });
  } else if (version && method === "PUT") {
    if (version === share.version) throw new BadRequest("this version is already live", 409);
    if (!attachment) return store(request, env, id, contentKey({ id, version }), share.kind === "doc" ? MAX_DOC : MAX_UPLOAD, share.content_type);
    const type = (request.headers.get("content-type") ?? "").toLowerCase();
    if (!MIME_TYPE.test(type)) throw new BadRequest("content-type is invalid");
    return store(request, env, id, attachmentKey({ id, version }, attachment), MAX_UPLOAD, type);
  }
  return json({ error: "method not allowed" }, 405);
}

export async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!env.API_TOKEN || !(await secretsEqual(token, env.API_TOKEN))) return json({ error: "unauthorized" }, 401);
  try {
    return await route(request, env, url);
  } catch (error) {
    if (error instanceof BadRequest) return json({ error: error.message }, error.status);
    throw error;
  }
}
