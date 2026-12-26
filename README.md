# Easylink

Ask your AI to share something, and get a private link on your own domain.

> "Publish this proposal with a password." "Update that link with the new price." "Did anyone open it yet?"

It works from Claude and ChatGPT (web, desktop and phone) and from agents on your computer, like Claude Code and Codex. It runs on your own Cloudflare account, so what you share stays yours. Normal personal use fits in Cloudflare's free tier.

| You share | Your reader gets |
| --- | --- |
| A document | A typeset page, with your pictures and videos |
| An HTML page | The page itself, live, in a sandbox |
| Any other file | A page with a download button, and a preview for images, video, audio and PDF |

Every link can have a password and an expiry date, counts its views, and stays out of search engines. Changing what you shared keeps the link the same.

## Set it up

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up). Links on your own domain also need that domain to be in the account; without one you get a free `workers.dev` address (choose its name once under [Workers](https://dash.cloudflare.com/?to=/:account/workers/onboarding)).

Switch on [R2 file storage](https://dash.cloudflare.com/?to=/:account/r2/overview) in Cloudflare first. It asks for a payment method, but the first 10 GB are free.

### Let your AI agent do it

Paste this into Claude Code, Codex or another agent on your computer:

```text
Set up Easylink for me from https://github.com/mugoosse/easylink

1. Clone it into a permanent folder and read its README. It needs Node 22 or later, and Python 3.9 or later. Tell me before you install anything.
2. Ask me for the address I want for my links (or none, for a free one), my name as readers should see it, and my website if I have one.
3. Run `npm install`, then `npx wrangler login`. I will approve it in the browser.
4. Run `npm run setup -- --domain <address> --name "<name>" --website <site>`. If it stops, explain why in plain words and ask me before you use --replace-dns or --adopt.
5. Publish a short test document, give me the link, and delete it when I say so.
6. Tell me how to connect Claude or ChatGPT. Never print my access token or ask me for it.
```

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

**Claude** (web, desktop, phone): in the connector settings, add a custom connector with the address `https://<your address>/mcp`.

**ChatGPT**: add the same address as a custom app. Which plans allow that, and where the setting is, changes now and then; ChatGPT's help pages have the current steps.

A page on your own site then asks for your access token. On the computer where you ran setup, `easylink token` copies it. If the command is not found, run `python3 skill/easylink/bin/easylink token` in the Easylink folder (on Windows: `py -3 skill/easylink/bin/easylink token`). A connection lasts until 90 days without use.

**Another computer** with Claude Code or Codex: clone this repo there, run `npm run install-skill`, then the `login` command it shows, and paste the token.

A chat app can only send text, so it publishes documents and HTML pages. For files, or documents with local pictures, use an agent on your computer.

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
