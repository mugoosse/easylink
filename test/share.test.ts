import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { cleanUp } from "../src/shares";
import { api, BROWSER, call, type Created, ORIGIN, publish, release, tryPassword } from "./helpers";

describe("api", () => {
  it("refuses a missing or wrong token", async () => {
    expect((await call("/api/shares")).status).toBe(401);
    expect((await call("/api/shares", { headers: { authorization: "Bearer nope" } })).status).toBe(401);
  });

  it("does not serve a share before its content arrives", async () => {
    const response = await api("POST", "", { kind: "doc", title: "Half", filename: "a.md", content_type: "text/markdown" });
    const { url } = await response.json<Created>();
    expect((await call(url)).status).toBe(404);
  });

  it("rejects a past expiry and a short password", async () => {
    const base = { kind: "doc", title: "x", filename: "x.md", content_type: "text/markdown" };
    expect((await api("POST", "", { ...base, expires_at: Date.now() - 1 })).status).toBe(400);
    expect((await api("POST", "", { ...base, password: "abc" })).status).toBe(400);
  });
});

describe("documents", () => {
  it("renders Markdown, escapes raw HTML, and stays out of search", async () => {
    const { url, id } = await publish(
      "---\nname: hidden\n---\n# Hello\n\n<script>alert(1)</script>\n\n> [!NOTE]\n> Careful **now**\n\n![shot](a/1-x.png)\n\n[bad](javascript:alert(1))",
    );
    expect(url).toBe(`${ORIGIN}/${id}-my-plan`);
    const response = await call(url);
    const body = await response.text();
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    expect(body).toContain('<h1 id="hello">Hello</h1>');
    expect(body).not.toContain("<script>alert");
    expect(body).not.toContain('href="javascript:');
    expect(body).not.toContain("name: hidden");
    expect(body).toMatch(/data-kind="note">.*\n<p>Careful <strong>now<\/strong><\/p>/);
    expect(body).toContain(`src="/${id}/a/1-x.png"`);
  });

  it("downloads the original source, with ranges", async () => {
    const { id } = await publish("0123456789");
    const full = await call(`/${id}?dl`);
    expect(full.headers.get("content-disposition")).toContain('filename="plan.md"');
    expect(await full.text()).toBe("0123456789");
    for (const [range, text, header] of [
      ["bytes=2-4", "234", "bytes 2-4/10"],
      ["bytes=-3", "789", "bytes 7-9/10"],
      ["bytes=8-", "89", "bytes 8-9/10"],
      // Safari asks for the whole file this way and needs a 206 to play video.
      ["bytes=0-9", "0123456789", "bytes 0-9/10"],
    ] as const) {
      const part = await call(`/${id}?dl`, { headers: { range } });
      expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, header, text]);
    }
    const beyond = await call(`/${id}?dl`, { headers: { range: "bytes=10-" } });
    expect([beyond.status, beyond.headers.get("content-range")]).toEqual([416, "bytes */10"]);
  });

  it("switches content, attachments and protection in one step", async () => {
    const { id } = await publish("v1", {}, ["1-old.png", "2-kept.png"]);
    const next = await release(id, "v2", { password: "new-password", title: "Second" }, ["2-kept.png"]);
    // Uploaded, not yet switched: readers still get the first version, whole.
    expect(await (await call(`/${id}?dl`)).text()).toBe("v1");
    expect((await call(`/${id}/a/1-old.png`)).status).toBe(200);

    expect((await next.commit()).status).toBe(200);
    expect((await call(`/${id}`)).status).toBe(401);
    await api("PATCH", `/${id}`, { password: null });
    expect(await (await call(`/${id}?dl`)).text()).toBe("v2");
    expect((await call(`/${id}/a/1-old.png`)).status).toBe(404);
    expect((await call(`/${id}/a/2-kept.png`)).status).toBe(200);
    expect((await env.FILES.list({ prefix: id })).objects).toHaveLength(2);
    expect((await api("PATCH", `/${id}`, { version: "f".repeat(16) })).status).toBe(400);
  });

  it("lets one of several simultaneous switches win, whole", async () => {
    const { id } = await publish("v0");
    const uploads = await Promise.all(["v1", "v2", "v3"].map((text) => release(id, text)));
    const statuses = await Promise.all(uploads.map(async ({ commit }) => (await commit()).status));
    expect(statuses).toContain(200);
    expect(statuses.every((status) => status === 200 || status === 409)).toBe(true);
    expect(await (await call(`/${id}?dl`)).text()).toMatch(/^v[123]$/);
  });

  it("never overwrites a version", async () => {
    const { id } = await publish("live");
    const version = await env.DB.prepare("SELECT version FROM shares WHERE id = ?").bind(id).first("version");
    const again = await api("PUT", `/${id}/v/${version}/content`, "sneaky", { "content-length": "6" });
    expect(again.status).toBe(409);
    expect((await api("PUT", `/${id}/v/${version}/a/new.png`, "x", { "content-type": "image/png", "content-length": "1" })).status).toBe(409);
    // Not live yet, and still written only once.
    const next = await release(id, "next");
    expect((await api("PUT", `/${id}/v/${next.version}/content`, "other", { "content-length": "5" })).status).toBe(409);
    expect(await (await call(`/${id}?dl`)).text()).toBe("live");
  });

  it("starts a download over when the file changed since it was paused", async () => {
    const { id } = await publish("first version");
    const etag = (await call(`/${id}?dl`)).headers.get("etag") ?? "";
    const resume = () => call(`/${id}?dl`, { headers: { range: "bytes=6-", "if-range": etag } });
    expect(await (await resume()).text()).toBe("version");
    await (await release(id, "other content")).commit();
    const restarted = await resume();
    expect([restarted.status, await restarted.text()]).toEqual([200, "other content"]);
  });
});

it("isolates shared HTML pages from the site", async () => {
  const { id } = await publish("<h1>Hi</h1><script>1</script>", { kind: "page", filename: "p.html", content_type: "text/html" });
  const csp = (await call(`/${id}`)).headers.get("content-security-policy") ?? "";
  expect(csp).toMatch(/^sandbox /);
  expect(csp).not.toContain("allow-same-origin");
});

it("never shows an uploaded file inline unless it is media", async () => {
  const { id } = await publish("<script>1</script>", { kind: "file", filename: "x.html", content_type: "text/html" });
  const response = await call(`/${id}?raw`);
  expect(await response.text()).toContain("Download");
});

describe("passwords", () => {
  it("hides everything until unlocked, and signs out on change", async () => {
    const { id, url, password } = await publish("# Secret", { password: true }, ["1-x.png"]);
    expect(url).toBe(`${ORIGIN}/${id}`);
    for (const path of [`/${id}`, `/${id}?dl`, `/${id}?raw`, `/${id}/a/1-x.png`]) {
      const locked = await call(path);
      expect(locked.status).toBe(401);
      expect(await locked.text()).not.toMatch(/Secret|My Plan|plan\.md/);
    }

    expect((await tryPassword(url, "wrong-one")).status).toBe(401);
    const unlocked = await tryPassword(url, ` ${password} `);
    expect(unlocked.status).toBe(303);
    const cookie = unlocked.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(await (await call(url, { headers: { cookie } })).text()).toContain("Secret");
    expect((await call(`/${id}/a/1-x.png`, { headers: { cookie } })).status).toBe(200);

    const other = await publish("# Other", { password: true });
    const forged = cookie.replace(id, other.id);
    expect((await call(other.url, { headers: { cookie: forged } })).status).toBe(401);

    await api("PATCH", `/${id}`, { password: "another-password" });
    expect((await call(url, { headers: { cookie } })).status).toBe(401);
  });

  it("locks after five wrong tries, even in parallel, then recovers", async () => {
    const { id, url, password = "" } = await publish("# Secret", { password: true });
    for (let i = 0; i < 6; i++) expect((await call(url, { method: "POST", body: "junk" })).status).toBe(401); // Not guesses.
    const statuses = (await Promise.all(Array.from({ length: 8 }, () => tryPassword(url, "wrong-one")))).map((r) => r.status);
    expect(statuses.filter((status) => status === 401)).toHaveLength(4);
    expect((await tryPassword(url, password)).status).toBe(429);
    await env.DB.prepare("UPDATE shares SET locked_until = 1 WHERE id = ?").bind(id).run();
    expect((await tryPassword(url, "wrong-one")).status).toBe(401);
    expect((await tryPassword(url, password)).status).toBe(303);
  });
});

it("counts people, not bots, and stores no IP", async () => {
  const { id } = await publish("# Counted");
  const from = (ip: string, ua = BROWSER, referer = "https://chat.example/secret?x=1") => ({
    headers: { "cf-connecting-ip": ip, "user-agent": ua, referer },
  });
  await call(`/${id}`, from("203.0.113.1"));
  await call(`/${id}`, from("203.0.113.1"));
  await call(`/${id}`, from("203.0.113.2"));
  await call(`/${id}`, from("203.0.113.2", BROWSER, "http://203.0.113.9:8080/x"));
  await call(`/${id}`, from("203.0.113.2", BROWSER, "http://[2001:db8::1]/x"));
  await call(`/${id}`, from("203.0.113.3", "Slackbot-LinkExpanding 1.0"));
  await call(`/${id}?dl`, from("203.0.113.1"));
  const stats = await (await api("GET", `/${id}/stats`)).json<{ totals: object; referrers: object[] }>();
  expect(stats.totals).toMatchObject({ views: 5, visitors: 2, downloads: 1 });
  expect(stats.referrers).toEqual([{ name: "chat.example", views: 3 }]);
  const { results } = await env.DB.prepare("SELECT * FROM events WHERE share_id = ?").bind(id).all();
  expect(JSON.stringify(results)).not.toMatch(/203\.0\.113|2001:db8/);
});

describe("ending a share", () => {
  it("answers expired, deleted and unknown links the same way", async () => {
    const expired = await publish("# Old");
    await env.DB.prepare("UPDATE shares SET expires_at = ? WHERE id = ?").bind(Date.now() - 1, expired.id).run();
    const deleted = await publish("# Gone", {}, ["1-x.png"]);
    await call(deleted.url);
    expect((await api("DELETE", `/${deleted.id}`)).status).toBe(200);
    expect((await env.FILES.list({ prefix: deleted.id })).objects).toHaveLength(0);
    expect(await env.DB.prepare("SELECT 1 FROM events WHERE share_id = ?").bind(deleted.id).first()).toBeNull();

    const pages = await Promise.all([expired.url, deleted.url, "/zzzzzzzzzz"].map((url) => call(url)));
    expect(pages.map((page) => page.status)).toEqual([404, 404, 404]);
    expect(new Set(await Promise.all(pages.map((page) => page.text()))).size).toBe(1);
  });

  it("clean-up removes only what is past its grace period", async () => {
    const day = 24 * 60 * 60 * 1000;
    const [recent, old, forever] = await Promise.all([publish("a"), publish("b"), publish("c")]);
    await env.DB.prepare("UPDATE shares SET expires_at = ? WHERE id = ?").bind(Date.now() - 2 * day, recent.id).run();
    await env.DB.prepare("UPDATE shares SET expires_at = ? WHERE id = ?").bind(Date.now() - 31 * day, old.id).run();
    await cleanUp(env);
    const exists = async ({ id }: Created) => (await env.FILES.list({ prefix: id })).objects.length > 0;
    expect([await exists(recent), await exists(old), await exists(forever)]).toEqual([true, false, true]);
  });
});

it("reserves the space of pictures and videos, and takes only numbers for it", async () => {
  const { id } = await publish("![shot](a/1-x.png)", {}, ["1-x.png"]);
  const next = await release(id, "![shot](a/1-x.png)", { dimensions: { "1-x.png": [640, 480] } }, ["1-x.png"]);
  expect((await next.commit()).status).toBe(200);
  expect(await (await call(`/${id}`)).text()).toContain(`src="/${id}/a/1-x.png" width="640" height="480"`);

  const video = await publish("mp4", { kind: "file", filename: "v.mp4", content_type: "video/mp4" });
  await (await release(video.id, "mp4", { dimensions: { "": [1280, 720] } })).commit();
  expect(await (await call(`/${video.id}`)).text()).toContain('style="--w:1280;--h:720"');
  for (const dimensions of [{ "": ['1"><script>', 2] }, { "": [1] }, { '"x': [1, 1] }, null]) {
    expect((await (await release(video.id, "mp4", { dimensions })).commit()).status).toBe(400);
  }
});

it("shows a front page that lists nothing, and the owner's name without a link when they have no website", async () => {
  await publish("# Hidden");
  const home = await call("/");
  const body = await home.text();
  expect(home.status).toBe(200);
  expect(body).toContain('<span class="owner">Sam Example</span>');
  expect(body).not.toMatch(/Hidden|My Plan/);
});
