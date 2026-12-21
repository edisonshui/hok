// Markdown, enough for the tutor's replies and session notes, plus math and
// diagrams. KaTeX and Mermaid are 3 MB, so they load the first time a page needs them.
(() => {
"use strict";

const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// A lone $ opens math only when a character other than a space follows it, and the next lone $ closes it, with a
// character other than a space before it and no digit after it (close to pandoc's rule). Every other $ is money, and
// is wrapped so KaTeX skips it (2 Dec 2026: "$4K-$6K" in a reply was drawn as the formula "4K-").
function cash(h) {
  const at = [];
  for (let i = 0; i < h.length; i++) {
    if (h[i] !== "$") continue;
    if (h[i + 1] === "$") { i++; continue; }   // $$, display math
    if (h[i - 1] !== "\\") at.push(i);
  }
  const money = new Set();
  for (let k = 0; k < at.length; k++) {
    const o = at[k], c = at[k + 1];
    const opens = h[o + 1] && !/\s/.test(h[o + 1]), closes = c != null && !/\s/.test(h[c - 1]) && !/\d/.test(h[c + 1] || "");
    if (opens && closes) k++;
    else money.add(o);
  }
  return money.size ? h.replace(/\$/g, (m, i) => (money.has(i) ? '<span class="cash">$</span>' : m)) : h;
}

function inline(t) {
  let h = esc(t);
  const codes = [];
  h = h.replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  h = cash(h);
  h = h.replace(/!\[\[([^\]|]+?\.(?:png|jpe?g|gif|webp|svg))(?:\|\d+)?\]\]/gi, (_, p) => {
    const name = p.replace(/&amp;/g, "&").split("/").pop(), svg = /\.svg$/i.test(name);
    // A demo (learn/system/demos.md: a picture of the thing itself, a screen or a page) is drawn to be read at the card's
    // full width; a math figure keeps its narrower measure.
    const demo = svg && /-demo-/.test(name);
    return `<img class="${svg ? `figure${demo ? " demo" : ""}` : "shot"}" alt="${demo ? "Demo" : svg ? "Figure" : "Screenshot you sent"}" src="vault-file:///${encodeURIComponent(name)}">`;
  });
  h = h.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "<span>$2</span>")
    .replace(/\[\[([^\]]+)\]\]/g, (_, p) => `<span>${p.split("/").pop()}</span>`)
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a class="lnk" data-href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, "$1<i>$2</i>");
  return h.replace(/\u0000(\d+)\u0000/g, (_, n) => `<code>${codes[n]}</code>`);
}

function codeBlock(lang, code) {
  lang = (lang || "").toLowerCase().trim();
  if (lang === "mermaid") return `<div class="codeblock"><div class="mermaid" data-src="${esc(code)}">${esc(code)}</div></div>`;
  return `<div class="codeblock"><button class="copy" data-act="copy-code">Copy</button><pre data-lang="${esc(lang)}">${esc(code)}</pre></div>`;
}

function renderMd(src) {
  const L = String(src || "").replace(/\r/g, "").split("\n"), out = [];
  let i = 0;
  const isBlock = (l) => /^```|^\|.*\|\s*$|^#{1,6} |^\s*([-*]|\d+\.) |^> |^\$\$|^---\s*$/.test(l);
  while (i < L.length) {
    const l = L[i];
    if (/^```/.test(l)) {
      const lang = l.slice(3).trim(), b = [];
      i++;
      while (i < L.length && !/^```/.test(L[i])) b.push(L[i++]);
      i++;
      out.push(codeBlock(lang, b.join("\n")));
      continue;
    }
    if (/^\$\$/.test(l.trim())) {
      const b = [l];
      if (!/^\$\$.+\$\$$/.test(l.trim())) { i++; while (i < L.length && !/\$\$\s*$/.test(L[i])) b.push(L[i++]); b.push(L[i] || ""); }
      i++;
      out.push(`<p class="math">${esc(b.join("\n"))}</p>`);
      continue;
    }
    if (/^\|.*\|\s*$/.test(l)) {
      const rows = [];
      while (i < L.length && /^\|.*\|\s*$/.test(L[i])) rows.push(L[i++]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());
      const sep = (r) => /^\|[\s:|-]+\|$/.test((r || "").trim());
      const head = rows.length > 1 && sep(rows[1]);
      const body = rows.filter((r) => !sep(r));
      out.push(`<table class="mdtable">${body.map((r, n) => `<tr>${cells(r).map((c) => (n === 0 && head ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`)).join("")}</tr>`).join("")}</table>`);
      continue;
    }
    if (/^#{1,6} /.test(l)) { out.push(`<h5>${inline(l.replace(/^#+ /, ""))}</h5>`); i++; continue; }
    if (/^---\s*$/.test(l)) { out.push(`<div class="hr" style="margin:12px 0"></div>`); i++; continue; }
    if (/^\s*([-*]|\d+\.) /.test(l)) {
      const ordered = /^\s*\d+\./.test(l), items = [];
      const start = ordered ? parseInt(l.trim(), 10) : 1;
      while (i < L.length && (/^\s*([-*]|\d+\.) /.test(L[i]) || (/^\s{2,}\S/.test(L[i]) && items.length))) {
        if (/^\s*([-*]|\d+\.) /.test(L[i]) && !/^\s{2,}/.test(L[i])) items.push(L[i].replace(/^\s*([-*]|\d+\.) /, ""));
        else items[items.length - 1] += "\n" + L[i].trim();
        i++;
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>${items.map((x) => `<li>${x.split("\n").map(inline).join("<br>")}</li>`).join("")}</${tag}>`);
      continue;
    }
    if (/^>/.test(l)) {
      const b = [];
      while (i < L.length && /^>/.test(L[i])) b.push(L[i++].replace(/^> ?/, ""));
      const callout = b[0] && b[0].match(/^\[!(\w+)\][+-]?\s*(.*)$/);
      if (callout) b[0] = callout[2] ? `**${callout[2]}**` : "";
      out.push(`<div class="quote">${renderMd(b.join("\n"))}</div>`);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const b = [];
    while (i < L.length && L[i].trim() && !isBlock(L[i])) b.push(L[i++]);
    out.push(`<p>${b.map(inline).join("<br>")}</p>`);
  }
  return out.join("");
}

// ---------- math and diagrams ----------
let libs = null;
function loadLibs() {
  if (libs) return libs;
  const add = (tag, attrs) => new Promise((ok) => {
    const el = Object.assign(document.createElement(tag), attrs, { onload: ok, onerror: ok });
    document.head.append(el);
  });
  libs = Promise.all([
    add("link", { rel: "stylesheet", href: "../node_modules/katex/dist/katex.min.css" }),
    add("script", { src: "../node_modules/katex/dist/katex.min.js" })
      .then(() => add("script", { src: "../node_modules/katex/dist/contrib/auto-render.min.js" })),
    add("script", { src: "../node_modules/mermaid/dist/mermaid.min.js" }),
  ]);
  return libs;
}

const needsLibs = (el) => /\$|\\\(/.test(el.textContent) || el.querySelector(".mermaid");
let mermaidTheme = "";
let mermaidSeq = 0;
// Each drawn diagram is kept, by its source and theme, in memory and across launches (the newest 200), so a session
// opened again never redraws them; drawing a session's diagrams was most of the first open's long frame (11 Nov).
// Ids carry this launch's mark so a kept diagram never shares one with a new drawing.
const RUN = Date.now().toString(36), SVG_KEY = "ol.diagrams";
const SVGS = (() => { try { return new Map(JSON.parse(localStorage.getItem(SVG_KEY) || "[]")); } catch { return new Map(); } })();
let svgSave = 0;
function keepSvg(key, svg) {
  SVGS.delete(key); SVGS.set(key, svg);
  while (SVGS.size > 200) SVGS.delete(SVGS.keys().next().value);
  clearTimeout(svgSave);
  svgSave = setTimeout(() => { try { localStorage.setItem(SVG_KEY, JSON.stringify([...SVGS])); } catch { /* storage full or off: memory only */ } }, 2000);
}
// onMath runs the moment the math is drawn, before any diagram, so a reply's words
// can be taken apart for their arrival in the same task as the markup changed.
// MathLive, the message box's math editor, writes a few commands of its own that KaTeX doesn't know, and KaTeX draws an
// unknown command as red text (14 Nov, Edison: the d of dy came out as a red \differentialD). Messages already in the
// log keep them, so the thread teaches KaTeX their meaning. New messages are written in plain LaTeX (app.js, msgValue).
window.MATH_MACROS = { "\\differentialD": "\\mathrm{d}", "\\exponentialE": "e", "\\imaginaryI": "i", "\\imaginaryJ": "j" };
// A line never starts with the ")" or "." that closes a formula, nor ends on the "(" that opens one (10 Dec, Edison:
// "(since $u \ge 0$)." wrapped with ")." alone at the start of a line). The browser may break between a formula and
// the text touching it, so each formula and the punctuation stuck to it go into one span that does not wrap.
function glueMath(el) {
  for (const f of el.querySelectorAll(".katex")) {
    // auto-render puts each formula in a bare span of its own; that span is what sits beside the text
    const p = f.parentElement, k = p && p.tagName === "SPAN" && !p.className && p.childNodes.length === 1 ? p : f;
    if (f.closest(".katex-display")) continue;
    // A short formula never breaks inside, so ⟨u cos v, u sin v, −u⟩ is not split after its "<" (Edison, 10 Dec, in
    // a sent message). KaTeX lets a line break after any = or < or +, which a long formula still needs.
    const html = f.querySelector(".katex-html");
    if (html && html.textContent.length <= 40) f.classList.add("knb");
    if (k.parentElement && k.parentElement.classList.contains("mglue")) continue;
    const prev = k.previousSibling, next = k.nextSibling;
    const before = prev && prev.nodeType === 3 ? /[(\[{“‘"']+$/.exec(prev.nodeValue) : null;
    const after = next && next.nodeType === 3 ? /^[)\]}.,;:!?’”"'%]+/.exec(next.nodeValue) : null;
    if (!before && !after) continue;
    const glue = document.createElement("span");
    glue.className = "mglue";
    k.before(glue);
    if (before) { prev.nodeValue = prev.nodeValue.slice(0, before.index); glue.append(before[0]); }
    glue.append(k);
    if (after) { next.nodeValue = next.nodeValue.slice(after[0].length); glue.append(after[0]); }
  }
}
// A formula with no place to break, like one wide fraction, still ran past the edge of its bubble or reply (13 Dec,
// Edison). So each formula wider than the room it has is shrunk to fit, never below 70% of its size, and one still too
// wide scrolls sideways inside its own line. Inline math is measured by its widest unbreakable piece, display math by
// its whole width (KaTeX 0.19 names the pieces .katex-base; older versions, .base). The room changes when the window or the plan panel resizes, so each typeset block refits then.
const FIT_FLOOR = 0.7;
let fitWatch = null;
const fitWidth = new WeakMap();
function roomFor(k) {
  for (let b = k.parentElement; b; b = b.parentElement) {
    const cs = getComputedStyle(b);
    if (cs.display.startsWith("inline")) continue;
    return b.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  }
  return 0;
}
function fitMath(el) {
  const ks = [...el.querySelectorAll(".katex")].filter((k) => !k.closest(".kp-key"));
  if (!ks.length) return;
  // A bubble is as wide as what it holds, so a shrunk formula would keep its bubble narrow after the window widens.
  // Each refit starts from full size; nothing paints in between. Then every size is read before any is written.
  for (const k of ks) { k.style.fontSize = ""; k.classList.remove("kwide"); }
  // The natural width is measured at every fit, never kept: the first fit can run before KaTeX's fonts have loaded,
  // and a width taken in the fallback font stayed 15% short, so a formula that ran past its bubble was never shrunk
  // (21 Dec, a hidden-window check before 0.2.21).
  const plan = ks.map((k) => {
    // Display math sits on one line, so its pieces add up; inline math breaks between pieces, so the widest counts.
    const ws = [...k.querySelectorAll(".katex-html > :is(.katex-base, .base)")].map((b) => b.getBoundingClientRect().width);
    const nat = k.closest(".katex-display") ? ws.reduce((a, b) => a + b, 0) : Math.max(0, ...ws);
    if (!nat) return null;   // not laid out yet (a hidden pane): measured at the next resize
    k.dataset.kfs ||= parseFloat(getComputedStyle(k).fontSize);
    return [k, roomFor(k.closest(".katex-display") || k), nat];
  });
  for (const p of plan) {
    if (!p || !(p[1] > 0)) continue;
    // One pixel of slack, and the size rounded down: a formula scaled to exactly its room came out 1 px over after
    // rounding, and its line showed a scroll bar it did not need (21 Dec).
    const [k, room, nat] = p, scale = Math.max(FIT_FLOOR, Math.min(1, (room - 1) / nat));
    if (scale < 1) k.style.fontSize = `${Math.floor(+k.dataset.kfs * scale * 100) / 100}px`;
    if (nat * scale > room + 0.5) k.classList.add("kwide");
  }
  // Fonts still loading change every width without a resize, so fit once more when they are in.
  if (document.fonts && document.fonts.status === "loading") document.fonts.ready.then(() => { if (el.isConnected) fitMath(el); });
  if (typeof ResizeObserver === "undefined") return;
  // Observing an element reports its size once at the start; a width already fitted is skipped, so opening a long
  // session does not lay out every message a second time. A block taken off the page reports 0 and stops being watched.
  fitWidth.set(el, el.getBoundingClientRect().width);
  fitWatch ||= new ResizeObserver((es) => {
    for (const e of es) {
      if (!e.target.isConnected) { fitWatch.unobserve(e.target); continue; }
      const w = e.target.getBoundingClientRect().width;
      if (w && Math.abs(w - (fitWidth.get(e.target) ?? -1)) > 0.5) fitMath(e.target);
    }
  });
  fitWatch.observe(el);
}
async function typeset(el, onMath) {
  if (!el || !needsLibs(el)) { if (el && onMath) onMath(); return; }
  await loadLibs();
  if (window.renderMathInElement) {
    window.renderMathInElement(el, {
      delimiters: [{ left: "$$", right: "$$", display: true }, { left: "$", right: "$", display: false }, { left: "\\(", right: "\\)", display: false }],
      throwOnError: false,
      macros: { ...window.MATH_MACROS },
      ignoredClasses: ["codeblock", "mermaid", "cash"],
    });
    glueMath(el);
    fitMath(el);
  }
  if (onMath) onMath();
  const diagrams = [...el.querySelectorAll(".mermaid:not([data-done])")];
  if (window.mermaid && diagrams.length) {
    // Mermaid's colour parser reads hex and rgb() only, and the stone tint defines the ink tokens with color-mix()
    // (11 Nov: initialize threw "Unsupported color format" and the first diagrams of a session never drew). So each
    // token is resolved by the browser on a probe element and handed over as plain rgb.
    const v = (n) => {
      const p = document.createElement("i"); p.style.color = `var(${n})`; document.documentElement.append(p);
      const c = getComputedStyle(p).color; p.remove();
      const k = c.startsWith("color(") ? 255 : 1, [r, g, b, a = 1] = (c.match(/[\d.]+(?:e-?\d+)?/g) || []).map(Number);
      return Number.isFinite(b) ? `rgba(${Math.round(r * k)}, ${Math.round(g * k)}, ${Math.round(b * k)}, ${a})` : "#888888";
    };
    const theme = document.documentElement.dataset.theme || "light";
    if (mermaidTheme !== theme) {
      mermaidTheme = theme;
      window.mermaid.initialize({
        startOnLoad: false, theme: "base", securityLevel: "strict",
        themeVariables: {
          fontFamily: "IBM Plex Sans", fontSize: "13px",
          primaryColor: v("--color-surface"), primaryBorderColor: v("--color-line-strong"), primaryTextColor: v("--color-ink"),
          lineColor: v("--color-ink-3"), secondaryColor: v("--color-side"), tertiaryColor: v("--color-bg"),
          noteBkgColor: v("--color-side"), noteTextColor: v("--color-ink"), actorBkg: v("--color-surface"), actorBorder: v("--color-line-strong"),
        },
      });
    }
    for (const d of diagrams) {
      d.dataset.done = "1";
      const key = `${theme}|${d.dataset.src}`, kept = SVGS.get(key);
      if (kept) { d.innerHTML = kept; continue; }
      try {
        const { svg } = await window.mermaid.render(`mm${RUN}${++mermaidSeq}`, d.dataset.src);
        d.innerHTML = svg;
        keepSvg(key, svg);
      } catch {
        // A diagram still streaming in, or one the tutor wrote wrong: show its source.
        d.outerHTML = `<pre>${esc(d.dataset.src)}</pre>`;
      }
    }
  }
}

// Loading the libraries is not enough: Mermaid sets itself up on its first diagram, which then held the glide into a
// session for one 132 ms frame on the first open of any subject not drawn at launch (measured 11 Nov; 37 ms the second
// time). So at launch, while the window is still hidden, one small diagram and one formula are drawn off-screen.
let warmed = null;
function warm() {
  if (warmed) return warmed;
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText = "position:fixed;left:-10000px;top:0;width:600px;visibility:hidden;pointer-events:none";
  box.innerHTML = `<p>$x^2 + \\frac{a}{b}$</p><div class="mermaid" data-src="flowchart TD\n  A[Start] --> B{Check}\n  B -->|yes| C[Done]\n  B -->|no| A">x</div>`;
  document.body.append(box);
  warmed = typeset(box).catch(() => {}).finally(() => box.remove());
  return warmed;
}

window.MD = { esc, inline, renderMd, typeset, preload: loadLibs, warm };
})();
