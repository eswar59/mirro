import { pathToFileURL } from "node:url";

export interface Session {
  board_id: string;
  owner_token: string;
  editor_token: string;
  viewer_token: string;
}

type Input = Record<string, string | number>;

const GAP = 240;
const BLOCK = 5;
const COLORS = ["#ffe066", "#a5d8ff", "#b2f2bb", "#ffc9c9", "#e5dbff"];

/** What to create: frames and shapes first, then connectors between shapes (by index). */
export function plan(count: number): { shapes: Input[]; links: [number, number][] } {
  const frames = Math.floor(count * 0.04);
  const links = Math.floor(count * 0.1);
  const notes = count - frames - links;
  const cols = Math.ceil(Math.sqrt(notes));
  const shapes: Input[] = [];
  for (let i = 0; i < notes; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const type = i % 7 === 0 ? "rect" : i % 11 === 0 ? "ellipse" : "sticky";
    shapes.push({
      type, x: col * GAP, y: row * GAP, w: 200, h: type === "sticky" ? 200 : 140,
      text: `Idea ${i + 1}`, color: COLORS[i % COLORS.length]!,
    });
  }
  const blocks = Math.ceil(cols / BLOCK);
  for (let f = 0; f < frames; f++) {
    const bx = (f % blocks) * BLOCK * GAP - 20;
    const by = Math.floor(f / blocks) * BLOCK * GAP - 20;
    shapes.push({ type: "frame", x: bx, y: by, w: BLOCK * GAP, h: BLOCK * GAP, text: `Area ${f + 1}` });
  }
  const pairs: [number, number][] = [];
  for (let i = 0; pairs.length < links; i = (i + 3) % notes) {
    const right = i + 1 < notes && (i + 1) % cols !== 0 ? i + 1 : i + cols < notes ? i + cols : -1;
    if (right >= 0) pairs.push([i, right]);
  }
  return { shapes, links: pairs };
}

async function each<T>(items: readonly T[], concurrency: number, work: (item: T, i: number) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await work(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

/** Makes a new board through the public API and fills it with `count` objects. */
export async function seed(url: string, count: number, concurrency = 16): Promise<Session> {
  const start = await fetch(`${url}/api/eval/session`, { method: "POST" });
  if (!start.ok) throw new Error(`POST /api/eval/session: ${start.status} ${await start.text()}`);
  const session = (await start.json()) as Session;
  const headers = { authorization: `Bearer ${session.editor_token}`, "content-type": "application/json" };
  const create = async (body: Input): Promise<string> => {
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(`${url}/api/boards/${session.board_id}/objects`, {
        method: "POST", headers, body: JSON.stringify(body),
      });
      if (response.ok) return ((await response.json()) as { id: string }).id;
      if (attempt === 3 || response.status < 500) {
        throw new Error(`POST objects: ${response.status} ${await response.text()}`);
      }
    }
  };
  const { shapes, links } = plan(count);
  const ids: string[] = [];
  await each(shapes, concurrency, async (shape, i) => {
    ids[i] = await create(shape);
  });
  await each(links, concurrency, async ([a, b]) => {
    await create({ type: "connector", x: 0, y: 0, w: 0, h: 0, from: ids[a]!, to: ids[b]! });
  });
  return session;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
  const url = (arg("url") ?? "http://localhost:3000").replace(/\/$/, "");
  const count = Number(arg("count") ?? 2000);
  const started = Date.now();
  const session = await seed(url, count);
  console.log(`Made ${count} objects in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  console.log(`Open: ${url}/board/${session.board_id}?token=${session.editor_token}`);
}
