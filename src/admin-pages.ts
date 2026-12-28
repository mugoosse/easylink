/** Server-rendered HTML for the owner dashboard, onboarding pages, and inline owner bar. */
import type { AdminSession } from "./admin-auth";
import { MIN_ADMIN_PASSWORD } from "./admin-auth";
import type { ConnectedApp } from "./connect";
import { type AdminShareSummary, DEFAULT_EXPIRY_OPTIONS } from "./manage";
import { escapeHtml } from "./markdown";
import { adminHead, date, formatSize, layout } from "./pages";
import { isLive, type Share, shareUrl } from "./shares";

const KIND_LABELS: Record<Share["kind"], string> = { doc: "Document", page: "Web page", file: "File" };

const shortDate = (ms: number | null) => (ms ? date(ms) : "Never");

const num = (value: unknown) => Number(value ?? 0).toLocaleString("en-US");
const plural = (value: unknown, singular: string) => `${num(value)} ${singular}${Number(value ?? 0) === 1 ? "" : "s"}`;

const expiryIso = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : "");

const CHEVRON =
  '<svg class="chevron" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7.5 10 12.5 15 7.5"/></svg>';
const USER_ICON =
  '<svg class="account-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="6.5" r="3"/><path d="M4.5 16.5a5.5 5.5 0 0 1 11 0"/></svg>';

function adminLayout(
  env: Env,
  host: string,
  session: AdminSession,
  options: { title: string; active: "links" | "connect" | "settings"; body: string },
): string {
  const navItem = (href: string, label: string, key: "links" | "connect" | "settings") =>
    `<a href="${href}"${options.active === key ? ' aria-current="page"' : ""}>${label}</a>`;
  const setupBanner = session.hasPassword
    ? ""
    : `<div class="banner accent"><p><strong>Finish setting up your dashboard:</strong> choose an admin password so you do not need to paste your access token.</p><a class="btn-sm primary" href="/admin/setup">Set password</a></div>`;
  return layout(env, {
    title: `${options.title} - ${env.OWNER_NAME}`,
    bodyClass: "admin",
    meta: adminHead(env),
    body: `<div class="admin-shell">
<header class="admin-header">
  <a class="admin-brand" href="/admin">
    <img src="${escapeHtml(env.ICON)}" alt="" width="28" height="28">
    <span class="admin-brand-name">${escapeHtml(env.OWNER_NAME)}</span>
    <span class="admin-brand-host">${escapeHtml(host)}</span>
  </a>
  <nav class="admin-nav" aria-label="Dashboard">
    ${navItem("/admin", "Links", "links")}
    ${navItem("/admin/connect", "Connect apps", "connect")}
    ${navItem("/admin/settings", "Settings", "settings")}
  </nav>
  <details class="admin-menu" data-menu>
    <summary class="admin-menu-trigger" aria-label="Account menu">${USER_ICON}${CHEVRON}</summary>
    <div class="admin-menu-panel">
      <div class="admin-menu-head">
        <strong>${escapeHtml(env.OWNER_NAME)}</strong>
        <span>${escapeHtml(host)}</span>
      </div>
      <a class="admin-menu-item" href="/">View home page</a>
      <a class="admin-menu-item" href="/admin/settings">Settings</a>
      <div class="admin-menu-sep" role="separator"></div>
      <form method="post" action="/admin/logout">
        <input type="hidden" name="_csrf" value="${escapeHtml(session.csrf)}">
        <button class="admin-menu-item danger" type="submit">Sign out</button>
      </form>
    </div>
  </details>
</header>
<main>
${setupBanner}
${options.body}
</main>
</div>`,
  });
}

export function adminLoginPage(
  env: Env,
  host: string,
  options: { hasPassword: boolean; next?: string; error?: "wrong" | "locked" },
): string {
  const errorText = options.error
    ? {
        wrong: options.hasPassword
          ? "That password is not right. Check it and try again."
          : "That access token is not right. Check it and try again.",
        locked: "Too many wrong passwords. Try again in 15 minutes.",
      }[options.error]
    : undefined;
  const label = options.hasPassword ? "Admin password" : "Access token";
  const hint = options.hasPassword
    ? "Forgot it? Run <code>npm run setup -- --reset-password</code> on your computer, or <code>easylink admin</code> for a one-time link."
    : "First time here? Open the setup link from <code>npm run setup</code>, or paste the token from <code>easylink token</code>.";
  return layout(env, {
    title: `Sign in - ${host}`,
    bodyClass: "centered",
    body: `<main>
<h1>Sign in to ${escapeHtml(host)}</h1>
<p>${options.hasPassword ? "View your shared links, analytics, and connected apps." : "Sign in once with your access token, then choose your own admin password."}</p>
<form method="post" action="/admin/login">
${options.next ? `<input type="hidden" name="next" value="${escapeHtml(options.next)}">` : ""}
<label for="secret">${label}</label>
<input id="secret" name="secret" type="password" autocomplete="current-password" required autofocus aria-describedby="${errorText ? "error" : "hint"}"${errorText ? ' aria-invalid="true"' : ""}>
${errorText ? `<p class="error" id="error" role="alert">${errorText}</p>` : ""}
<p class="hint" id="hint">${hint}</p>
<button class="button" type="submit">Sign in</button>
</form>
</main>`,
  });
}

export function adminSetupPasswordPage(
  env: Env,
  host: string,
  options: { action: string; csrf?: string; heading: string; intro: string; error?: string },
): string {
  return layout(env, {
    title: `${options.heading} - ${host}`,
    bodyClass: "centered",
    body: `<main>
<h1>${escapeHtml(options.heading)}</h1>
<p>${escapeHtml(options.intro)}</p>
<form method="post" action="${escapeHtml(options.action)}">
${options.csrf ? `<input type="hidden" name="_csrf" value="${escapeHtml(options.csrf)}">` : ""}
<label for="password">New admin password</label>
<input id="password" name="password" type="password" autocomplete="new-password" minlength="${MIN_ADMIN_PASSWORD}" required autofocus${options.error ? ' aria-invalid="true" aria-describedby="error"' : ""}>
<label for="confirm">Confirm password</label>
<input id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="${MIN_ADMIN_PASSWORD}" required>
${options.error ? `<p class="error" id="error" role="alert">${escapeHtml(options.error)}</p>` : ""}
<p class="hint">At least ${MIN_ADMIN_PASSWORD} characters. Save it in your password manager.</p>
<button class="button" type="submit">Save password and continue</button>
</form>
</main>`,
  });
}

export function adminEnterLoginPage(env: Env, host: string, action: string): string {
  return layout(env, {
    title: `Sign in - ${host}`,
    bodyClass: "centered",
    body: `<main>
<h1>Sign in to ${escapeHtml(host)}</h1>
<p>This one-time link signs this browser into your Easylink dashboard.</p>
<form method="post" action="${escapeHtml(action)}">
<button class="button" type="submit">Continue to dashboard</button>
</form>
</main>`,
  });
}

export function adminLinkInvalidPage(env: Env, host: string): string {
  return layout(env, {
    title: `Link expired - ${host}`,
    bodyClass: "centered",
    body: `<main>
<h1>This sign-in link has expired</h1>
<p>One-time dashboard links work once and expire quickly. Run <code>easylink admin</code> for a new sign-in link, or <code>npm run setup -- --reset-password</code> to reset your password.</p>
<div class="actions"><a class="button" href="/admin/login">Go to sign in</a></div>
</main>`,
  });
}

export function adminDashboardPage(
  env: Env,
  origin: string,
  session: AdminSession,
  shares: AdminShareSummary[],
  options: { notice?: string } = {},
): string {
  const host = new URL(origin).host;
  const now = Date.now();
  const totalViews = shares.reduce((sum, s) => sum + Number(s.views ?? 0), 0);
  const totalDownloads = shares.reduce((sum, s) => sum + Number(s.downloads ?? 0), 0);
  const liveCount = shares.filter((s) => !s.expires_at || s.expires_at > now).length;
  const protectedCount = shares.filter((s) => s.protected).length;

  const notice = options.notice ? `<div class="banner accent"><p>${escapeHtml(options.notice)}</p></div>` : "";
  const rows = shares
    .map((share) => {
      const expired = share.expires_at !== null && share.expires_at <= now;
      const status = expired ? "expired" : "live";
      const search = `${share.title} ${share.slug} ${share.filename} ${share.kind} ${share.id}`;
      const badges = [
        `<span class="badge">${KIND_LABELS[share.kind]}</span>`,
        share.protected ? '<span class="badge protected">Protected</span>' : "",
        expired ? '<span class="badge expired">Expired</span>' : "",
      ]
        .filter(Boolean)
        .join("");
      const sub = [
        `Created ${shortDate(share.created_at)}`,
        share.expires_at ? `${expired ? "Expired" : "Expires"} ${shortDate(share.expires_at)}` : "Never expires",
        share.last_view_at ? `Last viewed ${shortDate(share.last_view_at)}` : "No views yet",
      ].join(" · ");
      const viewHref = expired ? `/admin/links/${share.id}` : share.url;
      return `<tr data-link-row data-search="${escapeHtml(search)}" data-status="${status}" data-protected="${share.protected ? "1" : "0"}">
  <td>
    <a class="link-title" href="${escapeHtml(viewHref)}">${escapeHtml(share.title)}</a>
    <div class="link-meta">${badges}<span>${escapeHtml(sub)}</span></div>
  </td>
  <td class="num" data-label="Views">${num(share.views)}</td>
  <td class="num" data-label="Visitors">${num(share.visitors)}</td>
  <td class="num" data-label="Downloads">${num(share.downloads)}</td>
  <td>
    <div class="row-actions">
      <button class="btn-sm" type="button" data-copy-text="${escapeHtml(share.url)}">Copy link</button>
      <a class="btn-sm" href="/admin/links/${share.id}">Analytics</a>
    </div>
  </td>
</tr>`;
    })
    .join("\n");

  const tableBlock = shares.length
    ? `<div class="toolbar">
  <input type="search" placeholder="Search links by title, file, or ID..." aria-label="Search links" data-link-search>
  <div class="filter-pills" role="group" aria-label="Filter links">
    <button class="pill" type="button" data-link-filter="all" aria-pressed="true">All (${shares.length})</button>
    <button class="pill" type="button" data-link-filter="live" aria-pressed="false">Live (${liveCount})</button>
    <button class="pill" type="button" data-link-filter="protected" aria-pressed="false">Protected (${protectedCount})</button>
    <button class="pill" type="button" data-link-filter="expired" aria-pressed="false">Expired (${shares.length - liveCount})</button>
  </div>
</div>
<div class="panel panel-tight">
<table class="links-table">
<thead><tr><th>Link</th><th class="num">Views</th><th class="num">Visitors</th><th class="num">Downloads</th><th><span class="sr-only">Actions</span></th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
<div class="empty-state" data-filter-empty hidden><p>No links match that filter.</p></div>
</div>`
    : `<div class="panel empty-state">
<h2>Nothing shared yet</h2>
<p>Connect Claude, ChatGPT, or Gemini, or run <code>easylink publish</code> on your computer, and your links will show up here with live analytics.</p>
<a class="btn-sm primary" href="/admin/connect">Connect your apps</a>
</div>`;

  return adminLayout(env, host, session, {
    title: "Dashboard",
    active: "links",
    body: `${notice}
<div class="admin-title-row">
  <div>
    <h1>Shared links</h1>
    <p class="admin-sub">Your own visits while signed in are excluded from analytics.</p>
  </div>
  <a class="btn-sm hide-mobile" href="/admin/connect">Connect apps</a>
</div>
<div class="metrics">
  <div class="metric"><div class="metric-label">Live links</div><div class="metric-value">${num(liveCount)}</div><div class="metric-note">${num(shares.length)} total</div></div>
  <div class="metric"><div class="metric-label">Total views</div><div class="metric-value">${num(totalViews)}</div><div class="metric-note">Bots excluded</div></div>
  <div class="metric"><div class="metric-label">Downloads</div><div class="metric-value">${num(totalDownloads)}</div><div class="metric-note">Across all links</div></div>
  <div class="metric"><div class="metric-label">Protected</div><div class="metric-value">${num(protectedCount)}</div><div class="metric-note">Password required</div></div>
</div>
${tableBlock}`,
  });
}

export interface ShareStatsData {
  totals: Record<string, unknown> | undefined;
  days: Record<string, unknown>[] | undefined;
  countries: Record<string, unknown>[] | undefined;
  referrers: Record<string, unknown>[] | undefined;
  devices: Record<string, unknown>[] | undefined;
  browsers: Record<string, unknown>[] | undefined;
}

function renderChart(days: Record<string, unknown>[] = []): { html: string; total30d: number } {
  const byDay = new Map(days.map((row) => [String(row.name), Number(row.views ?? 0)]));
  const series: { day: string; views: number }[] = [];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = 29; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    series.push({ day: d, views: byDay.get(d) ?? 0 });
  }
  const total30d = series.reduce((sum, s) => sum + s.views, 0);
  const peak = series.reduce((best, cur) => (cur.views > best.views ? cur : best), series[0]!);
  const max = Math.max(1, peak.views);
  const bars = series
    .map(({ day, views }) => {
      const pct = views === 0 ? 2 : Math.max(8, Math.round((views / max) * 100));
      return `<div class="chart-bar${views === 0 ? " zero" : ""}" title="${day}: ${views} view${views === 1 ? "" : "s"}"><span style="--h:${pct}%"></span></div>`;
    })
    .join("");
  const label =
    total30d > 0
      ? `Daily views over the last 30 days: ${total30d} total, peak ${peak.views} on ${peak.day}`
      : "Daily views over the last 30 days: 0 views";
  return {
    total30d,
    html: `<div class="chart" role="img" aria-label="${label}">${bars}</div>
<div class="chart-axis"><span>${series[0]?.day}</span><span>Today (${series[29]?.day})</span></div>`,
  };
}

function renderBreakdown(title: string, rows: Record<string, unknown>[] = []): string {
  const content = rows.length
    ? `<ul class="kv-list">${rows
        .map((row) => `<li><span>${escapeHtml(String(row.name))}</span><span class="count">${num(row.views)}</span></li>`)
        .join("")}</ul>`
    : '<p class="muted">No data yet.</p>';
  return `<div class="panel"><h3>${escapeHtml(title)}</h3>${content}</div>`;
}

export function adminShareDetailPage(
  env: Env,
  origin: string,
  session: AdminSession,
  share: Share,
  data: ShareStatsData,
  options: { notice?: string; error?: string; generatedPassword?: string } = {},
): string {
  const host = new URL(origin).host;
  const url = shareUrl(origin, share);
  const live = isLive(share);
  const expired = share.expires_at !== null && share.expires_at <= Date.now();
  const totals = data.totals ?? {};
  const csrf = `<input type="hidden" name="_csrf" value="${escapeHtml(session.csrf)}">`;

  const banners = [
    options.generatedPassword
      ? `<div class="banner accent">
  <div style="flex:1 1 320px">
    <p><strong>Password set. Save it now, it cannot be shown again.</strong></p>
    <p class="admin-sub">Protected links drop their title slug so nothing leaks in the URL.</p>
    <div class="secret-box"><code>${escapeHtml(options.generatedPassword)}</code><button class="btn-sm primary" type="button" data-copy-text="${escapeHtml(options.generatedPassword)}">Copy password</button></div>
    <div class="secret-box"><code>${escapeHtml(url)}</code><button class="btn-sm" type="button" data-copy-text="${escapeHtml(url)}">Copy link</button></div>
  </div>
</div>`
      : "",
    options.notice && !options.generatedPassword ? `<div class="banner accent"><p>${escapeHtml(options.notice)}</p></div>` : "",
    options.error ? `<div class="banner error" role="alert"><p><strong>${escapeHtml(options.error)}</strong></p></div>` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const badges = [
    `<span class="badge">${KIND_LABELS[share.kind]}</span>`,
    share.password_hash ? '<span class="badge protected">Protected</span>' : '<span class="badge">Public link</span>',
    expired ? '<span class="badge expired">Expired</span>' : '<span class="badge">Live</span>',
    `<span class="badge">${escapeHtml(formatSize(share.size))}</span>`,
  ].join("");

  const chart = renderChart(data.days);
  const passwordMetrics = share.password_hash
    ? `<div class="metric"><div class="metric-label">Unlocks (all time)</div><div class="metric-value">${num(totals.unlocks)}</div><div class="metric-note">${num(totals.gate_views)} prompts · ${num(totals.failed_unlocks)} wrong</div></div>`
    : "";

  return adminLayout(env, host, session, {
    title: share.title,
    active: "links",
    body: `${banners}
<p style="margin:0 0 12px"><a href="/admin">&larr; All links</a></p>
<div class="admin-title-row">
  <div>
    <h1>${escapeHtml(share.title)}</h1>
    <div class="link-meta" style="margin-top:8px">${badges}<span>Updated ${shortDate(share.updated_at)}</span></div>
  </div>
  <div class="inline-row">
    <button class="btn-sm primary" type="button" data-copy-text="${escapeHtml(url)}">Copy link</button>
    ${live ? `<a class="btn-sm" href="${escapeHtml(url)}">Open link</a>` : ""}
  </div>
</div>

<div class="metrics">
  <div class="metric"><div class="metric-label">Views (all time)</div><div class="metric-value">${num(totals.views)}</div><div class="metric-note">Last: ${shortDate(typeof totals.last_view_at === "number" ? totals.last_view_at : null)}</div></div>
  <div class="metric"><div class="metric-label">Daily visitors</div><div class="metric-value">${num(totals.visitors)}</div><div class="metric-note">Unique per day, all time</div></div>
  <div class="metric"><div class="metric-label">Downloads</div><div class="metric-value">${num(totals.downloads)}</div><div class="metric-note">Completed starts, all time</div></div>
  ${passwordMetrics}
</div>

<div class="panel">
  <div class="admin-title-row" style="margin-bottom:8px">
    <h2 style="margin:0">Daily views (last 30 days)</h2>
    <span class="admin-sub" style="margin:0">${num(chart.total30d)} view${chart.total30d === 1 ? "" : "s"} in the last 30 days</span>
  </div>
  ${chart.html}
</div>

<div class="grid-2">
  ${renderBreakdown("Referrers (all time)", data.referrers)}
  ${renderBreakdown("Countries (all time)", data.countries)}
  ${renderBreakdown("Devices (all time)", data.devices)}
  ${renderBreakdown("Browsers (all time)", data.browsers)}
</div>

<h2 style="margin-top:28px">Manage link</h2>
<div class="manage-grid">
  <div class="panel">
    <h3>Title and description</h3>
    <form method="post" action="/admin/links/${share.id}" data-dirty-form>
      ${csrf}
      <input type="hidden" name="action" value="details">
      <label for="title">Title</label>
      <input id="title" name="title" type="text" value="${escapeHtml(share.title)}" maxlength="200" required>
      <label for="description">Description (link preview)</label>
      <textarea id="description" name="description" maxlength="300">${escapeHtml(share.description)}</textarea>
      <div><button class="btn-sm primary" type="submit">Save details</button></div>
    </form>
  </div>

  <div class="panel">
    <h3>Expiry</h3>
    <p class="admin-sub" style="margin:0 0 12px">${share.expires_at ? `${expired ? "Expired" : "Expires"} on <strong>${shortDate(share.expires_at)}</strong>.` : "This link does not expire."}</p>
    <form method="post" action="/admin/links/${share.id}">
      ${csrf}
      <input type="hidden" name="action" value="expiry">
      <div class="inline-row">
        <button class="btn-sm" type="submit" name="preset" value="24h">+24h</button>
        <button class="btn-sm" type="submit" name="preset" value="7d">+7d</button>
        <button class="btn-sm" type="submit" name="preset" value="30d">+30d</button>
        <button class="btn-sm" type="submit" name="preset" value="never">Never</button>
      </div>
    </form>
    <form method="post" action="/admin/links/${share.id}" style="margin-top:10px" data-dirty-form>
      ${csrf}
      <input type="hidden" name="action" value="expiry">
      <input type="hidden" name="preset" value="custom">
      <label for="date">Or pick a date (UTC)</label>
      <div class="inline-row">
        <input id="date" name="date" type="date" value="${escapeHtml(expiryIso(share.expires_at))}" required>
        <button class="btn-sm primary" type="submit">Set date</button>
      </div>
    </form>
  </div>

  <div class="panel">
    <h3>Password protection</h3>
    <p class="admin-sub" style="margin:0 0 12px">${share.password_hash ? "This link requires a password. Changing or removing it signs out current viewers." : "Anyone with the link can open it."}</p>
    <form method="post" action="/admin/links/${share.id}">
      ${csrf}
      <div class="inline-row">
        <button class="btn-sm primary" type="submit" name="action" value="generate-password">${share.password_hash ? "Generate new password" : "Generate password"}</button>
        ${share.password_hash ? '<button class="btn-sm" type="submit" name="action" value="remove-password">Remove password</button>' : ""}
      </div>
    </form>
    <form method="post" action="/admin/links/${share.id}" style="margin-top:12px" data-dirty-form>
      ${csrf}
      <input type="hidden" name="action" value="set-password">
      <label for="new-pw">Or choose a password (6+ characters)</label>
      <div class="inline-row">
        <input id="new-pw" name="password" type="password" autocomplete="new-password" minlength="6" maxlength="200" placeholder="Enter password" required>
        <button class="btn-sm" type="submit">Set</button>
      </div>
    </form>
  </div>

  <div class="panel danger-zone">
    <h3>Delete link</h3>
    <p class="admin-sub" style="margin:0 0 12px">Permanently removes this link, its files, and all analytics. This cannot be undone.</p>
    <details>
      <summary class="btn-sm danger">Delete this link...</summary>
      <div class="confirm-box">
        <span>Are you sure?</span>
        <form method="post" action="/admin/links/${share.id}">
          ${csrf}
          <input type="hidden" name="action" value="delete">
          <button class="btn-sm danger" type="submit">Yes, delete permanently</button>
        </form>
      </div>
    </details>
  </div>
</div>`,
  });
}

const APP_CATALOG = [
  {
    key: "claude",
    name: "Claude",
    subtitle: "Web, desktop, and phone",
    domains: ["claude.ai", "anthropic.com"],
    steps: (mcpInline: string) => [
      "Open <strong>Settings &rarr; Connectors</strong> in Claude.",
      `Click <strong>Add custom connector</strong> and paste ${mcpInline}.`,
      "Leave the sign-in options empty and save, then click <strong>Connect</strong> when your site opens.",
    ],
  },
  {
    key: "chatgpt",
    name: "ChatGPT",
    subtitle: "Web and mobile apps",
    domains: ["chatgpt.com", "openai.com"],
    steps: (mcpInline: string) => [
      'Open <a href="https://chatgpt.com/plugins" target="_blank" rel="noreferrer">chatgpt.com/plugins</a>.',
      `Click <strong>Add &rarr; Add custom MCP server</strong> and paste ${mcpInline}.`,
      "Approve the connection on your site, then mention it with <code>@</code> in any chat.",
    ],
  },
  {
    key: "gemini",
    name: "Gemini",
    subtitle: "Google Gemini connectors",
    domains: ["google.com", "googleapis.com", "oauth-redirect.googleusercontent.com"],
    steps: (mcpInline: string) => [
      'Open <a href="https://gemini.google.com/customize/connectors" target="_blank" rel="noreferrer">gemini.google.com/customize/connectors</a>.',
      `Click <strong>Add custom connector</strong> and paste ${mcpInline}.`,
      "Click <strong>Connect</strong> on the approval page that opens.",
    ],
  },
] as const;

const hostMatches = (host: string, domains: readonly string[]) => {
  const clean = host.toLowerCase().replace(/:\d+$/, "");
  return domains.some((domain) => clean === domain || clean.endsWith(`.${domain}`));
};

export function adminConnectPage(
  env: Env,
  origin: string,
  session: AdminSession,
  apps: ConnectedApp[],
  options: { welcome?: boolean; notice?: string } = {},
): string {
  const host = new URL(origin).host;
  const mcpUrl = `${origin}/mcp`;
  const mcpInline = `<code>${escapeHtml(mcpUrl)}</code> <button class="btn-inline" type="button" data-copy-text="${escapeHtml(mcpUrl)}">Copy</button>`;
  const csrf = `<input type="hidden" name="_csrf" value="${escapeHtml(session.csrf)}">`;
  const welcome = options.welcome
    ? `<div class="banner accent"><p><strong>Your Easylink site is ready.</strong> Connect your AI apps below, and approve each connection with a single click.</p><a class="btn-sm" href="/admin">Go to links</a></div>`
    : "";
  const notice = options.notice ? `<div class="banner accent"><p>${escapeHtml(options.notice)}</p></div>` : "";

  const matchedIds = new Set<string>();
  const renderGrants = (grants: ConnectedApp[]) =>
    `<ul class="app-conn-list">${grants
      .map((app) => {
        const where = app.loopback ? "App on your computer" : app.host || "OAuth app";
        const meta = [where, `Connected ${shortDate(app.createdAt)}`].join(" · ");
        return `<li>
      <div>
        <strong>${escapeHtml(app.name)}</strong>
        <div class="link-meta">${escapeHtml(meta)}</div>
      </div>
      <form method="post" action="/admin/connect">
        ${csrf}
        <input type="hidden" name="grant_id" value="${escapeHtml(app.id)}">
        <button class="btn-sm danger" type="submit">Disconnect</button>
      </form>
    </li>`;
      })
      .join("\n")}</ul>`;

  const knownRows = APP_CATALOG.map((item) => {
    const grants = apps.filter((app) => hostMatches(app.host, item.domains));
    for (const grant of grants) matchedIds.add(grant.id);
    const connected = grants.length > 0;
    const summary = connected
      ? grants.length === 1
        ? `${grants[0]!.host || grants[0]!.name} · Connected ${shortDate(grants[0]!.createdAt)}`
        : `${grants.length} active connections`
      : item.subtitle;
    const badge = connected
      ? '<span class="badge protected">Connected</span>'
      : '<span class="badge">Not connected</span>';
    const body = `${connected ? `${renderGrants(grants)}<div class="app-steps-label">Connect another device</div>` : ""}<ol class="app-steps">${item
      .steps(mcpInline)
      .map((step) => `<li>${step}</li>`)
      .join("")}</ol>`;
    return `<details class="app-row" data-app="${item.key}"${connected ? "" : " open"}>
  <summary class="app-row-head">
    <div>
      <strong>${item.name}</strong>
      <div class="link-meta">${escapeHtml(summary)}</div>
    </div>
    <div class="app-row-right">${badge}${CHEVRON}</div>
  </summary>
  <div class="app-row-body">${body}</div>
</details>`;
  });

  const otherGrants = apps.filter((app) => !matchedIds.has(app.id));
  const otherRows = otherGrants.map((app) => {
    const where = app.loopback ? "App on your computer" : app.host || "OAuth app";
    const summary = `${where} · Connected ${shortDate(app.createdAt)}`;
    return `<details class="app-row" data-app="other">
  <summary class="app-row-head">
    <div>
      <strong>${escapeHtml(app.name)}</strong>
      <div class="link-meta">${escapeHtml(summary)}</div>
    </div>
    <div class="app-row-right"><span class="badge protected">Connected</span>${CHEVRON}</div>
  </summary>
  <div class="app-row-body">${renderGrants([app])}</div>
</details>`;
  });

  const cliRow = `<details class="app-row" data-app="cli">
  <summary class="app-row-head">
    <div>
      <strong>Claude Code, Codex &amp; CLI</strong>
      <div class="link-meta">Uses your access token directly on your computer</div>
    </div>
    <div class="app-row-right"><span class="badge">Access token</span>${CHEVRON}</div>
  </summary>
  <div class="app-row-body">
    <ol class="app-steps">
      <li>On the computer where you ran setup, the <code>easylink</code> command and skill are already ready.</li>
      <li>On another computer, clone Easylink, run <code>npm run install-skill</code>, then <code>easylink login ${escapeHtml(host)}</code>.</li>
      <li>Run <code>easylink admin</code> anytime for a one-time link back to this dashboard.</li>
    </ol>
  </div>
</details>`;

  const mcpRow = `<details class="app-row" data-app="mcp">
  <summary class="app-row-head">
    <div>
      <strong>Other MCP clients</strong>
      <div class="link-meta">${escapeHtml(mcpUrl)}</div>
    </div>
    <div class="app-row-right"><span class="badge">MCP URL</span>${CHEVRON}</div>
  </summary>
  <div class="app-row-body">
    <p class="app-note">Paste this address into any app that supports remote MCP connectors with OAuth. Leave client ID and secret blank if asked.</p>
    <div class="secret-box">
      <code>${escapeHtml(mcpUrl)}</code>
      <button class="btn-sm primary" type="button" data-copy-text="${escapeHtml(mcpUrl)}">Copy URL</button>
    </div>
  </div>
</details>`;

  return adminLayout(env, host, session, {
    title: "Connect apps",
    active: "connect",
    body: `${welcome}${notice}
<div class="admin-title-row">
  <div>
    <h1>Connect your apps</h1>
    <p class="admin-sub">Because you are signed in on this browser, approving an app takes one click, with no token to paste.</p>
  </div>
</div>

<div class="panel panel-tight app-accordion">
  ${[...knownRows, ...otherRows, cliRow, mcpRow].join("\n")}
</div>`,
  });
}

export function adminSettingsPage(
  env: Env,
  origin: string,
  session: AdminSession,
  defaultExpiry: string,
  options: { notice?: string; error?: string } = {},
): string {
  const host = new URL(origin).host;
  const csrf = `<input type="hidden" name="_csrf" value="${escapeHtml(session.csrf)}">`;
  const banners = [
    options.notice ? `<div class="banner accent"><p>${escapeHtml(options.notice)}</p></div>` : "",
    options.error ? `<div class="banner error" role="alert"><p><strong>${escapeHtml(options.error)}</strong></p></div>` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const expiryChoices = DEFAULT_EXPIRY_OPTIONS.map(
    (opt) => `<option value="${opt.value}"${opt.value === defaultExpiry ? " selected" : ""}>${opt.label}</option>`,
  ).join("");
  return adminLayout(env, host, session, {
    title: "Settings",
    active: "settings",
    body: `${banners}
<div class="admin-title-row">
  <div>
    <h1>Settings</h1>
    <p class="admin-sub">Security and site configuration for ${escapeHtml(host)}.</p>
  </div>
</div>

<div class="panel">
  <h2>Link defaults</h2>
  <p class="admin-sub" style="margin:0 0 14px">Applied automatically to new links published from Claude, ChatGPT, Gemini, or the CLI unless an explicit expiry is chosen. Existing links are not changed.</p>
  <form method="post" action="/admin/settings" data-dirty-form>
    ${csrf}
    <input type="hidden" name="action" value="defaults">
    <label for="default_expiry">Default link expiry</label>
    <div class="inline-row">
      <select id="default_expiry" name="default_expiry">${expiryChoices}</select>
      <button class="btn-sm primary" type="submit">Save default</button>
    </div>
  </form>
</div>

<div class="grid-2">
  <div class="panel">
    <h2>Admin password</h2>
    <p class="admin-sub" style="margin:0 0 14px">Changing your password signs out all other browsers immediately.</p>
    <form method="post" action="/admin/settings" data-dirty-form>
      ${csrf}
      <input type="hidden" name="action" value="password">
      ${
        session.hasPassword
          ? '<label for="current">Current password</label><input id="current" name="current" type="password" autocomplete="current-password" required>'
          : ""
      }
      <label for="next">New password (at least ${MIN_ADMIN_PASSWORD} characters)</label>
      <input id="next" name="password" type="password" autocomplete="new-password" minlength="${MIN_ADMIN_PASSWORD}" required>
      <label for="confirm">Confirm new password</label>
      <input id="confirm" name="confirm" type="password" autocomplete="new-password" minlength="${MIN_ADMIN_PASSWORD}" required>
      <div><button class="btn-sm primary" type="submit">${session.hasPassword ? "Change password" : "Set password"}</button></div>
    </form>
  </div>

  <div class="panel">
    <h2>Site profile</h2>
    <p class="admin-sub" style="margin:0 0 14px">Shown on your home page, link previews, and shared links.</p>
    <form method="post" action="/admin/settings" data-dirty-form>
      ${csrf}
      <input type="hidden" name="action" value="profile">
      <label for="owner_name">Display name</label>
      <input id="owner_name" name="owner_name" type="text" value="${escapeHtml(env.OWNER_NAME)}" maxlength="100" required>
      <label for="owner_first_name">First name</label>
      <input id="owner_first_name" name="owner_first_name" type="text" value="${escapeHtml(env.OWNER_FIRST_NAME)}" maxlength="60" placeholder="${escapeHtml(env.OWNER_NAME.split(/\s+/)[0] ?? "")}">
      <label for="owner_url">Website (optional)</label>
      <input id="owner_url" name="owner_url" type="text" inputmode="url" value="${escapeHtml(env.OWNER_URL)}" maxlength="300" placeholder="https://example.com">
      <div><button class="btn-sm primary" type="submit">Save profile</button></div>
    </form>
    <hr style="border:0;border-top:1px solid var(--hairline);margin:18px 0 14px">
    <p class="admin-sub" style="margin:0 0 6px">Site address: <strong>${escapeHtml(host)}</strong></p>
    <p class="admin-sub" style="margin:0 0 6px">To change your picture, run <code>npm run setup -- --icon &lt;file.png&gt;</code> on your computer.</p>
    <p class="admin-sub" style="margin:0">To disconnect every AI app, CLI, and browser session at once, run <code>npm run setup -- --new-token</code>.</p>
  </div>
</div>`,
  });
}

/** Collapsible inline owner bar rendered at the top of shared links when the owner is signed in. */
export function ownerBarHtml(
  origin: string,
  session: AdminSession,
  share: Share,
  data: ShareStatsData,
): string {
  const url = shareUrl(origin, share);
  const path = new URL(url).pathname;
  const visitorUrl = `${path}?as=visitor`;
  const totals = data.totals ?? {};
  const expired = share.expires_at !== null && share.expires_at <= Date.now();
  const csrf = `<input type="hidden" name="_csrf" value="${escapeHtml(session.csrf)}">`;
  const returnTo = `<input type="hidden" name="return_to" value="${escapeHtml(path)}">`;

  const badges = [
    share.password_hash ? '<span class="badge protected">Protected</span>' : "",
    share.expires_at ? `<span class="badge${expired ? " expired" : ""}">${expired ? "Expired" : "Expires"} ${shortDate(share.expires_at)}</span>` : "",
  ]
    .filter(Boolean)
    .join("");

  const topReferrers = (data.referrers ?? []).slice(0, 3);
  const topCountries = (data.countries ?? []).slice(0, 3);
  const miniBreakdown =
    topReferrers.length || topCountries.length
      ? `<p class="admin-sub" style="margin:0 0 10px">${[
          topReferrers.length ? `Referrers: ${topReferrers.map((r) => `${escapeHtml(String(r.name))} (${num(r.views)})`).join(", ")}` : "",
          topCountries.length ? `Countries: ${topCountries.map((c) => `${escapeHtml(String(c.name))} (${num(c.views)})`).join(", ")}` : "",
        ]
          .filter(Boolean)
          .join(" · ")}</p>`
      : "";

  return `<aside class="owner-bar" aria-label="Owner controls">
  <div class="owner-bar-inner">
    <div class="owner-bar-group">
      <a class="owner-back" href="/admin">&larr; Dashboard</a>
      ${badges}
      <span class="owner-stats-pill">${plural(totals.views, "view")} · ${plural(totals.visitors, "visitor")} · ${plural(totals.downloads, "download")}</span>
    </div>
    <div class="owner-bar-group">
      <button class="btn-sm" type="button" data-copy-text="${escapeHtml(url)}">Copy link</button>
      <a class="btn-sm" href="${escapeHtml(visitorUrl)}">View as visitor</a>
      <button class="btn-sm primary" type="button" data-owner-toggle aria-expanded="false">Manage</button>
    </div>
  </div>
  <div class="owner-drawer" data-owner-drawer hidden>
    <div class="owner-drawer-inner">
      <div class="owner-card">
        <h3>Analytics</h3>
        <div class="mini-metrics">
          <div class="mini-metric"><strong>${num(totals.views)}</strong><span>Views</span></div>
          <div class="mini-metric"><strong>${num(totals.visitors)}</strong><span>Visitors</span></div>
          <div class="mini-metric"><strong>${num(totals.downloads)}</strong><span>Downloads</span></div>
        </div>
        ${
          share.password_hash
            ? `<p class="admin-sub" style="margin:0 0 8px">Unlocks: ${num(totals.unlocks)} · Failed: ${num(totals.failed_unlocks)}</p>`
            : ""
        }
        ${miniBreakdown}
        <a class="btn-sm" href="/admin/links/${share.id}">Full analytics &rarr;</a>
      </div>

      <div class="owner-card">
        <h3>Title &amp; expiry</h3>
        <form method="post" action="/admin/links/${share.id}" data-dirty-form>
          ${csrf}${returnTo}
          <input type="hidden" name="action" value="details">
          <input name="title" type="text" value="${escapeHtml(share.title)}" maxlength="200" aria-label="Title" required>
          <div class="inline-row">
            <button class="btn-sm primary" type="submit">Save title</button>
          </div>
        </form>
        <form method="post" action="/admin/links/${share.id}" style="margin-top:10px">
          ${csrf}${returnTo}
          <input type="hidden" name="action" value="expiry">
          <div class="inline-row">
            <button class="btn-sm" type="submit" name="preset" value="24h">+24h</button>
            <button class="btn-sm" type="submit" name="preset" value="7d">+7d</button>
            <button class="btn-sm" type="submit" name="preset" value="30d">+30d</button>
            <button class="btn-sm" type="submit" name="preset" value="never">Never</button>
          </div>
        </form>
      </div>

      <div class="owner-card">
        <h3>Password &amp; delete</h3>
        <form method="post" action="/admin/links/${share.id}">
          ${csrf}${returnTo}
          <div class="inline-row">
            <button class="btn-sm primary" type="submit" name="action" value="generate-password">${share.password_hash ? "New password" : "Add password"}</button>
            ${share.password_hash ? '<button class="btn-sm" type="submit" name="action" value="remove-password">Remove password</button>' : ""}
          </div>
        </form>
        <details class="danger-zone" style="margin-top:10px">
          <summary class="btn-sm danger">Delete link...</summary>
          <div class="confirm-box">
            <span>Delete permanently?</span>
            <form method="post" action="/admin/links/${share.id}">
              ${csrf}
              <input type="hidden" name="action" value="delete">
              <button class="btn-sm danger" type="submit">Delete</button>
            </form>
          </div>
        </details>
      </div>
    </div>
  </div>
</aside>`;
}
