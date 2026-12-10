# Load Testing

How to check that Auralith Project Hub holds 100 people at once on 100,000 work items (`README.md` 10). The test was set up in Phase 21 (`docs/Phase-21-Validation-Implementation-Plan.md`, D5 to D13). It runs by hand on a developer's machine, not in CI. A one-minute version runs in the browser tests to keep it working.

## What it needs

- Everything in `README.md` for development, with PostgreSQL running (`docker compose up -d --wait`).
- The PostgreSQL 17 client tools, as for backups (`docs/Backups.md`). The data is kept as a backup and restored before each run.
- Nothing on port 3200. Stop `npm run dev` first, or pick another port with `--port`.
- About 6 GB of free memory and 4 or more cores. The driver, the headless browsers, the app and PostgreSQL all run on the same machine.
- Docker, if you want PostgreSQL's CPU, memory and slow statements in the results. Without it, they're left out.

The tools only work on this machine's loopback address, and only on a database named `…_load_test` beside the test database. They can't touch a real installation or the shared test database.

## 1. Build the data, once

```
npm run load:data
```

This builds the data through the app's own commands, so history, search entries, audit rows and notifications are what the app itself writes. Only the people and their SBU memberships are written directly. It takes about four hours on a developer machine, most of it the items (about 80 minutes) and comments (about 70 minutes):

| What | How many |
|---|---|
| People | 200 who take part, plus one "keeper" who alone may view the sealed items |
| SBUs and groups | 4 SBUs, 4 groups in each |
| Projects | 30: 20 Scrum, 10 Kanban. Every tenth is shared with a second SBU as Viewer. Each has 3 versions, 3 components and two custom fields on its tasks |
| Work items | 100,000: 2% epics, 8% subtasks, the rest stories, tasks and bugs, with labels, estimates, due dates and assignees |
| Restricted items | 3,000 restricted to a group and their creator, plus 500 "sealed" items nobody in the run may view |
| Sprints | 10 Scrum projects with 3 completed sprints; every Scrum project with an active sprint of 60 items across the board and a planned next one |
| Comments | 150,000 |
| Work logs, links, attachments | 20,000, 5,000 and 2,000 |
| Also | Each person watches 5 items; 100 saved filters; 50 dashboards with three gadgets, each shared with a project |

It goes into `auralith_projects_load_test`, with files in `.local/load/load/files`, and ends with a backup in `.local/load/load/backup`. `.local/load/load/data.json` tells the driver who may view what. It holds the run's one password, made at random for each build, so keep it on this machine.

Sealed items carry the made-up word `quillfeather` in their summary, description and comments. Group-restricted items carry a token such as `rg123z` naming the item. Any response to someone who may not view the item that holds the word, a sealed item's key or such a token is a leak.

For a quick try, build a small set beside it:

```
npm run load:data -- --items 600 --people 40 --suffix try
```

## 2. Build the app

```
npm run build
```

The run uses the production build, as a real installation would.

## 3. Run

```
npm run load
```

Each run restores the backup into a fresh database, starts the production build on it, and plays the people. It takes about 35 minutes:

1. **Ramp, 5 minutes.** 100 people sign in one by one, each through the real sign-in.
2. **Steady, 20 minutes.** All 100 at work:
   - 56 readers over HTTP (plus the 4 SBU admins), 5 to 20 seconds between steps: boards 25%, item screens 20% (one in 20 an item they may not view, which must answer as a missing one does), search with the filter language 20%, backlogs 10%, dashboards 10%, Home 10%, notifications 5%.
   - 20 writers over HTTP, each with their board's live stream open, an action every 5 to 15 seconds: moving a card 35%, commenting 20%, editing a field 15%, logging work 10%, creating an item 10%, ranking the backlog 10%. Writers share two boards in each SBU, so every move is a live event for several others, who read the card again as the board does.
   - 10 people in headless Chromium on the screens, with a board's live stream open: comments, search and notifications.
   - 6 sprint leads, who each complete their sprint and start the next once, spread over the period.
   - 4 people running background work in turn: a CSV export, a bulk edit of 20 items, and an import of 5 rows.
   - Halfway through (or after 5 minutes), 5 writers are removed from their only SBU. Their live stream must close and their next move be refused.
3. **Step beyond, 5 minutes.** 100 more people join: 20 writers and 80 readers.
4. **Settle, 2 minutes.** Nobody does anything, so notifications and jobs finish.

Each person sends their own `X-Forwarded-For` address, and the app trusts one proxy, as it would behind a reverse proxy. Rate limits stay on.

Options: `--users 100`, `--minutes 20`, `--ramp 5`, `--stress 100` (0 for none), `--settle 2`, `--port 3200`, and `--data load_try` for the small set. A quick try:

```
npm run load -- --data load_try --users 10 --minutes 2 --ramp 0.5 --stress 0 --settle 0.5 --port 3210
```

## 4. Read the results

Each run writes `.local/load/results/<time>/`:

- `summary.md`: the criteria below, met or not, the times of every kind of step, background work, resources and slow statements.
- `results.json`: the same in full, with CPU, memory and database connections every 5 seconds.
- `web.log`: the web process's output.

The command exits with 1 if any criterion was missed.

| Criterion, for the steady period | Target |
|---|---|
| Screens and reads (boards, items, search, backlogs, dashboards, Home, notifications, a card read again after a live event), 95th percentile | 1,000 ms or less |
| Writes (sign-in, moves, comments, field edits, work logs, new items, ranking, sprints), 95th percentile | 2,000 ms or less |
| A move reaching the others on its board, 95th percentile | 2,000 ms or less |
| Errors, not counting refusals for too many requests and deliberate refusals such as a card someone else moved first | under 0.5% |
| Anything hidden reaching anyone, in any screen, action answer, export or live event | none |
| People removed: stream closed with "access lost", next write refused | all of them |
| Database connections | fewer than PostgreSQL allows |
| Memory of the web process, first steady minute to last | up 25% at most |

Times are measured by the driver, from sending the request to reading the last byte, so they include the time the driver's own process needs. `summary.md` gives the driver's event loop delay; if it is high, the machine was too busy to measure fairly.

Background work (exports, bulk edits, imports) is reported but not judged by these targets: a bulk edit's time is mostly the job's turn in the queue.

Slow statements are those PostgreSQL logged at 200 ms or more, set for the load database only, without their parameters. The app always sends values as parameters, so the statements hold no content.

The step beyond has no pass or fail. It shows what gives way first.

## Limits

- One machine plays every person, so the app competes with them for CPU. A real installation, with people on their own computers, has more room.
- Emails aren't sent (no SMTP) and files aren't scanned.
- The writers call the same server actions the screens call, by their IDs in the build, without a browser. The 10 browser people and the browser tests cover the screens themselves.
