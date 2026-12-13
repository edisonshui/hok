// Hok: the main process. It owns the window, the tutor's terminal (the
// learner's own `claude` or `codex`, run in their vault), and every read of the
// vault. It writes no learning record: records change only through the tutor.

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, nativeImage, protocol, shell, net, screen, powerMonitor, systemPreferences } = require("electron");
const { execFile, execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const env = require("./lib/env");
const firstrun = require("./lib/firstrun");
const { readLog, stripFrontmatter } = require("./lib/log");
const { questions } = require("./lib/questions");
const { documents } = require("./lib/documents");
const wallpaper = require("./lib/wallpaper");
const dictation = require("./lib/dictation");
const update = require("./lib/update");
const models = require("./lib/models");
const TUTOR_INSTRUCTIONS = require("./lib/tutor-instructions");

const APP_NAME = "Hok";   // 學, "learn" in Cantonese (Edison, 11 Nov 2026); it was Obsidian Learning until then
app.setName(APP_NAME);
try { const moved = require("./lib/rename").moveOldData(app.getPath("appData"), app.getPath("userData")); if (/moved|copied/.test(moved)) console.log(`[rename] settings ${moved} from Obsidian Learning`); }
catch (e) { console.error("[rename] could not take over the old settings:", e.message); }
// Never hand this to the tutor: it would make any Electron tool it starts run as plain Node.
delete process.env.ELECTRON_RUN_AS_NODE;

protocol.registerSchemesAsPrivileged([{ scheme: "vault-file", privileges: { standard: false, supportFetchAPI: true } }, { scheme: "q-file", privileges: { standard: false, supportFetchAPI: true } }, { scheme: "wall-file", privileges: { standard: false, supportFetchAPI: true, stream: true } }, { scheme: "dict-file", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

// ---------- settings ----------
const CONFIG = path.join(app.getPath("userData"), "config.json");
// The first run under the new name starts from Flash's settings (the vault folder, the theme), so setup does not ask
// again. Flash keeps its own copy and still runs as before.
try { const old = path.join(app.getPath("appData"), "Flash", "config.json"); if (!fs.existsSync(CONFIG) && fs.existsSync(old)) { fs.mkdirSync(path.dirname(CONFIG), { recursive: true }); fs.copyFileSync(old, CONFIG); } } catch {}
const DEFAULTS = { vault: null, host: "claude", model: "sonnet", codexModel: "sol", theme: "system", sidebar: true, sidebarMode: "full", panel: true, panelWidth: 400, instructions: "short" };
let config = { ...DEFAULTS };
try { config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG, "utf8")) }; } catch { /* first run */ }
function saveConfig() {
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));
}

let win = null;
let quitting = false;   // true once Hok has decided to quit; until then ⌘Q and closing ask the window first
let PATH = process.env.PATH;
let tools = { python: null, tutor: null, problems: [] };
// The learner's tools: their login shell's PATH, plus where the official installers put claude and codex, plus the
// app's own Python when the computer has none (lib/env.js). PATH is read again each time: a tool installed since
// launch may sit in a folder that was not on it then.
const BUNDLED_PY = env.bundledPython(app.isPackaged ? process.resourcesPath : __dirname);
async function refreshTools() {
  tools = env.checkTools(firstrun.withBins(await env.shellPath()), config.host, BUNDLED_PY);
  PATH = tools.PATH;
}
const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };

// ---------- reading the vault ----------
let lastState = "";
function readState() {
  return new Promise((resolve) => {
    if (!config.vault || !tools.python) return resolve({ error: "no-vault" });
    const script = path.join(config.vault, ".claude", "hooks", "learn-status.py");
    execFile(tools.python, [script, "--json", "--host", config.host, "--vault", config.vault],
      { env: { ...process.env, PATH, PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1" }, maxBuffer: 32 * 1024 * 1024, timeout: 20000 },   // UTF-8: Windows Python otherwise reads the records in the system code page
      (error, stdout, stderr) => {
        if (error) return resolve({ error: "status-failed", detail: String(stderr || error.message).trim().split("\n").slice(-4).join("\n") });
        lastState = stdout;
        try { resolve(JSON.parse(stdout)); } catch (e) { resolve({ error: "status-failed", detail: e.message }); }
      });
  });
}

const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const logName = () => (config.host === "codex" ? "codex-log.md" : "log.md");
function readSession(slug) {
  if (!config.vault || !SLUG.test(slug || "")) return { slug, conversations: [], note: null };
  const folder = path.join(config.vault, "learn", "subjects", slug);
  // The vault's Codex hooks mirror a conversation to codex-log.md, Claude Code's to log.md (same layout).
  const log = path.join(folder, logName());
  const sessions = path.join(folder, "sessions");
  const notes = fs.existsSync(sessions) ? fs.readdirSync(sessions).filter((f) => f.endsWith(".md")).sort() : [];
  const latest = notes[notes.length - 1];
  return {
    slug,
    conversations: fs.existsSync(log) ? readLog(fs.readFileSync(log, "utf8")) : [],
    note: latest ? { name: latest.replace(/\.md$/, ""), text: stripFrontmatter(fs.readFileSync(path.join(sessions, latest), "utf8")) } : null,
    logMtime: fs.existsSync(log) ? fs.statSync(log).mtimeMs : 0,
  };
}

// ---------- watching ----------
// Any change under learn/ may change what the screens show. A log.md change is
// the tutor streaming, so it goes straight to the log panel; everything else
// re-reads the records, and only a real difference repaints.
let watcher = null, stateTimer = null;
const logTimers = {};
function watchVault() {
  if (watcher) watcher.close();
  watcher = null;
  if (!config.vault) return;
  try {
    watcher = fs.watch(path.join(config.vault, "learn"), { recursive: true }, (event, file) => {
      if (!file) return;
      const parts = file.split(path.sep);
      if (parts[0] === "subjects" && parts[1]) {
        const slug = parts[1];
        const isLog = parts[2] === "log.md" || parts[2] === "codex-log.md";
        if (isLog && parts[2] !== logName()) return;   // the other tool's mirror
        if (isLog || parts[2] === "sessions") {
          const kind = isLog ? "log" : "note";
          clearTimeout(logTimers[slug + kind]);
          logTimers[slug + kind] = setTimeout(() => send("session:changed", { slug, kind }), 120);
          if (isLog) return;
        }
        if (parts[2] === "progress.md") return;  // generated from the records; they are watched already
      }
      if (/^(Home|Dashboard)\.md$/.test(parts[0])) return;
      clearTimeout(stateTimer);
      stateTimer = setTimeout(async () => {
        const before = lastState;
        const state = await readState();
        if (lastState !== before) send("state:changed", state);
      }, 400);
    });
  } catch (e) {
    console.error("watch failed", e);
  }
}

// ---------- the terminal ----------
let pty = null, term = null;
let lastData = 0;   // the tutor's last terminal output: Claude Code animates its spinner for as long as a turn runs
const tutorWriting = () => !!term && Date.now() - lastData < 1200;
const isWin = process.platform === "win32";
function quote(arg) {
  return isWin ? '"' + String(arg).replace(/"/g, '""') + '"' : "'" + String(arg).replace(/'/g, "'\\''") + "'";
}
// The tutor gets the learner's own environment, minus anything that would make
// it think it runs inside another agent session. An inherited
// CLAUDE_CODE_CHILD_SESSION turns transcript saving off, and the live log is
// built from the transcript.
function tutorEnv() {
  const out = { ...process.env, PATH, HOK_PATH: PATH, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: APP_NAME, PYTHONUTF8: "1" };   // the vault's hooks are Python and read UTF-8 records
  for (const name of Object.keys(out)) {
    if (/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_SDK|CLAUDE_PID|CLAUDE_EFFORT|T3CODE_|ELECTRON_RUN_AS_NODE)/.test(name)) delete out[name];
  }
  return out;
}
// How to run a tutor command line. Mac and Linux: through the login shell, so the tutor sees the learner's own
// setup. Windows (never run on a Windows PC as of 11 Nov 2026): cmd.exe gets the line verbatim inside one pair of
// quotes, because Node and node-pty would otherwise backslash-escape the quotes around a prompt and split it.
// The login shell's startup files can reorder PATH: on a Mac, /etc/zprofile runs path_helper, which puts /usr/bin first,
// so the vault's hooks found Apple's python3 stub before the app's own Python, failed, and opened the developer-tools
// installer (measured 27 Nov on a fresh Mac). PATH already holds what the login shell gives plus the app's additions
// (refreshTools), so the command line puts it back after the startup files have run.
function tutorCommand(cmd) {
  return isWin ? { file: env.loginShell(), args: ["/d", "/s", "/c", `"${cmd}"`], verbatim: true } : { file: env.loginShell(), args: ["-ilc", `export PATH="$HOK_PATH"; exec ${cmd}`], verbatim: false };
}
// Which model the tutor runs on (Settings > Tutor > Model). The learner always picks; Settings says what each costs
// and how it taught in our tutor tests. Sonnet is the default: half of Opus on every token, and it taught best.
// The choices are the ones the learner's account has (lib/models.js): Claude Code's families minus any an
// availableModels or deniedModels setting rules out, and the newest model of each family Codex lists for the account.
// A saved choice the account no longer has falls back to Sonnet or Sol.
const modelList = (host) => (host === "codex" ? models.codexModels() : models.claudeModels());
function modelOf(host) {
  const list = modelList(host);
  if (host === "codex") {
    const want = models.codexChoice(config.codexModel);
    return (list.find((m) => m.id === want) || list.find((m) => m.id === "sol") || list[0] || { slug: "gpt-6.2-sol" }).slug;
  }
  return (list.find((m) => m.id === config.model) || list.find((m) => m.id === "sonnet") || list[0] || { id: "sonnet" }).id;
}
const modelArgs = () => (config.host === "codex" ? ["-m", modelOf("codex")] : ["--model", modelOf("claude")]);
ipcMain.handle("models:list", (_e, host) => modelList(host === "codex" ? "codex" : "claude"));
// The tutor starts without the learner's connectors and MCP servers (Gmail, Drive, a course server...). A lesson never
// needs them, and each one's tool names and instructions are re-read on every call: Edison's nine claude.ai connectors
// and one local server were about 7k tokens a call (measured 18 Nov). --strict-mcp-config drops claude.ai connectors
// too (measured). Codex: its ChatGPT apps, under 1k tokens (measured).
// The tutor's built-in instructions (28 Nov, lib/tutor-instructions.js): Claude Code starts with the short set unless
// Settings > Tutor > Instructions is on "Claude Code's own". They go in a file, not on the command line, because cmd.exe
// cannot carry their line breaks; and the file lives outside the app, because the tutor cannot read inside app.asar.
function instructionArgs() {
  if (config.host === "codex" || config.instructions === "full") return [];
  const file = path.join(app.getPath("userData"), "tutor-instructions.md");
  try {
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== TUTOR_INSTRUCTIONS) fs.writeFileSync(file, TUTOR_INSTRUCTIONS);
  } catch { return []; }   // no file, so Claude Code's own instructions: the lesson still runs
  return ["--system-prompt-file", quote(file)];
}
// The vault's tutor-model mod (28 Nov, .claude/mods/tutor-model): Opus for a turn that grades code or follows two misses,
// Haiku to end or close a session, the learner's own model otherwise. Claude Code only; a vault without it runs as before.
function modArgs() {
  if (config.host === "codex" || !config.vault) return [];
  const dir = path.join(config.vault, ".claude", "mods", "tutor-model");
  return fs.existsSync(path.join(dir, ".claude-plugin", "plugin.json")) ? ["--plugin-dir", quote(dir)] : [];
}
// Codex runs a folder's hooks only once the learner approves each one, so on a new learner's vault the live log and the
// lesson clock never ran (measured 26 Nov on a fresh Mac: every hook skipped). The hooks are the vault's own, which
// this app put there, so Codex is told to run them. A Codex older than the flag would refuse it, so it is added only
// when the installed one lists it.
let hookFlag = null;
function codexHookArgs() {
  const tutor = tools.tutor || "codex";
  if (!hookFlag || hookFlag.tutor !== tutor) {
    let help = "";
    try { help = execFileSync(tutor, ["exec", "--help"], { env: tutorEnv(), timeout: 5000, encoding: "utf8", shell: isWin && /\.(cmd|bat)$/i.test(tutor), windowsHide: true }); } catch { /* no codex, or it failed: leave the flag off */ }
    hookFlag = { tutor, args: help.includes("--dangerously-bypass-hook-trust") ? ["--dangerously-bypass-hook-trust"] : [] };
  }
  return hookFlag.args;
}
// A Claude that has no screen mode set asks "Try the new fullscreen renderer?" before the first lesson (seen 27 Nov on a
// fresh Mac), a question a new learner can't answer. Hok picks the classic renderer, the one every Hok test ran on, and
// Claude asks no more once its settings name one. Passed as a file so the quoting holds on Windows too.
function claudeScreenArgs() {
  const file = path.join(app.getPath("userData"), "claude-settings.json");
  try { if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ tui: "default" }) + "\n"); } catch { return []; }
  return ["--settings", quote(file)];
}
// Settings > Tutor > Chrome (12 Dec): on, the tutor can read pages in the learner's own Chrome through the Claude in
// Chrome extension, under the rule below, which Hok adds to the tutor's instructions so it holds in any vault. Edison
// tried it on 12 Dec: the tutor opened Khan Academy's Green's theorem article in a new tab, quoted it, closed the tab,
// and Chrome never came to the front. Off says --no-chrome, so a Claude set to use Chrome everywhere leaves lessons
// alone. Each flag goes only to a Claude that lists it, since an older one would refuse to start. Claude Code only.
const CHROME_RULE = `# Chrome

You can read web pages in the learner's own Chrome, with the Claude in Chrome tools.

- Open any page the learner names.
- On your own, open a page only to check a fact you are unsure of, or to read a source the lesson points to. Say which page in one line first.
- Read only. Never sign in, submit, post, buy, or click anything that changes something. Follow links only as far as the task needs.
- Work in a new tab, and close the tabs you opened before you finish.
- Quote what the page says, with its link, and keep teaching here. Don't send the learner off to the page.
`;
let claudeHelp = null;
function claudeLists(flag) {
  const tutor = tools.tutor || "claude";
  if (!claudeHelp || claudeHelp.tutor !== tutor) {
    let help = "";
    try { help = execFileSync(tutor, ["--help"], { env: tutorEnv(), timeout: 5000, encoding: "utf8", shell: isWin && /\.(cmd|bat)$/i.test(tutor), windowsHide: true }); } catch { /* no claude, or it failed: leave the flags off */ }
    claudeHelp = { tutor, help };
  }
  return new RegExp(`(^|\\s)${flag}(\\s|$)`, "m").test(claudeHelp.help);
}
function chromeArgs() {
  if (config.host === "codex") return [];
  if (!config.chrome) return claudeLists("--no-chrome") ? ["--no-chrome"] : [];
  if (!claudeLists("--chrome")) return [];
  const file = path.join(app.getPath("userData"), "tutor-chrome.md");
  try {
    if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== CHROME_RULE) fs.writeFileSync(file, CHROME_RULE);
  } catch { return []; }   // no rule, no Chrome
  return ["--chrome", "--append-system-prompt-file", quote(file)];
}
const leanArgs = () => (config.host === "codex" ? ["-c", "features.apps=false", ...codexHookArgs()] : ["--strict-mcp-config", ...claudeScreenArgs()]);
function startTerminal({ cols, rows, prompt }) {
  if (term) return { running: true };
  if (!pty) pty = require("node-pty");
  const command = [config.host, ...modelArgs(), ...leanArgs(), ...chromeArgs(), ...instructionArgs(), ...modArgs(), ...(prompt ? [quote(prompt)] : [])].join(" ");
  const run = tutorCommand(command);
  term = pty.spawn(run.file, run.verbatim ? run.args.join(" ") : run.args, {   // node-pty passes a string to Windows as it is
    name: "xterm-256color",
    cols: Math.max(20, cols | 0), rows: Math.max(5, rows | 0),
    cwd: config.vault,
    env: tutorEnv(),
  });
  const mine = term;
  term.onData((data) => { if (term === mine) { lastData = Date.now(); send("pty:data", data); } });
  term.onExit(({ exitCode }) => { if (term === mine) { term = null; send("pty:exit", exitCode); } });
  return { running: true };
}
function stopTerminal() { if (term) { const t = term; term = null; try { t.kill(); } catch { /* gone */ } } }

// ---------- IPC ----------
// The first name for Home's greeting, until the learner sets one in Settings.
let firstName = "";
function readFirstName() {
  if (process.platform !== "darwin") return;
  execFile("id", ["-F"], { timeout: 2000 }, (error, stdout) => {
    const full = String(stdout || "").trim();
    firstName = !error && full ? full.split(/\s+/)[0] : "";
  });
}
ipcMain.handle("app:info", () => ({ name: APP_NAME, version: app.getVersion(), platform: process.platform, firstName }));
ipcMain.handle("config:get", () => config);
// The wallpaper behind the window (lib/wallpaper.js). Paths reach the page as wall-file: URLs, nothing else.
let WALL = null;
const wallUrl = (f) => (f ? "wall-file:///" + encodeURIComponent(f) : null);
// The moving copy goes to the page as a plain file URL: Chromium's player rejected the H.264 copies over wall-file:
// (MediaRecorder writes fragmented MP4, and over a custom scheme the player read its start and end, then gave up with
// "not supported"; the same file plays from file:, measured 11 Nov). Stills and thumbnails stay on wall-file:.
ipcMain.handle("wall:resolve", async (_e, night, force) => { if (!WALL) return { type: "none" }; const r = await WALL.resolve(config.wallpaper, !!night, !!force); return { ...r, url: r.type === "video" && r.file ? pathToFileURL(r.file).href : wallUrl(r.file), file: undefined, stillUrl: wallUrl(r.still), still: undefined }; });
ipcMain.handle("wall:clear", async (_e, night) => (WALL ? WALL.clear(config.wallpaper, !!night) : { count: 0, bytes: 0 }));
// Apple's Aerial server, for the wallpaper's copy-maker only: macOS decides (lib/wallpaper.js trustApple)
app.on("certificate-error", (event, wc, url, _error, cert, callback) => {
  if (!WALL || !WALL.isMaker(wc)) return;
  event.preventDefault();
  WALL.trustApple(url, cert).then((ok) => callback(ok), () => callback(false));
});
ipcMain.handle("wall:catalog", async () => { if (!WALL) return { aerials: [], mac: [] }; const c = await WALL.catalog(config.wallpaper); return { desktopThumb: wallUrl(c.desktopThumb), photoThumb: wallUrl(c.photoThumb), aerials: c.aerials.map((a) => ({ ...a, thumb: wallUrl(a.thumb) })), mac: c.mac.map((m) => ({ ...m, thumb: wallUrl(m.thumb) })), copies: c.copies }; });
ipcMain.handle("wall:photo", async () => { const r = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [{ name: "Pictures", extensions: ["jpg", "jpeg", "png", "heic", "webp"] }] }); return r.canceled ? null : r.filePaths[0]; });
ipcMain.handle("wall:battery", () => !!(powerMonitor && powerMonitor.isOnBatteryPower()));
// The Dock icon wears your stone (10 Nov 2026). The window draws it and sends a PNG; only the running Dock icon
// changes, the icon Finder shows stays the one in the app bundle.
ipcMain.on("dock:icon", (_e, url, key) => {
  if (!app.dock || typeof url !== "string" || !url.startsWith("data:image/png")) return;
  const img = nativeImage.createFromDataURL(url);
  app.dock.setIcon(img);
  saveBundleIcon(img, key);
});
// The closed app wears the same icon (11 Nov 2026, Edison: "make it so that the icon matches what theme you're
// currently on"): the stone and theme's lantern is saved onto Hok.app as its custom icon, as Finder's "paste icon"
// does, so Spotlight, Finder and the Dock show it after quitting. Once per change, after the picks settle. Only the
// installed Mac app; the build's own icon (build/Hok.icon) stays underneath and comes back if the file is removed.
let bundleIconTimer = 0;
function saveBundleIcon(img, key) {
  if (process.platform !== "darwin" || !app.isPackaged || !key) return;
  const bundle = path.resolve(process.execPath, "..", "..", "..");
  if (!bundle.endsWith(".app")) return;
  if (key === config.bundleIcon && fs.existsSync(path.join(bundle, "Icon\r"))) return;   // a new install drops the custom icon: put it back
  clearTimeout(bundleIconTimer);
  bundleIconTimer = setTimeout(() => {
    const tmp = path.join(app.getPath("temp"), "hok-icon.png");
    try { fs.writeFileSync(tmp, img.toPNG()); } catch { return; }
    const js = `ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.setIconForFileOptions($.NSImage.alloc.initWithContentsOfFile(${JSON.stringify(tmp)}), ${JSON.stringify(bundle)}, 0)`;
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", js], { timeout: 10000 }, (err, out) => {
      fs.rmSync(tmp, { force: true });
      if (!err && /true/.test(String(out))) { config.bundleIcon = key; saveConfig(); }
    });
  }, 1500);
}
ipcMain.handle("config:set", async (_e, patch) => {
  const hostChanged = patch.host && patch.host !== config.host;
  const vaultChanged = "vault" in patch && patch.vault !== config.vault;
  if (vaultChanged && env.checkVault(patch.vault)) delete patch.vault;
  config = { ...config, ...patch };
  saveConfig();
  if (vaultChanged && "vault" in patch) { stopTerminal(); lastState = ""; watchVault(); }
  if (patch.theme) nativeTheme.themeSource = config.theme === "night" ? "dark" : config.theme === "light" ? "light" : "system";
  if (hostChanged) { tools = env.checkTools(PATH, config.host, BUNDLED_PY); PATH = tools.PATH; lastState = ""; }
  return config;
});
ipcMain.handle("setup:check", async () => {
  await refreshTools();
  const problems = [...tools.problems];
  if (tools.tutor && !(await signedIn(tools.tutor, config.host))) {
    problems.push(config.host === "codex"
      ? { what: "Codex isn't signed in", fix: "Open Terminal, run codex login, and sign in with your ChatGPT account. Then check again." }
      : { what: "Claude Code isn't signed in", fix: "Open Terminal, run claude, and sign in with your Claude account. Then check again." });
  }
  return { vaultProblem: env.checkVault(config.vault), vault: config.vault, problems, host: config.host, starter: hasStarter(), places: vaultPlaces() };
});
// Whether the tutor has an account to run on: `claude auth status` says loggedIn, `codex login status` exits 0.
// A check that can't run (an older version, a timeout) counts as signed in, so it never blocks a working setup. The first
// run asks strictly: there, only a clear yes counts, since a no just means it opens sign-in.
function signedIn(tutor, host, strict = false) {
  return new Promise((resolve) => {
    try {
      execFile(tutor, host === "codex" ? ["login", "status"] : ["auth", "status"], { env: tutorEnv(), timeout: 6000, shell: isWin && /\.(cmd|bat)$/i.test(tutor), windowsHide: true }, (error, stdout, stderr) => {
        if (host === "codex") return resolve(strict ? !error : !error || !/not logged in/i.test(`${stdout}\n${stderr}`));   // Codex says so on stderr
        try { const v = JSON.parse(String(stdout)).loggedIn; resolve(strict ? v === true : v !== false); } catch { resolve(!strict); }
      });
    } catch { resolve(!strict); }   // a check that can't start never blocks setup
  });
}
// A new learner's vault, copied from the starter the app carries (scripts/make-starter-vault.js). Setup offers it only
// when a starter is there; a build carries one only after its review (starter-vault-review.md) has been read.
const STARTER = app.isPackaged ? path.join(process.resourcesPath, "starter-vault") : path.join(__dirname, "starter-vault");
const hasStarter = () => fs.existsSync(path.join(STARTER, ".starter-vault"));
// Setup offers Documents (the default), the Desktop, or a folder you pick (11 Nov, Edison), and says the exact folder
// it will make: "Hok" inside the one chosen (24 Nov, Edison; it was "Learning vault"), numbered when that name is
// taken, never into a folder that exists.
function vaultPlaces() {
  const at = (k) => { try { return app.getPath(k); } catch { return null; } };
  const home = at("home");
  // A Linux without XDG folders reports the home folder for both; Documents then means ~/Documents, made when needed
  // (11 Nov: the first Linux run showed "Documents" over ~/Learning vault).
  const own = (k, name) => { const p = at(k); return p && p !== home ? p : home && path.join(home, name); };
  return { documents: own("documents", "Documents"), desktop: own("desktop", "Desktop"), home };
}
const VAULT_NAME = "Hok";
const isFolderArg = (p) => typeof p === "string" && path.isAbsolute(p);
function newVaultDir(parent) {
  let dir = path.join(parent, VAULT_NAME);
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(parent, `${VAULT_NAME} ${n}`);
  return dir;
}
ipcMain.handle("vault:target", (_e, parent) => (isFolderArg(parent) ? newVaultDir(parent) : null));
ipcMain.handle("vault:pick-parent", async () => {
  const r = await dialog.showOpenDialog(win, { title: "Where should your learning vault go?", properties: ["openDirectory", "createDirectory"], buttonLabel: "Choose", defaultPath: app.getPath("documents") });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
ipcMain.handle("vault:create", async (_e, parent) => {
  if (!hasStarter()) return { problem: "This copy of the app has no starter vault." };
  if (!isFolderArg(parent)) {
    const result = await dialog.showOpenDialog(win, { title: "Where should your learning vault go?", properties: ["openDirectory", "createDirectory"], buttonLabel: "Make it here", defaultPath: app.getPath("documents") });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    parent = result.filePaths[0];
  }
  return makeVault(parent);
});
async function makeVault(parent) {
  if (!hasStarter()) return { problem: "This copy of the app has no starter vault." };
  let dir;
  try { fs.mkdirSync(parent, { recursive: true }); dir = newVaultDir(parent); fs.cpSync(STARTER, dir, { recursive: true }); fs.rmSync(path.join(dir, ".starter-vault"), { force: true }); }
  catch (e) { return { problem: `Couldn't make the vault there: ${e.message}` }; }
  const problem = env.checkVault(dir);
  if (problem) return { problem, dir };
  stopTerminal();
  config.vault = dir;
  saveConfig();
  lastState = "";
  watchVault();
  return { dir };
}
// ---------- first run (lib/firstrun.js) ----------
// The window runs the steps one at a time and draws a row for each; every call here answers { ok, detail }.
ipcMain.handle("fr:status", async (_e, hosts) => {
  await refreshTools();
  const out = { python: !!tools.python, hosts: {} };
  for (const h of hosts || []) {
    const tutor = env.which(h, PATH);
    out.hosts[h] = { installed: !!tutor, signedIn: !!tutor && (await signedIn(tutor, h, true)) };
  }
  return out;
});
ipcMain.handle("fr:install", async (_e, host) => {
  if (!["claude", "codex"].includes(host)) return { ok: false };
  const r = await firstrun.install(host, { ...tutorEnv(), PATH });
  if (r.ok && !env.which(host, PATH)) return { ok: false, detail: "The installer finished, but the command isn't where it should be." };
  return r;
});
let frLogin = null, frUrl = null;
ipcMain.handle("fr:login", async (_e, host) => {
  const tutor = env.which(host, PATH);
  if (!tutor) return { ok: false, detail: "Not installed yet." };
  if (frLogin) frLogin.cancel();
  frUrl = null;
  const run = frLogin = firstrun.login(host, tutor, tutorEnv(), (url) => { frUrl = url; });
  const r = await run.done;
  if (frLogin === run) frLogin = null;
  // the sign-in can end without an account if the tab is closed and the host gives up; status has the last word
  return r.ok && !(await signedIn(tutor, host, true)) ? { ok: false, detail: "Sign-in didn't finish." } : r;
});
ipcMain.handle("fr:reopen", () => { if (frUrl) shell.openExternal(frUrl); return !!frUrl; });
ipcMain.handle("fr:cancel", () => { if (frLogin) frLogin.cancel(); frLogin = null; });
// The new vault goes in Documents, and each chosen host is told ahead that the folder is trusted (and Claude Code that
// its first screens are done), so the lesson opens straight into the tutor.
ipcMain.handle("fr:vault", async (_e, hosts) => {
  let dir = config.vault && !env.checkVault(config.vault) ? config.vault : null;
  if (!dir) {
    const r = await makeVault(vaultPlaces().documents);
    if (!r.dir || r.problem) return { ok: false, detail: r.problem || "Couldn't make the vault." };
    dir = r.dir;
  }
  for (const h of hosts || []) {
    const r = h === "codex" ? firstrun.prepareCodex(dir) : await firstrun.prepareClaude(dir, env.which("claude", PATH), tutorEnv());
    if (!r.ok) return { ok: false, detail: r.detail, dir };
  }
  return { ok: true, dir };
});
ipcMain.handle("vault:choose", async () => {
  const result = await dialog.showOpenDialog(win, { title: "Open your learning vault", properties: ["openDirectory"], buttonLabel: "Open vault" });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const dir = result.filePaths[0];
  const problem = env.checkVault(dir);
  if (problem) return { problem, dir };
  stopTerminal();
  config.vault = dir;
  saveConfig();
  lastState = "";
  watchVault();
  return { dir };
});
ipcMain.handle("state:get", () => readState());
// The composer's attach button: the learner picks a file, and its path goes into the message.
ipcMain.handle("file:choose", async () => {
  const result = await dialog.showOpenDialog(win, { title: "Attach a file", properties: ["openFile"], defaultPath: config.vault || undefined });
  return result.canceled ? null : result.filePaths[0] || null;
});
ipcMain.handle("session:get", (_e, slug) => readSession(slug));
ipcMain.handle("pty:start", (_e, opts) => {
  try { return startTerminal(opts || {}); } catch (e) { term = null; console.error("tutor failed to start", e); return { error: String(e.message || e) }; }
});
ipcMain.handle("pty:running", () => !!term);
ipcMain.on("pty:write", (_e, data) => { if (term) term.write(data); });
ipcMain.on("pty:resize", (_e, { cols, rows }) => { if (term && cols > 0 && rows > 0) try { term.resize(cols, rows); } catch { /* exiting */ } });
ipcMain.handle("pty:stop", () => { stopTerminal(); return true; });
// A pasted image goes to the tutor as a file: Hok saves it to a temp folder
// and the renderer pastes the file's path, which Claude Code attaches as an
// image ([Image #N]). Your clipboard is left alone.
let imageCount = 0;
ipcMain.handle("image:save", (_e, bytes, type) => {
  const dir = path.join(app.getPath("temp"), "hok-images");
  fs.mkdirSync(dir, { recursive: true });
  const ext = { "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" }[type] || "png";
  const file = path.join(dir, `${Date.now()}-${++imageCount}.${ext}`);
  fs.writeFileSync(file, Buffer.from(bytes));
  return file;
});
// A picture of part of the window, for Reply on a figure (renderer: ask-fig). The rect comes in page pixels, which
// the window's zoom turns into window points.
ipcMain.handle("page:capture", async (e, rect) => {
  const z = e.sender.getZoomFactor(), n = (v) => Math.round(Number(v) * z);
  const r = { x: n(rect.x), y: n(rect.y), width: Math.max(1, n(rect.width)), height: Math.max(1, n(rect.height)) };
  return (await e.sender.capturePage(r)).toPNG();
});
// A dropped PDF, Word file or deck (lib/documents.js): the window gets a PDF to draw as page pictures, or, with no
// LibreOffice for a Word file or deck, its text and the pictures inside it.
const DOCS = documents({ temp: path.join(app.getPath("temp"), "hok-docs"), profile: path.join(app.getPath("userData"), "libreoffice-profile") });
ipcMain.handle("doc:prepare", (_e, bytes, name) => DOCS.prepare(bytes, name).catch((e) => ({ error: String(e.message || e) })));
// Settles session notes left open with /learn-close, in the background and on
// Sonnet: the skill edits a few lines, and the learner may be mid-session in the
// terminal. Its stdin is closed at once, since `claude -p` waits on a piped stdin.
let closing = null;
ipcMain.handle("tutor:close", (_e, slug) => {
  if (closing) return { ok: false, text: "Another close-out is still running. Try again in a minute." };
  if (!config.vault) return { ok: false, text: "No vault is open." };
  // Codex runs the vault's $learn-close skill (.agents/skills/learn-close) with write access to the vault only; a vault
  // made from the starter is not a git repository, which `codex exec` otherwise refuses (measured 9 Nov).
  const cmd = config.host === "codex"
    ? ["codex", "exec", ...codexHookArgs(), "--skip-git-repo-check", "-s", "workspace-write", "-C", quote(config.vault), quote(`$learn-close${slug ? " " + slug : ""}`)].join(" ")
    : [config.host, "-p", "--model", "sonnet", quote(`/learn-close${slug ? " " + slug : ""}`)].join(" ");
  const run = tutorCommand(cmd);
  closing = new Promise((resolve) => {
    const child = execFile(run.file, run.args, { cwd: config.vault, env: tutorEnv(), timeout: 5 * 60 * 1000, maxBuffer: 4e6, windowsVerbatimArguments: run.verbatim, windowsHide: true }, (error, stdout, stderr) => {
      closing = null;
      resolve({ ok: !error, text: String(stdout || "").trim() || String(stderr || (error && error.message) || "").trim() });
    });
    child.stdin.end();
  });
  return closing;
});
// Dictation: whether the model is here, getting it, removing it, and the Mac's microphone question.
let DICT = null;
ipcMain.handle("dictation:status", (_e, kind) => (DICT ? DICT.status(kind) : { ready: false, need: 0, total: 0, onDisk: 0 }));
ipcMain.handle("dictation:download", async (_e, kind) => { try { return await DICT.download(kind); } catch (e) { return { error: e.message === "stopped" ? "stopped" : `Couldn't download the speech model: ${e.message}` }; } });
ipcMain.handle("dictation:stop", () => DICT && DICT.stop());
ipcMain.handle("dictation:remove", (_e, kind) => { if (DICT) DICT.remove(); return DICT ? DICT.status(kind) : null; });
ipcMain.handle("dictation:mic", async () => {
  if (process.platform !== "darwin") return true;
  if (systemPreferences.getMediaAccessStatus("microphone") === "granted") return true;
  try { return await systemPreferences.askForMediaAccess("microphone"); } catch { return false; }
});
// Questions from Home: their own chats, one short Claude Code turn per message (lib/questions.js).
const QPROMPT = `You are the learner's tutor in Hok, answering a question they asked from Home. This chat belongs to no subject, and nothing in it is recorded as learning, so never say you saved progress or updated a record. You have no tools: answer from what you know, and say so plainly when you are not sure of a fact.

Teach the way this learner prefers:
{prefs}

Write math in LaTeX between $ signs. Keep a reply short enough to read in one go, and ask at most one question at a time.

This app can turn a question into a lesson: a subject with a plan, tracked skills and reviews, taught by the subject tutor. When the learner asks for that, or clearly wants to learn the topic properly (they keep going deeper, mention an exam or homework, or ask to practise), end your reply with one line in exactly this form, and the app offers them a button:
<lesson>the topic in a few words</lesson>
If the topic is for a class, start with the course code, like <lesson>MATH 241 polar integrals</lesson>. Offer it at most once unless they ask, and never mention the tag itself.
{subjects}
When they ask for a lesson outright, offer it straight away: one or two sentences saying the lesson tutor will build a plan from where they are, then the tag. Don't teach, give an example, or ask a practice question first; the lesson does that.`;
function questionPrompt() {
  let prefs = "";
  try {
    const text = fs.readFileSync(path.join(config.vault, "learn", "me", "preferences.md"), "utf8");
    const m = text.match(/^## Operational summary\n([\s\S]*?)(?=\n## |$)/m);
    prefs = m ? m[1].trim().split("\n").filter((l) => l.startsWith("- ")).join("\n") : "";
  } catch { /* no vault or no preferences yet */ }
  // The subjects they already have, so a question that fits one can be offered back to it.
  let subjects = "";
  try {
    const all = JSON.parse(lastState || "{}").subjects || [], open = all.filter((x) => x.status !== "done").map((x) => `- ${x.slug}: ${x.title}`);
    if (lastState && !all.length) subjects = "The learner has no subjects yet; this is how they start. If the question is a topic worth learning rather than a one-off fact, end your first answer with the <lesson> line, so they can choose a full lesson or keep it a short conversation.\n";
    if (open.length) subjects = `The learner already has these subjects (slug: title):\n${open.join("\n")}\nIf the question belongs to one of them, answer it briefly as usual, then end your reply with one line in exactly this form, using a slug from the list, and the app offers to continue there: <subject>the-slug</subject>\nUse it instead of <lesson> when a subject fits, and at most once unless they ask.\n`;
  } catch { /* no state read yet */ }
  return QPROMPT.replace("{prefs}", prefs || "- One step at a time, with a concrete example before the rule.").replace("{subjects}", subjects);
}
const Q = questions({
  root: path.join(app.getPath("userData"), "questions"),
  // On Windows a tutor that is a real program (claude.exe) runs directly with its arguments untouched: the question
  // prompt has line breaks, which cmd.exe cannot carry. An npm shim (.cmd) still goes through cmd.exe.
  command: (args, host) => {
    if (isWin && tools.tutor && /\.exe$/i.test(tools.tutor)) return { file: tools.tutor, args, verbatim: false };
    return tutorCommand([host === "codex" ? "codex" : "claude", ...args.map(quote)].join(" "));
  },
  host: () => config.host,
  model: modelArgs,
  env: tutorEnv,
  prompt: questionPrompt,
  send,
});
ipcMain.handle("q:list", (_e, all) => Q.list(!!all));
ipcMain.handle("q:get", (_e, id) => Q.get(id));
ipcMain.handle("q:ask", (_e, id, text, images, docs) => {
  try { return Q.ask(id || null, text, images, docs); } catch (e) { return { error: String(e.message || e) }; }
});
ipcMain.handle("q:archive", (_e, id, on) => Q.archive(id, on !== false));
ipcMain.handle("q:mark", (_e, id, patch) => Q.mark(id, patch || {}));
ipcMain.handle("q:stop", (_e, id) => Q.stop(id));
// Updates (lib/update.js): checked a few seconds after launch and every six hours, in the built app only.
// HOK_UPDATE_URL points the check at a test release; HOK_FAKE_VERSION and HOK_FAKE_EXEC stand in for the running app.
let UPD = null;
ipcMain.handle("update:status", () => (UPD ? UPD.status() : { state: "none" }));
ipcMain.handle("update:install", async () => {
  if (!UPD) return false;
  const r = await UPD.install((url) => shell.openExternal(url));
  if (r === true) app.quit();   // the quit card still asks first while the tutor is writing
  return r;
});
ipcMain.handle("open:external", (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });
ipcMain.handle("open:file", (_e, rel) => {
  if (!config.vault) return;
  const full = path.resolve(config.vault, rel);
  if (full.startsWith(path.resolve(config.vault) + path.sep) && fs.existsSync(full)) shell.showItemInFolder(full);
});

// ---------- page zoom ----------
// ⌘+ and ⌘- size the whole page on every screen, Skills included, and ⌘0 goes back (15 Nov, Edison: "why wouldn't we
// want the skills page to be zoomed in?"). Your step multiplies the display's own fit (fitZoom) and is kept in config.
// A skill map still zooms itself by pinching and by its + and - buttons.
const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5];
let refitZoom = () => {};
function stepZoom(d) {
  const i = ZOOM_STEPS.indexOf(config.pageZoom || 1), at = i < 0 ? ZOOM_STEPS.indexOf(1) : i;
  config.pageZoom = d === 0 ? 1 : ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, at + d))];
  saveConfig(); refitZoom();
}
// ---------- menus ----------
// Native menus carry every shortcut; each item sends its command to the window.
function buildMenu() {
  const cmd = (id) => () => send("menu", id);
  const isMac = process.platform === "darwin";
  // On Windows and Linux, Ctrl+letter belongs to the terminal (Ctrl+C stops a
  // command, Ctrl+R searches history), so the app's keys add Shift there.
  const a = (key) => (isMac ? "Cmd+" : "Ctrl+Shift+") + key;
  const template = [
    ...(isMac ? [{ label: APP_NAME, submenu: [
      { role: "about", label: `About ${APP_NAME}` },
      { type: "separator" },
      { label: "Settings…", accelerator: a(","), click: cmd("settings") },
      { type: "separator" }, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" },
      { type: "separator" }, { role: "quit" },
    ] }] : []),
    { label: "File", submenu: [
      { label: "Open Vault…", accelerator: a("O"), click: cmd("open-vault") },
      ...(isMac ? [] : [{ label: "Settings…", accelerator: a(","), click: cmd("settings") }]),
      { type: "separator" }, isMac ? { role: "close" } : { role: "quit" },
    ] },
    { label: "Edit", submenu: [
      // Roles, so inputs behave natively; the terminal answers the same copy and
      // paste events with its own selection.
      { role: "undo" }, { role: "redo" }, { type: "separator" },
      { role: "cut" }, { role: "copy", ...(isMac ? {} : { accelerator: "Ctrl+Shift+C" }) },
      { role: "paste", ...(isMac ? {} : { accelerator: "Ctrl+Shift+V" }) }, { role: "selectAll" },
      { type: "separator" }, { label: "Insert Math", accelerator: a("E"), click: cmd("math") }, { label: "Math Keypad", accelerator: isMac ? "Shift+Cmd+M" : "Ctrl+Shift+Alt+M", click: cmd("keypad") }, { label: "Dictate", accelerator: a("D"), click: cmd("dictate") },
    ] },
    { label: "Go", submenu: [
      { label: "Home", accelerator: a("1"), click: cmd("go:home") },
      { label: "Session", accelerator: a("2"), click: cmd("go:session") },
      { label: "All Skills", accelerator: a("3"), click: cmd("go:system") },
      { label: "Dashboard", accelerator: a("4"), click: cmd("go:dashboard") },
      { label: "Subject Progress", accelerator: a("5"), click: cmd("go:progress") },
      { label: "Subject Skill Map", accelerator: a("6"), click: cmd("go:map") },
      { type: "separator" },
      { label: "Search and Commands…", accelerator: a("K"), click: cmd("palette") },
    ] },
    { label: "Session", submenu: [
      { label: "Do the Next Step", accelerator: a("Enter"), click: cmd("ink") },
      { label: "Start a Review", accelerator: a("R"), click: cmd("review") },
      { label: "Check Me", accelerator: a("J"), click: cmd("check") },
      { label: "Ask for a Hint", click: cmd("hint") },   // no shortcut (Edison, 10 Dec: delete ⌘/)
      { label: "Reply to Selection", accelerator: a("L"), click: cmd("ask-sel") },
      { label: "Take a Break", accelerator: a("B"), click: cmd("break") },
      { label: "End and Save", accelerator: isMac ? "Shift+Cmd+E" : "Ctrl+Shift+Alt+E", click: cmd("end") },
      { label: "Start a Subject…", accelerator: a("N"), click: cmd("start") },
      { type: "separator" },
      { label: "Restart the Tutor", click: cmd("restart") },
    ] },
    { label: "View", submenu: [
      { label: "Fold Sidebar", accelerator: a("\\"), click: cmd("toggle-side") },
      { label: "Hide Sidebar", accelerator: isMac ? "Shift+Cmd+\\" : "Ctrl+Shift+Alt+\\", click: cmd("hide-side") },
      { label: "Toggle Plan", accelerator: isMac ? "Alt+Cmd+0" : "Ctrl+Shift+Alt+0", click: cmd("toggle-panel") },
      { label: "Show Terminal", accelerator: "Ctrl+`", click: cmd("toggle-term") },
      { label: "Show Session Note", accelerator: isMac ? "Alt+Cmd+2" : "Ctrl+Shift+Alt+2", click: cmd("tab:note") },
      { type: "separator" },
      { label: "Zoom In", accelerator: a("="), click: () => stepZoom(1) },
      { label: "Zoom Out", accelerator: a("-"), click: () => stepZoom(-1) },
      { label: "Actual Size", accelerator: a("0"), click: () => stepZoom(0) },
      { type: "separator" },
      { role: "togglefullscreen" },
      ...(app.isPackaged ? [] : [{ role: "toggleDevTools" }, { role: "reload" }]),
    ] },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- window ----------
// The window comes back at the size and place you left it, on the same display
// (spec, opening and quitting rule 2). A place on a display that's gone is dropped.
const PLACE = path.join(app.getPath("userData"), "window-place.json");
function loadPlace() {
  try {
    const p = JSON.parse(fs.readFileSync(PLACE, "utf8"));
    const on = screen.getAllDisplays().some(({ workArea: a }) => p.x < a.x + a.width - 40 && p.x + p.width > a.x + 40 && p.y < a.y + a.height - 40 && p.y + p.height > a.y);
    return on && p.width >= 980 && p.height >= 600 ? p : null;
  } catch { return null; }
}
function savePlace() {
  if (!win || win.isDestroyed()) return;
  const b = win.getNormalBounds();
  try { fs.mkdirSync(path.dirname(PLACE), { recursive: true }); fs.writeFileSync(PLACE, JSON.stringify({ ...b, maximized: win.isMaximized() })); } catch { /* best effort */ }
}
let placeTimer = null;
const savePlaceSoon = () => { clearTimeout(placeTimer); placeTimer = setTimeout(savePlace, 400); };
// macOS 26 glass (10 Nov, Edison: the window "doesn't feel like glass at all"; with the old vibrancy no wallpaper colour
// came through on macOS 26, measured by dragging the window over his wallpaper). NSGlassEffectView sits behind the page
// through electron-liquid-glass; older macOS keeps the vibrancy.
const LIQUID = (() => { if (process.platform !== "darwin") return null; try { const lg = require("electron-liquid-glass"); return lg.isGlassSupported() ? lg : null; } catch { return null; } })();
function createWindow() {
  const night = nativeTheme.shouldUseDarkColors;
  const place = loadPlace();
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 980, minHeight: 600,
    ...(place ? { x: place.x, y: place.y, width: place.width, height: place.height } : {}),
    title: APP_NAME,
    // macOS: the window is glass over the real desktop (vibrancy). The page draws only tints on top, so the wallpaper's
    // colours come through the sidebar and the panel the way the prototype drew them.
    ...(process.platform === "darwin" ? (LIQUID ? { transparent: true, backgroundColor: "#00000000" } : { vibrancy: "under-window", visualEffectState: "active", backgroundColor: "#00000000" }) : { backgroundColor: night ? "#1E1F22" : "#F4F6F8" }),
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
    trafficLightPosition: { x: 14, y: 17 },   // 4 px lower than it was (13), on one line with the title-strip button and clear of the window's top edge (Edison, 5 Nov)
    ...(process.platform === "darwin" ? {} : { titleBarOverlay: { color: process.platform === "win32" ? "#00000000" : night ? "#1E1F22" : "#F4F6F8", symbolColor: night ? "#AEB2B9" : "#4B525C", height: 38 } }   /* Windows: clear, so the window buttons sit on the glass (untested on a PC) */),
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, autoplayPolicy: "no-user-gesture-required" },   // dictation listens after a download, past the click's few seconds
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  if (LIQUID) {
    win.setWindowButtonVisibility(true);
    const glassWin = win;
    glassWin.webContents.once("did-finish-load", () => { try { LIQUID.addView(glassWin.getNativeWindowHandle(), { cornerRadius: 16 }); } catch (e) { console.error("glass", e); } });
  }
  // On a big display (2200+ points wide, Edison's 27" at 2560) the whole page draws 8% larger (6 Nov, "the text is kind
  // of small"): that screen has about 9% fewer points per inch than the MacBook's (109 vs 120, inferred from its size)
  // and sits further away. One factor keeps every size in proportion. The traffic lights don't zoom, so the page moves
  // what lines up with them by the same factor (--z, styles.css). OL_ZOOM pins it for tests.
  const zoomed = win;
  const fitZoom = () => {
    if (zoomed.isDestroyed() || process.platform !== "darwin") return;
    const big = process.env.OL_ZOOM ? +process.env.OL_ZOOM > 1 : screen.getDisplayMatching(zoomed.getBounds()).workAreaSize.width >= 2200;
    const z = (+process.env.OL_ZOOM || (big ? 1.08 : 1)) * (config.pageZoom || 1);
    if (Math.abs(zoomed.webContents.getZoomFactor() - z) > 0.001) zoomed.webContents.setZoomFactor(z);
    zoomed.webContents.send("zoom", z);   // a number: the wallpaper and the traffic-light line-up read it as one
    zoomed.webContents.send("display", { big });   // its own message (15 Nov: sending {z, big} on "zoom" broke the wallpaper's size)
  };
  refitZoom = fitZoom;
  win.webContents.on("did-finish-load", fitZoom);
  const placed = win;
  const sendPlace = () => {
    if (placed.isDestroyed()) return;
    const b = placed.getContentBounds(), d = screen.getDisplayMatching(b).bounds;
    placed.webContents.send("wall:place", { x: b.x - d.x, y: b.y - d.y, dw: d.width, dh: d.height });
  };
  win.webContents.on("did-finish-load", sendPlace);
  win.on("move", sendPlace); win.on("resize", sendPlace); win.on("moved", sendPlace);
  screen.on("display-metrics-changed", sendPlace);
  win.on("closed", () => screen.removeListener("display-metrics-changed", sendPlace));
  win.on("moved", fitZoom);
  screen.on("display-metrics-changed", fitZoom);
  win.on("closed", () => screen.removeListener("display-metrics-changed", fitZoom));
  // the renderer's frame log (perfWatch in app.js) goes to perf.log beside config.json
  win.webContents.on("console-message", (e, level, message) => { const m = String((e && e.message) || message || ""); if (m.startsWith("[perf]")) fs.appendFile(path.join(app.getPath("userData"), "perf.log"), `${new Date().toISOString()} ${m.slice(7)}\n`, () => {}); });
  // The window shows once Home is fully drawn (data, fonts, math), so its first
  // frame is final and "Reading your records…" never flashes. The renderer says
  // when (window:ready); if it never does, the window shows anyway.
  const shown = win;
  let revealed = false;   // once: a window you have since closed never comes back by itself
  // The renderer is told directly: the "show" event isn't a reliable signal for the first show.
  const reveal = () => { if (revealed || shown.isDestroyed()) return; revealed = true; if (place && place.maximized) shown.maximize(); shown.show(); send("window:shown"); };
  ipcMain.removeAllListeners("window:ready");
  ipcMain.once("window:ready", reveal);
  setTimeout(reveal, 5000);
  win.on("resize", savePlaceSoon);
  win.on("move", savePlaceSoon);
  // Closing the window keeps Hok and the tutor running, like Messages; the Dock
  // brings it back where you were. Off the Mac there is no Dock, so closing quits.
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    savePlace();
    if (process.platform !== "darwin") return requestQuit();
    if (win.isFullScreen()) { win.once("leave-full-screen", () => win.hide()); win.setFullScreen(false); } else win.hide();
  });
  if (!app.isPackaged || process.env.HOK_SHOTS) win.webContents.on("console-message", (e) => { if (e.level !== "info" && e.level !== "debug") console.log(`[window ${e.level}] ${e.message} (${e.sourceId}:${e.lineNumber})`); });
  if (process.env.HOK_SHOTS) win.webContents.once("did-finish-load", () => shots(process.env.HOK_SHOTS));
  win.on("focus", () => send("window:focus"));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("file:")) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  win.on("closed", () => { win = null; stopTerminal(); });
}

// ---------- quitting ----------
// ⌘Q asks the window first: while the tutor writes it shows the quit card, and
// otherwise it quits at once. A window that doesn't answer in 2.5s is quit anyway.
let quitTimer = null;
function requestQuit() {
  if (!win || win.isDestroyed() || !term) return setImmediate(quitNow);   // a nested app.quit() is ignored, so a tick later
  send("quit:request");
  clearTimeout(quitTimer);
  quitTimer = setTimeout(quitNow, 2500);
}
function quitNow() {
  clearTimeout(quitTimer);
  quitting = true;
  savePlace();
  app.quit();
}
ipcMain.on("quit:ack", () => clearTimeout(quitTimer));   // the window is asking; the learner decides
ipcMain.on("quit:now", () => quitNow());
// While a quit waits for the reply with the window hidden, the window's timers run
// at full speed: hidden pages are throttled, which would delay the quit by up to a minute.
ipcMain.on("quit:waiting", (_e, on) => { if (win && !win.isDestroyed()) win.webContents.setBackgroundThrottling(!on); });
ipcMain.on("window:show", () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
ipcMain.on("window:hide", () => { if (win && !win.isDestroyed()) win.hide(); });
// Home's "seen" record: what Home last showed you, line by line, in Hok's own
// data folder and never the vault, so motion can mark only what changed.
const SEEN = path.join(app.getPath("userData"), "home-seen.json");
ipcMain.handle("seen:get", () => { try { return JSON.parse(fs.readFileSync(SEEN, "utf8")); } catch { return {}; } });
ipcMain.handle("seen:set", (_e, lines) => { try { fs.mkdirSync(path.dirname(SEEN), { recursive: true }); fs.writeFileSync(SEEN, JSON.stringify(lines)); } catch { /* best effort */ } return true; });

// Development only: HOK_SHOTS=<dir> HOK_STEPS='<js>;;<js>' npm start runs
// each step in the window and saves a screenshot after it, then quits.
async function shots(dir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  fs.mkdirSync(dir, { recursive: true });
  const steps = (process.env.HOK_STEPS || "0").split(";;");
  await wait(Number(process.env.HOK_WAIT || 2500));
  for (let i = 0; i < steps.length; i++) {
    try { await win.webContents.executeJavaScript(steps[i]); } catch (e) { console.error("step", i, e.message); }
    await wait(Number(process.env.HOK_STEP_WAIT || 1500));
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${String(i).padStart(2, "0")}.png`), image.toPNG());
  }
  app.quit();
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
// The Dock brings the window back exactly as it was: same screen, same scroll.
let windowMade = false;
app.on("activate", () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } else if (windowMade) createWindow(); });

app.whenReady().then(async () => {
  nativeTheme.themeSource = config.theme === "night" ? "dark" : config.theme === "light" ? "light" : "system";
  // Images the log embeds: screenshots the learner pasted, from the vault's
  // attachments folder, and the tutor's SVG figures, found by file name in any
  // subject's figures folder the way Obsidian finds them. Nothing else.
  // Dictation (lib/dictation.js): the speech model's files, downloaded once, served to the speech worker.
  DICT = dictation.make({ net, userData: app.getPath("userData"), onProgress: (p) => send("dictation:progress", p) });
  protocol.handle("dict-file", (request) => DICT.serve(request));
  protocol.handle("vault-file", (request) => {
    const name = path.basename(decodeURIComponent(new URL(request.url).pathname.replace(/^\/+/, "")));
    const vault = config.vault || "/nonexistent";
    let full = null;
    if (/\.svg$/i.test(name)) {
      const subjects = path.join(vault, "learn", "subjects");
      const dirs = fs.existsSync(subjects) ? fs.readdirSync(subjects) : [];
      full = dirs.map((d) => path.join(subjects, d, "figures", name)).find((f) => fs.existsSync(f)) || null;
    } else if (/\.(png|jpe?g|gif|webp)$/i.test(name)) {
      full = path.join(vault, "Claude outputs", "attachments", name);
    }
    if (!full || !fs.existsSync(full)) return new Response("not found", { status: 404 });
    return net.fetch(pathToFileURL(full).toString());
  });
  // A screenshot pasted into a question: q-file:///<chat id>/<file name>, from the app's own questions folder only.
  protocol.handle("q-file", (request) => {
    const [id, name] = decodeURIComponent(new URL(request.url).pathname).replace(/^\/+/, "").split("/");
    const full = Q.imagePath(id, name);
    if (!full || !fs.existsSync(full)) return new Response("not found", { status: 404 });
    return net.fetch(pathToFileURL(full).toString());
  });
  // The wallpaper's copies and thumbnails: wall-file:///<path>, only from the folders lib/wallpaper.js allows.
  if (process.platform === "darwin") {
    WALL = wallpaper.make({ BrowserWindow, userData: app.getPath("userData"), onStatus: (st) => { if (process.env.WALL_DEBUG) console.log("[wall]", JSON.stringify(st)); send("wall:status", st); } });
    protocol.handle("wall-file", (request) => {
      const full = path.normalize(decodeURIComponent(new URL(request.url).pathname.replace(/^\/+/, "")));
      if (!WALL.allowed(full) || !fs.existsSync(full)) return new Response("not found", { status: 404 });
      return wallpaper.serve(full, request);
    });
  }
  // every system: the stone glass also holds still on battery. A system that can't report power just keeps it moving.
  try { powerMonitor.on("on-battery", () => send("wall:power", true)); powerMonitor.on("on-ac", () => send("wall:power", false)); } catch { /* no power events here */ }
  readFirstName();
  await refreshTools();
  buildMenu();
  watchVault();
  windowMade = true;
  createWindow();
  if (app.isPackaged || process.env.HOK_UPDATE_URL) {
    UPD = update.make({ net, version: process.env.HOK_FAKE_VERSION || app.getVersion(), execPath: process.env.HOK_FAKE_EXEC || process.execPath,
      platform: process.platform, arch: process.arch, dir: path.join(app.getPath("userData"), "updates"), url: process.env.HOK_UPDATE_URL || undefined,
      onChange: (st) => send("update:state", st) });
    setTimeout(UPD.check, Number(process.env.HOK_UPDATE_WAIT || 8000));
    setInterval(UPD.check, 6 * 3600 * 1000);
    // Coming back to Hok checks too, at most once in 10 minutes, so a release published while Hok was open shows up
    // without a relaunch (10 Dec: 0.2.15 came out 14 seconds after Hok's launch check and stayed hidden for 6 hours).
    // GitHub allows 60 unsigned checks an hour; this makes at most 6.
    let lastFocusCheck = Date.now();
    app.on("browser-window-focus", () => {
      if (Date.now() - lastFocusCheck < 10 * 60 * 1000) return;
      lastFocusCheck = Date.now();
      UPD.check();
    });
  }
  // Logging out, restarting, or shutting down: never stand in the way.
  if (powerMonitor) powerMonitor.on("shutdown", () => { quitting = true; });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") quitNow(); });
// ⌘Q, the Dock's Quit, or logging out. Hok asks only while the tutor is writing;
// otherwise it lets the quit through untouched, so a Mac logout or restart is never
// cancelled. (Holding a quit back cancels the logout that asked for it.)
app.on("will-quit", () => { if (frLogin) frLogin.cancel(); if (UPD) UPD.swapAtQuit(); });   // a sign-in left waiting would outlive the app; the new Hok moves in once this one has gone
app.on("before-quit", (e) => {
  if (!quitting && tutorWriting() && win && !win.isDestroyed()) { e.preventDefault(); requestQuit(); return; }
  quitting = true;
  savePlace();
  stopTerminal();
  Q.stopAll();
  if (watcher) watcher.close();
});
