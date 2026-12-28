// Runs the real setup against a fake Cloudflare: a stand-in for Wrangler that keeps its state in a file, and no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));

const FAKE_WRANGLER = `
const fs = require("node:fs");
const file = process.env.FAKE_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const command = args.join(" ");
state.log.push(command);
const out = (value) => console.log(JSON.stringify(value));
const bad = (text) => { console.error(text); process.exitCode = 1; };
if (command.startsWith("whoami")) state.accounts ? out({ loggedIn: true, accounts: state.accounts }) : bad("Not logged in");
else if (command.startsWith("d1 list")) out(state.databases);
else if (command.startsWith("d1 create")) state.databases.push({ name: args[2], uuid: "db-id" });
else if (command === "kv namespace list") out(state.namespaces);
else if (command.startsWith("kv namespace create")) state.namespaces.push({ title: args[3], id: "kv-id" });
else if (command.startsWith("r2 bucket info")) state.bucket ? out({}) : bad("not found");
else if (command.startsWith("r2 bucket create")) state.r2 ? (state.bucket = args[3]) : bad("Please enable R2 through the Cloudflare Dashboard. [code: 10042]");
else if (command.startsWith("secret list")) state.secrets ? out(Object.keys(state.secrets).map((name) => ({ name }))) : bad("This Worker does not exist on your account. [code: 10007]");
else if (args[0] === "deploy" && state.failDeploy) {
  // Like Wrangler: the Worker and its secrets are up, then the domain fails.
  state.secrets = JSON.parse(fs.readFileSync(args[args.indexOf("--secrets-file") + 1], "utf8"));
  bad("route failed");
}
else if (args[0] === "deploy") {
  const config = JSON.parse(fs.readFileSync("wrangler.jsonc", "utf8").replace(/^\\/\\/.*\\n/, ""));
  state.live = config.vars.SITE_ID;
  const at = args.indexOf("--secrets-file");
  state.secrets = { ...state.secrets, ...(at > 0 ? JSON.parse(fs.readFileSync(args[at + 1], "utf8")) : {}) };
  fs.writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify({ type: "deploy", targets: ["https://easylink.sam.workers.dev"] }) + "\\n");
}
fs.writeFileSync(file, JSON.stringify(state));
`;
const FAKE_NETWORK = `
import { appendFileSync, readFileSync } from "node:fs";
globalThis.fetch = async (url, options) => {
  const { live, dns, mail, mailAlias, dnsStatus = 0, down, secrets, adminReady, failAdminLink, adminLinkBody } = JSON.parse(readFileSync(process.env.FAKE_STATE, "utf8"));
  const type = String(url).includes("dns-query") && new URL(url).searchParams.get("type");
  if (type === "MX") return Response.json({ Status: 0, Answer: mail && [{ data: "10 " + mail }] });
  if (type === "CNAME" && String(url).includes("name=mail.")) return Response.json({ Status: 0, Answer: mailAlias && [{ data: mailAlias }] });
  if (type) return Response.json({ Status: dnsStatus, Answer: (dns || live) && [{ data: dns || "104.21.0.1" }] });
  appendFileSync(process.env.FAKE_STATE + ".opened", url + "\\n");
  if (down) throw new Error("no certificate");
  if (options?.headers?.authorization) {
    if (!live) throw new Error("the token went to a site that is not ours");
    if (options.headers.authorization !== "Bearer " + secrets.API_TOKEN) return new Response(null, { status: 401 });
    if (String(url).endsWith("/api/admin/link")) {
      if (failAdminLink) return new Response("boom", { status: 500 });
      if (adminLinkBody) return Response.json(adminLinkBody);
      const body = JSON.parse(options.body || "{}");
      const origin = new URL(url).origin;
      if (body.only_if_unset && adminReady) return Response.json({ setup: false, admin_url: origin + "/admin" });
      return Response.json({ setup: true, url: origin + "/admin/enter/one-time-setup-token", admin_url: origin + "/admin" }, { status: 201 });
    }
    return new Response(null, { status: 200 });
  }
  return Response.json({ site: live ?? "another site" });
};`;

let folder;
let home;
const stateFile = () => join(folder, "state.json");
const state = () => JSON.parse(readFileSync(stateFile(), "utf8"));
const change = (values) => writeFileSync(stateFile(), JSON.stringify({ ...state(), ...values }));
const config = () => JSON.parse(readFileSync(join(folder, "wrangler.jsonc"), "utf8").replace(/^\/\/.*\n/, ""));
const login = () => JSON.parse(readFileSync(join(home, ".config/easylink/config.json"), "utf8"));

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "easylink-test-"));
  home = join(folder, "home");
  mkdirSync(home);
  for (const name of ["scripts", "skill", "public", "wrangler.example.jsonc"]) cpSync(join(repo, name), join(folder, name), { recursive: true });
  mkdirSync(join(folder, "node_modules/wrangler/bin"), { recursive: true });
  writeFileSync(join(folder, "node_modules/wrangler/bin/wrangler.js"), FAKE_WRANGLER);
  writeFileSync(join(folder, "network.mjs"), FAKE_NETWORK);
  writeFileSync(stateFile(), JSON.stringify({ log: [], accounts: [{ id: "acc", name: "Sam" }], databases: [], namespaces: [], r2: true }));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function setup(args) {
  const run = spawnSync(process.execPath, ["--import", pathToFileURL(join(folder, "network.mjs")).href, join(folder, "scripts/setup.mjs"), ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, FAKE_STATE: stateFile(), EASYLINK_SETUP_WAIT: "0" },
  });
  return { status: run.status, text: run.stdout + run.stderr };
}
const FIRST = ["--domain", "https://Links.Example.com/", "--name", "Sam Example", "--website", "example.com"];

test("a first setup, then an update that keeps the token, secrets and own changes", () => {
  const first = setup(FIRST);
  assert.equal(first.status, 0, first.text);
  assert.deepEqual(config().routes, [{ pattern: "links.example.com", custom_domain: true }]);
  assert.equal(config().workers_dev, false);
  assert.equal(config().account_id, "acc");
  assert.equal(config().d1_databases[0].database_id, "db-id");
  assert.equal(config().kv_namespaces[0].id, "kv-id");
  const { SITE_ID, ...vars } = config().vars;
  assert.match(SITE_ID, /^[0-9a-f]{16}$/);
  assert.ok(!readdirSync(folder).some((name) => name.startsWith(".setup-secrets")));
  assert.deepEqual(vars, { OWNER_NAME: "Sam Example", OWNER_FIRST_NAME: "Sam", OWNER_URL: "https://example.com/", ICON: "/_/icon.png" });
  const { secrets } = state();
  assert.deepEqual(login(), { url: "https://links.example.com", token: secrets.API_TOKEN });
  assert.ok(secrets.API_TOKEN.length > 40 && secrets.SIGNING_SECRET.length > 40);
  assert.ok(!first.text.includes(secrets.API_TOKEN), "the token must not be printed");
  assert.match(first.text, /https:\/\/links\.example\.com\/admin\/enter\/one-time-setup-token/);
  if (process.platform !== "win32") {
    assert.equal(statSync(join(home, ".config/easylink/config.json")).mode & 0o777, 0o600);
    assert.ok(lstatSync(join(home, ".local/bin/easylink")).isSymbolicLink());
  }
  assert.ok(existsSync(join(home, ".claude/skills/easylink/SKILL.md")));
  assert.ok(!existsSync(join(home, ".codex")));

  writeFileSync(join(folder, "wrangler.jsonc"), JSON.stringify({ ...config(), limits: { cpu_ms: 50 } }));
  change({ dns: "104.21.0.1", adminReady: true });
  const again = setup([]);
  assert.equal(again.status, 0, again.text);
  assert.match(again.text, /Dashboard: https:\/\/links\.example\.com\/admin/);
  assert.doesNotMatch(again.text, /one-time-setup-token/);
  assert.deepEqual(state().secrets, secrets);
  assert.deepEqual(config().limits, { cpu_ms: 50 });
  assert.equal(config().vars.OWNER_URL, "https://example.com/");
  assert.equal(state().log.filter((line) => /create/.test(line)).length, 3);

  const reset = setup(["--reset-password"]);
  assert.equal(reset.status, 0, reset.text);
  assert.match(reset.text, /one-time-setup-token/);

  change({ failAdminLink: true });
  const failedReset = setup(["--reset-password"]);
  assert.equal(failedReset.status, 1);
  assert.match(failedReset.text, /Could not create a password reset link/);
  change({ failAdminLink: false, adminLinkBody: { setup: false, url: "https://links.example.com/admin/enter/fake" } });
  assert.equal(setup(["--reset-password"]).status, 1);
  change({ adminLinkBody: { setup: true, url: "https://evil.example/admin/enter/fake" } });
  assert.equal(setup(["--reset-password"]).status, 1);
  change({ adminLinkBody: null });

  const rotated = setup(["--new-token"]);
  assert.equal(rotated.status, 0, rotated.text);
  assert.match(rotated.text, /one-time-setup-token/);
  assert.notEqual(state().secrets.API_TOKEN, secrets.API_TOKEN);
  assert.equal(state().secrets.SIGNING_SECRET, secrets.SIGNING_SECRET);
  assert.equal(login().token, state().secrets.API_TOKEN);

  change({ secrets: { ...state().secrets, API_TOKEN: "replaced elsewhere" } });
  assert.match(setup([]).text, /does not have the current access token/);
});

test("does not open a new address before it exists", () => {
  change({ failDeploy: true });
  assert.equal(setup(FIRST).status, 1);
  assert.ok(!existsSync(`${stateFile()}.opened`), "this computer would remember that the address does not exist");
  change({ failDeploy: false });
  assert.equal(setup([]).status, 0);
});

test("checks every domain in the settings", () => {
  assert.equal(setup(FIRST).status, 0);
  writeFileSync(join(folder, "wrangler.jsonc"), JSON.stringify({ ...config(), routes: [...config().routes, { pattern: "two.example.com", custom_domain: true }] }));
  change({ live: "another site", dns: "203.0.113.5" });
  assert.match(setup([]).text, /already points somewhere/);
});

test("stops before touching a domain that is in use, or that it cannot check", () => {
  change({ dns: "203.0.113.5" });
  const taken = setup(FIRST);
  assert.equal(taken.status, 1);
  assert.match(taken.text, /already points somewhere \(203\.0\.113\.5\)/);
  change({ dns: undefined, dnsStatus: 2 });
  assert.match(setup(FIRST).text, /Cannot check whether/);
  assert.ok(!state().log.some((line) => /create|deploy/.test(line)));
  assert.equal(setup([...FIRST, "--replace-dns"]).status, 0);
});

test("leaves email on the domain alone", () => {
  change({ dns: "203.0.113.5", mail: "Links.Example.com." });
  for (const extra of [[], ["--replace-dns"]]) assert.match(setup([...FIRST, ...extra]).text, /Email for links\.example\.com is delivered to that same address/);
  change({ mail: "mail.example.com.", mailAlias: "links.example.com." });
  assert.match(setup([...FIRST, "--replace-dns"]).text, /delivered to that same address/);
  assert.ok(!state().log.some((line) => /create|deploy/.test(line)));
  change({ mail: "example-com.mail.protection.outlook.com." });
  assert.match(setup(FIRST).text, /with --replace-dns\. Email for links\.example\.com keeps working/);
  assert.equal(setup([...FIRST, "--replace-dns"]).status, 0);
});

test("keeps the token when the deploy fails halfway, and checks the domain again", () => {
  change({ failDeploy: true });
  assert.equal(setup(FIRST).status, 1);
  const { API_TOKEN } = state().secrets;
  assert.ok(!existsSync(join(home, ".config/easylink/config.json")));
  change({ failDeploy: false, dns: "203.0.113.5" });
  assert.match(setup([]).text, /already points somewhere/);
  change({ dns: undefined });
  assert.equal(setup([]).status, 0);
  assert.equal(login().token, API_TOKEN);
  assert.equal(state().secrets.API_TOKEN, API_TOKEN);
});

test("saves the token for a domain only once this site answers there", () => {
  change({ down: true });
  assert.match(setup(FIRST).text, /does not answer on this computer yet/);
  assert.ok(!existsSync(join(home, ".config/easylink/config.json")));
  change({ down: false });
  assert.equal(setup([]).status, 0);
  assert.equal(login().token, state().secrets.API_TOKEN);
});

test("does not take over what it did not make", () => {
  change({ databases: [{ name: "easylink", uuid: "theirs" }] });
  const stopped = setup(FIRST);
  assert.match(stopped.text, /already has a database named "easylink"/);
  assert.ok(!existsSync(join(folder, "wrangler.jsonc")));
  assert.equal(setup([...FIRST, "--adopt"]).status, 0);
  assert.equal(config().d1_databases[0].database_id, "theirs");
  // One folder, one site: another name or account would leave the storage behind.
  assert.match(setup(["--worker", "other"]).text, /belongs to the site/);
  assert.match(setup(["--account", "other"]).text, /belongs to the site/);

  const skill = join(home, ".claude/skills/easylink");
  rmSync(skill, { recursive: true });
  mkdirSync(skill);
  writeFileSync(join(skill, "SKILL.md"), "mine");
  assert.equal(setup([]).status, 0);
  assert.equal(readFileSync(join(skill, "SKILL.md"), "utf8"), "mine");
});

test("says what to do when R2 is off, and goes on afterwards", () => {
  change({ r2: false });
  const stopped = setup(FIRST);
  assert.equal(stopped.status, 1);
  assert.match(stopped.text, /dash\.cloudflare\.com\/acc\/r2/);
  change({ r2: true });
  assert.equal(setup(FIRST).status, 0);
  assert.equal(state().databases.length, 1);
});

test("asks for a login or an account when it cannot choose", () => {
  change({ accounts: null });
  assert.match(setup(FIRST).text, /npx wrangler login/);
  change({ accounts: [{ id: "a1", name: "Sam" }, { id: "a2", name: "Work" }] });
  assert.match(setup(FIRST).text, /a2 {2}Work/);
  assert.match(setup([...FIRST, "--account", "Work"]).text, /no Cloudflare account Work/);
  assert.equal(setup([...FIRST, "--account", "a2"]).status, 0);
  assert.equal(config().account_id, "a2");
});

test("works without a domain, and keeps the login of another site", () => {
  mkdirSync(join(home, ".config/easylink"), { recursive: true });
  const other = { url: "https://other.example.com", token: "other" };
  writeFileSync(join(home, ".config/easylink/config.json"), JSON.stringify(other));
  const run = setup(["--domain", "none", "--name", "Sam"]);
  assert.equal(run.status, 0, run.text);
  assert.equal(config().workers_dev, true);
  assert.equal(login().url, "https://easylink.sam.workers.dev");
  const { token } = login();

  // A domain later on: links that went out keep working, and this computer stays connected.
  for (const domain of ["one.example.com", "two.example.com"]) assert.equal(setup(["--domain", domain]).status, 0);
  assert.equal(config().workers_dev, true);
  assert.deepEqual(config().routes.map(({ pattern }) => pattern), ["two.example.com", "one.example.com"]);
  assert.deepEqual(login(), { url: "https://two.example.com", token });
  assert.deepEqual(JSON.parse(readFileSync(join(home, ".config/easylink/config.json.other.example.com"), "utf8")), other);
});

test("explains missing and wrong options", () => {
  assert.match(setup([]).text, /--domain and --name are needed/);
  assert.match(setup(["--domain", "nope", "--name", "Sam"]).text, /not a domain name/);
  assert.match(setup(["--wat"]).text, /Setup stopped: Unknown option/);
});
