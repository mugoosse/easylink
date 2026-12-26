# Easylink

Ask your AI to share something, and get a private link on your own domain.

> "Publish this proposal with a password." "Update that link with the new price." "Did anyone open it yet?"

## Watch how it works

Three minutes, with sound: what you can share, what your reader sees, and what you need to set up your own. The café in it is made up.

https://github.com/user-attachments/assets/6f009d97-dd49-4e96-90d2-c0f537c7d151

## What it does

It works from Claude and ChatGPT (web, desktop and phone) and from agents on your computer, like Claude Code and Codex. It runs on your own Cloudflare account, so what you share stays yours. Normal personal use fits in Cloudflare's free tier.

| You share | Your reader gets |
| --- | --- |
| A document | A typeset page, with your pictures and videos |
| An HTML page | The page itself, live, in a sandbox |
| Any other file | A page with a download button, and a preview for images, video, audio and PDF |

Every link can have a password and an expiry date, counts its views, and stays out of search engines. Changing what you shared keeps the link the same.

## Set it up

Paste this into Claude Code, Codex or another AI agent on your computer:

```text
Set up Easylink for me from https://github.com/mugoosse/easylink

Read SETUP.md there and guide me through it one step at a time. I am not technical: do what you can yourself, explain the rest in plain words, and ask me before you install or replace anything.
```

It helps you with everything below, and takes you to the pages where you have to click something yourself.

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up) with [R2 file storage](https://dash.cloudflare.com/?to=/:account/r2/overview) switched on. R2 asks for a payment method, but the first 10 GB are free. For links on your own domain, that domain must be in the same account. Email on the domain keeps working. Without a domain you get a free `workers.dev` address (choose its name once under [Workers](https://dash.cloudflare.com/?to=/:account/workers/onboarding)).

### Or do it yourself

You need [Node](https://nodejs.org) 22 or later, [Python](https://www.python.org/downloads/) 3.9 or later, and Git.

```bash
git clone https://github.com/mugoosse/easylink && cd easylink
npm install
npx wrangler login
npm run setup
```

Setup creates the storage, puts the site online, and installs the `easylink` command and skill on this computer. If it stops, fix what it says and run it again: it goes on where it stopped. `npm run setup -- --help` lists the options, such as `--icon` for your own picture.

## Connect your apps

Add your site once per app, with the address `https://<your address>/mcp`. Menus move now and then; these steps worked in December 2026.

- **Claude:** in the connector settings, add a custom connector. Leave the sign-in choices as they are. It then works on the web, desktop and phone, and in Claude Code with the same account.
- **ChatGPT:** open [Plugins](https://chatgpt.com/plugins), click **Add**, then **Add custom MCP server**, and create it as a plugin. In a chat, type `@` to choose it. It works on the Pro plan; other plans can differ.
- **Gemini:** open [Customise, then Connectors](https://gemini.google.com/customize/connectors) and add a custom one. Google's help says this is for the US only, but it has worked in Belgium.

A page on your own site then asks for your access token. On the computer where you ran setup, `easylink token` copies it. If the command is not found, run `python3 skill/easylink/bin/easylink token` in the Easylink folder (on Windows: `py -3 skill/easylink/bin/easylink token`). A connection lasts until 90 days without use.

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
easylink delete <link>
```

## Keep it running

- **Update:** `git pull && npm install && npm run setup`. Your links, token and settings stay.
- **Lost the token, or shared it by accident:** `npm run setup -- --new-token`. This disconnects every app and computer.
- **Change your name, website or picture:** run setup again with `--name`, `--website` or `--icon`.
- **Change your address:** `npm run setup -- --domain <new address>`. Links to the old address keep working.
- **Colors:** the top of `public/_/share.css`.
- **Your settings** are in `wrangler.jsonc`, which git ignores. Keep a copy: updates need it. Without it, `npm run setup -- --adopt` finds your site again by its name.

## What it knows about your readers

It keeps no IP addresses and sets no tracking cookies. For each view it stores the time, country, kind of device, browser, the site the reader came from, and a code that changes every day, to tell visitors apart.

A link is private in that nobody can guess it. Anyone who has it can open it, so use a password for anything that matters. Passwords protect the page on the site; the files are not end-to-end encrypted, and you and Cloudflare can read them.

## Development

```bash
printf 'API_TOKEN=local-dev-token\nSIGNING_SECRET=local-dev-signing-secret\n' > .dev.vars
npm run dev      # local, with the example settings
npm run check    # types and tests
```

Point the command at it with `EASYLINK_URL=http://localhost:8787 EASYLINK_TOKEN=local-dev-token`. [AGENTS.md](AGENTS.md) explains how the code is split and what must stay true.

## Thanks

Inspired by Fabrizio Rinaldi's share.fabrizio.so. [MIT license](LICENSE); the fonts (Inter, Newsreader, JetBrains Mono) are under the SIL Open Font License.
