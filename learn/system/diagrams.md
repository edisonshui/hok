# Diagrams — rules for pictures in lessons and plans

Obsidian renders mermaid blocks, LaTeX, and embedded SVG files natively, so a diagram written into a note is a diagram the learner sees. Mermaid draws structure: steps, decisions, dependencies. An SVG figure draws math: curves, vectors, angles, regions, surfaces. A diagram earns its place when the *shape* of an idea is the point: a dependency order, a decision, a flow, a two-axis tradeoff. It does not earn its place as decoration. A diagram makes a plan inspectable; it does not make it correct, so it never replaces a check question.

## Demos: show the thing, not a description of it

When a reply or check asks the learner to judge or notice something visual (a screen, a layout, a chart, a page of type), show the thing itself: brief the `demo-builder` subagent and embed the file it returns. A sentence describing two screens tests reading; the picture tests seeing. The brief, the craft rules and the done list are in `learn/system/demos.md`.

## When to draw which

| The idea is about… | Draw | Mermaid type |
| --- | --- | --- |
| What depends on what (the plan itself, prerequisite chains) | Dependency graph | `flowchart TD` |
| A process or algorithm's steps | Flow chart | `flowchart TD` or `LR` |
| A choice with conditions ("if X then…") | Decision tree | `flowchart TD` with `{diamond}` nodes |
| Two independent tradeoffs | Quadrant chart | `quadrantChart` |
| Objects and their relationships (classes, tables, entities) | Class diagram | `classDiagram` |
| Order of events between parties | Sequence diagram | `sequenceDiagram` |
| A state that changes on events | State diagram | `stateDiagram-v2` |
| A math picture: curves, level curves, vectors, angles, regions, a surface | SVG figure | none; see *Math pictures as SVG figures* |
| The object itself: a screen, a layout, a chart, a page to judge | Demo | none; see *Demos* above |

If a type fails to render in Obsidian (its bundled mermaid can lag the newest release), fall back to `flowchart`, which always renders.

## Rules that keep diagrams rendering

- Fence with three backticks and `mermaid`, nothing else on the fence line.
- Twelve nodes or fewer. If it needs more, it is two diagrams.
- Node ids: letters and digits only (`n1`, `Base`, `Step2`). Put the human text in the label.
- Quote any label containing parentheses, colons, quotes, or `#`: `A["f(x): the input"]`. Unquoted, these characters break the parser.
- Edge labels: `A -- "label" --> B` or `A -->|"label"| B`.
- No `%%{init}` directives, no `click` handlers, no HTML in labels except `<br/>` for a line break. One level of `subgraph` at most.
- No `classDef` or `style` lines. The vault's CSS colours every diagram to match the log and flips it for dark mode; an inline colour overrides both.
- Re-read the block after writing it: balanced brackets and quotes, every id defined before it is styled, arrows pointing the way the reasoning flows.

## Diagrams in chat replies

When a reply teaches something with a shape, draw it as a mermaid block or an SVG figure in the reply, never as box-drawing characters or arrows typed out as text. The reply is mirrored into the subject's `log.md`, where the learner reads along and Obsidian draws it in the log's style. The terminal shows only the mermaid source (2026-10-13).

- Mark the one node the reply is about with `class <id> key` on its own line. The log's CSS draws every other node as translucent glass and this one solid with an ink outline. One per diagram, two at most, or nothing stands out.
- Keep decision (`{diamond}`) labels to about four words. A diamond grows with its label, and a long one swamps the diagram.
- Side-by-side comparisons (compile time vs run time, before vs after) read best as `flowchart LR` with one `subgraph` per side. Chains of decisions read best as `TD`.
- Two cases keep box-drawing characters in a ` ```text ` block. Any picture inside a question-picker probe, because the picker shows mermaid as raw source. And grids that must line up cell by cell (array slots, a memory layout next to the code), because mermaid cannot align cells.

```mermaid
flowchart LR
    subgraph CT["Compile time asks: does Pet have this method?"]
        p["variable p<br/>type: Pet"]
    end
    subgraph RT["Run time asks: which version runs?"]
        d["Dog object<br/>speak() returns woof<br/>fetch()"]
    end
    p -- "points to" --> d
    class d key
```

## Math pictures as SVG figures

Edison picked SVG figures over text sketches on 2026-10-23. A text sketch of a geometric idea (an arrow made of `↑` and `|`, a contour made of dashes) reads as crude and hides the angle or shape it is about.

- **File.** Write the figure to `learn/subjects/<slug>/figures/<slug>-<topic>.svg`, starting from `learn/system/templates/figure.svg`. Name it by topic, never by node number: `math241-lagrange-gradient-perpendicular.svg`. Obsidian finds an embed by file name across the whole vault, so the subject slug keeps names unique.
- **Embed.** Put `![[<file name>.svg]]` on its own line in the reply and in the session note's `**Diagram.**` line. The terminal shows that one line, and the subject's `log.md` shows the picture. Reuse a figure that already exists before drawing a new one.
- **Check.** Run `python3 .claude/hooks/look-figure.py <file>` after writing. It checks the XML (a malformed SVG renders as a broken image) and renders a PNG to read back, so you see the figure before the learner does.
- **Geometry.** Compute coordinates from the math instead of placing them by eye. Take each point from the curve's formula, check a right angle with a dot product, and write the formula in an XML comment next to the shape it draws. SVG's y-axis points down, so flip the sign of y.
- **Color names an object.** Ink does most of the work: the one thing the reply is about is `key` (Ink, stroke 3, bold label), the object it sits on is `main` (Ink 2, stroke 2), everything else is `other` (Ink 3, stroke 1.5), and a wrong option or a hidden edge is `rejected` (dashed). A named math object (a vector, a region, a strip) may take one of two tag colors, `tag-a` blue and `tag-b` violet, and its label and arrowhead wear the same color, also inside a formula label (Edison, 10 Dec 2026, from a textbook figure whose red, blue and green arrows matched the formula under it). Green, red, amber and gold never appear in a figure: Hok uses them for progress, so a green arrow would read as "right". The main idea stays black. Draw with the template's classes, never a raw color, so night mode works.
- **Night.** The template's `prefers-color-scheme: dark` block swaps each class to its night token, and Hok sets that from its own theme. The tag colors pass 4.5:1 on Hok's surface, light (5.6 and 5.9) and night (6.5 and 6.7), measured on 2026-12-10. Check a new figure by night as well as by day before showing it.
- **No background.** A figure has no paper rect behind it: it sits on the app's glass or the Obsidian note, and its ink follows that surface's light or night (Edison, 10 Nov: a solid plate looked odd on the glass).
- **Shape and text.** A class beats a plain attribute, so change a size with `style=`: `style="stroke-width:2.5"`, `style="font-size:20px"`. A `font-size="20"` attribute on a classed label does nothing (10 Dec: tall parentheses stayed small). Arrowheads come from the template's markers, one per color. Hok shows a figure at most 560 px wide, about three quarters of the 760 box, so labels are 18 px or more in the box and math 26 px. Labels sit beside the thing they name. One caption line at the bottom states the idea in words. At most about six labels.
- **Math in labels.** A label that holds math looks like the math in the reply around it (Edison, 10 Dec 2026: a figure labeled `r_u`, `1/2`, and `r_u x r_v` in plain text next to typeset replies). The reply's math renderer cannot reach inside a figure, so set it by hand with the template's math kit, in KaTeX's fonts, the ones Hok's replies use: the `.m` class with variables in italic, vectors as a bold upright **r**, subscripts as a lowered smaller `tspan`, a real `×` and `−`, and a fraction stacked over a bar inside tall parentheses, never `1/2`. Plain words stay in IBM Plex Sans, Hok's text font. A figure is shown as an image, which cannot reach the app's fonts, so `look-figure.py` builds both fonts into the file each time it runs; never edit or copy that long `hok-fonts` line by hand. Never write `_`, `^`, `*`, or a slash fraction in a label.
- **Axes.** A figure in a coordinate system shows which way it faces. A 2D figure draws x and y on the real axes, thin (`.axis`), each with an italic label at its tip. A 3D figure usually puts a small x, y, z marker in a corner instead, drawn with the same projection as the shape, because axes run through a surface hide it (10 Dec, the saddle z = xy). Edison called the corner marker a good default, not a law: draw real 3D axes when the reply is about where the shape sits. A 3D figure without either reads as a shape floating in nothing.
- **Shaded surfaces.** A 3D surface is filled, not a bare wireframe: small patches in the template's six gray shades (`s0` to `s5`), each shade set by how much the patch's normal faces one light from the upper left, drawn far to near, with a faint `mesh` of grid lines and an `edge` outline on top. A faint `floor` grid under it helps the eye place it. Show the whole surface when its shape is the point, as with the full saddle on −1 to 1 rather than the one corner around a point (Edison, 10 Dec).
- **Points on pointer lines.** A point's label sits off the surface, joined to the point by a thin `lead` line, so the label never covers the shape.
- **Labels clear of lines.** After the render, check that no label sits on a line or an arrowhead, and move any that does. Check the subscripts too: they hang below the baseline.
- **Redraws are silent.** When a render shows a defect, fix it and show only the finished figure. Never tell the learner about the figure's own problems ("Redrawing the figure: the first version has overlapping labels" reached Edison on 10 Dec); the live log already says a drawing is under way.
- **Size.** `viewBox="0 0 760 470"`, the template's default, or narrower. Keep every label inside the box.
- **Not in probes.** A question-picker probe cannot show an image, so a figure a probe depends on stays a text sketch inside the question, as above.

## Math

Inline math `$x^2$`, display math on its own lines with `$$ … $$`. Obsidian uses MathJax; standard LaTeX commands work, `\text{}` for words inside math.

## Code

Fenced code blocks with a language tag (` ```java `, ` ```python `). Keep example code under 20 lines; a check question about a 40-line example is a reading test, not a concept test.

Lay code out the way the learner's editor does: 4-space indents, one statement per line, and a method or `if` body on lines of its own, never `void speak() { ... }` on one line. The learner copies examples into the Code runner and their IDE, and 2-space one-liners read as wrong there (2026-10-13).

## A minimal example

```mermaid
flowchart TD
    A["Unconditional truth"] --> B["First derived step"]
    B --> C{"Check: can they predict the next case?"}
    C -- yes --> D["Next node"]
    C -- no --> E["Smaller step, new representation"]
    E --> B
```
