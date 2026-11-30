// The first run (docs/adr/0002): installing the learner's tutor with its maker's own installer, signing it in through
// the browser, and answering its first screens ahead of time, so a learner who has never opened a terminal never
// meets one. Every step here is one the learner could do by hand in a terminal; the app just does it for them.

const { spawn, execFile } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const isWin = process.platform === "win32";
const home = os.homedir();

// The official one-line installers (read 24 Nov 2026). Neither asks for an admin password; both put the command in
// ~/.local/bin on a Mac. Codex's asks "Start Codex now?" unless told not to.
const INSTALL = {
  claude: isWin ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash",
  codex: isWin ? "$env:CODEX_NON_INTERACTIVE='1'; irm https://chatgpt.com/codex/install.ps1 | iex" : "curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh",
};

// Where those installers put the commands. Claude's leaves ~/.local/bin off PATH, so the app adds these itself.
function binDirs() {
  const dirs = [path.join(home, ".local", "bin")];
  if (isWin && process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin"));
  return dirs;
}
function withBins(PATH) {
  const have = String(PATH || "").split(path.delimiter);
  return [...binDirs().filter((d) => !have.includes(d)), ...have].filter(Boolean).join(path.delimiter);
}

// The last few lines a step printed, for the row that says what went wrong.
const tail = (text) => String(text || "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").trim().split(/\r?\n/).filter((l) => l.trim()).slice(-3).join("\n");

function install(host, env) {
  const line = INSTALL[host];
  if (!line) return Promise.resolve({ ok: false, detail: `No installer for ${host}` });
  const [file, args] = isWin
    ? ["powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", line]]
    : ["/bin/bash", ["-c", `set -o pipefail; ${line}`]];
  return new Promise((resolve) => {
    let out = "";
    const child = spawn(file, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (e) => resolve({ ok: false, detail: e.message }));
    child.on("close", (code) => resolve(code === 0 ? { ok: true } : { ok: false, detail: tail(out) || `The installer stopped (code ${code}).` }));
  });
}

// Sign-in: the host opens the browser itself and waits for the page to call it back, then exits 0. The address it
// prints is kept so the app can open it again if the learner closed the tab.
function login(host, tutor, env, onUrl) {
  const args = host === "codex" ? ["login"] : ["auth", "login", "--claudeai"];
  let child, out = "", sent = false;
  const done = new Promise((resolve) => {
    try { child = spawn(tutor, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: isWin && /\.(cmd|bat)$/i.test(tutor) }); }
    catch (e) { return resolve({ ok: false, detail: e.message }); }
    const read = (d) => {
      out += d;
      const m = !sent && out.match(/https:\/\/\S+/);
      if (m) { sent = true; onUrl(m[0]); }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (e) => resolve({ ok: false, detail: e.message }));
    child.on("close", (code) => resolve(code === 0 ? { ok: true } : { ok: false, detail: tail(out) || `Sign-in stopped (code ${code}).` }));
  });
  return { done, cancel: () => { try { child && child.kill(); } catch {} } };
}

function version(tutor, env) {
  // A .cmd needs the shell on Windows, and without it Node throws before the callback (the 30 Nov Windows smoke test:
  // the vault step never finished), so a throw is caught and read as no version.
  return new Promise((resolve) => {
    try { execFile(tutor, ["--version"], { env, timeout: 15000, windowsHide: true, shell: isWin && /\.(cmd|bat)$/i.test(tutor) }, (e, out) => resolve(e ? null : (String(out).match(/\d+\.\d+\.\d+/) || [null])[0])); }
    catch { resolve(null); }
  });
}

// Write a JSON file without ever leaving it half written: the host reads ~/.claude.json on every start.
function writeJson(file, data) {
  const tmp = `${file}.hok-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// Answer the host's first screens for the vault folder (measured in a fresh macOS 26 VM, 24 Nov 2026, Claude Code
// 2.1.331): with hasCompletedOnboarding and lastOnboardingVersion set, Claude Code skips its theme picker and sign-in
// screen (theme stays Auto), and with the folder's hasTrustDialogAccepted it skips "Do you trust this folder?". The
// trust key is documented; the onboarding keys are not, so a Claude Code update can bring the picker back, and the
// session's "needs you in the terminal" card is the fallback for that.
async function prepareClaude(dir, tutor, env) {
  const file = path.join(home, ".claude.json");
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code !== "ENOENT") return { ok: false, detail: `~/.claude.json could not be read: ${e.message}` }; }
  if (!data.hasCompletedOnboarding) {
    data.hasCompletedOnboarding = true;
    data.lastOnboardingVersion = data.lastOnboardingVersion || (tutor && (await version(tutor, env))) || "2.1.331";
  }
  data.projects = data.projects || {};
  data.projects[dir] = { ...(data.projects[dir] || {}), hasTrustDialogAccepted: true };
  try { writeJson(file, data); } catch (e) { return { ok: false, detail: e.message }; }
  return { ok: true };
}

// Codex keeps trusted folders in ~/.codex/config.toml as [projects."<folder>"] trust_level = "trusted", the lines it
// writes itself when you answer yes.
function prepareCodex(dir) {
  const folder = path.join(home, ".codex"), file = path.join(folder, "config.toml");
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch {}
  const head = `[projects.${JSON.stringify(dir)}]`;
  if (text.includes(head)) return { ok: true };
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}\n${head}\ntrust_level = "trusted"\n`);
  } catch (e) { return { ok: false, detail: e.message }; }
  return { ok: true };
}

module.exports = { install, login, binDirs, withBins, prepareClaude, prepareCodex };
