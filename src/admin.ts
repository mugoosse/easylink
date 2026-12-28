/** Routes for the owner dashboard (/admin), login, one-time links, and share management. */
import {
  consumeAdminLink,
  getAdmin,
  getAdminSession,
  issueAdminSession,
  peekAdminLink,
  safeReturnPath,
  saveAdminPassword,
  saveSiteProfile,
  validateAdminPassword,
  verifyAdminCsrf,
  verifyAdminPassword,
  withSiteSettings,
} from "./admin-auth";
import {
  adminConnectPage,
  adminDashboardPage,
  adminEnterLoginPage,
  adminLinkInvalidPage,
  adminLoginPage,
  adminSettingsPage,
  adminShareDetailPage,
  adminSetupPasswordPage,
} from "./admin-pages";
import { stats } from "./analytics";
import { disconnectApp, listConnectedApps } from "./connect";
import { clearAdminCookie, isSameOriginPost, secretsEqual } from "./crypto";
import {
  BadRequest,
  getDefaultExpiry,
  listAdminShares,
  parseExpiry,
  saveDefaultExpiry,
  updateShare,
} from "./manage";
import { gonePage } from "./pages";
import { baseHeaders, html } from "./public";
import { deleteShare, getShare, ID_PATTERN, shareUrl } from "./shares";

export const isAdminPath = (path: string) => path === "/admin" || path.startsWith("/admin/");

/** Same-origin referrer policy so browsers send the real Origin header on admin form POSTs instead of Origin: null. */
const adminHtml = (body: string, status = 200) => html(body, status, { "referrer-policy": "same-origin" });

const redirect = (location: string, cookie?: string) =>
  new Response(null, {
    status: 303,
    headers: { ...baseHeaders, location, ...(cookie ? { "set-cookie": cookie } : {}) },
  });

const readForm = async (request: Request) => request.formData().catch(() => new FormData());
const field = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
};

async function handleLogin(request: Request, env: Env, url: URL): Promise<Response> {
  const admin = await getAdmin(env);
  const hasPassword = admin !== null;
  if (request.method === "GET") {
    const next = safeReturnPath(url.searchParams.get("next"), url.origin, "/admin");
    const existing = await getAdminSession(request, env);
    if (existing) return redirect(next);
    return adminHtml(adminLoginPage(env, url.host, { hasPassword, next: url.searchParams.has("next") ? next : undefined }));
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "GET, POST" } });
  if (!isSameOriginPost(request, url)) return new Response("Forbidden", { status: 403, headers: baseHeaders });

  const form = await readForm(request);
  const secret = field(form, "secret");
  const next = safeReturnPath(field(form, "next"), url.origin, "/admin");

  if (!hasPassword) {
    if (!env.API_TOKEN || !(await secretsEqual(secret, env.API_TOKEN))) {
      return adminHtml(adminLoginPage(env, url.host, { hasPassword: false, next, error: "wrong" }), 401);
    }
    const cookie = await issueAdminSession(env, null);
    return redirect("/admin/setup", cookie);
  }

  const check = await verifyAdminPassword(env, secret);
  if (check.status === "locked") return adminHtml(adminLoginPage(env, url.host, { hasPassword: true, next, error: "locked" }), 429);
  if (check.status !== "ok") return adminHtml(adminLoginPage(env, url.host, { hasPassword: true, next, error: "wrong" }), 401);

  const cookie = await issueAdminSession(env, check.admin);
  return redirect(next, cookie);
}

async function handleEnter(request: Request, env: Env, url: URL, token: string): Promise<Response> {
  const action = `/admin/enter/${encodeURIComponent(token)}`;
  if (request.method === "GET") {
    const purpose = await peekAdminLink(env, token);
    if (!purpose) return adminHtml(adminLinkInvalidPage(env, url.host), 410);
    if (purpose === "setup") {
      return adminHtml(
        adminSetupPasswordPage(env, url.host, {
          action,
          heading: "Set your admin password",
          intro: "Choose a password for your Easylink dashboard. Next, you can connect Claude, ChatGPT, or Gemini in one click.",
        }),
      );
    }
    return adminHtml(adminEnterLoginPage(env, url.host, action));
  }

  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "GET, POST" } });
  if (!isSameOriginPost(request, url)) return new Response("Forbidden", { status: 403, headers: baseHeaders });

  const purpose = await peekAdminLink(env, token);
  if (!purpose) return adminHtml(adminLinkInvalidPage(env, url.host), 410);

  if (purpose === "setup") {
    const form = await readForm(request);
    const password = field(form, "password");
    const confirm = field(form, "confirm");
    if (password !== confirm) {
      return adminHtml(
        adminSetupPasswordPage(env, url.host, {
          action,
          heading: "Set your admin password",
          intro: "Choose a password for your Easylink dashboard. Next, you can connect Claude, ChatGPT, or Gemini in one click.",
          error: "Those two passwords do not match.",
        }),
        400,
      );
    }
    try {
      validateAdminPassword(password);
      const currentAdmin = await getAdmin(env);
      const consumed = await consumeAdminLink(env, token, currentAdmin);
      if (consumed !== "setup") return adminHtml(adminLinkInvalidPage(env, url.host), 410);
      const row = await saveAdminPassword(env, password, currentAdmin?.password_hash ?? null);
      if (!row) return adminHtml(adminLinkInvalidPage(env, url.host), 409);
      const cookie = await issueAdminSession(env, row);
      return redirect("/admin/connect?welcome=1", cookie);
    } catch (error) {
      if (error instanceof BadRequest) {
        return adminHtml(
          adminSetupPasswordPage(env, url.host, {
            action,
            heading: "Set your admin password",
            intro: "Choose a password for your Easylink dashboard. Next, you can connect Claude, ChatGPT, or Gemini in one click.",
            error: error.message,
          }),
          400,
        );
      }
      throw error;
    }
  }

  const currentAdmin = await getAdmin(env);
  const consumed = await consumeAdminLink(env, token, currentAdmin);
  if (!consumed) return adminHtml(adminLinkInvalidPage(env, url.host), 410);
  const cookie = await issueAdminSession(env, currentAdmin);
  return redirect(currentAdmin ? "/admin" : "/admin/setup", cookie);
}

async function handleSetupPassword(request: Request, env: Env, url: URL): Promise<Response> {
  const session = await getAdminSession(request, env);
  if (!session) return redirect("/admin/login");
  if (session.hasPassword) return redirect("/admin/settings");

  if (request.method === "GET") {
    return adminHtml(
      adminSetupPasswordPage(env, url.host, {
        action: "/admin/setup",
        csrf: session.csrf,
        heading: "Choose your admin password",
        intro: "Save a password for your dashboard so you will not need to paste your access token again.",
      }),
    );
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "GET, POST" } });
  const form = await readForm(request);
  if (!(await verifyAdminCsrf(request, url, session, form))) return new Response("Forbidden", { status: 403, headers: baseHeaders });

  const password = field(form, "password");
  const confirm = field(form, "confirm");
  if (password !== confirm) {
    return adminHtml(
      adminSetupPasswordPage(env, url.host, {
        action: "/admin/setup",
        csrf: session.csrf,
        heading: "Choose your admin password",
        intro: "Save a password for your dashboard so you will not need to paste your access token again.",
        error: "Those two passwords do not match.",
      }),
      400,
    );
  }
  try {
    const row = await saveAdminPassword(env, password, null);
    if (!row) {
      return adminHtml(
        adminSetupPasswordPage(env, url.host, {
          action: "/admin/setup",
          csrf: session.csrf,
          heading: "Choose your admin password",
          intro: "Save a password for your dashboard so you will not need to paste your access token again.",
          error: "A password was just set in another window. Sign in with it instead.",
        }),
        409,
      );
    }
    const cookie = await issueAdminSession(env, row);
    return redirect("/admin/connect?welcome=1", cookie);
  } catch (error) {
    if (error instanceof BadRequest) {
      return adminHtml(
        adminSetupPasswordPage(env, url.host, {
          action: "/admin/setup",
          csrf: session.csrf,
          heading: "Choose your admin password",
          intro: "Save a password for your dashboard so you will not need to paste your access token again.",
          error: error.message,
        }),
        400,
      );
    }
    throw error;
  }
}

async function handleShareAction(request: Request, env: Env, url: URL, id: string): Promise<Response> {
  const session = await getAdminSession(request, env);
  if (!session) return redirect(`/admin/login?next=${encodeURIComponent(url.pathname)}`);
  const share = await getShare(env, id);
  if (!share || share.ready !== 1) return adminHtml(gonePage(env), 404);

  if (request.method === "GET") {
    const notice = url.searchParams.get("saved") ? "Changes saved." : undefined;
    return adminHtml(adminShareDetailPage(env, url.origin, session, share, await stats(env, id), { notice }));
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "GET, POST" } });

  const form = await readForm(request);
  if (!(await verifyAdminCsrf(request, url, session, form))) return new Response("Forbidden", { status: 403, headers: baseHeaders });

  const action = field(form, "action");
  const returnTo = safeReturnPath(field(form, "return_to"), url.origin, `/admin/links/${id}`);

  if (action === "delete") {
    await deleteShare(env, id);
    return redirect("/admin?deleted=1");
  }

  try {
    if (action === "details") {
      const body: Record<string, unknown> = { title: field(form, "title") };
      if (form.has("description")) body.description = field(form, "description");
      const updated = await updateShare(env, url.origin, id, body);
      if (!updated) return adminHtml(gonePage(env), 404);
      const target = returnTo.startsWith("/admin/") ? `/admin/links/${id}?saved=1` : new URL(updated.url).pathname;
      return redirect(target);
    }

    if (action === "expiry") {
      const preset = field(form, "preset");
      const raw = preset === "custom" ? field(form, "date") : preset;
      const expiresAt = parseExpiry(raw);
      const updated = await updateShare(env, url.origin, id, { expires_at: expiresAt });
      if (!updated) return adminHtml(gonePage(env), 404);
      return redirect(returnTo.startsWith("/admin/") ? `/admin/links/${id}?saved=1` : returnTo);
    }

    if (action === "generate-password") {
      const updated = await updateShare(env, url.origin, id, { password: true });
      const fresh = await getShare(env, id);
      if (!updated || !fresh) return adminHtml(gonePage(env), 404);
      return adminHtml(
        adminShareDetailPage(env, url.origin, session, fresh, await stats(env, id), {
          generatedPassword: updated.password,
        }),
      );
    }

    if (action === "set-password") {
      const updated = await updateShare(env, url.origin, id, { password: field(form, "password") });
      if (!updated) return adminHtml(gonePage(env), 404);
      const target = returnTo.startsWith("/admin/") ? `/admin/links/${id}?saved=1` : new URL(updated.url).pathname;
      return redirect(target);
    }

    if (action === "remove-password") {
      const updated = await updateShare(env, url.origin, id, { password: null });
      if (!updated) return adminHtml(gonePage(env), 404);
      const target = returnTo.startsWith("/admin/")
        ? `/admin/links/${id}?saved=1`
        : new URL(shareUrl(url.origin, { id, slug: updated.slug, password_hash: null })).pathname;
      return redirect(target);
    }

    throw new BadRequest("Unknown action.");
  } catch (error) {
    if (error instanceof BadRequest) {
      return adminHtml(adminShareDetailPage(env, url.origin, session, share, await stats(env, id), { error: error.message }), 400);
    }
    throw error;
  }
}

async function handleSettings(request: Request, env: Env, url: URL): Promise<Response> {
  const session = await getAdminSession(request, env);
  if (!session) return redirect("/admin/login?next=/admin/settings");

  if (request.method === "GET") {
    const saved = url.searchParams.get("saved");
    const notice =
      saved === "profile"
        ? "Site profile updated."
        : saved === "defaults"
          ? "Default link expiry updated."
          : saved
            ? "Password updated. Other browsers have been signed out."
            : undefined;
    return adminHtml(adminSettingsPage(env, url.origin, session, await getDefaultExpiry(env), { notice }));
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "GET, POST" } });

  const form = await readForm(request);
  if (!(await verifyAdminCsrf(request, url, session, form))) return new Response("Forbidden", { status: 403, headers: baseHeaders });

  const action = field(form, "action");
  if (action === "defaults") {
    try {
      await saveDefaultExpiry(env, field(form, "default_expiry"));
      return redirect("/admin/settings?saved=defaults");
    } catch (error) {
      if (error instanceof BadRequest) {
        return adminHtml(adminSettingsPage(env, url.origin, session, await getDefaultExpiry(env), { error: error.message }), 400);
      }
      throw error;
    }
  }
  if (action === "profile") {
    try {
      await saveSiteProfile(env, {
        ownerName: field(form, "owner_name"),
        ownerFirstName: field(form, "owner_first_name"),
        ownerUrl: field(form, "owner_url"),
      });
      return redirect("/admin/settings?saved=profile");
    } catch (error) {
      if (error instanceof BadRequest) {
        return adminHtml(adminSettingsPage(env, url.origin, session, await getDefaultExpiry(env), { error: error.message }), 400);
      }
      throw error;
    }
  }

  const defaultExpiry = await getDefaultExpiry(env);
  if (action !== "password") {
    return adminHtml(adminSettingsPage(env, url.origin, session, defaultExpiry, { error: "Unknown action." }), 400);
  }
  let expectedHash: string | null = null;
  if (session.hasPassword) {
    const current = await verifyAdminPassword(env, field(form, "current"));
    if (current.status === "locked") {
      return adminHtml(
        adminSettingsPage(env, url.origin, session, defaultExpiry, { error: "Too many wrong passwords. Try again in 15 minutes." }),
        429,
      );
    }
    if (current.status !== "ok") {
      return adminHtml(adminSettingsPage(env, url.origin, session, defaultExpiry, { error: "Your current password is not right." }), 401);
    }
    expectedHash = current.admin.password_hash;
  }
  const password = field(form, "password");
  const confirm = field(form, "confirm");
  if (password !== confirm) {
    return adminHtml(adminSettingsPage(env, url.origin, session, defaultExpiry, { error: "Those two passwords do not match." }), 400);
  }
  try {
    const row = await saveAdminPassword(env, password, expectedHash);
    if (!row) {
      return adminHtml(
        adminSettingsPage(env, url.origin, session, defaultExpiry, {
          error: "The password was changed at the same moment. Sign in again and retry.",
        }),
        409,
      );
    }
    const cookie = await issueAdminSession(env, row);
    return redirect("/admin/settings?saved=1", cookie);
  } catch (error) {
    if (error instanceof BadRequest) return adminHtml(adminSettingsPage(env, url.origin, session, defaultExpiry, { error: error.message }), 400);
    throw error;
  }
}

export async function handleAdmin(request: Request, rawEnv: Env, url: URL): Promise<Response> {
  const env = await withSiteSettings(rawEnv);
  const path = url.pathname;
  if (path === "/admin/login") return handleLogin(request, env, url);
  if (path === "/admin/setup") return handleSetupPassword(request, env, url);

  const enterMatch = /^\/admin\/enter\/([A-Za-z0-9_-]{1,128})$/.exec(path);
  if (enterMatch?.[1]) return handleEnter(request, env, url, enterMatch[1]);

  if (path === "/admin/logout") {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "POST" } });
    if (!isSameOriginPost(request, url)) return new Response("Forbidden", { status: 403, headers: baseHeaders });
    const session = await getAdminSession(request, env);
    if (!session) return redirect("/admin/login");
    const form = await readForm(request);
    if (!(await verifyAdminCsrf(request, url, session, form))) return new Response("Forbidden", { status: 403, headers: baseHeaders });
    return redirect("/admin/login", clearAdminCookie());
  }

  const shareMatch = new RegExp(`^/admin/links/(${ID_PATTERN})$`).exec(path);
  if (shareMatch?.[1]) return handleShareAction(request, env, url, shareMatch[1]);

  if (path === "/admin/settings") return handleSettings(request, env, url);

  const session = await getAdminSession(request, env);
  if (!session) {
    const target = path === "/admin" ? "/admin/login" : `/admin/login?next=${encodeURIComponent(path + url.search)}`;
    return redirect(target);
  }

  if (path === "/admin" || path === "/admin/") {
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "GET" } });
    const notice = url.searchParams.get("deleted") ? "Link deleted permanently." : undefined;
    return adminHtml(adminDashboardPage(env, url.origin, session, await listAdminShares(env, url.origin), { notice }));
  }

  if (path === "/admin/connect") {
    if (request.method === "GET") {
      const apps = await listConnectedApps(env, url.origin);
      const notice = url.searchParams.get("disconnected") ? "App disconnected." : undefined;
      return adminHtml(adminConnectPage(env, url.origin, session, apps, { welcome: url.searchParams.get("welcome") === "1", notice }));
    }
    if (request.method === "POST") {
      const form = await readForm(request);
      if (!(await verifyAdminCsrf(request, url, session, form))) return new Response("Forbidden", { status: 403, headers: baseHeaders });
      const grantId = field(form, "grant_id");
      if (grantId) await disconnectApp(env, url.origin, grantId);
      return redirect("/admin/connect?disconnected=1");
    }
    return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "GET, POST" } });
  }

  return adminHtml(gonePage(env), 404);
}
