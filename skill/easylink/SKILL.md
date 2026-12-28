---
name: easylink
description: "Publish a file, Markdown document, HTML page, image, video or zip to the user's own Easylink site and return a private link, optionally with a password or expiry. Use when the user says \"share this\", \"give me a link to this\", \"publish this\", \"put this online\" or names Easylink or their link site, and to update, list, delete or check views of something already shared there. On a computer, use this instead of the site's connector tools (publish_link, list_links and so on). Not for deploying websites or apps."
---

# Easylink

`easylink` publishes one file on the user's own site and prints its link. Anyone with the link can open it, search engines are told not to index it, and it can carry a password.

```bash
easylink publish plan.md                          # typeset page
easylink publish demo.html --title "Demo"         # live HTML page
easylink publish build.zip --expires 30d          # file card with a download button
easylink publish offer.md --password              # generates a password and prints it
```

If the command is not found, run the script next to this file: `python3 <this folder>/bin/easylink` (`py -3` on Windows).

## This command or the connector

The same site can also be connected as an app, with tools like `publish_link`. When both are available, use `easylink`: it also takes files, pictures and videos, and sends a file as it is instead of retyping it. Use the connector's tools when you cannot run commands, or when `easylink` is not connected on this computer. Both work on the same links, so either can update what the other published.

## Publish

1. **Settle what to share.** If the user means something from the conversation ("share that"), write it to a temporary file first, as Markdown unless a page needs layout or interaction. Write it for its reader: a clear `# Title`, a first paragraph that works as the link preview, no references to this chat. A folder has to be zipped first.
2. **Read it before it leaves the computer.** Look for secrets, tokens, `.env` files, customer names, private paths and internal hostnames, including inside a zip. Remove them or ask. The request to share covers the content the user named, not what happens to sit next to it.
3. **Publish,** and act on any warnings: they name images and links that will be broken for the reader.
4. **Reply with the link on its own line,** then the password if there is one and the expiry. Suggest sending the password through a different channel than the link.

Options:

- `--password` generates one; `--set-password "..."` uses the one the user chose (6 characters or more). Use it when the user asks. When content looks confidential and they did not, suggest it. The password is shown once and cannot be looked up later.
- `--expires 12h|7d|4w|2027-01-31|never`. New links use the site's default expiry (7 days unless changed in Settings). Say so when a default expiry applies.
- `--title`, `--description` set the page title and link preview.
- `--kind file` shares a `.md` or `.html` as a download instead of rendering it.

Limits: 2 MB per Markdown document, 95 MB per file. Local images and videos in Markdown are uploaded with it, and local images, styles and scripts in HTML are folded in (styles and scripts only from the page's own folder). A shared HTML page runs sandboxed: `localStorage` and cookies throw, so the page must work without them.

## Manage

Every command takes the link or its ID:

```bash
easylink update <link> plan.md        # new content, same link
easylink update <link> --password     # add or replace a password; --no-password removes it
easylink update <link> --expires 30d  # also revives a link that expired under 30 days ago
easylink stats <link>                 # views, visitors, downloads, countries, referrers
easylink list
easylink admin                        # print a one-time sign-in link for the browser dashboard
easylink delete <link>                # permanent, so only when the user asks
```

When the user wants a change to something already shared, update it rather than publishing a second link. Views leave out link-preview bots and visits made while signed into the dashboard.

## Not connected on this computer

The command needs `~/.config/easylink/config.json`. If it is missing, the user runs `easylink login <address>` in their own terminal and pastes their access token there. Never ask for the token in the chat, print it, or put it in a command line.
