# Easylink guide

The details, for you or your agent. New here? Start with the [README](../README.md).

## Set it up yourself

You need [Node](https://nodejs.org) 22 or later, [Python](https://www.python.org/downloads/) 3.9 or later, and Git.

```bash
git clone https://github.com/mugoosse/easylink && cd easylink
npm install
npx wrangler login
npm run setup
```

Setup creates the storage, puts the site online, installs the `easylink` command and skill on this computer, and prints a one-time 15-minute link to set your admin password in the browser. If it stops, fix what it says and run it again: it goes on where it stopped. `npm run setup -- --help` lists the options, such as `--icon` for your own picture.

## Dashboard & owner bar

Open `https://<your address>/admin` to view every link you have shared, inspect 30-day analytics (views, daily unique visitors, downloads, referrers, countries, devices and browsers), and edit titles, expiry dates, passwords, or delete links.

While signed in on that browser:

- Opening any link you shared shows a collapsible **owner bar** at the top with quick analytics, a **View as visitor** preview, and inline edit/password/expiry/delete controls.
- Your own visits are excluded from analytics.
- Approving an AI app connection takes one click, with no token to paste.

You can also open the dashboard from the terminal with `easylink admin` (which prints a single-use 10-minute sign-in link), or ask any connected AI to "open my dashboard".

## Connect your apps

Sign into `https://<your address>/admin/connect` first so app approval takes one click. Add your site once per app, with the address `https://<your address>/mcp`. Menus move now and then; these steps worked in December 2026.

- **Claude:** in the connector settings, add a custom connector. Leave the sign-in choices as they are. It then works on the web, desktop and phone, and in Claude Code with the same account.
- **ChatGPT:** open [Plugins](https://chatgpt.com/plugins), click **Add**, then **Add custom MCP server**, and create it as a plugin. In a chat, type `@` to choose it. It works on the Pro plan; other plans can differ.
- **Gemini:** open [Customise, then Connectors](https://gemini.google.com/customize/connectors) and add a custom one. Google's help says this is for the US only, but it has worked in Belgium.

If you are not signed in on that browser when approving an app, the page accepts your admin password or your access token (`easylink token` copies it). A connection lasts until 90 days without use.

**Another computer** with Claude Code or Codex: clone this repo there, run `npm run install-skill`, then the `login` command it shows, and paste the token.

### Which one does the work?

| Where you ask | What it uses | What it can share |
| --- | --- | --- |
| Claude, ChatGPT or Gemini, on the web or phone | The connection above | Documents and HTML pages |
| An agent on your computer, like Claude Code or Codex | The `easylink` command, through its skill | Those, plus any file, picture or video |

Both work on the same links. If an agent on your computer has both, its skill tells it to prefer the command.

## Use the command yourself

```bash
easylink publish plan.md
easylink publish offer.md --password --expires 30d
easylink update <link> plan.md
easylink stats <link>
easylink list
easylink admin
easylink delete <link>
```

## Keep it running

- **Update:** `git pull && npm install && npm run setup`. Your links, token, admin password and settings stay.
- **Forgot your admin password:** `npm run setup -- --reset-password` (or `easylink admin --reset-password`) prints a one-time 15-minute reset link.
- **Lost the token, or shared it by accident:** `npm run setup -- --new-token`. This disconnects every app, computer and browser session, invalidates the old admin password, and prints a fresh one-time setup link.
- **Change your name or website:** edit them directly in `/admin/settings` (or run `npm run setup -- --icon <file.png>` to update your picture).
- **Change your address:** `npm run setup -- --domain <new address>`. Links to the old address keep working.
- **Colors:** the top of `public/_/share.css`.
- **Your settings** are in `wrangler.jsonc`, which git ignores. Keep a copy: updates need it. Without it, `npm run setup -- --adopt` finds your site again by its name.

## Development

```bash
printf 'API_TOKEN=local-dev-token\nSIGNING_SECRET=local-dev-signing-secret\n' > .dev.vars
npm run dev      # local, with the example settings
npm run check    # types and tests
```

Point the command at it with `EASYLINK_URL=http://localhost:8787 EASYLINK_TOKEN=local-dev-token`. [AGENTS.md](../AGENTS.md) explains how the code is split and what must stay true.
