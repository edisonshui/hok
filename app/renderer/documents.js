// A dropped PDF, Word file (.docx) or deck (.pptx), made ready to send: one picture per page, so Claude Code and
// Codex both see the real pages, diagrams and all (Edison, 2 Dec 2026). The main process hands back a PDF
// (lib/documents.js, through LibreOffice for Word files and decks), and pdf.js draws its pages here. At most 40 pages
// go, so a long file doesn't fill the tutor's memory. With no LibreOffice, a Word file or deck arrives as its text
// and the pictures inside it.
(() => {
  const MAX_PAGES = 40;
  const EDGE = 1400;   // a page's long side, in pixels: slide text stays sharp, and Claude would shrink anything past 1568
  const DOC = /\.(pdf|docx|pptx)$/i;
  let lib = null;
  const pdfjs = () => (lib = lib || import("../node_modules/pdfjs-dist/build/pdf.min.mjs").then((m) => {
    m.GlobalWorkerOptions.workerSrc = "../node_modules/pdfjs-dist/build/pdf.worker.min.mjs";
    return m;
  }));
  const blob = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, "image/png"));

  async function pages(data) {
    const m = await pdfjs();
    // Its tables, for PDFs that lean on them: Chinese and Japanese character maps, the 14 standard fonts, and the
    // decoders for some scanned pages.
    const at = (dir) => new URL(`../node_modules/pdfjs-dist/${dir}/`, location.href).href;
    const task = m.getDocument({ data, isEvalSupported: false, cMapUrl: at("cmaps"), cMapPacked: true, standardFontDataUrl: at("standard_fonts"), wasmUrl: at("wasm"), iccUrl: at("iccs") });
    let doc;
    try { doc = await task.promise; } catch (e) {
      task.destroy();
      throw new Error(e && e.name === "PasswordException" ? "it's locked with a password" : "it isn't a PDF Hok can read");
    }
    const total = doc.numPages, out = [];
    for (let i = 1; i <= Math.min(total, MAX_PAGES); i++) {
      const page = await doc.getPage(i), one = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: EDGE / Math.max(one.width, one.height) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);   // a page with no background is white, not clear
      await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise;
      const b = await blob(canvas);
      out.push({ bytes: new Uint8Array(await b.arrayBuffer()), type: "image/png", url: URL.createObjectURL(b) });
      page.cleanup();
    }
    task.destroy();
    return { total, pages: out };
  }

  // A File in; { doc, name, pages, total, text?, office? } out, ready for the message box. Throws with a reason.
  async function read(file) {
    const name = file.name || "file";
    const r = await window.flash.prepareDoc(new Uint8Array(await file.arrayBuffer()), name);
    if (r.error) throw new Error(r.error);
    if (r.pdf) {
      const { total, pages: p } = await pages(new Uint8Array(r.pdf)).catch((e) => { throw new Error(`Couldn't read ${name}: ${e.message}.`); });
      if (!p.length) throw new Error(`${name} has no pages.`);
      return { doc: true, name, kind: r.kind, pages: p, total, url: p[0].url };
    }
    const p = r.pictures.map((x) => { const bytes = new Uint8Array(x.bytes); return { bytes, type: x.type, url: URL.createObjectURL(new Blob([bytes], { type: x.type })) }; });
    return { doc: true, name, kind: r.kind, pages: p, total: p.length, text: r.text, office: false, url: p[0] ? p[0].url : null };
  }

  // What the tutor is told about a file, next to its pictures, so it knows they are pages of one file.
  function label(d) {
    if (d.office === false) return `[File ${d.name}: its text below${d.pages.length ? `, and the ${d.pages.length} picture${d.pages.length > 1 ? "s" : ""} inside it` : ""}. The slides themselves couldn't be drawn]`;
    const pageWord = d.kind === "pptx" ? "slide" : "page";
    return d.pages.length < d.total
      ? `[File ${d.name}: ${pageWord}s 1 to ${d.pages.length} of ${d.total}, one picture per ${pageWord}]`
      : `[File ${d.name}: ${d.total} ${pageWord}${d.total > 1 ? "s" : ""}, one picture per ${pageWord}]`;
  }
  const textBlock = (d) => (d.office === false && d.text ? `\n<file name="${d.name.replace(/"/g, "'")}">\n${d.text}\n</file>` : "");
  // The words under a file chip in the box: "12 slides", or "first 40 of 85 pages".
  function size(d) {
    if (d.office === false) return d.pages.length ? `Text and ${d.pages.length} picture${d.pages.length > 1 ? "s" : ""}` : "Text only";
    const w = d.kind === "pptx" ? "slide" : "page";
    return d.pages.length < d.total ? `First ${d.pages.length} of ${d.total} ${w}s` : `${d.total} ${w}${d.total > 1 ? "s" : ""}`;
  }
  // A drag can't name its files until the drop, so any file is let in, and the drop sorts them.
  const dragHasFile = (dt) => [...((dt && dt.items) || [])].some((i) => i.kind === "file");
  window.HokDocs = { read, label, textBlock, size, accepts: (f) => !!f && DOC.test(f.name || ""), dragHasFile, MAX_PAGES };
})();
