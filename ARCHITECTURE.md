# Mirro architecture

How Mirro is built, and why. For setup and features, see [README.md](README.md).

## Contents

1. [The big picture](#the-big-picture)
2. [The board as a CRDT](#the-board-as-a-crdt)
3. [Conflict rules](#conflict-rules)
4. [The sync server](#the-sync-server)
5. [Storage: updates and snapshots](#storage-updates-and-snapshots)
6. [Undo](#undo)
7. [AI jobs](#ai-jobs)
8. [Accounts, roles and access](#accounts-roles-and-access)
9. [Offline](#offline)
10. [Comments, history and limits](#comments-history-and-limits)
11. [Data model](#data-model)
12. [Rendering 2,000 objects](#rendering-2000-objects)
13. [Trade-offs](#trade-offs)

## The big picture

```mermaid
flowchart LR
  subgraph Browser
    UI[Canvas and panels<br/>Next.js client]
    SC[sync-client<br/>Yjs doc + IndexedDB copy]
  end
  subgraph Server
    WEB[apps/web<br/>Next.js pages + REST API]
    SYNC[apps/sync<br/>WebSocket server<br/>live boards in memory]
    WORKER[apps/worker<br/>AI jobs]
  end
  PG[(Postgres)]
  GEMINI[Gemini API]

  UI --- SC
  SC <-->|WebSocket: Yjs updates, cursors| SYNC
  UI -->|HTTPS: login, comments, AI jobs, REST| WEB
  WEB -->|internal HTTP + secret| SYNC
  WORKER -->|internal HTTP + secret| SYNC
  WEB --> PG
  SYNC --> PG
  WORKER --> PG
  WORKER --> GEMINI
```

| Part | Job |
|---|---|
| `apps/web` | Next.js. Pages, accounts, comments, versions, AI job requests and the brief's REST endpoints. It never edits a board itself. |
| `apps/sync` | Node.js WebSocket server. Holds each open board in memory, checks edit rights, saves to Postgres. **The only program that changes a board.** |
| `apps/worker` | Claims AI jobs from a Postgres table, asks Gemini, checks the answer, and sends the result to the sync server. |
| `packages/shared` | Object types, Zod schemas, roles, settings, and the functions that read and change a board. |
| `packages/db` | Drizzle schema, migrations, board saving and compaction, jobs, accounts, comments, versions, limits. |
| `packages/auth` | Login tokens (JWT) and the one permission check, `requireAccess`. |
| `packages/sync-client` | The browser side of the sync protocol, plus the offline copy. |

**One rule shapes everything: only the sync server changes a live board.** The REST endpoints, the AI worker and version restore all ask the sync server to make the change. So there is one copy of each live board, every change reaches every open browser the same way, and edit rights are checked in one place.

## The board as a CRDT

A board is a **Yjs document**. Yjs is a **CRDT** (conflict-free replicated data type): every browser and the server hold a copy, each applies its own changes at once, and when they exchange changes all copies end up identical, whatever the order the changes arrive in. No server has to decide who goes first.

Inside the document:

```
doc
├── objects : Y.Map<id, Y.Map>      one entry per object
│     └── <id> : Y.Map
│           type, x, y, w, h, z, color, …   plain values (one field each)
│           text : Y.Text                   sticky, text and frame titles
│           from, to                         connectors: attached object ids
└── aiRuns  : Y.Map<runId, Y.Map>   what each AI run created and moved (for undo)
```

**Why one `Y.Map` per object, and one field per value:** two people changing different fields of the same object (one moves it, one recolours it) both keep their change. If an object were a single value, the last writer would replace the whole object and wipe the other change.

**Why `Y.Text` for text:** two people typing in the same note keep both people's characters, merged by position, as in a shared document.

**Layers:** each object has a number `z`. Bringing an object to the front sets it above the current top. Ties are broken by id, so every browser draws the same order.

## Conflict rules

What happens when two people change the same thing at the same moment:

| Situation | Result |
|---|---|
| Different objects | Both changes kept. |
| Same object, different fields (move and recolour) | Both changes kept. |
| Same field (both move the same object) | If one person had already seen the other's change, the later change wins. If neither had (true concurrency), Yjs picks the change from the higher client id. The choice is arbitrary, but every copy picks the same winner, so everyone sees the same board. |
| Typing in the same text | Both people's characters are kept. |
| One deletes, the other edits | Delete wins: the object is gone for everyone. |
| An edit made offline | Merged by the same rules when the browser reconnects. |
| An edit by someone who has lost edit rights | Refused by the server; that browser is told and its unsent copy is cleared (see [Accounts](#accounts-roles-and-access)). |

## The sync server

Each open board is a **room**: the Yjs document in memory, the list of connections, and the cursors.

**Opening a board:** the board page itself carries the board's data. The web app checks the visitor's token with the same `requireAccess` the WebSocket uses, asks the sync server for the board (`GET /internal/boards/{id}/state`, which also loads it into memory), and puts it in the page. The browser applies it as if it came from the server (never sent back, never an unsaved edit) and draws at once. If anything fails, or the board is bigger than about 3 MB, the page comes without it and the board arrives over the WebSocket as below. This removes several round trips before the first draw (see [README](README.md#measured-results)).

**Joining a board (the WebSocket):**

1. The browser opens a WebSocket to `/boards/<id>` and sends its login token as the first message.
2. The server checks the token and the person's role (`requireAccess`), then sends `Ready` with the role and name. Bad token, stranger or unknown board: the socket is closed with a code (4401, 4403, 4404) and a reason, and the browser shows "You cannot open this board".
3. Both sides send their **state vector** (a summary of what they have). Each answers with only the changes the other is missing. A reconnect after an hour offline sends only what changed.
4. From then on, every change is a small binary **update** message, sent to the server and passed on to everyone else in the room.

**Messages** (`packages/sync-client/src/protocol.ts`): `Auth`, `Ready`, `StateVector`, `Update`, `Awareness` (cursors and names), `Saved` (how many of your updates are in the database), `Refused` (an update was not applied because you cannot edit), `Changed` (comments or notifications changed; fetch them again).

**Edit rights are checked on the server** for every update. A viewer or commenter whose browser sends an update gets `Refused`, and the update is not applied or passed on. The canvas also hides editing tools, but that is only for convenience; the server is the guard.

**Saving:** each update is queued, and the queue is written to Postgres after 50 ms, so a drag becomes a few rows rather than hundreds. The server then tells each browser how many of its updates are saved, which is how the status bar knows to say "Saved". If Postgres is down, saving retries every second; edits keep working in memory and are saved when it is back.

**REST through the sync server:** `POST /api/boards/{id}/objects` checks the token in `apps/web`, then calls the sync server over internal HTTP (with `INTERNAL_SECRET`). The sync server makes the change in the room, so every open browser sees it, waits until it is **saved in Postgres**, and only then answers. 100 parallel requests share a few database writes.

**Rooms close themselves:** 30 seconds after the last person leaves, the room is saved, compacted and removed from memory. The next visitor loads it again from Postgres.

**Shutdown:** on `SIGTERM` (a redeploy), the server saves every room before it exits.

**A crash** loses nothing that was confirmed as saved. Browsers reconnect with backoff (random delays, so they do not all reconnect at the same moment) and resend whatever the server is missing. The browser tests kill the sync server in the middle of editing to prove this.

## Storage: updates and snapshots

Postgres holds each board in two tables:

- `board_updates`: one row per saved batch of Yjs updates (small binary rows, in order by `seq`).
- `board_snapshots`: one row per board, the whole document as one binary.

**Load** = the snapshot, then every update row still in the table. Both are read in one `REPEATABLE READ` transaction, so a compaction running at the same moment cannot make us miss rows.

**Compaction** merges the update rows into the snapshot, after every 200 rows and when a room closes. In one transaction it:

1. locks the board row, so only one compaction runs per board
2. reads the snapshot and the update rows
3. builds the document and writes it as the new snapshot
4. deletes **exactly the rows it read**, by their ids

Why not "delete everything up to seq N"? A slower transaction can commit a row with a lower `seq` after we read. Deleting by range would delete that row, which was never in the snapshot, and its edit would be lost. Deleting exactly the rows read cannot lose anything; a late row simply waits for the next compaction.

Yjs updates can be applied more than once and in any order, so a row that is in both the snapshot and the table (if a compaction fails halfway) does no harm.

## Undo

**Per person.** Each browser has a `Y.UndoManager` that tracks only changes made in that browser (it marks its own transactions with an origin). Undo in Yjs is itself a normal change, so it syncs to everyone, and it never undoes another person's work. One gesture (a whole drag, a paste of 20 objects, a template) is one undo step, because steps are started and ended by hand rather than by timing.

**AI changes are undoable by anyone.** A person's undo stack cannot hold an AI change (the AI is not that person), and the change should be undoable by any editor. So each AI run is recorded **in the document**, in `aiRuns`:

- the ids of the objects it created
- for objects it moved (clustering), where they were and where it put them
- whether it has been undone

"Undo AI edit" runs `undoAiRun`, which is a normal CRDT change:
- it deletes what the run created, if it still exists, even if someone edited it
- it moves objects back, but only if they are still where the AI put them; an object someone has moved since stays where that person put it
- it marks the run undone, so it cannot be undone twice

Because it is in the document, everyone sees the undo at once, and it also works offline.

**Version restore** writes only the fields that differ, as one change, after saving the board as it was as a backup version. "Undo restore" restores that backup.

## AI jobs

```
browser ──POST /api/boards/{id}/ai/diagram──► web: role, rate limits, daily budget ──► ai_jobs row (queued)
worker ──claim (FOR UPDATE SKIP LOCKED)──► Gemini (JSON schema) ──► Zod check ──► our layout
       ──POST /internal/boards/{id}/ai-runs──► sync: one Yjs transaction + aiRuns record ──► everyone sees it
browser polls the job: queued → generating → applying → done / failed
```

**The queue is a Postgres table**, not Redis: one fewer service to run, and jobs live in the same database as everything else.

- **Claiming:** `SELECT … FOR UPDATE SKIP LOCKED` lets two workers ask at the same time and never get the same job. Each claim gets a random token; later updates to the job only succeed with that token, so a worker that lost its claim (it was too slow and the job went to another worker) cannot overwrite the result.
- **Crashes:** a job claimed long ago and never finished is treated as abandoned and claimed again.
- **Retries:** bad JSON or a temporary Gemini error is retried (up to 3 calls); a refusal or a missing key fails at once with a clear message.
- **Idempotent apply:** the run id is the job id, and object ids come from it (`<jobId>-n0`, …). If the sync server already has that run, it changes nothing. So a job run twice (the worker crashed after applying, before marking it done) still makes one diagram.
- **Rights are checked again** when the worker applies a result, because the person may have lost edit rights while the AI was thinking.
- **The model never places shapes:** it returns nodes and edges, or groups, or findings; our own layout code places them without overlaps.

**Design review** posts comments rather than shapes. Writing the comments and marking the job done happen in one transaction guarded by the claim token, so the comments are posted exactly once.

## Accounts, roles and access

- **Passwords** are hashed with scrypt, a deliberately slow hash, with a random salt per password. Unknown email and wrong password give the same answer and take the same time.
- **Login tokens** are JWTs that carry only the user id, never the role. The role is looked up in the database on every request and every WebSocket connection, so a role change takes effect at once, with no stale tokens.
- **The session** is an `HttpOnly`, `SameSite=Lax` cookie (`Secure` over HTTPS).
- **Roles:** owner, editor, commenter, viewer. One function, `can(role, permission)`, defines what each may do; `requireAccess` is the one check used by REST, the sync server and the worker.
- **Live changes:** when a role changes or access is removed, `apps/web` tells the sync server, which checks every connection of that person again. They are moved to the new role at once, or disconnected with "Your access to this board was removed".
- **Losing edit rights while offline:** the edits made offline are refused when the browser reconnects; the browser clears its unsent copy, tells the person, and loads the saved board.

## Offline

The browser keeps a copy of each open board in **IndexedDB**: every update is stored there as well as sent. So:

- edits keep working with no network
- closing the tab or the browser loses nothing
- on the next visit, the stored copy loads first and then syncs with the server

The status bar says whether everything is saved on the server, or kept only on this device. A failing IndexedDB (private mode, quota) falls back to memory, and the status bar says so.

## Comments, history and limits

**Comments** are normal database rows (`comment_threads`, `comments`, `notifications`), not part of the Yjs document: they need authors, permissions and notifications, not merging. A thread is attached to an object id. After a change, `apps/web` asks the sync server to send `Changed` to the board's browsers and to each person mentioned, and they fetch again. AI comments have no author and point to the AI job that wrote them.

**Versions** (`board_versions`) store the list of objects as JSON:
- automatic: the board just before the first edit after 10 quiet minutes, 50 kept
- named: kept forever
- backup: made by each restore, 20 kept

A version is a picture to look at and restore from; the live board stays in Yjs.

**Limits** (`rate_limits`, `ai_usage`): fixed-window counters, one row per key, each updated by one atomic `INSERT … ON CONFLICT DO UPDATE`, so two requests at the same moment cannot both slip through. AI token usage reported by Gemini is added per UTC day; new AI work stops once the daily budget is reached.

## Data model

```mermaid
erDiagram
  users ||--o{ workspace_members : "belongs to"
  workspaces ||--o{ workspace_members : has
  workspaces ||--o{ boards : contains
  boards ||--o{ board_members : "shared with"
  users ||--o{ board_members : ""
  boards ||--o{ share_links : "invite by link"
  boards ||--|| board_snapshots : "saved as"
  boards ||--o{ board_updates : "plus recent"
  boards ||--o{ board_versions : history
  boards ||--o{ ai_jobs : queue
  boards ||--o{ comment_threads : has
  comment_threads ||--o{ comments : has
  users ||--o{ notifications : receives
```

| Table | Holds |
|---|---|
| `users` | Name, email, password hash |
| `workspaces`, `workspace_members` | Workspaces and each member's role |
| `boards`, `board_members` | Boards, and roles given on one board |
| `share_links` | Invite links with a role; can be revoked |
| `board_snapshots`, `board_updates` | The board's Yjs data (see [Storage](#storage-updates-and-snapshots)) |
| `board_versions` | Saved versions, as JSON |
| `ai_jobs` | The AI queue: kind, prompt, status, attempts, claim, result, error |
| `comment_threads`, `comments`, `notifications` | Comments, replies, mentions |
| `rate_limits`, `ai_usage` | Limit counters and daily AI tokens |

A person's role on a board is their board role if they have one, otherwise their workspace role.

Migrations are SQL files made by drizzle-kit (`packages/db/migrations`), applied with `npm run db:migrate`. The tests run the same migrations in PGlite (Postgres compiled to WebAssembly), so every database test uses the real schema.

## Rendering 2,000 objects

The canvas is HTML5 Canvas 2D:

- **Spatial grid index:** a grid of 256-unit cells maps each cell to the objects in it, kept up to date on every change. Drawing only asks for objects in the visible area, and clicking and box select only test nearby objects. Huge objects are kept in a separate list.
- **Simple drawing when zoomed out:** below 20% zoom, objects are drawn as plain rectangles and lines, without text or details.
- **One frame at a time:** changes mark the canvas dirty and it redraws on the next animation frame, never more than once per frame.

Measured on the live site with a 2,000-object board: 1.16 s to load from GitHub's servers, 1.5 s from India, 60 fps while panning ([README](README.md#measured-results)).

## Trade-offs

| Decision | Why | Cost |
|---|---|---|
| Yjs (CRDT) instead of locking or a central order | Offline editing and instant local changes; no conflict screens | Concurrent edits to one field are settled by an arbitrary but consistent rule |
| Our own small sync server instead of a hosted service | Edit rights checked on every update, REST and AI through the same path, saving under our control | More code to own and test |
| One sync process holds all live boards | Simple: one copy of each board, no coordination | To scale out, boards would need routing to processes (for example by board id), with a shared bus for cursors |
| Postgres for everything (boards, queue, limits) | One service to run, back up and reason about; transactions across jobs and comments | A busy queue or limiter would eventually want Redis |
| Updates plus snapshots instead of saving the whole board each time | Each change is a small insert; compaction keeps loading fast | Compaction must be careful not to lose late rows (solved by deleting exactly the rows read) |
| REST endpoints exactly as specified | The evaluation calls them as written | A retried create can make a duplicate (no idempotency key) |
| AI undo recorded in the document | Anyone can undo, live and offline | The document keeps a small record per AI run |
| Comments and versions in SQL, not in Yjs | They need authors, permissions and queries, not merging | Two kinds of storage to keep in step |
| Rate limits in Postgres, fixed windows | Shared by all web processes, one atomic statement | Up to 2× the limit at a window's edge |
