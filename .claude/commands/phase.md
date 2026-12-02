---
description: Plan and implement one project phase from its docs/Phase-N plan
argument-hint: <phase number, e.g. 0, 5, 12>
---

Work on **Phase $ARGUMENTS only**.

1. Read `CLAUDE.md`, `README.md`, `docs/Roadmap.md`, the phase's areas in `docs/Feature-Walkthrough.md`, `docs/accepted-risks.md`, `docs/Phase-$ARGUMENTS-*.md`, and earlier phase plans and completion reports.
2. If the plan file is missing, draft it with a decision table (question, recommendation, reason) and stop for owner approval.
3. Inspect the repository to establish its current state. Do not rely on chat history.
4. If the phase is marked "port", read the matching code, tests and plans in `../auralith-knowledge-hub` and say in the plan what is copied, what changes and what is left out.
5. List any conflicts between the plan and `README.md` or the approved features, and wait for a decision before coding.
6. Implement only this phase.
7. Run the plan's full validation checklist and fix failures you introduced.
8. Write `docs/Phase-$ARGUMENTS-Completion-Report.md` with real results. Then stop and summarize.

If you hit a new architectural or policy conflict, stop and explain the options, your recommendation and the impact.
