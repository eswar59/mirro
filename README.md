# Mirro

A realtime collaborative whiteboard with an AI facilitator. Several people draw on the same board at once, keep working offline, and ask the AI to draw diagrams, group sticky notes, summarize the board or review a design. Every AI change can be undone by anyone with one click.

- **Live site:** https://mirro-web-eswar-c49a3011b7e3.herokuapp.com
- **How it works inside:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Contents

1. [Try it](#try-it)
2. [Features](#features)
3. [Run it locally](#run-it-locally)
4. [Settings (`.env`)](#settings-env)
5. [Tests](#tests)
6. [The REST API](#the-rest-api)
7. [Measured results](#measured-results)
8. [Known limits](#known-limits)
9. [Deployment](#deployment)
10. [AI usage log](#ai-usage-log)

## Try it

**Test logins** (live site). All four share the [demo board](https://mirro-web-eswar-c49a3011b7e3.herokuapp.com/board/3fad3e7e-87a8-4c26-82fb-34ceb41086b1); log in, then open it from **Your boards**, or follow the link.

| Role | Email | Password |
|---|---|---|
| Owner | owner@mirro-demo.example.com | mirro-owner-2026 |
| Editor | editor@mirro-demo.example.com | mirro-editor-2026 |
| Commenter | commenter@mirro-demo.example.com | mirro-commenter-2026 |
| Viewer | viewer@mirro-demo.example.com | mirro-viewer-2026 |

These are demo accounts made for testing. Log in with two of them in different browsers (or one normal and one private window) to see live editing, cursors, and what each role may do.

**Without an account:** on the home page, press **Create a demo board**. You get one link per role (owner, editor, commenter, viewer). Open them in different windows or browsers to see live collaboration and what each role may do. This needs `ENABLE_EVAL_HOOKS=true`.

**With an account:** sign up, and you get a workspace. Create a board, then use **Share** to invite people by link with a role.

## Features

| Area | What works |
|---|---|
| **Canvas** | Sticky notes, rectangles, ellipses, text, connectors (attached to shapes, they follow when shapes move), frames. Pan, zoom, select, box select, move, resize, multi-select, copy and paste, duplicate, colours, layer order, keyboard shortcuts. |
| **Realtime** | Every change appears for everyone at once, with live cursors and names. Conflicts merge automatically (CRDT, see [ARCHITECTURE.md](ARCHITECTURE.md#conflict-rules)). |
| **Undo** | Per person: undo and redo only touch your own changes, never someone else's. |
| **Offline** | Keep editing with no network. Changes are kept in the browser (IndexedDB), survive a closed tab, and merge when you are back online. |
| **Accounts and roles** | Sign up, log in, workspaces. Four roles: owner, editor, commenter, viewer. Share links with a role; role changes and revoked access take effect live. Edit rights are checked on the server for every change. |
| **AI** (Gemini) | **Text to diagram**: describe a system, get editable shapes and arrows in a frame. **Cluster**: select sticky notes, the AI groups them into labelled frames. **Summary**: a summary and action items placed beside the work. **Design review**: the AI leaves one comment thread per finding, on the shape it is about. Every AI change is one entry that anyone can undo for everyone. |
| **Comments** | Threads on objects, replies, @mentions, resolve and reopen, a live inbox of notifications. |
| **History** | Automatic versions (after a quiet period), named versions, preview, and restore for everyone, which can itself be undone. |
| **Export and templates** | Export the whole board as PNG, SVG or PDF. Retrospective and user-journey templates. |
| **Scale** | 2,000-object boards load and pan smoothly (numbers below). |
| **Hardening** | Rate limits on login, sign-up, eval sessions and AI jobs; a daily AI token budget; clear error pages. |

## Run it locally

You need **Node.js 22 or newer** and **PostgreSQL**.

```bash
git clone <this repo>
cd mirro
npm install
createdb mirro              # an empty Postgres database (any name; put it in DATABASE_URL)
cp .env.example .env        # then fill it in, see the next section
npm run db:migrate          # creates the tables
npm run dev                 # starts web (3000), sync (4001) and the AI worker
```

Open http://localhost:3000.

Three programs run together:

| Program | What it does |
|---|---|
| `apps/web` | Next.js: the pages and the REST API |
| `apps/sync` | The WebSocket server. It holds live boards and is the only program that changes a board. |
| `apps/worker` | Runs AI jobs from a queue in Postgres |

To run one at a time: `npm run dev:web`, `npm run dev:sync`, `npm run dev:worker`.

## Settings (`.env`)

Copy `.env.example` to `.env`. Every program checks its settings at startup and stops with a clear message if one is missing or wrong.

| Setting | Required | Meaning |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `AUTH_SECRET` | yes | Signs login tokens. At least 32 characters. |
| `INTERNAL_SECRET` | yes | Shared by web, sync and worker for internal calls. At least 32 characters. |
| `SYNC_HTTP_URL` | yes | Where web and the worker reach the sync server, e.g. `http://localhost:4001` |
| `SYNC_WS_URL` | yes | Where browsers reach the sync server, e.g. `ws://localhost:4001` (`wss://` in production) |
| `SYNC_PORT` | yes | The sync server's port |
| `ENABLE_EVAL_HOOKS` | no | `true` enables `POST /api/eval/session` and the demo button. Off by default. |
| `GEMINI_API_KEY` | no | Without it the app works, and AI jobs fail with a message saying AI is not set up. |
| `GEMINI_MODEL` | no | Default `gemini-3.5-flash-lite` |
| `TRUST_PROXY` | no | `true` only behind a proxy that sets `X-Forwarded-For`. Then per-IP limits apply too. |
| `AI_DAILY_TOKEN_LIMIT` | no | The most AI tokens per UTC day, for all boards together. Default 2,000,000. |

Make a secret with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Tests

```bash
npm run typecheck       # strict TypeScript, all packages
npm test                # 335 unit tests (Vitest); the database tests run the real migrations in PGlite
npm run e2e             # 20 browser tests (Playwright, Edge); starts the servers itself
```

On Windows the browser tests use the installed Edge. Elsewhere, install Chromium once with `npx playwright install chromium`. The browser tests need Postgres and a filled-in `.env`; the unit tests need neither.

The browser tests run in three groups, one after another:

| Group | What it covers | Run it alone |
|---|---|---|
| `main` | Collaboration with up to 6 browsers plus REST at once, roles, offline, AI, comments, history, export, error pages | `npx playwright test --project main` |
| `perf` | A 2,000-object board: load time and frame rate while panning | `npm run e2e:perf` |
| `crash` | Kills the sync server mid-edit; a long run with random edits, people going offline and a crash | `npm run e2e:crash` |

The long run is a soak test you can lengthen:

```bash
E2E_SOAK_SECONDS=1800 E2E_SOAK_CLIENTS=10 E2E_SOAK_PAUSE_MS=5000 npx playwright test --project crash --no-deps -g "longer run"
```

To test a deployed site instead of a local one, set `E2E_BASE_URL=https://…` (the crash tests then skip themselves).

CI (GitHub Actions) runs the typecheck and unit tests on every push.

## The REST API

The evaluation endpoints, exactly as the brief specifies:

| Method and path | Who | Answer |
|---|---|---|
| `POST /api/eval/session` | anyone, when `ENABLE_EVAL_HOOKS=true` | `201` `{ board_id, owner_token, editor_token, commenter_token, viewer_token }` |
| `GET /api/boards/{board_id}/objects` | any role | `200` `{ objects: [...] }` |
| `POST /api/boards/{board_id}/objects` | editor, owner | `201` `{ id }` |
| `PATCH /api/boards/{board_id}/objects/{id}` | editor, owner | `200` the changed object |

Send the token as `Authorization: Bearer <token>`. Errors are JSON `{ "error": "…" }` with `400` (bad input), `401` (no or bad token), `403` (role not allowed), `404` (no such board or object) or `429` (rate limit, see below).

REST changes go through the sync server, so everyone with the board open sees them at once, and an answer is sent only after the change is saved in Postgres.

**Retries:** a `POST` is not idempotent. If a client retries a create after a timeout, the object can be created twice. We kept the endpoints exactly as specified rather than add an `Idempotency-Key` header; the AI path, which retries on its own, is idempotent (see [ARCHITECTURE.md](ARCHITECTURE.md#ai-jobs)).

**Rate limits** (`429` with a `Retry-After` header):

| What | Limit |
|---|---|
| Login | 10 attempts per 15 minutes per email; 50 per IP |
| Sign-up | 10 per hour per IP |
| `POST /api/eval/session` | 100 per 10 minutes per IP |
| AI jobs | 3 running per board; 30 per hour per person; a daily token budget |

Per-IP limits apply only with `TRUST_PROXY=true`. The object endpoints and the WebSocket are never rate-limited.

## Measured results

**2,000 objects on the live site** (`npm run e2e:perf` with `E2E_BASE_URL`, 27 Dec 2026). Each load is a new visitor with nothing cached, timed from opening the link until all 2,000 objects are on the canvas:

| Measured from | Board load (median of 3) | Panning at zoom 1, 0.25, 0.1 | Panning, CPU slowed 4× |
|---|---|---|---|
| GitHub's servers (the `perf-live` job) | **1.16 s** (1.16, 1.14, 1.19) | 60 fps | 60 fps |
| A home connection in India | **1.51 s** (1.51, 1.53, 1.46) | 60 fps | 58–59 fps |

The servers are in Heroku's EU region. To rerun from GitHub: **Actions → perf-live → Run workflow**.

**How it got under 2 s.** The first live measurement was 2.3 s from GitHub and 4.3 s from India. Two changes fixed it:
- **The board comes with the page.** The page now includes the board's data (after the same access check as the WebSocket), so the browser draws as soon as its JavaScript runs. Before, drawing waited for a second secure connection (to the sync server), a login check and the board request, each a round trip to Europe. The WebSocket now only catches up on later changes.
- **WebSocket compression** for large messages: a 2,000-object board is 3× smaller (110 KB instead of 344 KB).

**Why the live load is slower from India.** The servers run in Heroku's EU region (the closest of the two standard regions). From India each round trip takes about 0.17 s, and each new secure connection about 0.45 s before any data. The load needs one connection for the page, one for the sync server, two round trips for the login check and the board request, and about 0.7 s to download the board (110 KB with WebSocket compression, down from 428 KB). That is about 3 s of network time before the browser draws. Panning speed depends only on the browser, so the fps numbers above apply to the live site too.

**Live site checks** (27 Dec): the eval flow (session, create, patch, list, roles, 50 parallel creates) and the main browser tests, including 6 browsers editing at once, offline merges and all four AI features with real Gemini, pass against the live URL.

**Soak test** (local, 26 Dec 2026): 10 browser tabs and a REST client editing one board for 30 minutes, with the sync server killed and restarted halfway. At the end all 10 tabs showed the same 1,894 objects, the REST list matched, and the canvases were pixel-identical. Server memory stayed flat (sync 79–131 MB, worker under 75 MB).

## Known limits

- The live site runs in one region (Heroku EU): visitors far from Europe wait longer for the first load (1.5 s from India for 2,000 objects).
- Boards bigger than about 3 MB are not sent with the page; they load over the WebSocket only, which is slower.
- One sync server process holds the live boards. Running several would need routing each board to one process (see [ARCHITECTURE.md](ARCHITECTURE.md#trade-offs)).
- REST creates are not idempotent (above).
- The AI daily budget is a soft limit: jobs running in parallel near the limit can go slightly over.
- Rate limits use fixed windows, so up to twice the limit is possible around a window's edge.
- Offline copies are kept per browser; clearing site data deletes changes that were never sent.

## Deployment

The live site runs on Heroku, as two apps built from this repo, plus Heroku Postgres:

| Heroku app | Processes (see `Procfile`) |
|---|---|
| web | `web`: Next.js (`npm run start:web`); `worker`: the AI worker; `release`: `npm run db:migrate` before each release |
| sync | `web`: the sync server (`MIRRO_SERVICE=sync` makes the same `Procfile` start it) |

Settings beyond `.env.example`:
- `MIRRO_SERVICE=sync` on the sync app.
- `PGSSLMODE=no-verify` on both apps (Heroku Postgres needs SSL).
- `NPM_CONFIG_PRODUCTION=false` on both apps (keeps the dev packages the start commands use).
- `SYNC_HTTP_URL` and `SYNC_WS_URL` on the web app point at the sync app's public address (`https://` and `wss://`). Standard Heroku has no private network, so internal calls go over HTTPS with `INTERNAL_SECRET`.
- Heroku sets `PORT`; the sync server listens on it.

## AI usage log

AI was used in two ways: to build the project, and inside the product.

### Building the project

The project was built with **Claude Code** (Anthropic) as a pair programmer. It was also a learning project.

**The developer:**
- set the plan and the order of the steps
- made the decisions (for example: keep the REST endpoints exactly as specified; use Gemini; which bonus feature to build)
- reviewed the result of each step, ran the tests, and wrote the commits

**Claude Code:**
- wrote most of the code and tests
- wrote explanatory notes for each step, which the developer studied and discussed before moving on

| Step | What AI helped build |
|---|---|
| 1–7 | Repo and tooling, the Yjs board model, the database and compaction, tokens and permissions, the sync server, the REST endpoints, the canvas |
| 8 | AI worker: the job queue, text to diagram, shared undo of AI runs |
| 10–13 | Accounts and roles, offline storage in IndexedDB, the full canvas, crash and long-run browser tests |
| 14–17 | AI clustering, AI summary, comments and notifications, version history |
| 18–20 | 2,000-object performance, export and templates, AI design review |
| 21 | Rate limits, the daily AI budget, error pages, the soak test |
| 22 | These docs |

How the AI-written code was checked:
- **Tests at every step:** 335 unit tests and 20 browser tests.
- **Mutation checks:** at each step, lines were broken on purpose to confirm a test fails. Survivors led to new tests, or to removing code that did nothing.
- **The developer's review:** each step's design was discussed before its commit.

### Inside the product

- **Model:** Google Gemini, `gemini-3.5-flash-lite` by default, called only by the worker (`apps/worker/src/llm.ts`). The API key never reaches the browser.
- **Structured output:** each feature asks for JSON in a fixed schema. The answer is then checked again with Zod, and anything invalid is dropped or retried.
- **Layout:** our own code places the shapes, not the model.
- **Prompt injection:** board text is sent to the model as data, and the system prompt tells the model to ignore instructions inside it. The browser tests include a sticky note that "gives orders" to the AI.
- **Undo:** every AI change is recorded on the board, so anyone can undo it for everyone.
- **Cost control:** the token usage reported by Gemini is recorded per day, and a daily budget stops new AI work once it is reached.
