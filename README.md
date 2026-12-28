# Easylink

**Ask your AI for a link.** Say "share this" to Claude, ChatGPT or Gemini, and get a private page on your own site to send to anyone.

### [See what it does: easylink.page](https://easylink.page/)

https://github.com/user-attachments/assets/6f009d97-dd49-4e96-90d2-c0f537c7d151

- **They just open it.** No account, no app. Documents, interactive pages, pictures, videos and files.
- **It stays yours after you send it.** Change it, add a password, see if it was opened, or take it down. The link stays the same.
- **Your own private dashboard.** Sign in at `/admin` to see every link and its 30-day analytics in one place, manage passwords and expiry right from the top bar of any link you open, and approve Claude, ChatGPT or Gemini in one click.
- **Free and open source.** It runs in your own Cloudflare account, and normal personal use fits in the free tier.

## Get your own

Paste this into Claude Code, Codex or another AI agent on your computer. It guides you one step at a time.

```text
Set up Easylink for me from https://github.com/mugoosse/easylink

Read SETUP.md there and guide me through it one step at a time. I am not technical: do what you can yourself, explain the rest in plain words, and ask me before you install or replace anything.
```

You need a free [Cloudflare account](https://dash.cloudflare.com/sign-up). It asks for a payment method for file storage, but the first 10 GB are free. Your own domain is optional: email on it keeps working, and without one you get a free `workers.dev` address.

## More

- [Guide](docs/guide.md): set it up by hand, connect your apps, use the command, update, develop
- [Setup steps](SETUP.md) your agent follows
- Stuck? [Open an issue](https://github.com/mugoosse/easylink/issues)

## Privacy

Easylink keeps no IP addresses and sets no tracking cookies. For each view it stores the time, country, kind of device, browser, the site the reader came from, and a code that changes every day, to tell visitors apart.

Nobody can guess a link, but anyone who has it can open it, so use a password for anything that matters. Passwords protect the page on the site; the files are not end-to-end encrypted, and you and Cloudflare can read them.

## License

[MIT](LICENSE). The fonts (Inter, Newsreader, JetBrains Mono) are under the SIL Open Font License.

## Credits

The idea came from [Fabrizio Rinaldi](https://github.com/linuz90) and his own share site.
