import { getAdminSession, withSiteSettings } from "./admin-auth";
import { ownerBarHtml } from "./admin-pages";
import { type EventKind, record, stats } from "./analytics";
import { hashPassword, hasUnlockCookie, secretsEqual, unlockCookie } from "./crypto";
import { renderMarkdown } from "./markdown";
import { docPage, filePage, gatePage, gonePage, homePage, ownerHtmlPage } from "./pages";
import { ATTACHMENT_NAME, attachmentKey, contentKey, getShare, ID_PATTERN, isLive, mediaSizes, type Share } from "./shares";

const MAX_FAILURES = 5;
const LOCKOUT = 15 * 60 * 1000;

// Inline styles are for table alignment; docs cannot carry raw HTML.
/** For the page that connects an app. It leaves out `form-action`, which would also block the redirect back to the app. */
export const CONNECT_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' https: data:; media-src 'self' https:; base-uri 'none'; frame-ancestors 'none'";
const PAGE_CSP = `${CONNECT_CSP}; form-action 'self'`;
const OWNER_FRAME_CSP = `${PAGE_CSP}; frame-src 'self'`;
/** A shared HTML page runs its own scripts, but in an opaque origin: no access to this site's cookies or other links. */
const SANDBOX_DIRECTIVE = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads";
const SANDBOX_CSP = `${SANDBOX_DIRECTIVE}; frame-ancestors 'none'`;
const OWNER_SANDBOX_CSP = `${SANDBOX_DIRECTIVE} allow-top-navigation-by-user-activation; frame-ancestors 'self'`;
const RAW_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

export const baseHeaders = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive, noai, noimageai",
};

export const html = (body: string, status = 200, extra: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: { ...baseHeaders, "content-type": "text/html; charset=utf-8", "content-security-policy": PAGE_CSP, ...extra },
  });

/** The single byte range asked for, clipped to the object. `null` means the range cannot be satisfied. */
function parseRange(header: string | null, size: number): { offset: number; length: number } | null | undefined {
  const [, first = "", last = ""] = /^bytes=(\d*)-(\d*)$/.exec(header ?? "") ?? [];
  if (!first && !last) return undefined; // Absent, malformed or multi-part: the whole object is a valid answer.
  const offset = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return offset > end ? null : { offset, length: end - offset + 1 };
}

/** Streams an R2 object, with byte ranges so video can seek and downloads can resume. */
async function serveObject(request: Request, env: Env, key: string, headers: (type: string) => Record<string, string>): Promise<Response> {
  let header = request.headers.get("range");
  const bodyless = request.method === "HEAD";
  // A range has to be checked against the size first; a plain download reads once.
  let object: R2Object | R2ObjectBody | null = header || bodyless ? await env.FILES.head(key) : await env.FILES.get(key);
  if (!object) return html(gonePage(env), 404);
  const { size } = object;
  // A download resumed after an update starts over instead of joining two versions.
  const ifRange = request.headers.get("if-range");
  if (ifRange && ifRange !== object.httpEtag) header = null;
  const range = parseRange(header, size);
  if (range === null) return new Response(null, { status: 416, headers: { ...baseHeaders, "content-range": `bytes */${size}` } });
  if (!bodyless && !("body" in object)) object = await env.FILES.get(key, { range });
  if (!object) return html(gonePage(env), 404);

  const out = new Headers({
    ...baseHeaders,
    "accept-ranges": "bytes",
    "content-length": String(range?.length ?? size),
    etag: object.httpEtag,
    ...headers(object.httpMetadata?.contentType ?? ""),
  });
  if (range) out.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${size}`);
  return new Response("body" in object ? object.body : null, { status: range ? 206 : 200, headers: out });
}

const attachmentHeader = (filename: string) =>
  `attachment; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;

const isMedia = (type: string) => /^(image|video|audio)\//.test(type);

async function unlock(request: Request, env: Env, ctx: ExecutionContext, share: Share, skipAnalytics: boolean): Promise<Response> {
  if (!share.password_hash || !share.password_salt) {
    return new Response(null, { status: 303, headers: { ...baseHeaders, location: request.url } });
  }
  const form = await request.formData().catch(() => null);
  const password = form?.get("password");
  const submitted = typeof password === "string" ? password.trim().slice(0, 200) : "";
  if (!submitted) return html(gatePage(env, "wrong"), 401); // Not a guess, so not counted.
  const now = Date.now();

  // Count the attempt before checking it, in one statement, so parallel guesses cannot slip past the limit.
  const reserved = await env.DB.prepare(
    `UPDATE shares SET
       failed_attempts = CASE WHEN locked_until IS NULL THEN failed_attempts + 1 ELSE 1 END,
       locked_until = CASE WHEN locked_until IS NULL AND failed_attempts + 1 >= ?1 THEN ?2 ELSE NULL END
     WHERE id = ?3 AND (locked_until IS NULL OR locked_until <= ?4)
     RETURNING locked_until`,
  )
    .bind(MAX_FAILURES, now + LOCKOUT, share.id, now)
    .first<{ locked_until: number | null }>();
  if (!reserved) return html(gatePage(env, "locked"), 429);

  if (!(await secretsEqual(await hashPassword(submitted, share.password_salt), share.password_hash))) {
    if (!skipAnalytics) ctx.waitUntil(record(env, request, share.id, "unlock_failed"));
    return reserved.locked_until ? html(gatePage(env, "locked"), 429) : html(gatePage(env, "wrong"), 401);
  }

  await env.DB.prepare("UPDATE shares SET failed_attempts = 0, locked_until = NULL WHERE id = ? AND password_hash = ?")
    .bind(share.id, share.password_hash)
    .run();
  if (!skipAnalytics) ctx.waitUntil(record(env, request, share.id, "unlock"));
  return new Response(null, {
    status: 303,
    headers: {
      ...baseHeaders,
      location: request.url,
      "set-cookie": await unlockCookie(env.SIGNING_SECRET, share.id, share.password_hash),
    },
  });
}

export async function handlePublic(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  if (!["GET", "HEAD", "POST"].includes(request.method)) {
    return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "GET, HEAD, POST" } });
  }
  // Lets setup see that a domain has reached this site, before it trusts the domain with the token.
  if (url.pathname === "/.well-known/easylink") return Response.json({ site: env.SITE_ID }, { headers: baseHeaders });
  env = await withSiteSettings(env);
  if (url.pathname === "/" && request.method !== "POST") return html(homePage(env));
  // The slug after the ID is decoration: /abc and /abc-any-title are the same link.
  const match = new RegExp(`^/(${ID_PATTERN})(?:-[a-z0-9-]*|/a/(${ATTACHMENT_NAME}))?$`).exec(url.pathname);
  const share = match?.[1] ? await getShare(env, match[1]) : null;
  const attachment = match?.[2];
  const adminSession = match && share ? await getAdminSession(request, env) : null;
  const visitorPreview = url.searchParams.get("as") === "visitor";
  const asOwner = Boolean(adminSession && !visitorPreview);

  if (!match || !share || !isLive(share)) {
    // Let a signed-in owner jump straight to an expired share's management page to extend or delete it.
    if (match && share && share.ready === 1 && !attachment && asOwner && request.method === "GET") {
      return new Response(null, { status: 303, headers: { ...baseHeaders, location: `/admin/links/${share.id}` } });
    }
    return html(gonePage(env), 404);
  }

  if (request.method === "POST") return attachment ? html(gonePage(env), 404) : unlock(request, env, ctx, share, Boolean(adminSession));

  /** Counts a page or file that was really served, skipping the signed-in owner's own visits. */
  const tracked = (kind: EventKind, response: Response) => {
    if (!adminSession && request.method === "GET" && (response.ok || kind === "gate")) ctx.waitUntil(record(env, request, share.id, kind));
    return response;
  };
  if (share.password_hash && !asOwner && !(await hasUnlockCookie(request, env.SIGNING_SECRET, share.id, share.password_hash))) {
    const gate = html(gatePage(env), 401);
    return attachment ? gate : tracked("gate", gate);
  }

  if (attachment) {
    return serveObject(request, env, attachmentKey(share, attachment), (type) => ({
      "content-type": isMedia(type) ? type : "application/octet-stream",
      "content-security-policy": RAW_CSP,
    }));
  }

  const key = contentKey(share);
  if (url.searchParams.has("dl")) {
    const response = await serveObject(request, env, key, () => ({
      "content-type": share.content_type,
      "content-disposition": attachmentHeader(share.filename),
      "content-security-policy": RAW_CSP,
    }));
    // A resumed download asks for later ranges; only the start counts.
    return /^(bytes=0-.*)?$/.test(request.headers.get("range") ?? "") ? tracked("download", response) : response;
  }

  const ownerBar = () => (asOwner ? stats(env, share.id).then((data) => ownerBarHtml(url.origin, adminSession!, share, data)) : Promise.resolve(""));
  // Pages carrying inline owner forms need same-origin referrer policy so form POSTs send the real Origin header.
  const ownerExtra: Record<string, string> = asOwner ? { "referrer-policy": "same-origin" } : {};

  if (share.kind === "file") {
    const isPdf = share.content_type === "application/pdf";
    if (url.searchParams.has("raw") && (isPdf || isMedia(share.content_type))) {
      // Browsers refuse to open a PDF in a sandboxed page.
      const csp: Record<string, string> = isPdf ? {} : { "content-security-policy": RAW_CSP };
      return serveObject(request, env, key, () => ({ "content-type": share.content_type, ...csp }));
    }
    return tracked("view", html(filePage(env, url.origin, share, await ownerBar()), 200, ownerExtra));
  }

  if (share.kind === "page" && asOwner && !url.searchParams.has("frame")) {
    const frameParams = new URLSearchParams(url.searchParams);
    frameParams.set("frame", "1");
    return html(ownerHtmlPage(env, share, await ownerBar(), `${url.pathname}?${frameParams}`), 200, {
      ...ownerExtra,
      "content-security-policy": OWNER_FRAME_CSP,
    });
  }

  const source = await env.FILES.get(key);
  if (!source) return html(gonePage(env), 404);
  if (share.kind === "page") {
    const isOwnerFrame = asOwner && url.searchParams.has("frame");
    const response = new Response(source.body, {
      headers: {
        ...baseHeaders,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": isOwnerFrame ? OWNER_SANDBOX_CSP : SANDBOX_CSP,
      },
    });
    if (isOwnerFrame) {
      // Rewrite non-fragment links without a target so user clicks navigate the top window instead of breaking inside the sandboxed frame.
      return new HTMLRewriter()
        .on("a[href]", {
          element(el) {
            const href = (el.getAttribute("href") ?? "").trim();
            if (href && !href.startsWith("#") && !el.getAttribute("target")) el.setAttribute("target", "_top");
          },
        })
        .transform(response);
    }
    return tracked("view", response);
  }
  return tracked(
    "view",
    html(docPage(env, url.origin, share, renderMarkdown(await source.text(), share.id, share.title, mediaSizes(share)), await ownerBar()), 200, ownerExtra),
  );
}
