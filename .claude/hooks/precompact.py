#!/usr/bin/env python3
"""PreCompact hook: what the summary must keep when Claude Code shortens a long lesson (28 Nov 2026).

Claude Code writes the summary itself; a PreCompact hook's stdout is added to its summary instructions (at most
10,000 characters). A lesson's state lives in the records, so the summary only has to carry what the records do not
hold yet: the question waiting for an answer, the learner's last words, and evidence not yet written.
"""
import json
import sys

INSTRUCTIONS = """This conversation is a tutoring lesson in a learning vault. Keep these in the summary, in this order:
1. The subject slug and which /learn-* command is running (start, resume, practice, check, review).
2. The path of the open session note or review note.
3. The node being taught now and the step inside it (motivate, establish, connect or check).
4. The last question asked, word for word, including any code it shows, and whether the learner has answered it.
5. The learner's last answer, word for word, and the verdict if one was given.
6. Every miss this session: what was asked, what the learner said, and the hint rung reached.
7. Evidence graded but not yet written to the session note or record.md, so it gets written next.
8. Anything the learner asked for this session about how to teach them (pace, format, hints).
Leave out file contents, tool output and the startup index: they can be read again from the records."""


def main():
    try:
        json.load(sys.stdin)   # trigger and the learner's own /compact text; the instructions are the same either way
    except Exception:
        pass
    print(INSTRUCTIONS)


if __name__ == "__main__":
    main()
