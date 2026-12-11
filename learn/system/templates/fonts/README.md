# Figure fonts

Subsets of Hok's fonts that `.claude/hooks/look-figure.py` builds into every figure, so a figure's labels match the replies around it.

- `katex-main-regular.woff2`, `katex-main-bold.woff2`, `katex-math-italic.woff2`: from KaTeX (MIT License, Copyright (c) 2013-2020 Khan Academy and other contributors), the math font of Hok's replies.
- `ibm-plex-sans.woff2`: from IBM Plex Sans (SIL Open Font License 1.1, Copyright IBM Corp.), Hok's text font, set to weight 400.

Each file keeps only the characters a figure label uses (Latin letters, digits, punctuation, math operators, Greek for the math italic).
