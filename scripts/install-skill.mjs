/** Puts the `easylink` command and skill on this computer, for Claude Code, Codex and other agents that read skill folders. */
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../skill/easylink", import.meta.url));
const COMMAND = join("skills", "easylink", "bin", "easylink");
const stat = (path) => lstatSync(path, { throwIfNoEntry: false });

/** A copy an earlier install made. Anything else with this name belongs to somebody else. */
const isOurs = (folder) => {
  const script = join(folder, "bin", "easylink");
  return stat(folder).isDirectory() && existsSync(script) && readFileSync(script, "utf8").includes("your own Easylink site");
};

/** Returns how to run the command on this computer. */
export function installSkill() {
  const home = homedir();
  const direct = process.platform === "win32" ? `py -3 "${join(source, "bin", "easylink")}"` : `python3 "${join(source, "bin", "easylink")}"`;
  // Claude Code always; the others only when they are used here.
  const agents = [".claude", ...[".codex", ".agents"].filter((folder) => existsSync(join(home, folder)))];
  const installed = new Set();
  for (const agent of agents) {
    mkdirSync(join(home, agent, "skills"), { recursive: true });
    const target = join(realpathSync(join(home, agent, "skills")), "easylink");
    if (installed.has(target)) continue; // Some people link these folders together.
    if (stat(target) && !isOurs(target)) {
      console.log(`Left ${target} alone: it is not an Easylink install. Move it away and run \`npm run install-skill\` to install there.`);
      continue;
    }
    rmSync(target, { recursive: true, force: true });
    cpSync(source, target, { recursive: true });
    installed.add(target);
    console.log(`Skill installed in ${target}`);
  }
  const [first] = installed;
  if (process.platform === "win32" || !first) return direct;

  const bin = join(home, ".local", "bin");
  const command = join(bin, "easylink");
  mkdirSync(bin, { recursive: true });
  const existing = stat(command);
  if (existing && !(existing.isSymbolicLink() && readlinkSync(command).endsWith(COMMAND))) {
    console.log(`Left ${command} alone: it is not ours.`);
    return direct;
  }
  if (existing) rmSync(command);
  symlinkSync(join(first, "bin", "easylink"), command);
  console.log(`Command installed as ${command}`);
  return (process.env.PATH ?? "").split(delimiter).includes(bin) ? "easylink" : direct;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`\nTo connect this computer, run this and paste your access token:\n  ${installSkill()} login <your address>`);
}
