import { hmac } from "./crypto";

export type EventKind = "view" | "download" | "gate" | "unlock" | "unlock_failed";

const BOT =
  /bot\b|bot\/|facebookexternalhit|facebot|whatsapp|slack|telegram|discord|linkedin|preview|crawl|spider|headless|playwright|puppeteer|curl\/|wget\/|python|go-http-client|axios|node|undici|safelinks|proofpoint|mimecast|barracuda|gpt|claude|perplexity|microsoft office/i;

export function isBot(request: Request): boolean {
  const purpose = `${request.headers.get("sec-purpose") ?? ""} ${request.headers.get("purpose") ?? ""}`;
  const ua = request.headers.get("user-agent") ?? "";
  return /prefetch|preview/i.test(purpose) || !ua.trim() || BOT.test(ua);
}

function device(ua: string): string {
  if (/ipad|tablet/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua))) return "tablet";
  if (/iphone|ipod|mobile/i.test(ua)) return "mobile";
  return "desktop";
}

function browser(ua: string): string {
  if (/edg(a|ios)?\//i.test(ua)) return "Edge";
  if (/opr\//i.test(ua)) return "Opera";
  if (/firefox\/|fxios/i.test(ua)) return "Firefox";
  if (/chrome\/|crios/i.test(ua)) return "Chrome";
  if (/safari\//i.test(ua)) return "Safari";
  return "Other";
}

/** Host only: a full referring URL can carry somebody else's private path or query. An IP address is not kept. */
function referrer(request: Request): string | null {
  const url = URL.parse(request.headers.get("referer") ?? "");
  if (!url?.host || url.host === new URL(request.url).host || /^[\d.]+$|^\[/.test(url.hostname)) return null;
  return url.host.slice(0, 100);
}

export async function record(env: Env, request: Request, shareId: string, kind: EventKind): Promise<void> {
  try {
    const now = Date.now();
    const ua = request.headers.get("user-agent") ?? "";
    const day = new Date(now).toISOString().slice(0, 10);
    const ip = request.headers.get("cf-connecting-ip") ?? "";
    const visitor = (await hmac(env.SIGNING_SECRET, `visitor:${day}:${shareId}:${ip}:${ua}`)).slice(0, 16);
    const country = typeof request.cf?.country === "string" ? request.cf.country : null;
    await env.DB.prepare(
      "INSERT INTO events (share_id, at, kind, visitor, country, referrer, device, browser, bot) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(shareId, now, kind, visitor, country, referrer(request), device(ua), browser(ua), isBot(request) ? 1 : 0)
      .run();
  } catch (error) {
    // Losing a count must never break a page.
    console.error(JSON.stringify({ message: "event not recorded", shareId, kind, error: String(error) }));
  }
}

export async function stats(env: Env, shareId: string) {
  const people = "FROM events WHERE share_id = ?1 AND bot = 0";
  // Password attempts count whoever makes them: a script guessing is the case worth seeing.
  const top = (column: string) =>
    env.DB.prepare(
      `SELECT ${column} AS name, COUNT(*) AS views ${people} AND kind = 'view' AND ${column} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
    ).bind(shareId);
  const results = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare(
      `SELECT COALESCE(SUM(kind = 'view'), 0) AS views,
              COUNT(DISTINCT CASE WHEN kind = 'view' THEN visitor END) AS visitors,
              COALESCE(SUM(kind = 'download'), 0) AS downloads,
              COALESCE(SUM(kind = 'gate'), 0) AS gate_views,
              (SELECT COUNT(*) FROM events WHERE share_id = ?1 AND kind = 'unlock') AS unlocks,
              (SELECT COUNT(*) FROM events WHERE share_id = ?1 AND kind = 'unlock_failed') AS failed_unlocks,
              MAX(CASE WHEN kind = 'view' THEN at END) AS last_view_at ${people}`,
    ).bind(shareId),
    env.DB.prepare(
      `SELECT date(at / 1000, 'unixepoch') AS name, COUNT(*) AS views ${people} AND kind = 'view' GROUP BY 1 ORDER BY 1 DESC LIMIT 30`,
    ).bind(shareId),
    top("country"),
    top("referrer"),
    top("device"),
    top("browser"),
  ]);
  const [totals, days, countries, referrers, devices, browsers] = results.map((result) => result.results);
  return { totals: totals?.[0], days, countries, referrers, devices, browsers };
}
