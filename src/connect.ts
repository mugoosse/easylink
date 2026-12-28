/** Lets AI apps (Claude, ChatGPT and others) connect over OAuth, then use the MCP tools. Signed-in owners approve in one click. */
import { AuthorizationError, CimdFetchError, OAuthError, type OAuthHelpers, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { getAdmin, getAdminSession, verifyAdminPassword, withSiteSettings } from "./admin-auth";
import { isSameOriginPost, secretsEqual, tokenMark } from "./crypto";
import { handleMcp } from "./mcp";
import { connectErrorPage, connectPage } from "./pages";
import { baseHeaders, CONNECT_CSP, html } from "./public";

const DAY = 24 * 60 * 60;
const SCOPE = "links";

type ConnectEnv = Env & { OAUTH_PROVIDER: OAuthHelpers };

export const isConnectPath = (path: string) =>
  path === "/mcp" || path === "/authorize" || path.startsWith("/oauth/") || path.startsWith("/.well-known/oauth-");

const isCurrent = async (env: Env, props: unknown) => {
  const mark = (props as { mark?: unknown } | undefined)?.mark;
  return typeof mark === "string" && secretsEqual(mark, await tokenMark(env));
};

const createProvider = (origin: string) =>
  new OAuthProvider<Env>({
    apiRoute: "/mcp",
    apiHandler: {
      async fetch(request, env, ctx) {
        if (!(await isCurrent(env, (ctx as ExecutionContext & { props?: unknown }).props))) {
          return new Response("The access token changed. Connect again.", {
            status: 401,
            headers: {
              ...baseHeaders,
              "www-authenticate": `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
            },
          });
        }
        return handleMcp(request, env, origin);
      },
    },
    defaultHandler: { fetch: (request, env) => authorize(request, env as ConnectEnv, new URL(request.url)) },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: [SCOPE, "offline_access"],
    requiredScopes: [SCOPE],
    resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: new URL(origin).host },
    // A connection ends after 90 days without use.
    refreshTokenTTL: 90 * DAY,
    refreshTokenIdleTTL: 90 * DAY,
    async tokenExchangeCallback({ env, props }) {
      if (!(await isCurrent(env, props))) throw new OAuthError("invalid_grant", { description: "The access token changed. Connect again." });
    },
  });

// The addresses in the OAuth metadata depend on the hostname, and a Worker nearly always has just one.
let provider: { origin: string; instance: OAuthProvider<Env> } | undefined;

export async function handleConnect(request: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  if (provider?.origin !== url.origin) provider = { origin: url.origin, instance: createProvider(url.origin) };
  const response = await provider.instance.fetch(request, { ...env }, ctx); // The library adds its helpers to the environment it gets.
  const headers = new Headers(response.headers);
  headers.set("x-robots-tag", baseHeaders["x-robots-tag"]);
  return new Response(response.body, { status: response.status, headers });
}

/** Shows the form. The library's headers tie it to this browser, so another site cannot submit it. */
async function ask(request: Request, env: ConnectEnv, url: URL, error?: "wrong" | "locked"): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const asked = await oauth.parseAuthRequest(request);
  const app = await oauth.describeConsent(asked);
  const { handle, headers } = await oauth.beginConsent(asked);
  const session = await getAdminSession(request, env);
  const hasPassword = session ? session.hasPassword : (await getAdmin(env)) !== null;
  const status = error === "locked" ? 429 : error === "wrong" ? 401 : 200;
  const page = html(
    connectPage(env, url.host, app, handle, {
      signedIn: Boolean(session),
      hasPassword,
      returnPath: `${url.pathname}${url.search}`,
      error,
    }),
    status,
    { "content-security-policy": CONNECT_CSP, "referrer-policy": "same-origin" },
  );
  for (const cookie of headers.getSetCookie()) page.headers.append("set-cookie", cookie);
  return page;
}

async function decide(request: Request, env: ConnectEnv, url: URL): Promise<Response> {
  if (!isSameOriginPost(request, url)) return new Response("Forbidden", { status: 403, headers: baseHeaders });
  const oauth = env.OAUTH_PROVIDER;
  const form = await request.clone().formData().catch(() => new FormData());
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const redirect = (location: string, headers: Headers) => {
    const response = new Response(null, { status: 302, headers: { ...baseHeaders, location } });
    for (const cookie of headers.getSetCookie()) response.headers.append("set-cookie", cookie);
    return response;
  };

  const handle = field("handle");
  if (field("decision") === "cancel") {
    const { headers } = await oauth.denyConsent(request, handle);
    return redirect(headers.get("location") ?? "/", headers);
  }
  if (!handle) return html(connectErrorPage(env, "This request is incomplete or has expired."), 400);

  const session = await getAdminSession(request, env);
  if (!session) {
    const submitted = field("token");
    // Check the random API token first so using it never counts against the owner password lockout.
    const isApiToken = Boolean(env.API_TOKEN) && (await secretsEqual(submitted, env.API_TOKEN));
    if (!isApiToken) {
      const check = await verifyAdminPassword(env, submitted);
      if (check.status === "locked") return ask(new Request(url, { headers: request.headers }), env, url, "locked");
      if (check.status !== "ok") return ask(new Request(url, { headers: request.headers }), env, url, "wrong");
    }
  }

  const { request: approved, headers } = await oauth.approveConsent(request, handle);
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved,
    userId: "owner",
    metadata: {},
    // There is one permission, the one the page describes. Anything else an app asked for does not exist here.
    scope: [SCOPE, ...approved.scope.filter((scope) => scope === "offline_access")],
    props: { mark: await tokenMark(env) },
    revokeExistingGrants: false, // The same app on a phone and a laptop: two connections.
  });
  return redirect(redirectTo, headers);
}

async function authorize(request: Request, rawEnv: ConnectEnv, url: URL): Promise<Response> {
  const env = await withSiteSettings(rawEnv);
  if (url.pathname !== "/authorize") return html(connectErrorPage(env, "This address does not exist."), 404);
  try {
    if (request.method === "GET") return await ask(request, env, url);
    if (request.method === "POST") return await decide(request, env, url);
    return new Response("Method not allowed", { status: 405, headers: { ...baseHeaders, allow: "GET, POST" } });
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.redirectTo) return new Response(null, { status: 302, headers: { ...baseHeaders, location: error.redirectTo } });
      return html(connectErrorPage(env, "This request is incomplete or has expired."), 400);
    }
    if (error instanceof CimdFetchError) return html(connectErrorPage(env, "The app could not be verified."), 400);
    throw error;
  }
}
