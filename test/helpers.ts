import { applyD1Migrations, createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeAll, expect } from "vitest";
import worker from "../src/index";

export const ORIGIN = "https://share.test";
export const BROWSER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0 Safari/537.36";

export async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const headers = new Headers(init.headers);
  if (!headers.has("user-agent")) headers.set("user-agent", BROWSER);
  const url = new URL(path, ORIGIN).href;
  const request = new Request(url, { redirect: "manual", ...init, headers });
  const response = await worker.fetch(request as Parameters<typeof worker.fetch>[0], env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

export const api = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  call(`/api/shares${path}`, {
    method,
    headers: { authorization: "Bearer test-token", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });

export interface Created {
  id: string;
  url: string;
  password?: string;
  expires_at: number | null;
}

const put = (path: string, content: string, type = "application/octet-stream") =>
  api("PUT", path, content, { "content-type": type, "content-length": String(new TextEncoder().encode(content).length) });

let versions = 0;
/** Uploads a new version, then switches to it, as the CLI does. */
export async function release(id: string, content: string, meta: Record<string, unknown> = {}, attachments: string[] = []) {
  const version = String(++versions).padStart(16, "0");
  for (const name of attachments) expect((await put(`/${id}/v/${version}/a/${name}`, "png", "image/png")).status).toBe(200);
  expect((await put(`/${id}/v/${version}/content`, content)).status).toBe(200);
  return { version, commit: () => api("PATCH", `/${id}`, { version, ...meta }) };
}

export async function publish(content: string, meta: Record<string, unknown> = {}, attachments: string[] = []): Promise<Created> {
  const created = await api("POST", "", { kind: "doc", title: "My Plan", filename: "plan.md", content_type: "text/markdown", ...meta });
  expect(created.status).toBe(201);
  const share = await created.json<Created>();
  expect((await (await release(share.id, content, {}, attachments)).commit()).status).toBe(200);
  return share;
}

export const tryPassword = (url: string, password: string) => call(url, { method: "POST", body: new URLSearchParams({ password }) });

beforeAll(async () => {
  await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }).TEST_MIGRATIONS);
});
