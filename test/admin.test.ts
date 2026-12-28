import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { safeReturnPath, saveAdminPassword } from "../src/admin-auth";
import { api, call, ORIGIN, publish } from "./helpers";

const ADMIN_PW = "correct-horse-battery-staple";

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0])
    .filter((pair) => pair?.startsWith("__Host-admin="))
    .join("; ");

const csrfOf = async (response: Response) => /name="_csrf" value="([^"]+)"/.exec(await response.clone().text())?.[1] ?? "";

const mintLink = (body: Record<string, unknown> = { purpose: "setup" }) =>
  call("/api/admin/link", {
    method: "POST",
    headers: { authorization: "Bearer test-token", "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function setupOwner(password = ADMIN_PW): Promise<string> {
  const minted = await mintLink({ purpose: "setup" });
  expect(minted.status).toBe(201);
  const { url } = await minted.json<{ url: string }>();
  const done = await call(new URL(url).pathname, {
    method: "POST",
    body: new URLSearchParams({ password, confirm: password }),
  });
  expect(done.status).toBe(303);
  expect(done.headers.get("location")).toBe("/admin/connect?welcome=1");
  return cookieOf(done);
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM admin"),
    env.DB.prepare("DELETE FROM admin_links"),
    env.DB.prepare("DELETE FROM site_settings"),
  ]);
});

describe("admin onboarding and auth", () => {
  it("mints hashed single-use setup links that survive GET previews and invalid submits", async () => {
    expect((await call("/api/admin/link", { method: "POST" })).status).toBe(401);
    const minted = await mintLink({ purpose: "setup", only_if_unset: true });
    expect(minted.status).toBe(201);
    const { url } = await minted.json<{ url: string; setup: boolean }>();
    const path = new URL(url).pathname;
    const rawToken = path.split("/").pop() ?? "";

    // Database must store only the SHA-256 hash, never the raw token.
    const stored = await env.DB.prepare("SELECT token_hash FROM admin_links").all<{ token_hash: string }>();
    expect(stored.results).toHaveLength(1);
    expect(stored.results[0]?.token_hash).not.toBe(rawToken);

    // GET never consumes the link (safe for link previewers / prefetchers), and sends same-origin referrer policy.
    const preview = await call(path);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("referrer-policy")).toBe("same-origin");
    expect((await call(path)).status).toBe(200);

    // Opaque Origin: null or cross-site Origin is rejected; same-origin Origin succeeds.
    expect((await call(path, { method: "POST", headers: { origin: "null" }, body: new URLSearchParams({ password: ADMIN_PW, confirm: ADMIN_PW }) })).status).toBe(403);

    // Validation errors must not burn the setup link.
    const short = await call(path, { method: "POST", headers: { origin: ORIGIN }, body: new URLSearchParams({ password: "short", confirm: "short" }) });
    expect(short.status).toBe(400);
    const mismatch = await call(path, { method: "POST", headers: { origin: ORIGIN }, body: new URLSearchParams({ password: ADMIN_PW, confirm: "different-password" }) });
    expect(mismatch.status).toBe(400);

    // Valid submit consumes it atomically and signs the owner in.
    const ok = await call(path, { method: "POST", headers: { origin: ORIGIN }, body: new URLSearchParams({ password: ADMIN_PW, confirm: ADMIN_PW }) });
    expect(ok.status).toBe(303);
    expect(ok.headers.get("set-cookie")).toContain("HttpOnly; Secure; SameSite=Lax");
    expect((await call(path)).status).toBe(410);

    // Once set, only_if_unset does not mint a new setup link.
    const second = await mintLink({ purpose: "setup", only_if_unset: true });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ setup: false });
  });

  it("invalidates outstanding setup and login links after setup, password change, and API token rotation", async () => {
    const [linkA, linkB] = await Promise.all([
      (await mintLink({ purpose: "setup" })).json<{ url: string }>(),
      (await mintLink({ purpose: "setup" })).json<{ url: string }>(),
    ]);
    // Using linkA sets the initial password and immediately invalidates linkB.
    const doneA = await call(new URL(linkA.url).pathname, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: new URLSearchParams({ password: ADMIN_PW, confirm: ADMIN_PW }),
    });
    expect(doneA.status).toBe(303);
    const cookie = cookieOf(doneA);
    expect((await call(new URL(linkB.url).pathname)).status).toBe(410);
    expect(
      (
        await call(new URL(linkB.url).pathname, {
          method: "POST",
          headers: { origin: ORIGIN },
          body: new URLSearchParams({ password: "attacker-password-123", confirm: "attacker-password-123" }),
        })
      ).status,
    ).toBe(410);

    // Mint a login link, then change the password: the login link must stop working.
    const loginBeforeChange = await (await mintLink({ purpose: "login" })).json<{ url: string }>();
    const settingsPage = await call("/admin/settings", { headers: { cookie } });
    const csrf = await csrfOf(settingsPage);
    const changed = await call("/admin/settings", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: new URLSearchParams({
        _csrf: csrf,
        action: "password",
        current: ADMIN_PW,
        password: "second-strong-password",
        confirm: "second-strong-password",
      }),
    });
    expect(changed.status).toBe(303);
    expect((await call(new URL(loginBeforeChange.url).pathname, { method: "POST", headers: { origin: ORIGIN } })).status).toBe(410);

    // Mint another login link, then rotate API_TOKEN: it must stop working too.
    const loginBeforeRotate = await (await mintLink({ purpose: "login" })).json<{ url: string }>();
    const settings = env as { API_TOKEN: string };
    settings.API_TOKEN = "rotated-token";
    try {
      expect((await call(new URL(loginBeforeRotate.url).pathname)).status).toBe(410);
      expect((await call(new URL(loginBeforeRotate.url).pathname, { method: "POST", headers: { origin: ORIGIN } })).status).toBe(410);
    } finally {
      settings.API_TOKEN = "test-token";
    }
  });

  it("rejects stale concurrent password saves, open redirects, and cross-site logout", async () => {
    const cookie = await setupOwner();
    // Stale initial insert (row already exists) and stale expectedHash both fail safely.
    expect(await saveAdminPassword(env, "concurrent-pw-1234", null)).toBeNull();
    expect(await saveAdminPassword(env, "concurrent-pw-1234", "stale-hash")).toBeNull();

    // Control-character, dot-segment, and protocol-relative return paths collapse to fallback.
    for (const bad of ["/\t/evil.example", "/\n/evil.example", "/.//evil.example", "/a/..//evil.example", "//evil.example", "/\\evil.example", "https://evil.example"]) {
      expect(safeReturnPath(bad, ORIGIN)).toBe("/admin");
    }
    for (const path of ["/admin/login?next=/%09/evil.example", "/admin/login?next=/.//evil.example"]) {
      const sneaky = await call(path, { headers: { cookie } });
      expect([sneaky.status, sneaky.headers.get("location")]).toEqual([303, "/admin"]);
    }

    // Cross-site POST /admin/logout returns 403 and never clears the cookie; unauthenticated same-origin POST does not emit Set-Cookie.
    const crossLogout = await call("/admin/logout", { method: "POST", headers: { origin: "https://evil.example" } });
    expect(crossLogout.status).toBe(403);
    expect(crossLogout.headers.get("set-cookie")).toBeNull();
    const unauthLogout = await call("/admin/logout", { method: "POST", headers: { origin: ORIGIN } });
    expect(unauthLogout.status).toBe(303);
    expect(unauthLogout.headers.get("set-cookie")).toBeNull();
  });

  it("lets an upgraded site sign in with API_TOKEN then set an owner password", async () => {
    const loginPage = await call("/admin/login");
    expect(await loginPage.text()).toContain("Access token");
    const wrong = await call("/admin/login", { method: "POST", body: new URLSearchParams({ secret: "wrong" }) });
    expect(wrong.status).toBe(401);

    const signedIn = await call("/admin/login", { method: "POST", body: new URLSearchParams({ secret: "test-token" }) });
    expect(signedIn.status).toBe(303);
    expect(signedIn.headers.get("location")).toBe("/admin/setup");
    const oldCookie = cookieOf(signedIn);

    const setupPage = await call("/admin/setup", { headers: { cookie: oldCookie } });
    expect(setupPage.status).toBe(200);
    const csrf = await csrfOf(setupPage);
    const saved = await call("/admin/setup", {
      method: "POST",
      headers: { cookie: oldCookie },
      body: new URLSearchParams({ _csrf: csrf, password: ADMIN_PW, confirm: ADMIN_PW }),
    });
    expect(saved.status).toBe(303);
    const newCookie = cookieOf(saved);
    // Old unset-password session is immediately invalidated.
    expect((await call("/admin", { headers: { cookie: oldCookie } })).status).toBe(303);
    expect((await call("/admin", { headers: { cookie: newCookie } })).status).toBe(200);
  });

  it("enforces atomic 5-try lockout on admin password login and signs out on password or token change", async () => {
    const firstCookie = await setupOwner();

    // 5 parallel wrong guesses lock sign-in.
    const guesses = await Promise.all(
      Array.from({ length: 7 }, () => call("/admin/login", { method: "POST", body: new URLSearchParams({ secret: "wrong-password-123" }) })),
    );
    expect(guesses.filter((r) => r.status === 401)).toHaveLength(4);
    expect(guesses.some((r) => r.status === 429)).toBe(true);
    expect((await call("/admin/login", { method: "POST", body: new URLSearchParams({ secret: ADMIN_PW }) })).status).toBe(429);

    // Unlock and verify sign-in works.
    await env.DB.prepare("UPDATE admin SET locked_until = 1 WHERE id = 1").run();
    const secondLogin = await call("/admin/login", { method: "POST", body: new URLSearchParams({ secret: ADMIN_PW }) });
    expect(secondLogin.status).toBe(303);
    const secondCookie = cookieOf(secondLogin);

    // Changing password invalidates firstCookie and keeps the new session working.
    const settingsPage = await call("/admin/settings", { headers: { cookie: secondCookie } });
    const csrf = await csrfOf(settingsPage);
    const changed = await call("/admin/settings", {
      method: "POST",
      headers: { cookie: secondCookie },
      body: new URLSearchParams({
        _csrf: csrf,
        action: "password",
        current: ADMIN_PW,
        password: "brand-new-secure-password",
        confirm: "brand-new-secure-password",
      }),
    });
    expect(changed.status).toBe(303);
    const thirdCookie = cookieOf(changed);
    expect((await call("/admin", { headers: { cookie: firstCookie } })).status).toBe(303);
    expect((await call("/admin", { headers: { cookie: thirdCookie } })).status).toBe(200);

    // Rotating API_TOKEN immediately ends every browser session AND invalidates the stored admin password.
    const settings = env as { API_TOKEN: string };
    settings.API_TOKEN = "rotated-token";
    try {
      expect((await call("/admin", { headers: { cookie: thirdCookie } })).status).toBe(303);
      expect(
        (
          await call("/admin/login", {
            method: "POST",
            headers: { origin: ORIGIN },
            body: new URLSearchParams({ secret: "brand-new-secure-password" }),
          })
        ).status,
      ).toBe(401);
    } finally {
      settings.API_TOKEN = "test-token";
    }
  });

  it("supports single-use login links without allowing password resets", async () => {
    await setupOwner();
    const minted = await mintLink({ purpose: "login" });
    const { url } = await minted.json<{ url: string }>();
    const path = new URL(url).pathname;

    const get = await call(path);
    expect(get.status).toBe(200);
    expect(await get.text()).toContain("Continue to dashboard");

    const post = await call(path, { method: "POST" });
    expect(post.status).toBe(303);
    expect(post.headers.get("location")).toBe("/admin");
    expect((await call("/admin", { headers: { cookie: cookieOf(post) } })).status).toBe(200);
    expect((await call(path, { method: "POST" })).status).toBe(410);
  });
});

describe("dashboard, CRUD, one-click OAuth, and inline owner bar", () => {
  it("lists shares with analytics, enforces CSRF, and performs full CRUD", async () => {
    const cookie = await setupOwner();
    const { id } = await publish("# Notes\n\nBody text.", { title: "Launch Brief" });
    await call(`/${id}`, { headers: { "cf-connecting-ip": "203.0.113.10", referer: "https://news.example/story" } });

    const dash = await call("/admin", { headers: { cookie } });
    expect(dash.status).toBe(200);
    const dashHtml = await dash.text();
    expect(dashHtml).toContain("Launch Brief");
    expect(dashHtml).toContain(`/admin/links/${id}`);

    const detail = await call(`/admin/links/${id}`, { headers: { cookie } });
    expect(detail.status).toBe(200);
    const csrf = await csrfOf(detail);
    const detailHtml = await detail.text();
    expect(detailHtml).toContain("news.example");

    // Missing CSRF or cross-site Origin is rejected.
    expect((await call(`/admin/links/${id}`, { method: "POST", headers: { cookie }, body: new URLSearchParams({ action: "delete" }) })).status).toBe(403);
    expect(
      (
        await call(`/admin/links/${id}`, {
          method: "POST",
          headers: { cookie, origin: "https://evil.example" },
          body: new URLSearchParams({ _csrf: csrf, action: "delete" }),
        })
      ).status,
    ).toBe(403);

    // Update title & description.
    const edited = await call(`/admin/links/${id}`, {
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ _csrf: csrf, action: "details", title: "Updated Brief", description: "Fresh summary" }),
    });
    expect(edited.status).toBe(303);

    // Update expiry.
    const exp = await call(`/admin/links/${id}`, {
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ _csrf: csrf, action: "expiry", preset: "7d" }),
    });
    expect(exp.status).toBe(303);

    // Generate password displays it once and strips the slug from the URL.
    const pw = await call(`/admin/links/${id}`, {
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ _csrf: csrf, action: "generate-password" }),
    });
    expect(pw.status).toBe(200);
    const pwHtml = await pw.text();
    expect(pwHtml).toMatch(/[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}-[2-9a-hjkmnp-z]{4}/);
    expect((await call(`/${id}`)).status).toBe(401);

    // Remove password.
    const unpw = await call(`/admin/links/${id}`, {
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ _csrf: csrf, action: "remove-password" }),
    });
    expect(unpw.status).toBe(303);
    expect((await call(`/${id}`)).status).toBe(200);

    // Delete permanently.
    const del = await call(`/admin/links/${id}`, {
      method: "POST",
      headers: { cookie },
      body: new URLSearchParams({ _csrf: csrf, action: "delete" }),
    });
    expect(del.status).toBe(303);
    expect((await call(`/${id}`)).status).toBe(404);
  });

  it("approves OAuth apps in one click when signed in, and accepts admin password when signed out", async () => {
    const cookie = await setupOwner();
    const callback = "https://claude.example/callback";
    const reg = await call("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [callback], token_endpoint_auth_method: "none" }),
    });
    const { client_id } = await reg.json<{ client_id: string }>();
    const challenge = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("v".repeat(64)))).toBase64({
      alphabet: "base64url",
      omitPadding: true,
    });
    const authorize = `/authorize?${new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: callback,
      state: "s1",
      scope: "links",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${ORIGIN}/mcp`,
    })}`;

    // Signed-in owner sees one-click page (no token field, double-click guard enabled) and approves with zero password/token.
    const page = await call(authorize, { headers: { cookie } });
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain("signed in as the owner");
    expect(pageHtml).toContain("data-delay-enable");
    expect(pageHtml).not.toContain('name="token"');
    const handle = /name="handle" value="([^"]+)"/.exec(pageHtml)?.[1] ?? "";
    const consentCookie = page.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const approved = await call(authorize, {
      method: "POST",
      headers: { cookie: `${cookie}; ${consentCookie}`, origin: ORIGIN },
      body: new URLSearchParams({ handle, decision: "connect" }),
    });
    expect(approved.status).toBe(302);
    expect(approved.headers.get("location")).toContain(`${callback}?code=`);

    // Connected apps appear on /admin/connect, collapse known connected apps, and can be disconnected individually.
    const connectHub = await call("/admin/connect", { headers: { cookie } });
    expect(connectHub.status).toBe(200);
    const hubCsrf = await csrfOf(connectHub);
    const hubHtml = await connectHub.text();
    expect(hubHtml).toContain("claude.example");
    expect(hubHtml).toContain('<details class="app-row" data-app="gemini" open>');
    expect(hubHtml).toContain('<details class="app-row" data-app="mcp">');
    expect(hubHtml).toContain(`${ORIGIN}/mcp`);
    const grantId = /name="grant_id" value="([^"]+)"/.exec(hubHtml)?.[1] ?? "";
    expect(grantId).not.toBe("");

    // Connecting Google / Gemini via oauth-redirect.googleusercontent.com marks Gemini Connected and collapses it.
    const gCallback = "https://oauth-redirect.googleusercontent.com/r/gemini";
    const gReg = await call("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Google", redirect_uris: [gCallback], token_endpoint_auth_method: "none" }),
    });
    const { client_id: gClientId } = await gReg.json<{ client_id: string }>();
    const gAuth = `/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: gClientId,
      redirect_uri: gCallback,
      state: "g1",
      scope: "links",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: `${ORIGIN}/mcp`,
    })}`;
    const gPage = await call(gAuth, { headers: { cookie } });
    const gHandle = /name="handle" value="([^"]+)"/.exec(await gPage.clone().text())?.[1] ?? "";
    const gConsent = gPage.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    expect(
      (
        await call(gAuth, {
          method: "POST",
          headers: { cookie: `${cookie}; ${gConsent}`, origin: ORIGIN },
          body: new URLSearchParams({ handle: gHandle, decision: "connect" }),
        })
      ).status,
    ).toBe(302);
    const hubWithGemini = await (await call("/admin/connect", { headers: { cookie } })).text();
    expect(hubWithGemini).toContain('<details class="app-row" data-app="gemini">');
    expect(hubWithGemini).toContain("oauth-redirect.googleusercontent.com");

    const disconnected = await call("/admin/connect", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: new URLSearchParams({ _csrf: hubCsrf, grant_id: grantId }),
    });
    expect([disconnected.status, disconnected.headers.get("location")]).toEqual([303, "/admin/connect?disconnected=1"]);
    const afterDisconnect = await (await call("/admin/connect", { headers: { cookie } })).text();
    expect(afterDisconnect).not.toContain(`value="${grantId}"`);

    // Signed-out owner sees a sign-in link preserving /authorize and can approve with their admin password.
    const pageOut = await call(authorize);
    const outHtml = await pageOut.text();
    expect(outHtml).toContain("Admin password or access token");
    expect(outHtml).toContain("/admin/login?next=%2Fauthorize");
    const outHandle = /name="handle" value="([^"]+)"/.exec(outHtml)?.[1] ?? "";
    const outConsent = pageOut.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    // Cross-origin or missing-handle POSTs to /authorize are rejected before touching the password lockout counter.
    expect(pageOut.headers.get("referrer-policy")).toBe("same-origin");
    const crossAuth = await call(authorize, {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: new URLSearchParams({ handle: outHandle, decision: "connect", token: "wrong-guess" }),
    });
    expect(crossAuth.status).toBe(403);
    const noHandleAuth = await call(authorize, {
      method: "POST",
      headers: { origin: ORIGIN },
      body: new URLSearchParams({ decision: "connect", token: "wrong-guess" }),
    });
    expect(noHandleAuth.status).toBe(400);
    expect(await env.DB.prepare("SELECT failed_attempts FROM admin WHERE id = 1").first("failed_attempts")).toBe(0);

    const approvedByPw = await call(authorize, {
      method: "POST",
      headers: { cookie: outConsent, origin: ORIGIN },
      body: new URLSearchParams({ handle: outHandle, decision: "connect", token: ADMIN_PW }),
    });
    expect(approvedByPw.status).toBe(302);
  });

  it("shows the owner bar on doc, file, and sandboxed page shares without counting owner views", async () => {
    const cookie = await setupOwner();
    const doc = await publish("# Private Doc", { title: "Secret Doc", password: true }, ["1-a.png"]);
    const htmlPage = await publish(
      '<h1>Widget</h1><a href="https://example.com">Ext</a><a href="#top">Top</a><script>1</script>',
      { kind: "page", title: "Demo", filename: "d.html", content_type: "text/html" },
    );

    // Owner bypasses password gate on doc and its attachment, sees owner bar (with same-origin referrer policy), and records 0 views.
    const ownerDoc = await call(doc.url, { headers: { cookie } });
    expect(ownerDoc.status).toBe(200);
    expect(ownerDoc.headers.get("referrer-policy")).toBe("same-origin");
    const ownerDocHtml = await ownerDoc.text();
    expect(ownerDocHtml).toContain("owner-bar");
    expect(ownerDocHtml).toContain("Private Doc");
    expect((await call(`/${doc.id}/a/1-a.png`, { headers: { cookie } })).status).toBe(200);

    // Visitor preview (?as=visitor) shows the exact password gate and suppresses analytics even on unlock POSTs.
    const preview = await call(`${doc.url}?as=visitor`, { headers: { cookie } });
    expect(preview.status).toBe(401);
    expect(preview.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await preview.text()).not.toContain("owner-bar");
    expect((await call(doc.url, { method: "POST", headers: { cookie }, body: new URLSearchParams({ password: "wrong-guess" }) })).status).toBe(401);
    expect((await call(doc.url, { method: "POST", headers: { cookie }, body: new URLSearchParams({ password: doc.password ?? "" }) })).status).toBe(303);

    const docStats = await (await api("GET", `/${doc.id}/stats`)).json<{ totals: { views: number; gate_views: number; unlocks: number; failed_unlocks: number } }>();
    expect(docStats.totals).toMatchObject({ views: 0, gate_views: 0, unlocks: 0, failed_unlocks: 0 });

    // HTML page shares stay strictly sandboxed for visitors, and wrap in a sandboxed iframe for the owner.
    const visitorHtml = await call(htmlPage.url);
    expect(visitorHtml.headers.get("content-security-policy")).toMatch(/^sandbox (?!.*allow-same-origin).*frame-ancestors 'none'/);

    const ownerPage = await call(`${htmlPage.url}?tab=2`, { headers: { cookie } });
    expect(ownerPage.status).toBe(200);
    expect(ownerPage.headers.get("content-security-policy")).toContain("frame-src 'self'");
    const wrapperHtml = await ownerPage.text();
    expect(wrapperHtml).toContain("owner-bar");
    expect(wrapperHtml).toContain("tab=2&#38;frame=1");
    expect(wrapperHtml).toContain("allow-top-navigation-by-user-activation");
    expect(wrapperHtml).not.toContain("allow-same-origin");

    const frame = await call(`${htmlPage.url}?frame=1`, { headers: { cookie } });
    expect(frame.headers.get("content-security-policy")).toMatch(
      /^sandbox (?!.*allow-same-origin).*allow-top-navigation-by-user-activation; frame-ancestors 'self'/,
    );
    const frameBody = await frame.text();
    expect(frameBody).toContain("<h1>Widget</h1>");
    expect(frameBody).toContain('<a href="https://example.com" target="_top">Ext</a>');
    expect(frameBody).toContain('<a href="#top">Top</a>');

    // Expired share redirects signed-in owner to /admin/links/<id>, while visitors get 404.
    await env.DB.prepare("UPDATE shares SET expires_at = ? WHERE id = ?").bind(Date.now() - 1000, htmlPage.id).run();
    const expiredOwner = await call(htmlPage.url, { headers: { cookie } });
    expect(expiredOwner.status).toBe(303);
    expect(expiredOwner.headers.get("location")).toBe(`/admin/links/${htmlPage.id}`);
    expect((await call(htmlPage.url)).status).toBe(404);
    expect((await call(`${htmlPage.url}?as=visitor`, { headers: { cookie } })).status).toBe(404);
  });

  it("updates display name, first name, and website from /admin/settings and applies across public pages", async () => {
    const cookie = await setupOwner();
    const doc = await publish("# Hello", { title: "Profile Check" });
    const settingsPage = await call("/admin/settings", { headers: { cookie } });
    const csrf = await csrfOf(settingsPage);

    // Rejects javascript: URLs and empty display names.
    const badUrl = await call("/admin/settings", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: new URLSearchParams({ _csrf: csrf, action: "profile", owner_name: "Ada Lovelace", owner_first_name: "", owner_url: "javascript:alert(1)" }),
    });
    expect(badUrl.status).toBe(400);
    const emptyName = await call("/admin/settings", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: new URLSearchParams({ _csrf: csrf, action: "profile", owner_name: "   ", owner_first_name: "", owner_url: "" }),
    });
    expect(emptyName.status).toBe(400);

    // Saves valid profile (normalizing bare hostnames to https://) and reflects on /, shared docs, and 404 page.
    const saved = await call("/admin/settings", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: new URLSearchParams({ _csrf: csrf, action: "profile", owner_name: "Ada Lovelace", owner_first_name: "", owner_url: "ada.example" }),
    });
    expect([saved.status, saved.headers.get("location")]).toEqual([303, "/admin/settings?saved=profile"]);

    const homeHtml = await (await call("/")).text();
    expect(homeHtml).toContain('<a class="owner" href="https://ada.example/">Ada Lovelace</a>');
    const docHtml = await (await call(doc.url)).text();
    expect(docHtml).toContain('<a class="owner" href="https://ada.example/">Ada Lovelace</a>');
    const goneHtml = await (await call("/zzzzzzzzzz")).text();
    expect(goneHtml).toContain("Ask <a class=\"owner\" href=\"https://ada.example/\">Ada</a>");

    // Clearing website removes the link.
    const cleared = await call("/admin/settings", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: new URLSearchParams({ _csrf: csrf, action: "profile", owner_name: "Ada Lovelace", owner_first_name: "Lovelace", owner_url: "" }),
    });
    expect(cleared.status).toBe(303);
    expect(await (await call("/")).text()).toContain('<span class="owner">Ada Lovelace</span>');
    expect(await (await call("/zzzzzzzzzz")).text()).toContain('Ask <span class="owner">Lovelace</span>');

    // New links default to 7 days unless an explicit expiry (or null) is provided, and /admin/settings configures the default.
    const dayMs = 24 * 60 * 60 * 1000;
    const defaultDoc = await publish("# Default Expiry", { title: "Default 7d" });
    expect(defaultDoc.expires_at).not.toBeNull();
    expect(defaultDoc.expires_at! - Date.now()).toBeGreaterThan(6.5 * dayMs);
    expect(defaultDoc.expires_at! - Date.now()).toBeLessThan(7.5 * dayMs);

    const permanentDoc = await publish("# Permanent", { title: "Explicit Never", expires_at: null });
    expect(permanentDoc.expires_at).toBeNull();

    const badDefault = await call("/admin/settings", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: new URLSearchParams({ _csrf: csrf, action: "defaults", default_expiry: "999y" }),
    });
    expect(badDefault.status).toBe(400);

    const save30d = await call("/admin/settings", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: new URLSearchParams({ _csrf: csrf, action: "defaults", default_expiry: "30d" }),
    });
    expect([save30d.status, save30d.headers.get("location")]).toEqual([303, "/admin/settings?saved=defaults"]);
    const doc30d = await publish("# Month", { title: "Default 30d" });
    expect(doc30d.expires_at! - Date.now()).toBeGreaterThan(29.5 * dayMs);
    expect(doc30d.expires_at! - Date.now()).toBeLessThan(30.5 * dayMs);

    const saveNever = await call("/admin/settings", {
      method: "POST",
      headers: { cookie, origin: ORIGIN },
      body: new URLSearchParams({ _csrf: csrf, action: "defaults", default_expiry: "never" }),
    });
    expect(saveNever.status).toBe(303);
    const docNever = await publish("# Forever", { title: "Default Never" });
    expect(docNever.expires_at).toBeNull();
    // Saving defaults leaves the saved display name intact and keeps Sign out inside the account menu.
    const settingsHtml = await (await call("/admin/settings", { headers: { cookie } })).text();
    expect(settingsHtml).toContain('value="Ada Lovelace"');
    expect(settingsHtml).toContain('<option value="never" selected>Never expire</option>');
    expect(settingsHtml).toContain('<details class="admin-menu" data-menu>');
  });

  it("shows all shares beyond 200 in the dashboard list and totals", async () => {
    const cookie = await setupOwner();
    const now = Date.now();
    const inserts = Array.from({ length: 201 }, (_, i) => {
      const id = `s${String(i).padStart(9, "a")}`;
      return env.DB.prepare(
        `INSERT INTO shares (id, slug, kind, title, description, filename, content_type, size, ready, version, created_at, updated_at)
         VALUES (?, ?, 'doc', ?, '', 'a.md', 'text/markdown', 10, 1, '0000000000000001', ?, ?)`,
      ).bind(id, `doc-${i}`, `Bulk Share ${i}`, now - i * 1000, now - i * 1000);
    });
    await env.DB.batch(inserts);
    try {
      const dash = await call("/admin", { headers: { cookie } });
      expect(dash.status).toBe(200);
      const body = await dash.text();
      expect(body).toContain("Bulk Share 0");
      expect(body).toContain("Bulk Share 200");
    } finally {
      await env.DB.prepare("DELETE FROM shares WHERE title LIKE 'Bulk Share %'").run();
    }
  });
});
