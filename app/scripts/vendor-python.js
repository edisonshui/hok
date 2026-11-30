// Downloads the Python the app carries (docs/adr/0002): a fresh Mac has only Apple's placeholder python3, which opens
// an installer for the developer tools, and a fresh Windows PC has a Store shortcut (measured in a fresh macOS 26 VM,
// 24 Nov 2026). The vault's hooks need Python 3.8+, standard library only. These are python-build-standalone's
// stripped install_only builds (MIT; Python itself is PSF-licensed), pinned by checksum.
//   node scripts/vendor-python.js            the builds this computer's installers need
//   node scripts/vendor-python.js mac win    the Mac pair (a universal app carries both) and Windows
// Writes python/<os>-<arch>/, which the packaged app carries as Resources/python (package.json extraResources).
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { execFileSync } = require("child_process");

const RELEASE = "20261110", VERSION = "3.12.16";
const BUILDS = {
  "darwin-arm64": ["aarch64-apple-darwin", "2f11b8aa3726bdbd87dd9eb76568412faddf4f47e26913fa45d6a2e424972acd"],
  "darwin-x64": ["x86_64-apple-darwin", "b78a4c479f1964ec484880bee567568266f68da102269fb93a05fe8716b45f91"],
  "win32-x64": ["x86_64-pc-windows-msvc", "355ee61b8207b91574491b1c6dc9b0ebb4408fc56bfafe498f3ef439314b52dc"],
};
const PRUNE = ["include", "share", "tcl", ...["test", "idlelib", "tkinter", "turtledemo", "ensurepip", "lib2to3", "pydoc_data", "config-3.12-darwin", "site-packages/pip"].map((d) => `lib/python3.12/${d}`)];
const TK = /^(lib)?(tcl|tk|itcl|thread)\d|^_tkinter|^tcl|^tk/;   // Tcl/Tk's own folders and libraries, whatever version the build has
const out = path.join(__dirname, "..", "python");
const want = process.argv.slice(2);
const keys = !want.length ? (process.platform === "darwin" ? ["darwin-arm64", "darwin-x64"] : [`${process.platform}-${process.arch}`])
  : want.flatMap((w) => (w === "mac" ? ["darwin-arm64", "darwin-x64"] : w === "win" ? ["win32-x64"] : [w]));

(async () => {
  for (const key of keys) {
    const build = BUILDS[key];
    if (!build) { console.warn(`vendor-python: no build for ${key}`); continue; }
    const dest = path.join(out, key), stamp = path.join(dest, ".hok-python");
    if (fs.existsSync(stamp) && fs.readFileSync(stamp, "utf8").trim() === `${VERSION}+${RELEASE}`) { console.log(`vendor-python: ${key} already there`); continue; }
    const name = `cpython-${VERSION}+${RELEASE}-${build[0]}-install_only_stripped.tar.gz`;
    const url = `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE}/${encodeURIComponent(name)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`vendor-python: ${res.status} for ${url}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const sum = crypto.createHash("sha256").update(bytes).digest("hex");
    if (sum !== build[1]) throw new Error(`vendor-python: checksum mismatch for ${name}`);
    fs.rmSync(dest, { recursive: true, force: true }); fs.mkdirSync(dest, { recursive: true });
    const tgz = path.join(out, name);
    fs.writeFileSync(tgz, bytes);
    // Windows' own tar: the GNU tar a Git Bash puts first on PATH reads "C:" in a path as another computer.
    const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
    execFileSync(tar, ["-xzf", tgz, "-C", dest, "--strip-components", "1"]);   // the archive's top folder is python/
    fs.rmSync(tgz);
    // What the hooks never use: the test suite, Tk and IDLE, pip's bundled wheels, C headers (about half the size).
    for (const rel of PRUNE) fs.rmSync(path.join(dest, key.startsWith("win32") ? rel.replace("lib/python3.12/", "Lib/") : rel), { recursive: true, force: true });
    for (const sub of ["lib", "DLLs", "lib/python3.12/lib-dynload"]) {
      const d = path.join(dest, sub);
      if (fs.existsSync(d)) for (const f of fs.readdirSync(d)) if (TK.test(f)) fs.rmSync(path.join(d, f), { recursive: true, force: true });
    }
    // The hooks call python3. Windows' build has only python.exe, so it gets a python3.exe beside it.
    if (key.startsWith("win32")) fs.copyFileSync(path.join(dest, "python.exe"), path.join(dest, "python3.exe"));
    fs.writeFileSync(stamp, `${VERSION}+${RELEASE}\n`);
    console.log(`vendor-python: ${key} ready (${(bytes.length / 1e6).toFixed(1)} MB download)`);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
