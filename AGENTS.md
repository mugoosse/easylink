# Easylink

Private links on the owner's own Cloudflare account: one Worker (TypeScript, no framework), D1 for metadata and events, R2 for content, KV for app connections. One owner per site. `README.md` is for people who are not technical; setup by hand, commands and updates are in `docs/guide.md`.

- `src/manage.ts`: what the owner can do with a share. Used by `src/api.ts` (HTTP API behind the CLI), `src/mcp.ts` (tools for AI apps), and `src/admin.ts` (owner dashboard).
- `src/admin.ts`, `src/admin-auth.ts`, `src/admin-pages.ts`, `public/_/admin.css`, `public/_/admin.js`: the owner dashboard at `/admin`, browser password auth with atomic lockout, single-use hashed setup/login links, "Connect apps" hub, and the inline owner bar on shared links.
- `src/connect.ts`: OAuth for AI apps, through `@cloudflare/workers-oauth-provider`. Signed-in owners approve in one click; signed-out owners can use their admin password or API token.
- `src/public.ts`: everything a reader can reach. `src/pages.ts`, `src/markdown.ts`, `public/_/`: HTML, Markdown, styles.
- `src/shares.ts`: lookup, links, deletion, daily clean-up. `src/analytics.ts`: events and stats. `src/crypto.ts`: IDs, passwords, cookies.
- `skill/easylink/`: the agent skill, with the CLI inside. Standard library only, Python 3.9 or later.
- `SETUP.md`: what an AI agent follows to set this up with its owner, from the prompt in `README.md`. Keep it in step with setup's options and messages.
- `website/`: the public page at <https://easylink.page/>, plain HTML with no build step. A push to `main` that touches it publishes it (`.github/workflows/website.yml`). Its video is not in git: the workflow takes it from the `website-media` release. Keep its claims in step with `README.md`.
- `scripts/setup.mjs`: first setup and every update. Its users are not developers, so an error says what to do next.

`wrangler.example.jsonc` is the template, and what tests and `npm run dev` use. `wrangler.jsonc` belongs to the owner and is never committed. After changing the template's bindings or variables, run `npm run types` and check that setup carries them over.

## Invariants

- Wrong, deleted, unfinished and expired links return the same 404 page. A guess learns nothing. The front page lists nothing.
- A protected share reveals no title, filename or description until unlocked, including in link previews, attachments and its URL (no slug).
- Shared HTML is served under a CSP `sandbox` without `allow-same-origin`, so it cannot read cookies or act as this site. Never add that flag. When a signed-in owner views a shared HTML page, the owner bar sits on a wrapper page while the shared HTML stays inside a sandboxed iframe (`?frame=1`) without `allow-same-origin`.
- Password attempts (both share passwords and the owner's `/admin` password) are counted before they are checked, in one SQL statement: five wrong tries lock sign-in for 15 minutes.
- Single-use admin setup and login links are 256-bit random tokens stored only as SHA-256 hashes in D1 (`admin_links`), never consumed on `GET`, and atomically deleted on `POST`.
- The API token is always generated, never chosen, which is why it needs no lockout. Setup and the CLI do not print it, except for `easylink token --print`, and `/admin` never displays it.
- Each app connection, `__Host-admin` cookie, `admin_links` entry, and the admin password hash itself is bound to the keyed mark of `API_TOKEN` (and cookies/links also bind to the current admin password hash). Rotating `API_TOKEN` ends every app connection, browser session, outstanding link, and invalidates the old admin password so token rotation is full recovery; changing the admin password ends every other browser session and outstanding link.
- Owner visits while carrying a valid `__Host-admin` cookie are excluded from analytics (including `?as=visitor` previews).
- The page that connects an app shows where access goes, and escapes everything the app says about itself.
- Every response from the Worker carries `X-Robots-Tag: noindex`. `robots.txt` lets search and link-preview bots fetch on purpose, because `noindex` works only on pages a crawler may read.
- No IP address is stored. Analytics keep a daily keyed hash, country, device, browser and the referring host. Bots are recorded but left out of counts.
- Content is never overwritten. An upload goes to a new version folder (`<id>/<version>/`), then one update switches the share to it together with any new password, expiry and title. Of two switches at once, one fails.
- A delete marks the row first. `getShare` hides marked rows, so no later write can bring one back.
- Nothing moves while a page loads. The CLI measures pictures and videos, `dimensions` stores them, and the page reserves the space. The main fonts are embedded in `public/_/fonts.css` (rebuild with `scripts/fonts.py`).
- Setup can run any number of times. It never replaces a secret, a binding or somebody else's DNS record unless asked: Wrangler overwrites DNS records silently when an agent runs it, so setup checks first. It refuses, even with `--replace-dns`, when mail for the domain is delivered to that same address. It takes over existing storage only when `wrangler.jsonc` names it or `--adopt` is given.
- Setup asks a public DNS service whether an address exists before this computer opens it. A computer remembers a failed lookup for up to half an hour.
- Setup sends the token to a domain, or saves it for one, only once `/.well-known/easylink` there returns this site's `SITE_ID`. Until then `.setup-secrets.<SITE_ID>.json` holds it.

Run `npm run check` before calling a change done. GitHub runs the same checks on every push to `main` and every pull request (`.github/workflows/check.yml`), with setup and the command also on Mac and Windows. Migrations must work with the previous Worker version, since they run first.
