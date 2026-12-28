import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { parseExpiry, updateShare } from "../src/manage";
import { api, call, ORIGIN, publish, release } from "./helpers";

const CALLBACK = "https://app.test/callback";
const VERIFIER = "v".repeat(64);
const base64url = (bytes: Uint8Array) => bytes.toBase64({ alphabet: "base64url", omitPadding: true });

let authorizePath: string;
let clientId: string;

beforeAll(async () => {
  const registered = await call("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "<b>Chat</b>", redirect_uris: [CALLBACK], token_endpoint_auth_method: "none" }),
  });
  expect(registered.status).toBe(201);
  clientId = (await registered.json<{ client_id: string }>()).client_id;
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER))));
  authorizePath = `/authorize?${new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    state: "abc",
    scope: "links",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  })}`;
});

const readForm = async (page: Response) => ({
  handle: /name="handle" value="([^"]+)"/.exec(await page.clone().text())?.[1] ?? "",
  cookie: page.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; "),
});

const submit = ({ handle, cookie }: { handle: string; cookie: string }, fields: Record<string, string>) =>
  call(authorizePath, { method: "POST", headers: { cookie }, body: new URLSearchParams({ handle, ...fields }) });

const exchange = (fields: Record<string, string>) =>
  call("/oauth/token", { method: "POST", body: new URLSearchParams({ client_id: clientId, resource: `${ORIGIN}/mcp`, ...fields }) });

async function connect() {
  const approved = await submit(await readForm(await call(authorizePath)), { decision: "connect", token: "test-token" });
  expect(approved.status).toBe(302);
  const location = new URL(approved.headers.get("location") ?? "");
  expect(location.origin + location.pathname).toBe(CALLBACK);
  expect(location.searchParams.get("state")).toBe("abc");
  const response = await exchange({ grant_type: "authorization_code", code: location.searchParams.get("code") ?? "", redirect_uri: CALLBACK, code_verifier: VERIFIER });
  expect(response.status).toBe(200);
  return response.json<{ access_token: string; refresh_token: string }>();
}

const rpc = (token: string, method: string, params: object = {}) =>
  call("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

async function result<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200);
  const text = await response.text();
  const message = JSON.parse(/^data: (\{.*)$/m.exec(text)?.[1] ?? text) as { result: T };
  return message.result;
}

async function tool(token: string, name: string, args: object = {}) {
  const { content, isError } = await result<{ content: { text: string }[]; isError?: boolean }>(await rpc(token, "tools/call", { name, arguments: args }));
  const text = content[0]?.text ?? "";
  return { isError: isError ?? false, text, data: text.startsWith("{") ? JSON.parse(text) : null };
}

describe("connecting an app", () => {
  it("points an app without access to the sign-in", async () => {
    const response = await call("/mcp", { method: "POST" });
    expect(response.status).toBe(401);
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    expect(response.headers.get("www-authenticate")).toContain(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
    const metadata = await (await call("/.well-known/oauth-protected-resource/mcp")).json();
    expect(metadata).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
    // The API token is for the CLI. It is not an OAuth access token.
    expect((await rpc("test-token", "tools/list")).status).toBe(401);
  });

  it("shows who is asking, escaped, on a page that cannot be framed", async () => {
    const page = await call(authorizePath);
    const body = await page.text();
    expect(body).toContain("&#60;b&#62;Chat");
    expect(body).not.toContain("<b>Chat");
    expect(body).toContain("<strong>app.test</strong>");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("refuses a wrong token, a form from another browser, and a changed redirect", async () => {
    const form = await readForm(await call(authorizePath));
    const wrong = await submit(form, { decision: "connect", token: "nope" });
    expect([wrong.status, wrong.headers.get("location")]).toEqual([401, null]);
    expect(await wrong.clone().text()).toContain("not right");
    // The page shown again works.
    expect((await submit(await readForm(wrong), { decision: "connect", token: "test-token" })).status).toBe(302);

    expect((await submit({ ...form, cookie: "" }, { decision: "connect", token: "test-token" })).status).toBe(400);
    const elsewhere = await call(authorizePath.replace("app.test", "evil.test"));
    expect([elsewhere.status, elsewhere.headers.get("location")]).toEqual([400, null]);
  });

  it("grants only the permission the page describes, on any hostname of the site", async () => {
    const other = authorizePath.replace("scope=links", "scope=links+other");
    const page = await call(other);
    if (page.status === 200) {
      const form = await readForm(page);
      const approved = await call(other, { method: "POST", headers: { cookie: form.cookie }, body: new URLSearchParams({ handle: form.handle, decision: "connect", token: "test-token" }) });
      const code = new URL(approved.headers.get("location") ?? "").searchParams.get("code") ?? "";
      const granted = await exchange({ grant_type: "authorization_code", code, redirect_uri: CALLBACK, code_verifier: VERIFIER });
      expect((await granted.json<{ scope: string }>()).scope).toBe("links");
    } else expect(page.status).toBe(302);
    const second = await call(`https://second.test${authorizePath.replace(encodeURIComponent(ORIGIN), encodeURIComponent("https://second.test"))}`);
    expect(second.status).toBe(200);
    expect((await call(authorizePath)).status).toBe(200);
  });

  it("tells the app when the owner cancels", async () => {
    const cancelled = await submit(await readForm(await call(authorizePath)), { decision: "cancel", token: "" });
    expect(cancelled.status).toBe(302);
    expect(new URL(cancelled.headers.get("location") ?? "").searchParams.get("error")).toBe("access_denied");
  });

  it("keeps two connections of one app, renews them, and ends all when the token changes", async () => {
    const [first, second] = [await connect(), await connect()];
    expect((await rpc(first.access_token, "tools/list")).status).toBe(200);
    expect((await rpc(second.access_token, "tools/list")).status).toBe(200);
    const renewed = await exchange({ grant_type: "refresh_token", refresh_token: first.refresh_token });
    expect(renewed.status).toBe(200);
    const { access_token, refresh_token } = await renewed.json<{ access_token: string; refresh_token: string }>();

    const settings = env as { API_TOKEN: string };
    settings.API_TOKEN = "another-token";
    try {
      expect((await rpc(access_token, "tools/list")).status).toBe(401);
      expect((await exchange({ grant_type: "refresh_token", refresh_token })).status).toBe(400);
    } finally {
      settings.API_TOKEN = "test-token";
    }
  });
});

describe("tools", () => {
  let token: string;
  beforeAll(async () => {
    token = (await connect()).access_token;
  });

  it("says what each tool does to the site", async () => {
    const { tools } = await result<{ tools: { name: string; title?: string; annotations: { readOnlyHint: boolean } }[] }>(await rpc(token, "tools/list"));
    expect(tools.map(({ name, annotations }) => [name, annotations.readOnlyHint])).toEqual([
      ["publish_link", false],
      ["update_link", false],
      ["read_link", true],
      ["list_links", true],
      ["get_link_stats", true],
      ["delete_link", false],
      ["open_dashboard", false],
    ]);
    const dashboardBefore = await tool(token, "open_dashboard");
    expect(dashboardBefore.isError).toBe(false);
    expect(dashboardBefore.data.url).toBeUndefined();
    expect(dashboardBefore.data.dashboard).toBe(`${ORIGIN}/admin`);
  });

  it("publishes, reads, changes, counts and deletes one link", async () => {
    const { data } = await tool(token, "publish_link", { title: "Trip Plan", content: "# Trip\n\nTo Ghent.", expires: "7d" });
    expect(data).toMatchObject({ title: "Trip Plan", type: "document", password: null });
    expect(await (await call(data.url)).text()).toContain("To Ghent.");

    const updated = await tool(token, "update_link", { link: data.url, content: "# Trip\n\nTo Bruges.", password: true, expires: "never" });
    const id = new URL(data.url).pathname.slice(1, 11);
    expect(updated.data).toMatchObject({ url: `${ORIGIN}/${id}`, expires: null });
    expect(updated.data.password).toMatch(/^\w{4}-\w{4}-\w{4}$/);
    expect((await call(data.url)).status).toBe(401);
    expect((await tool(token, "read_link", { link: id })).data).toMatchObject({ content: "# Trip\n\nTo Bruges.", password: "set earlier, cannot be shown again" });

    expect((await tool(token, "update_link", { link: id, password: false })).data.password).toBeNull();
    expect((await tool(token, "get_link_stats", { link: id })).data).toMatchObject({ views: 1 });
    expect((await tool(token, "list_links")).data.links).toContainEqual(expect.objectContaining({ url: updated.data.url.replace(id, `${id}-trip-plan`), views: 1 }));
    expect((await tool(token, "delete_link", { link: id })).isError).toBe(false);
    expect((await call(data.url)).status).toBe(404);
  });

  it("publishes HTML in the sandbox", async () => {
    const { data } = await tool(token, "publish_link", { title: "Sums", content: "<h1>1+1</h1>", format: "html" });
    expect(typeof data.expires).toBe("string");
    const deltaDays = (Date.parse(data.expires) - Date.now()) / (24 * 60 * 60 * 1000);
    expect(deltaDays).toBeGreaterThan(6.5);
    expect(deltaDays).toBeLessThan(7.5);
    expect((await call(data.url)).headers.get("content-security-policy")).toMatch(/^sandbox (?!.*allow-same-origin)/);
  });

  it("keeps the pictures a changed document still uses", async () => {
    const { id } = await publish("![a](a/1-a.png) ![b](a/2-b.png)", {}, ["1-a.png", "2-b.png"]);
    await (await release(id, "![a](a/1-a.png) ![b](a/2-b.png)", { dimensions: { "1-a.png": [64, 48], "2-b.png": [10, 10] } }, ["1-a.png", "2-b.png"])).commit();
    const mistyped = await tool(token, "update_link", { link: id, content: "![a](a/1-a.png) ![b](a/2-b.png.bak)" });
    expect([mistyped.isError, mistyped.text]).toEqual([true, expect.stringContaining("no picture called 2-b.png.bak")]);
    expect((await call(`/${id}/a/2-b.png`)).status).toBe(200);
    expect((await tool(token, "update_link", { link: id, content: `New text ![a](a/1-a.png)` })).isError).toBe(false);
    expect((await call(`/${id}/a/1-a.png`)).status).toBe(200);
    expect((await call(`/${id}/a/2-b.png`)).status).toBe(404);
    expect(await (await call(`/${id}`)).text()).toContain('width="64" height="48"');
  });

  it("refuses a change made from a version that was replaced meanwhile", async () => {
    const { id } = await publish("old");
    const old = String(await env.DB.prepare("SELECT version FROM shares WHERE id = ?").bind(id).first("version"));
    const mine = await release(id, "mine");
    await (await release(id, "theirs")).commit();
    await expect(updateShare(env, ORIGIN, id, { version: mine.version }, old)).rejects.toThrow("same moment");
    expect(await (await call(`/${id}?dl`)).text()).toBe("theirs");
  });

  it("cleans up after a change that is refused", async () => {
    const { id } = await publish("a");
    expect((await tool(token, "update_link", { link: id, content: "b", password: "abc" })).isError).toBe(true);
    expect((await env.FILES.list({ prefix: id })).objects).toHaveLength(1);
    expect(await (await call(`/${id}?dl`)).text()).toBe("a");
  });

  it("explains mistakes, and leaves nothing behind", async () => {
    const count = async () => (await (await api("GET", "")).json<{ shares: object[] }>()).shares.length;
    const before = await count();
    for (const [name, args, reason] of [
      ["publish_link", { title: "x", content: "x", password: "abc" }, "at least 6"],
      ["publish_link", { title: "x", content: "x", password: "" }, "at least 6"],
      ["publish_link", { title: "x", content: "x", expires: "soon" }, "expires takes"],
      ["publish_link", { title: "x", content: "" }, "empty"],
      ["publish_link", { title: "x", content: "x".repeat(2 * 1024 * 1024 + 1) }, "2 MB"],
      ["read_link", { link: "https://share.test/zzzzzzzzzz" }, "nothing is shared"],
      ["update_link", { link: (await publish("a", { kind: "file", filename: "a.zip", content_type: "application/zip" })).id, content: "b" }, "holds a file"],
    ] as const) {
      const answer = await tool(token, name, args);
      expect([answer.isError, answer.text]).toEqual([true, expect.stringContaining(reason)]);
    }
    expect(await count()).toBe(before + 1);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM shares WHERE ready = 0 AND title = 'x'").first("n")).toBe(0);
  });
});

it("reads expiry the way the command does", () => {
  const now = Date.UTC(2026, 0, 1);
  expect(parseExpiry("12h", now)).toBe(now + 12 * 3_600_000);
  expect(parseExpiry("2w", now)).toBe(now + 14 * 86_400_000);
  expect(parseExpiry("2027-01-31", now)).toBe(Date.UTC(2027, 0, 31, 23, 59, 59));
  expect(parseExpiry("never", now)).toBeNull();
  for (const wrong of ["2027-02-31", "7", "7x", ""]) expect(() => parseExpiry(wrong, now)).toThrow("expires takes");
});
