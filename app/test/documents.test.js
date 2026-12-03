// Dropped files (lib/documents.js): which kinds are taken, where LibreOffice is looked for, what a Word file or deck
// gives without it, and a real conversion when LibreOffice is installed on this machine.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { documents, findOffice, extract, kindOf, pathUrl } = require("../lib/documents");

const FIX = path.join(__dirname, "fixtures");
const deck = fs.readFileSync(path.join(FIX, "deck.pptx")), notes = fs.readFileSync(path.join(FIX, "notes.docx"));
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hok-doc-"));

test("only PDFs, .docx and .pptx are taken", async () => {
  assert.deepStrictEqual(["a.PDF", "b.docx", "c.pptx", "d.doc", "e.ppt", "f.png", "noext"].map(kindOf), ["pdf", "docx", "pptx", null, null, null, null]);
  const D = documents({ temp: temp(), profile: temp(), office: () => null });
  assert.match((await D.prepare(Buffer.from("x"), "old.ppt")).error, /\.pptx/);
  assert.match((await D.prepare(Buffer.alloc(0), "empty.pdf")).error, /empty/);
  const pdf = Buffer.from("%PDF-1.4 tiny");
  assert.ok((await D.prepare(pdf, "x.pdf")).pdf.equals(pdf), "a PDF goes back as it came");
});

test("LibreOffice is looked for where each system installs it", () => {
  const at = (want) => (p) => p === want;
  assert.strictEqual(findOffice({ platform: "darwin", env: { HOME: "/Users/a" }, exists: at("/Users/a/Applications/LibreOffice.app/Contents/MacOS/soffice") }), "/Users/a/Applications/LibreOffice.app/Contents/MacOS/soffice");
  assert.strictEqual(findOffice({ platform: "win32", env: { ProgramFiles: "C:\\Program Files" }, exists: at("C:\\Program Files\\LibreOffice\\program\\soffice.exe") }), "C:\\Program Files\\LibreOffice\\program\\soffice.exe");
  assert.strictEqual(findOffice({ platform: "linux", env: {}, exists: () => false }), null);
  assert.strictEqual(pathUrl("/Users/a b/x"), "file:///Users/a%20b/x");
  assert.strictEqual(pathUrl("C:\\Users\\a b\\x"), "file:///C:/Users/a%20b/x");
});

test("without LibreOffice, a deck gives each slide's words and its pictures", async () => {
  const r = extract(deck, "pptx");
  assert.match(r.text, /^Slide 1\nFirst slide says PAPAYA\n\nSlide 2\nSecond & last$/);
  assert.deepStrictEqual(r.pictures.map((p) => [p.type, p.slide]), [["image/png", 2]]);
  assert.ok(r.pictures[0].bytes.subarray(0, 4).equals(Buffer.from("89504e47", "hex")));
  const D = documents({ temp: temp(), profile: temp(), office: () => null });
  const out = await D.prepare(deck, "Week 12.pptx");
  assert.strictEqual(out.office, false);
  assert.strictEqual(out.pictures.length, 1);
});

test("without LibreOffice, a Word file gives its paragraphs and pictures", () => {
  const r = extract(notes, "docx");
  assert.strictEqual(r.text, "The secret word is KIWI.\nLine two");
  assert.strictEqual(r.pictures.length, 1);
  assert.throws(() => extract(Buffer.from("not a zip"), "docx"), /not a zip/);
});

test("a broken file says so instead of failing silently", async () => {
  const D = documents({ temp: temp(), profile: temp(), office: () => null });
  assert.match((await D.prepare(Buffer.from("garbage"), "x.docx")).error, /Couldn't read x\.docx/);
  const tries = [];
  const failing = documents({ temp: temp(), profile: temp(), office: () => "/no/soffice", run: (_f, a, _o, cb) => { tries.push(a[a.indexOf("--convert-to") + 1]); cb(new Error("boom")); } });
  assert.match((await failing.prepare(deck, "x.pptx")).error, /LibreOffice couldn't open it/);
  assert.deepStrictEqual(tries.map((t) => t.split(":")[0] + (t.includes("ExportHiddenSlides") ? "+hidden" : "")), ["pdf+hidden", "pdf"], "a deck asks for its hidden slides, then tries plain");
});

const soffice = findOffice();
test("with LibreOffice, a deck and a Word file become PDFs", { skip: !soffice && "LibreOffice is not installed here" }, async () => {
  const D = documents({ temp: temp(), profile: temp() });
  const [a, b] = await Promise.all([D.prepare(deck, "Week 12 (final).pptx"), D.prepare(notes, "notes.docx")]);
  for (const r of [a, b]) assert.strictEqual(r.pdf.subarray(0, 5).toString(), "%PDF-", JSON.stringify(r.error));
  assert.match(a.pdf.toString("latin1"), /\/Count 2\b/, "two slides, two pages");
  const hidden = await D.prepare(fs.readFileSync(path.join(FIX, "deck-hidden.pptx")), "hidden.pptx");
  assert.match(hidden.pdf.toString("latin1"), /\/Count 2\b/, "a hidden slide still comes, so the numbers match PowerPoint");
});
