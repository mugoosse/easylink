import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { escapeHtml } from "./markdown";
import { mediaSizes, type Share, shareUrl } from "./shares";

const icon = (paths: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const DOWNLOAD = icon('<path d="M12 4v11m-5-5 5 5 5-5M4 20h16"/>');

export const date = (ms: number) =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const unit = bytes < 1e6 ? "KB" : "MB";
  const value = bytes / (bytes < 1e6 ? 1e3 : 1e6);
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${unit}`;
}

/** A new address on every deploy, so a cached style or script never meets a newer page. */
export const asset = (env: Env, name: string) => `/_/${name}?v=${env.VERSION.id.slice(0, 8)}`;

export function layout(env: Env, options: { title: string; body: string; bodyClass: string; meta?: string; fonts?: string[] }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#f6f1e6" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#131110" media="(prefers-color-scheme: dark)">
<title>${escapeHtml(options.title)}</title>
${(options.fonts ?? []).map((font) => `<link rel="preload" href="/_/${font}.woff2" as="font" type="font/woff2" crossorigin fetchpriority="low">`).join("\n")}
<link rel="stylesheet" href="${asset(env, "fonts.css")}">
<link rel="stylesheet" href="${asset(env, "share.css")}">
<link rel="icon" href="${escapeHtml(env.ICON)}">
${options.meta ?? ""}
</head>
<body class="${options.bodyClass}">
${options.body}
</body>
</html>`;
}

function preview(env: Env, origin: string, share: Share, description: string): string {
  const tags: [string, string][] = [
    ["og:type", "website"],
    ["og:site_name", env.OWNER_NAME],
    ["og:title", share.title],
    ["og:description", description],
    ["og:url", shareUrl(origin, share)],
    ["og:image", `${origin}${env.ICON}`],
  ];
  return [
    `<meta name="description" content="${escapeHtml(description)}">`,
    ...tags.map(([name, content]) => `<meta property="${name}" content="${escapeHtml(content)}">`),
    '<meta name="twitter:card" content="summary">',
  ].join("\n");
}

/** The owner's name, linked to their website when they have one. */
const owner = (env: Env, name: string) =>
  env.OWNER_URL ? `<a class="owner" href="${escapeHtml(env.OWNER_URL)}">${escapeHtml(name)}</a>` : `<span class="owner">${escapeHtml(name)}</span>`;

const expiry = (share: Share) => (share.expires_at ? `<span>Expires ${date(share.expires_at)}</span>` : "");

export const adminHead = (env: Env) =>
  `<link rel="stylesheet" href="${asset(env, "admin.css")}">\n<script src="${asset(env, "admin.js")}" defer></script>`;

export function docPage(env: Env, origin: string, share: Share, html: string, ownerBar = ""): string {
  return layout(env, {
    title: share.title,
    bodyClass: ownerBar ? "reading has-owner" : "reading",
    // Fonts that arrive late are not swapped in (see share.css), so ask early for the ones this text uses.
    fonts: [/<(em|blockquote)\b/.test(html) && "newsreader-italic", /<code\b/.test(html) && "jetbrains-mono"].filter((font) => font !== false),
    meta: [
      preview(env, origin, share, share.description || `Shared by ${env.OWNER_NAME}`),
      `<script src="${asset(env, "share.js")}" defer></script>`,
      ownerBar ? adminHead(env) : "",
    ]
      .filter(Boolean)
      .join("\n"),
    body: `${ownerBar}<main>
<div class="byline"><img src="${escapeHtml(env.ICON)}" alt="" width="28" height="28">${owner(env, env.OWNER_NAME)}<time>${date(share.updated_at)}</time></div>
<article>${html}</article>
<footer>${expiry(share)}<a href="?dl">Download as Markdown</a></footer>
</main>`,
  });
}

const PREVIEWS: Record<string, (label: string, size: string) => string> = {
  image: (label, size) => `<img class="media"${size} src="?raw" alt="${label}">`,
  video: (label, size) => `<video class="media"${size} src="?raw" aria-label="${label}" controls playsinline preload="metadata"></video>`,
  audio: (label) => `<audio class="media" src="?raw" aria-label="${label}" controls preload="metadata"></audio>`,
};

export function filePage(env: Env, origin: string, share: Share, ownerBar = ""): string {
  const name = escapeHtml(share.filename);
  const extension = /\.([a-z0-9]{1,8})$/i.exec(share.filename)?.[1]?.toUpperCase();
  const facts = [formatSize(share.size), extension, share.expires_at && `expires ${date(share.expires_at)}`].filter(Boolean).join(", ");
  const [width, height] = mediaSizes(share)[""] ?? [];
  const size = width ? ` style="--w:${width};--h:${height}"` : "";
  const media = PREVIEWS[share.content_type.split("/")[0] ?? ""]?.(name, size) ?? "";
  const open = share.content_type === "application/pdf" ? '<a class="button quiet" href="?raw">Open</a>' : "";
  const baseClass = media ? "centered wide" : "centered";
  return layout(env, {
    title: share.title,
    bodyClass: ownerBar ? `has-owner ${baseClass}` : baseClass,
    meta: [
      preview(env, origin, share, share.description || facts),
      `<script src="${asset(env, "share.js")}" defer></script>`,
      ownerBar ? adminHead(env) : "",
    ]
      .filter(Boolean)
      .join("\n"),
    body: `${ownerBar}<main>
${media}
<h1>${escapeHtml(share.title)}</h1>
<p>${share.description ? `${escapeHtml(share.description)}<br>` : ""}<span class="facts">${share.title === share.filename ? "" : `${name}, `}${facts}</span></p>
<div class="actions"><a class="button" href="?dl">${DOWNLOAD}Download</a>${open}<button class="button quiet" type="button" data-copy="?dl" hidden>Copy direct link</button></div>
<div class="byline"><img src="${escapeHtml(env.ICON)}" alt="" width="28" height="28"><span>Shared by ${owner(env, env.OWNER_NAME)}</span></div>
</main>`,
  });
}

/** Wraps a shared HTML page in a sandboxed iframe when the owner views it, keeping the owner bar isolated from untrusted scripts. */
export function ownerHtmlPage(env: Env, share: Share, ownerBar: string, frameSrc: string): string {
  return layout(env, {
    title: share.title,
    bodyClass: "owner-page-shell",
    meta: adminHead(env),
    body: `${ownerBar}<iframe class="owner-page-frame" data-owner-frame src="${escapeHtml(frameSrc)}" title="${escapeHtml(share.title)}" sandbox="allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-top-navigation-by-user-activation"></iframe>`,
  });
}

/** Says nothing about what is behind it, in the page or in link previews. */
export function gatePage(env: Env, error?: "wrong" | "locked"): string {
  const message = {
    wrong: "That password is not right. Check it and try again.",
    locked: "Too many wrong passwords. Try again in 15 minutes.",
  };
  return layout(env, {
    title: "Password needed",
    bodyClass: "centered",
    meta: `<meta property="og:title" content="Protected link"><meta property="og:site_name" content="${escapeHtml(env.OWNER_NAME)}">`,
    body: `<main>
<h1>This link needs a password</h1>
<p>${owner(env, env.OWNER_FIRST_NAME)} should have sent it to you with the link.</p>
<form method="post">
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="off" required autofocus${error ? ' aria-invalid="true" aria-describedby="error"' : ""}>
${error ? `<p class="error" id="error" role="alert">${message[error]}</p>` : ""}
<button class="button" type="submit">Open</button>
</form>
</main>`,
  });
}

/** The same page for wrong, deleted and expired links, so a guess learns nothing. */
export function gonePage(env: Env): string {
  return layout(env, {
    title: "Link not available",
    bodyClass: "centered",
    body: `<main>
<h1>This link is not available</h1>
<p>It may have expired. Ask ${owner(env, env.OWNER_FIRST_NAME)} for a new one.</p>
</main>`,
  });
}

/** The front door. It lists nothing: a share is only for people who have its link. */
export function homePage(env: Env): string {
  return layout(env, {
    title: env.OWNER_NAME,
    bodyClass: "centered",
    body: `<main>
<h1>${owner(env, env.OWNER_NAME)} shares things here</h1>
<p>Everything on this site is private. To see something, open the link you were sent.</p>
</main>`,
  });
}

/** Asks the owner whether an AI app may publish here. The app chose its own name, so the page also shows where access goes. */
export function connectPage(
  env: Env,
  host: string,
  app: ConsentDescription,
  handle: string,
  options: { signedIn?: boolean; hasPassword?: boolean; returnPath?: string; error?: "wrong" | "locked" } = {},
): string {
  const name = escapeHtml(app.clientName);
  const facts = [
    app.clientDomain ? `The app belongs to <strong>${escapeHtml(app.clientDomain)}</strong>.` : "",
    app.redirectIsLoopback
      ? "Access goes to <strong>an app on this computer</strong>. Continue only if you just started this yourself."
      : `Access goes to <strong>${escapeHtml(app.redirectHost)}</strong>. Continue only if you just started this yourself.`,
  ];
  const errorText =
    options.error === "locked"
      ? "Too many wrong passwords. Try again in 15 minutes, or use your access token."
      : options.error === "wrong"
        ? options.hasPassword
          ? "That password or token is not right. Check it and try again."
          : "That token is not right. Copy it again and paste it here."
        : "";
  const loginHref = options.returnPath ? `/admin/login?next=${encodeURIComponent(options.returnPath)}` : "/admin";
  const authFields = options.signedIn
    ? '<p class="hint">You are signed in as the owner on this browser.</p>'
    : `<label for="token">${options.hasPassword ? "Admin password or access token" : "Access token"}</label>
<input id="token" name="token" type="password" autocomplete="current-password" autofocus aria-describedby="${errorText ? "error" : "hint"}"${errorText ? ' aria-invalid="true"' : ""}>
${errorText ? `<p class="error" id="error" role="alert">${errorText}</p>` : ""}
<p class="hint" id="hint">${options.hasPassword ? `Use your admin password, or <a href="${escapeHtml(loginHref)}">sign in first</a> to approve with one click.` : "Setup gave you this token. On the computer where you set this up, <code>easylink token</code> copies it."}</p>`;
  return layout(env, {
    title: `Connect ${app.clientName}`,
    bodyClass: "centered",
    meta: options.signedIn ? `<script src="${asset(env, "admin.js")}" defer></script>` : undefined,
    body: `<main>
<h1>Connect ${name} to ${escapeHtml(host)}?</h1>
<p>It will be able to publish, read, change and delete everything you share here, and sign in to your dashboard. ${facts.filter(Boolean).join(" ")}</p>
<form method="post">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
${authFields}
<div class="actions"><button class="button" name="decision" value="connect"${options.signedIn ? " disabled data-delay-enable" : ""}>Connect</button><button class="button quiet" name="decision" value="cancel">Cancel</button></div>
</form>
</main>`,
  });
}

/** An app's request to connect that cannot go on. */
export function connectErrorPage(env: Env, reason: string): string {
  return layout(env, {
    title: "Not connected",
    bodyClass: "centered",
    body: `<main>
<h1>The app is not connected</h1>
<p>${escapeHtml(reason)} Go back to the app and connect again.</p>
</main>`,
  });
}
