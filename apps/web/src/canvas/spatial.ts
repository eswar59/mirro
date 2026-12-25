import { type Rect, intersects } from "./geometry";

/** Board units per grid cell side. A sticky note is 200, so most objects touch 1 to 4 cells. */
export const CELL = 256;
/** An object spanning more cells than this goes in one list that every query checks. */
const MAX_CELLS = 64;

interface Entry {
  rect: Rect;
  keys: string[];
}

/**
 * A uniform grid: each cell lists the ids of the objects whose rectangle touches it.
 * A query looks only at the cells under the area it asks about.
 */
export class SpatialIndex {
  private readonly cells = new Map<string, Set<string>>();
  private readonly entries = new Map<string, Entry>();
  private readonly large = new Set<string>();

  get size(): number {
    return this.entries.size;
  }

  set(id: string, rect: Rect): void {
    this.delete(id);
    const keys = cellKeys(rect);
    if (keys) {
      for (const key of keys) {
        let cell = this.cells.get(key);
        if (!cell) this.cells.set(key, (cell = new Set()));
        cell.add(id);
      }
    } else {
      this.large.add(id);
    }
    this.entries.set(id, { rect, keys: keys ?? [] });
  }

  delete(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    for (const key of entry.keys) {
      const cell = this.cells.get(key);
      cell?.delete(id);
      if (cell?.size === 0) this.cells.delete(key);
    }
    this.large.delete(id);
    this.entries.delete(id);
  }

  clear(): void {
    this.cells.clear();
    this.entries.clear();
    this.large.clear();
  }

  /** The ids of every object whose rectangle overlaps `area`, edges included. */
  query(area: Rect): Set<string> {
    const found = new Set<string>();
    const check = (id: string) => {
      if (!found.has(id) && intersects(this.entries.get(id)!.rect, area)) found.add(id);
    };
    for (const id of this.large) check(id);
    const span = cellSpan(area);
    if (span.count > this.cells.size) {
      // A huge area touches more cells than are filled: checking every object is quicker.
      for (const id of this.entries.keys()) check(id);
    } else {
      for (let cx = span.x0; cx <= span.x1; cx++) {
        for (let cy = span.y0; cy <= span.y1; cy++) {
          const cell = this.cells.get(`${cx},${cy}`);
          if (cell) for (const id of cell) check(id);
        }
      }
    }
    return found;
  }
}

function cellSpan(r: Rect) {
  const x0 = Math.floor(r.x / CELL);
  const y0 = Math.floor(r.y / CELL);
  const x1 = Math.floor((r.x + r.w) / CELL);
  const y1 = Math.floor((r.y + r.h) / CELL);
  return { x0, y0, x1, y1, count: (x1 - x0 + 1) * (y1 - y0 + 1) };
}

function cellKeys(r: Rect): string[] | null {
  const span = cellSpan(r);
  if (!(span.count <= MAX_CELLS)) return null;
  const keys: string[] = [];
  for (let cx = span.x0; cx <= span.x1; cx++) {
    for (let cy = span.y0; cy <= span.y1; cy++) keys.push(`${cx},${cy}`);
  }
  return keys;
}
