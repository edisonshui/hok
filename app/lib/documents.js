// Files dropped into a message box that are not pictures: PDFs, Word files (.docx) and PowerPoint decks (.pptx).
// The tutor sees each one as a picture per page, so Claude Code and Codex both get the real pages, diagrams and all.
// The window draws those pictures from a PDF (renderer/documents.js); this side hands it that PDF. A PDF goes back
// as it came. A Word file or a deck becomes a PDF through LibreOffice, run with no window (2 Dec 2026: a 3-slide deck
// took about 3 s). Without LibreOffice, a Word file or deck gives its text and the pictures inside it instead.
// Tests: test/documents.test.js.

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { execFile } = require("child_process");

const KINDS = { pdf: "pdf", docx: "docx", pptx: "pptx" };
const kindOf = (name) => KINDS[String(name || "").split(".").pop().toLowerCase()] || null;
const MAX_BYTES = 200 * 1024 * 1024;   // a file bigger than this is refused before anything reads it
const MAX_PICTURES = 40;               // the same cap as pages (Edison, 2 Dec 2026)

// Where LibreOffice keeps its converter on each system, when it was installed the usual way.
function findOffice({ platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  const places = platform === "darwin"
    ? ["/Applications/LibreOffice.app/Contents/MacOS/soffice", path.posix.join(env.HOME || "", "Applications/LibreOffice.app/Contents/MacOS/soffice")]
    : platform === "win32"
      ? [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs")]
        .filter(Boolean).map((p) => path.win32.join(p, "LibreOffice", "program", "soffice.exe"))
      : ["/usr/bin/soffice", "/usr/local/bin/soffice", "/usr/bin/libreoffice", "/snap/bin/libreoffice", "/opt/libreoffice/program/soffice"];
  return places.find((p) => p && exists(p)) || null;
}

// ---------- reading a .docx or .pptx without LibreOffice ----------
// Both are zip files of XML. This reads the zip's table of contents and inflates only the parts asked for.
function readZip(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error("not a zip file");
  const count = buf.readUInt16LE(end + 10), entries = new Map();
  let p = buf.readUInt32LE(end + 16);
  for (let n = 0; n < count && p + 46 <= buf.length && buf.readUInt32LE(p) === 0x02014b50; n++) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), full = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), note = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    entries.set(buf.toString("utf8", p + 46, p + 46 + nameLen), { method, size, full, local });
    p += 46 + nameLen + extra + note;
  }
  const get = (name) => {
    const e = entries.get(name);
    if (!e || buf.readUInt32LE(e.local) !== 0x04034b50) return null;
    const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28), raw = buf.subarray(start, start + e.size);
    if (e.method === 0) return Buffer.from(raw);
    if (e.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: MAX_BYTES });
    return null;
  };
  return { names: [...entries.keys()], get, text: (name) => { const b = get(name); return b ? b.toString("utf8") : null; } };
}

const ENTITY = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unxml = (s) => s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENTITY[e] || m));
// The words of each paragraph (<w:p> in Word, <a:p> in PowerPoint), one line each; a tab or line break stays one.
function paragraphs(xml, ns) {
  const out = [];
  for (const para of xml.split(new RegExp(`</${ns}:p>`))) {
    const line = para.replace(new RegExp(`<${ns}:(tab|br)\\b[^>]*/>`, "g"), (m, t) => (t === "tab" ? "\t" : "\n"))
      .match(new RegExp(`<${ns}:t(?:\\s[^>]*)?>[^<]*</${ns}:t>|[\\t\\n]`, "g"));
    const words = (line || []).map((t) => (t.length === 1 ? t : unxml(t.replace(/<[^>]+>/g, "")))).join("").trim();
    if (words) out.push(words);
  }
  return out;
}
const PICTURE = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
// The pictures a part points to, in the order its XML uses them (r:embed="rId4"), through that part's .rels file.
function picturesOf(zip, part, xml) {
  const dir = path.posix.dirname(part), rels = zip.text(`${dir}/_rels/${path.posix.basename(part)}.rels`) || "", target = {};
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = (m[0].match(/\bId="([^"]+)"/) || [])[1], t = (m[0].match(/\bTarget="([^"]+)"/) || [])[1];
    if (id && t && /\/image"/.test(m[0])) target[id] = path.posix.normalize(path.posix.join(dir, t));
  }
  const seen = new Set(), out = [];
  for (const m of xml.matchAll(/r:embed="([^"]+)"/g)) {
    const file = target[m[1]], type = file && PICTURE[file.split(".").pop().toLowerCase()];
    if (!type || seen.has(file)) continue;
    seen.add(file);
    const bytes = zip.get(file);
    if (bytes) out.push({ bytes, type, name: path.posix.basename(file) });
  }
  return out;
}
// A Word file or a deck as text plus the pictures inside it. Charts, shapes and drawn diagrams are lost this way.
function extract(buf, kind) {
  const zip = readZip(buf);
  if (kind === "docx") {
    const xml = zip.text("word/document.xml");
    if (!xml) throw new Error("this Word file has no document inside");
    return { text: paragraphs(xml, "w").join("\n"), pictures: picturesOf(zip, "word/document.xml", xml).slice(0, MAX_PICTURES) };
  }
  if (kind === "pptx") {
    const slides = zip.names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => a.match(/\d+/)[0] - b.match(/\d+/)[0]);
    if (!slides.length) throw new Error("this deck has no slides");
    const text = [], pictures = [];
    slides.forEach((s, i) => {
      const xml = zip.text(s);
      text.push(`Slide ${i + 1}\n${paragraphs(xml, "a").join("\n")}`.trim());
      pictures.push(...picturesOf(zip, s, xml).map((p) => ({ ...p, slide: i + 1 })));
    });
    return { text: text.join("\n\n"), pictures: pictures.slice(0, MAX_PICTURES) };
  }
  throw new Error("not a Word file or a deck");
}

function documents({ temp, profile, office = () => findOffice(), run = execFile }) {
  let queue = Promise.resolve(), count = 0;
  // One conversion at a time: LibreOffice runs a single copy per profile, and this profile is Hok's alone, so a
  // LibreOffice you have open is never touched.
  function toPdf(soffice, file) {
    const out = path.dirname(file), pdf = path.join(out, path.basename(file).replace(/\.[^.]+$/, "") + ".pdf");
    const once = (target) => new Promise((resolve) => {
      const args = [`-env:UserInstallation=${pathUrl(profile)}`, "--headless", "--norestore", "--convert-to", target, "--outdir", out, file];
      run(soffice, args, { timeout: 120000, windowsHide: true }, (error) => resolve(fs.existsSync(pdf) ? null : error || new Error("no PDF")));
    });
    // Hidden slides come too, so slide 12 here is slide 12 in PowerPoint (a real lecture deck, 2 Dec 2026: 3 of 58
    // hidden, and every slide after them was numbered 3 short). LibreOffice before 7.4 can't read that option, so a
    // failed try goes again plain.
    const HIDDEN = 'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}';
    const job = queue.then(async () => {
      let error = await once(path.extname(file) === ".pptx" ? HIDDEN : "pdf");
      if (error && !error.killed && path.extname(file) === ".pptx") error = await once("pdf");
      if (error) throw new Error(error.killed ? "LibreOffice took too long" : "LibreOffice couldn't open it");
      return pdf;
    });
    queue = job.catch(() => {});
    return job;
  }
  // bytes and a file name in; { kind, pdf } or { kind, text, pictures, office: false } out, or { error }.
  async function prepare(bytes, name) {
    const kind = kindOf(name);
    if (!kind) return { error: "Hok takes pictures, PDFs, Word files (.docx) and PowerPoint decks (.pptx)." };
    const buf = Buffer.from(bytes);
    if (!buf.length) return { error: `${name} is empty.` };
    if (buf.length > MAX_BYTES) return { error: `${name} is over 200 MB, too big to send.` };
    if (kind === "pdf") return { kind, pdf: buf };
    const soffice = office();
    try {
      if (soffice) {
        const dir = path.join(temp, `${Date.now()}-${++count}`);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `file.${kind}`);   // a plain name: LibreOffice's command line can trip on odd ones
        fs.writeFileSync(file, buf);
        try { return { kind, pdf: fs.readFileSync(await toPdf(soffice, file)) }; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
      }
      return { kind, office: false, ...extract(buf, kind) };
    } catch (e) {
      return { error: `Couldn't read ${name}: ${e.message}.` };
    }
  }
  return { prepare, office };
}
// LibreOffice wants its profile folder as a file: URL.
const pathUrl = (p) => "file://" + ("/" + p.replace(/\\/g, "/").replace(/^\//, "")).split("/").map(encodeURIComponent).join("/").replace(/^\/([A-Za-z])%3A/, "/$1:");

module.exports = { documents, findOffice, extract, readZip, kindOf, pathUrl, MAX_PICTURES };
