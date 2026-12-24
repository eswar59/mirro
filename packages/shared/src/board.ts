import * as Y from "yjs";
import {
  type BoardObject,
  type CreateObjectInput,
  NEGATIVE_SIZE,
  type UpdateObjectInput,
  createObjectSchema,
  updateObjectSchema,
} from "./objects";

/**
 * Board layout inside the Y.Doc:
 *   "objects": Y.Map<id, Y.Map<field, value>>
 * Each field is its own key, so edits to different fields of one object merge.
 * "text" is a Y.Text, so two people typing in one note both keep their words.
 */
export type ObjectMap = Y.Map<unknown>;

export class InvalidObjectError extends Error {}

export function objectsOf(doc: Y.Doc): Y.Map<ObjectMap> {
  return doc.getMap<ObjectMap>("objects");
}

export function readObject(id: string, map: ObjectMap): BoardObject {
  const { text, ...rest } = Object.fromEntries(map.entries());
  return { id, ...rest, text: String(text ?? "") } as BoardObject;
}

/** A hand-made client could store something other than a Y.Map. Treat it as missing. */
function objectMap(doc: Y.Doc, id: string): ObjectMap | undefined {
  const map = objectsOf(doc).get(id);
  return map instanceof Y.Map ? map : undefined;
}

export function getObject(doc: Y.Doc, id: string): BoardObject | undefined {
  const map = objectMap(doc, id);
  return map && readObject(id, map);
}

export function listObjects(doc: Y.Doc): BoardObject[] {
  const objects: BoardObject[] = [];
  for (const [id, map] of objectsOf(doc).entries()) {
    if (map instanceof Y.Map) objects.push(readObject(id, map));
  }
  return objects;
}

export function createObject(
  doc: Y.Doc,
  input: CreateObjectInput,
  origin?: unknown,
  id: string = crypto.randomUUID(),
): string {
  const { text, z = topLayer(doc) + 1, ...rest } = createObjectSchema.parse(input);
  doc.transact(() => {
    const map: ObjectMap = new Y.Map();
    for (const [key, value] of Object.entries(rest)) {
      if (value !== undefined) map.set(key, value);
    }
    map.set("z", z);
    map.set("text", new Y.Text(text));
    objectsOf(doc).set(id, map);
  }, origin);
  return id;
}

/** Returns false when the object does not exist (for example, someone deleted it). */
export function updateObject(
  doc: Y.Doc,
  id: string,
  input: UpdateObjectInput,
  origin?: unknown,
): boolean {
  const { text, ...rest } = updateObjectSchema.parse(input);
  const map = objectMap(doc, id);
  if (!map) return false;
  if (map.get("type") !== "connector" && ((rest.w ?? 0) < 0 || (rest.h ?? 0) < 0)) {
    throw new InvalidObjectError(NEGATIVE_SIZE);
  }
  doc.transact(() => {
    for (const [key, value] of Object.entries(rest)) {
      // Skipping unchanged values avoids overwriting someone else's edit with old data.
      if (value !== undefined && map.get(key) !== value) map.set(key, value);
    }
    if (text !== undefined) replaceText(map.get("text") as Y.Text, text);
  }, origin);
  return true;
}

export function deleteObject(doc: Y.Doc, id: string, origin?: unknown): boolean {
  const objects = objectsOf(doc);
  if (!objects.has(id)) return false;
  doc.transact(() => objects.delete(id), origin);
  return true;
}

/**
 * Deletes the objects, and every connector attached to one of them: an arrow
 * that points at nothing would be left behind. Returns how many were deleted.
 */
export function deleteObjects(doc: Y.Doc, ids: Iterable<string>, origin?: unknown): number {
  const objects = objectsOf(doc);
  const gone = new Set(ids);
  for (const [id, map] of objects.entries()) {
    if (!(map instanceof Y.Map) || map.get("type") !== "connector") continue;
    if (gone.has(map.get("from") as string) || gone.has(map.get("to") as string)) gone.add(id);
  }
  let count = 0;
  doc.transact(() => {
    for (const id of gone) {
      if (objects.has(id)) {
        objects.delete(id);
        count++;
      }
    }
  }, origin);
  return count;
}

export function topLayer(doc: Y.Doc): number {
  let top = 0;
  for (const map of objectsOf(doc).values()) {
    const z = map instanceof Y.Map ? map.get("z") : 0;
    if (typeof z === "number" && z > top) top = z;
  }
  return top;
}

/**
 * Drawing order, back to front. Frames are always behind. The id settles ties
 * (two people adding at once), so every browser draws the same order.
 */
export function compareLayers(a: BoardObject, b: BoardObject): number {
  const frames = Number(b.type === "frame") - Number(a.type === "frame");
  return frames || a.z - b.z || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Changes only the part that differs, so concurrent typing elsewhere is kept. */
export function replaceText(target: Y.Text, next: string): void {
  const current = target.toString();
  if (current === next) return;
  const shortest = Math.min(current.length, next.length);
  let start = 0;
  while (start < shortest && current[start] === next[start]) start++;
  let end = 0;
  while (
    end < shortest - start &&
    current[current.length - 1 - end] === next[next.length - 1 - end]
  ) {
    end++;
  }
  // Never cut an emoji (a surrogate pair) in half.
  if (start > 0 && isHighSurrogate(current.charCodeAt(start - 1))) start--;
  if (end > 0 && isLowSurrogate(current.charCodeAt(current.length - end))) end--;

  const removed = current.length - end - start;
  const inserted = next.slice(start, next.length - end);
  if (removed > 0) target.delete(start, removed);
  if (inserted) target.insert(start, inserted);
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
