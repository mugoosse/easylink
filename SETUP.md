# Setting up Easylink with someone

For the AI agent doing the setup. The person you are helping may never have used a terminal, GitHub or Cloudflare. Run every command yourself, ask one thing at a time, and leave them only what needs their own hands: signing in, paying, and approving. Say in one sentence what a step is for, in their language, without jargon.

Ask before you install a program, replace anything, or spend money. Never ask for a password or their access token, and never print the token.

## 1. Agree on the basics

Ask for:

- **The address for their links.** Their own domain (`example.com`), a part of it (`links.example.com`), or a free address ending in `workers.dev`. If a website already uses the domain, suggest `links.` in front of it. Email on the domain is no obstacle: setup leaves mail records alone, and stops if mail runs on the same address.
- **Their name** as readers should see it, and their website if they want their name to link to it.

## 2. Prepare the computer

Check for Git, Node 22 or later and Python 3.9 or later (`git --version`, `node --version`, `python3 --version`; on Windows `py -3 --version`). Say what is missing and offer to install it from the official source or the computer's package manager.

Clone this repository into a folder that can stay, such as `easylink` in their home folder, and run `npm install` there. If the folder already exists, look inside first: it may be an earlier setup to continue. Updates need this folder, so tell them where it is.

## 3. Prepare Cloudflare

Cloudflare runs their site. Give them one link at a time and wait until they say it is done.

1. **An account:** <https://dash.cloudflare.com/sign-up>, or the one they have. If their domain is already on Cloudflare, it must be the account that holds it.
2. **Their domain,** if it is not on Cloudflare yet: they add it under **Domains** and change the nameservers where they bought it. Before they switch, compare the imported DNS records with the old ones, mail records above all, or their email can stop. It can take hours. They can also start with a free address and switch to their own later; links that went out keep working.
3. **File storage (R2):** <https://dash.cloudflare.com/?to=/:account/r2/overview>. Tell them beforehand that it asks for a payment method, and that the first 10 GB are free.
4. **Only for a free address:** they choose its name at <https://dash.cloudflare.com/?to=/:account/workers/onboarding>.

Then run `npx wrangler login`. Tell them a browser page will open where they approve access, and wait for it.

## 4. Run setup

```bash
npm run setup -- --domain <address> --name "<name>" --website <site>
```

Use `--domain none` for a free address, and leave out `--website` if they have none. Allow ten minutes for it: a new address needs time to start working. Do not open or look up a new address before setup is done, or this computer can remember for half an hour that it does not exist. Setup can be run again at any time and goes on where it stopped.

If it stops, it says why and what to do next. Put that in plain words. Two options need their explicit yes:

- `--replace-dns` takes the address away from whatever it points to now. First open the address and tell them what is there, even if that is only an error page. Ask whether they still use it.
- `--adopt` continues with an Easylink that is already in their account. Use it only if they set one up before.

If their login has several accounts, setup lists them. Ask which one holds the domain, and pass it with `--account`.

## 5. Show that it works

Write a short welcome document, publish it with `easylink publish`, and give them the link to open. Ask whether you may delete it afterwards. If the command is not found, use `python3 skill/easylink/bin/easylink` in this folder (on Windows `py -3 skill/easylink/bin/easylink`).

## 6. Set your admin password and connect their apps

Setup prints a one-time link valid for 15 minutes. Give them that link to open in their browser. They choose an admin password there (advise them to save it in their password manager), which signs their browser into their dashboard and takes them straight to the **Connect apps** page.

Because their browser is now signed in, connecting each app takes one click with no token to paste. Ask which apps they use, and walk through them one by one using the address `https://<address>/mcp`:

- **Claude** on the web, desktop or phone: in the connector settings they add a custom connector with `https://<address>/mcp` and leave the sign-in choices as they are. Adding it once covers all three.
- **ChatGPT:** at <https://chatgpt.com/plugins> they click **Add**, then **Add custom MCP server**, enter a name and the same address, accept the warning and create it as a plugin. In a chat they choose it with `@`. Not every plan may allow publishing.
- **Gemini:** at <https://gemini.google.com/customize/connectors> they add a custom connector with the same address. It is not available everywhere.
- **Claude Code and Codex on this computer** are ready, also inside other apps such as T3 Code. They may need a new session to notice.

Menus change, so if a step does not match what they see, look up the current one. If the setup link expires before they open it, run `npm run setup -- --reset-password` to print a fresh one.

## 7. Finish

Tell them, briefly: their address, their dashboard at `https://<address>/admin` (where they can see all links, analytics, and manage any shared link directly from the top owner bar), what they can now say ("share this with a password", "did anyone open it?", "open my dashboard"), where the folder is, and that "update Easylink" is all they need to say to you later. For that, run `git pull && npm install && npm run setup` in the folder.
