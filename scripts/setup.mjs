/**
 * Puts Easylink on your own Cloudflare account, and updates it later. Running it again is safe: it keeps your data, token and settings.
 *
 *   npm run setup                                                   asks what it needs
 *   npm run setup -- --domain links.example.com --name "Sam Example"   for an AI agent
 *   npm run setup -- --new-token                                    replaces the token and disconnects every app
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { installSkill } from "./install-skill.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const CONFIG = join(root, "wrangler.jsonc");
const CLI_CONFIG = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "easylink", "config.json");
// The secrets of a deploy that has not been confirmed yet. Without it, a failure at the wrong moment loses the only copy of the token.
const pendingFile = (config) => join(root, `.setup-secrets.${config.vars.SITE_ID}.json`);
const NO_ID = /^[0-]+$/; // The template's placeholder.
const WRANGLER = join(root, "node_modules", "wrangler", "bin", "wrangler.js");

const HELP = `npm run setup -- [options]

  --domain <host>       where links live, like links.example.com. The domain must be in your Cloudflare account.
                        Use "none" for a free workers.dev address.
  --name <name>         your name, shown on every page
  --first-name <name>   used in "Ask Sam for a new one" (default: the first word of --name)
  --website <url>       where your name links to (optional; "none" removes it)
  --icon <file.png>     your picture or logo, square (optional)
  --account <id>        the Cloudflare account, when your login has several
  --worker <name>       the name in Cloudflare (default: easylink)
  --adopt               continue with an Easylink that is already in this account, when its wrangler.jsonc is not here
  --replace-dns         let --domain take over from DNS records that already exist for it
  --new-token           replace the access token. Every connected app, computer and browser session has to sign in again.
  --reset-password      print a one-time 15-minute link to set a new admin password
  --no-skill            do not install the easylink command and skill on this computer`;

class SetupError extends Error {}
const fail = (message) => {
  throw new SetupError(message);
};
const step = (message) => console.log(`\n${message}`);

const readJson = (file, comments = false) => {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(comments ? text.replace(/^\s*\/\/.*$/gm, "") : text);
  } catch {
    return fail(`${file} cannot be read. Fix it, or delete it and run setup again.`);
  }
};

function writePrivate(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

let accountId;
/** Runs Wrangler. `show` streams its output, the rest is captured. */
function wrangler(args, { show = false, allowFailure = false } = {}) {
  const env = { ...process.env, WRANGLER_SEND_METRICS: "false", ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}) };
  const run = spawnSync(process.execPath, [WRANGLER, ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    stdio: ["ignore", show ? "inherit" : "pipe", show ? "inherit" : "pipe"],
  });
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  if (run.status !== 0 && !allowFailure) fail(`\`wrangler ${args.slice(0, 3).join(" ")}\` failed.${output ? `\n${output.trim()}` : ""}`);
  return { ok: run.status === 0, stdout: run.stdout ?? "", output };
}

/** Wrangler can print notices around its JSON. */
function parseOutput(text) {
  const start = text.search(/[[{]/);
  try {
    return JSON.parse(text.slice(start, Math.max(text.lastIndexOf("]"), text.lastIndexOf("}")) + 1));
  } catch {
    return fail(`Wrangler answered something unexpected:\n${text.trim()}`);
  }
}

async function readAnswers(options, current) {
  const before = {
    domain: current?.routes?.[0]?.pattern ?? (current?.workers_dev ? "none" : undefined),
    name: current?.vars?.OWNER_NAME,
    firstName: current?.vars?.OWNER_FIRST_NAME,
    website: current?.vars?.OWNER_URL,
  };
  const answers = {
    domain: options.domain ?? before.domain,
    name: options.name ?? before.name,
    website: options.website ?? before.website,
  };
  if (!answers.domain || !answers.name) {
    if (!process.stdin.isTTY) fail(`--domain and --name are needed.\n\n${HELP}`);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    answers.domain ||= (await prompt.question("Address for your links, like links.example.com (Enter for a free workers.dev address): ")).trim() || "none";
    answers.name ||= (await prompt.question("Your name, as readers see it: ")).trim();
    answers.website ??= (await prompt.question("Your website, to link your name to (Enter to skip): ")).trim();
    prompt.close();
  }
  if (!answers.name) fail("A name is needed.");
  answers.firstName = options["first-name"] ?? (options.name ? undefined : before.firstName) ?? answers.name.split(/\s+/)[0];

  answers.domain = answers.domain.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (answers.domain === "none") answers.domain = null;
  else if (!/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(answers.domain)) fail(`"${answers.domain}" is not a domain name.`);

  if (!answers.website || answers.website === "none") answers.website = "";
  else {
    const url = URL.parse(answers.website.includes("://") ? answers.website : `https://${answers.website}`);
    if (!url || !/^https?:$/.test(url.protocol)) fail(`"${answers.website}" is not a web address.`);
    answers.website = url.href;
  }
  return answers;
}

function chooseAccount(wanted) {
  const result = wrangler(["whoami", "--json"], { allowFailure: true });
  if (!result.ok) fail("You are not logged in to Cloudflare. Run `npx wrangler login`, approve it in the browser, then run setup again.");
  const accounts = parseOutput(result.stdout).accounts ?? [];
  const match = accounts.find(({ id }) => id === wanted);
  if (match) return match;
  if (!wanted && accounts.length === 1) return accounts[0];
  return fail(`${wanted ? `Your login has no Cloudflare account ${wanted}.` : `Your login has ${accounts.length} Cloudflare accounts.`} Run setup again with --account and one of these IDs:\n${accounts.map(({ id, name }) => `  ${id}  ${name}`).join("\n")}`);
}

/** Asked over HTTPS so it works on every system. Null when there is no clear answer. */
async function lookUp(name, type) {
  const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${name}&type=${type}`, { headers: { accept: "application/dns-json" } }).catch(() => null);
  const answer = response?.ok ? await response.json().catch(() => null) : null;
  // 0 is an answer and 3 says the name does not exist.
  return answer?.Status === 0 || answer?.Status === 3 ? (answer.Answer ?? []).map(({ data }) => String(data)) : null;
}

/** Where the domain points now, or null when that is unknown. */
async function existingRecords(domain) {
  const found = await Promise.all(["A", "AAAA", "CNAME"].map((type) => lookUp(domain, type)));
  return found.includes(null) ? null : [...new Set(found.flat())];
}

const hostName = (value) => value.toLowerCase().replace(/\.$/, "");

/** Mail records stay as they are, so mail only stops if it is delivered to the very address this site takes over. */
async function checkMail(domain) {
  const servers = ((await lookUp(domain, "MX")) ?? []).map((record) => hostName(record.split(/\s+/).at(-1))).filter(Boolean);
  for (const server of servers) {
    const aliases = server === domain ? [server] : ((await lookUp(server, "CNAME")) ?? []).map(hostName);
    if (aliases.includes(domain)) fail(`Email for ${domain} is delivered to that same address, and would stop if this site took it over. Choose another address, like links.${domain}.`);
  }
  return servers.length > 0;
}

/** Whether this very site answers there. Nothing secret is sent: another site may still be answering. */
async function isThisSite(url, siteId) {
  if (!siteId) return false;
  const response = await fetch(`${url}/.well-known/easylink`, { redirect: "manual", signal: AbortSignal.timeout(10_000) }).catch(() => null);
  const answer = response?.ok ? await response.json().catch(() => null) : null;
  return answer?.site === siteId;
}

async function waitForSite(url, siteId) {
  const deadline = Date.now() + Number(process.env.EASYLINK_SETUP_WAIT ?? 300) * 1000;
  const { hostname } = new URL(url);
  // A computer that asks for an address before it exists remembers "no such address" for up to half an hour. So first ask elsewhere.
  while ((await existingRecords(hostname))?.length === 0 || !(await isThisSite(url, siteId))) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  return true;
}

const findDatabase = (name) => parseOutput(wrangler(["d1", "list", "--json"]).stdout).find((database) => database.name === name)?.uuid;
const findNamespace = (title) => parseOutput(wrangler(["kv", "namespace", "list"]).stdout).find((namespace) => namespace.title === title)?.id;
const hasBucket = (name) => wrangler(["r2", "bucket", "info", name, "--json"], { allowFailure: true }).ok;

/** The names of the Worker's secrets, or null when there is no such Worker. */
function workerSecrets(worker) {
  const listed = wrangler(["secret", "list", "--name", worker, "--format", "json"], { allowFailure: true });
  if (listed.ok) return parseOutput(listed.stdout).map(({ name }) => name);
  if (/10007|does not exist|not found/i.test(listed.output)) return null;
  return fail(`Cannot check what is already in this account.\n${listed.output.trim()}`);
}

const kvTitle = (worker) => `${worker}-connections`;

/** Without our own settings file, anything that has our name may be somebody else's. */
function checkNamesAreFree(worker) {
  const taken = [
    workerSecrets(worker) && "a Worker",
    findDatabase(worker) && "a database",
    findNamespace(kvTitle(worker)) && "a KV namespace",
    hasBucket(worker) && "an R2 bucket",
  ].filter(Boolean);
  if (taken.length) {
    fail(
      `This Cloudflare account already has ${taken.join(", ")} named "${worker}".\n` +
        "If that is your Easylink, copy wrangler.jsonc from where you set it up, or run setup again with --adopt.\n" +
        "If it is something else, choose another name with --worker.",
    );
  }
}

/** Creates what the settings do not name yet, and saves each ID right away, so setup can go on after it stops halfway. */
function createStorage(config) {
  const [database] = config.d1_databases;
  if (NO_ID.test(database.database_id)) {
    const name = database.database_name;
    if (!findDatabase(name)) wrangler(["d1", "create", name]);
    database.database_id = findDatabase(name) ?? fail("The database was created but cannot be found. Run setup again.");
    writeConfig(config);
  }
  console.log("  Database ready");

  const [namespace] = config.kv_namespaces;
  if (NO_ID.test(namespace.id)) {
    const title = kvTitle(config.name);
    if (!findNamespace(title)) wrangler(["kv", "namespace", "create", title]);
    namespace.id = findNamespace(title) ?? fail("The storage for connections was created but cannot be found. Run setup again.");
    writeConfig(config);
  }
  console.log("  Connections ready");

  const bucket = config.r2_buckets[0].bucket_name;
  if (!hasBucket(bucket)) {
    const created = wrangler(["r2", "bucket", "create", bucket], { allowFailure: true });
    if (/10042|enable R2/i.test(created.output)) {
      fail(
        `File storage (R2) is not switched on in this account. Open https://dash.cloudflare.com/${accountId}/r2/overview, switch it on, then run setup again.\n` +
          "Cloudflare asks for a payment method, but the first 10 GB are free.",
      );
    }
    if (!created.ok) fail(created.output.trim());
  }
  console.log("  File storage ready");
}

const writeConfig = (config) =>
  writeFileSync(CONFIG, `// Written by \`npm run setup\`. Your settings: keep a copy, git ignores this file.\n${JSON.stringify(config, null, 2)}\n`);

/** Puts the Worker online and returns its address. */
function deploy(config, hasSecrets) {
  const folder = mkdtempSync(join(tmpdir(), "easylink-"));
  const report = join(folder, "report.ndjson");
  try {
    process.env.WRANGLER_OUTPUT_FILE_PATH = report;
    const { ok } = wrangler(["deploy", ...(hasSecrets ? ["--secrets-file", pendingFile(config)] : [])], { show: true, allowFailure: true });
    delete process.env.WRANGLER_OUTPUT_FILE_PATH;
    if (!ok) {
      const hint = !config.routes.length
        ? `If Cloudflare says you need a workers.dev subdomain, choose one at https://dash.cloudflare.com/${accountId}/workers/onboarding first.`
        : "Check that the domain is active in this Cloudflare account.";
      fail(`Cloudflare did not accept it; the reason is above. ${hint}\nThen run setup again: it goes on where it stopped.`);
    }
    if (config.routes.length) return `https://${config.routes[0].pattern}`;
    const lines = readFileSync(report, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    const target = lines.find(({ type }) => type === "deploy")?.targets?.find((value) => String(value).includes(".workers.dev"));
    if (!target) fail("It is online, but its workers.dev address is unknown. Run setup again.");
    return `https://${String(target).replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      ...Object.fromEntries(["domain", "name", "first-name", "website", "icon", "account", "worker"].map((name) => [name, { type: "string" }])),
      ...Object.fromEntries(["adopt", "replace-dns", "new-token", "reset-password", "no-skill", "help"].map((name) => [name, { type: "boolean", default: false }])),
    },
  });
  if (options.help) return console.log(HELP);
  if (!existsSync(WRANGLER)) fail("Run `npm install` first.");
  if (options.icon && !(existsSync(options.icon) && readFileSync(options.icon).subarray(1, 4).toString() === "PNG")) fail(`${options.icon} is not a PNG file.`);

  const current = readJson(CONFIG, true);
  for (const [option, value] of [["worker", current?.name], ["account", current?.account_id]]) {
    if (value && options[option] && options[option] !== value) {
      fail(`This folder belongs to the site with --${option} ${value}. For a second site, clone Easylink into another folder and run setup there.`);
    }
  }
  const answers = await readAnswers(options, current);
  const worker = current?.name ?? options.worker ?? "easylink";
  if (!/^[a-z0-9]([a-z0-9-]{1,48}[a-z0-9])$/.test(worker)) fail("--worker takes lowercase letters, numbers and dashes, 3 to 50 characters.");
  const account = chooseAccount(current?.account_id ?? options.account);
  accountId = account.id;

  // The first address is the main one. Earlier addresses stay, because links that went out use them.
  const before = current?.routes ?? [];
  const main = before.find(({ pattern }) => pattern === answers.domain) ?? { pattern: answers.domain, custom_domain: true };
  const routes = answers.domain ? [main, ...before.filter((route) => route !== main)] : [];

  for (const { pattern: domain, custom_domain } of routes) {
    if (!custom_domain) continue;
    const records = await existingRecords(domain);
    // Free, and must not be opened yet: see waitForSite.
    if (records?.length === 0) continue;
    if (await isThisSite(`https://${domain}`, current?.vars?.SITE_ID)) continue;
    const hasMail = await checkMail(domain);
    if (options["replace-dns"]) continue;
    // Wrangler replaces records without asking, so not knowing is not good enough.
    if (!records) fail(`Cannot check whether ${domain} is in use. Try again, or pass --replace-dns if you are sure it is free.`);
    fail(
      `${domain} already points somewhere (${records.join(", ")}), and this site does not answer there.\n` +
        "If you ran setup only just now, the address may need more time: run setup again in half an hour.\n" +
        `If a website or anything else lives there, choose another address, like links.${domain}.\n` +
        `If it is a leftover, run setup again with --replace-dns.${hasMail ? ` Email for ${domain} keeps working: its records are separate and stay.` : ""}`,
    );
  }
  if (!current && !options.adopt) checkNamesAreFree(worker);

  if (options.icon) copyFileSync(options.icon, join(root, "public", "_", "custom-icon.png"));
  const template = readJson(join(root, "wrangler.example.jsonc"), true);
  template.d1_databases[0].database_name = template.r2_buckets[0].bucket_name = worker;
  const config = {
    ...template,
    // Everything in an existing file is kept, so the storage and your own changes stay as they are.
    ...current,
    // Except what follows the code, so an update brings it along.
    ...Object.fromEntries(["main", "compatibility_date", "compatibility_flags", "assets", "version_metadata", "secrets", "triggers"].map((key) => [key, template[key]])),
    name: worker,
    account_id: accountId,
    workers_dev: !answers.domain || current?.workers_dev === true,
    routes,
    vars: {
      ...template.vars,
      SITE_ID: randomBytes(8).toString("hex"),
      ...current?.vars,
      OWNER_NAME: answers.name,
      OWNER_FIRST_NAME: answers.firstName,
      OWNER_URL: answers.website,
      ...(options.icon ? { ICON: "/_/custom-icon.png" } : {}),
    },
  };
  writeConfig(config);

  step(`Preparing storage in the Cloudflare account "${account.name}"`);
  createStorage(config);

  // Secrets that already exist stay: a new signing secret would lock out readers, a new token every app.
  const existing = workerSecrets(worker) ?? [];
  const secrets = readJson(pendingFile(config)) ?? {};
  if (!existing.includes("SIGNING_SECRET")) secrets.SIGNING_SECRET ??= randomBytes(32).toString("base64url");
  if (!existing.includes("API_TOKEN")) secrets.API_TOKEN ??= newToken();
  if (options["new-token"]) secrets.API_TOKEN = newToken();
  const hasSecrets = Object.keys(secrets).length > 0;
  if (hasSecrets) writePrivate(pendingFile(config), secrets);

  step("Putting it online");
  wrangler(["d1", "migrations", "apply", "DB", "--remote"], { show: true });
  const url = deploy(config, hasSecrets);

  let easylink;
  if (!options["no-skill"]) {
    step("Installing the command and skill on this computer");
    easylink = installSkill();
  }
  easylink ??= "easylink";

  step(`Waiting for ${url} to answer. A new address can take a few minutes.`);
  if (!(await waitForSite(url, config.vars.SITE_ID))) {
    fail(`${url} is set up but does not answer on this computer yet. Its certificate may still be in the making, or this computer looked for the address before it existed. Run setup again in half an hour to finish.`);
  }

  const saved = readJson(CLI_CONFIG);
  const isOurs = (address) => {
    const { host } = new URL(address);
    return address === url || before.some(({ pattern }) => pattern === host) || (current?.workers_dev && host.startsWith(`${worker}.`) && host.endsWith(".workers.dev"));
  };
  let token = secrets.API_TOKEN ?? (saved && isOurs(saved.url) ? saved.token : undefined);
  if (token && !secrets.API_TOKEN) {
    // It may have been replaced from another computer. This site has just shown it is ours, so it may see the token.
    const response = await fetch(`${url}/api/shares`, { headers: { authorization: `Bearer ${token}` }, redirect: "manual" }).catch(() => null);
    if (response?.status === 401) token = undefined;
  }
  if (token) {
    if (saved && saved.token !== token && saved.url !== url) {
      // Another site's token may exist nowhere else.
      const backup = `${CLI_CONFIG}.${new URL(saved.url).host.replace(/[^a-z0-9.-]/gi, "_")}`;
      writePrivate(backup, saved);
      console.log(`This computer was connected to ${saved.url}. Its settings are kept in ${backup}`);
    }
    writePrivate(CLI_CONFIG, { url, token });
  }
  rmSync(pendingFile(config), { force: true });

  let setupLink;
  let linkFailed = false;
  const forceSetupLink = options["reset-password"] || options["new-token"];
  if (token) {
    const linkResponse = await fetch(`${url}/api/admin/link`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ purpose: "setup", only_if_unset: !forceSetupLink }),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    const linkBody = linkResponse?.ok ? await linkResponse.json().catch(() => null) : null;
    const parsedLink = typeof linkBody?.url === "string" ? URL.parse(linkBody.url) : null;
    const validLink =
      linkBody?.setup === true &&
      parsedLink &&
      parsedLink.origin === new URL(url).origin &&
      parsedLink.pathname.startsWith("/admin/enter/") &&
      parsedLink.pathname.length > "/admin/enter/".length;
    if (validLink) {
      setupLink = parsedLink.href;
    } else if (linkBody?.setup !== false) {
      linkFailed = true;
    }
  } else if (options["reset-password"]) {
    fail("This computer does not have the current access token, so it cannot create a password reset link. Run `easylink login` first or `npm run setup -- --new-token`.");
  }

  if (options["reset-password"] && !setupLink) {
    fail("Could not create a password reset link right now. Check that your site is reachable and run `npm run setup -- --reset-password` again.");
  }

  const nextSteps = setupLink
    ? `Open this one-time link within 15 minutes to set your admin password and connect Claude, ChatGPT or Gemini:\n  ${setupLink}\n\nOnce signed in, connecting an app takes one click, with no token to paste.`
    : linkFailed
      ? `Dashboard: ${url}/admin\nCould not fetch a first-time setup link automatically. Run \`npm run setup -- --reset-password\` (or \`${easylink} admin --reset-password\`) to print one.`
      : `Dashboard: ${url}/admin\nConnect Claude, ChatGPT or Gemini from ${url}/admin/connect (one click while signed in).`;

  console.log(`
Done: ${url}

${token ? `This computer is connected: ask your AI agent to share something, or run \`${easylink} publish <file>\`.` : `This computer does not have the current access token. Run \`${easylink} login ${new URL(url).host}\` and paste it, or replace it with \`npm run setup -- --new-token\`.`}

${nextSteps}`);
}

const newToken = () => `easylink_${randomBytes(32).toString("base64url")}`;

try {
  await main();
} catch (error) {
  if (!(error instanceof SetupError) && !String(error?.code).startsWith("ERR_PARSE_ARGS")) throw error;
  console.error(`\nSetup stopped: ${error.message}`);
  process.exitCode = 1;
}
