// A dollar sign in a reply is money unless it opens and closes math (renderer/markdown.js). 2 Dec 2026: "$4K-$6K" in
// a reply was drawn as the formula "4K-" between two numbers.
const test = require("node:test");
const assert = require("node:assert");

global.window = {};
global.localStorage = { getItem: () => null };
require("../renderer/markdown.js");
const { inline } = window.MD;
// What KaTeX's auto-render is left to read: the text outside the spans it skips.
const mathSees = (h) => h.replace(/<span class="cash">\$<\/span>/g, "¤").replace(/<[^>]+>/g, "");

test("money stays money", () => {
  for (const [line, want] of [
    ["pays $4K-$6K a month", "pays ¤4K-¤6K a month"],
    ["between $1 and $2", "between ¤1 and ¤2"],
    ["$10-$20 range", "¤10-¤20 range"],
    ["it costs $5", "it costs ¤5"],
    ["$5 and $x$", "¤5 and $x$"],
  ]) assert.strictEqual(mathSees(inline(line)), want, line);
});

test("math stays math", () => {
  for (const line of ["$x^2$ is math", "$a$-$b$", "$\\frac{1}{2}$ of $x$", "$$x$$ and $y$", "an escaped \\$ stays", "`$PATH` is code"])
    assert.ok(!inline(line).includes("cash"), line);
});
