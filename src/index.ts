import { handleAdmin, isAdminPath } from "./admin";
import { handleApi } from "./api";
import { handleConnect, isConnectPath } from "./connect";
import { handlePublic } from "./public";
import { cleanUp } from "./shares";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env, url);
    if (isAdminPath(url.pathname)) return handleAdmin(request, env, url);
    if (isConnectPath(url.pathname)) return handleConnect(request, env, ctx, url);
    return handlePublic(request, env, ctx, url);
  },
  async scheduled(_controller, env) {
    await cleanUp(env);
  },
} satisfies ExportedHandler<Env>;
