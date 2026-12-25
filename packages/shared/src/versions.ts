import * as Y from "yjs";
import { z } from "zod";
import { type ObjectMap, createObject, objectsOf, replaceText } from "./board";
import { type BoardObject, createObjectSchema } from "./objects";

export const VERSION_KINDS = ["auto", "named", "backup"] as const;
export type VersionKind = (typeof VERSION_KINDS)[number];

export const versionInputSchema = z.object({ name: z.string().trim().min(1).max(80) });

const FIELDS = ["type", "x", "y", "w", "h", "z", "color", "from", "to"] as const;

/** The stored objects that are still valid, with their ids. Anything else is skipped. */
export function validObjects(objects: readonly unknown[]): BoardObject[] {
  const valid: BoardObject[] = [];
  for (const object of objects) {
    const id = (object as { id?: unknown })?.id;
    const parsed = createObjectSchema.safeParse(object);
    if (typeof id === "string" && id.length > 0 && parsed.success) {
      valid.push({ ...parsed.data, id, z: parsed.data.z ?? 0 } as BoardObject);
    }
  }
  return valid;
}

/** Fills an empty document with these objects, keeping their ids. For previews. */
export function loadObjects(doc: Y.Doc, objects: readonly unknown[]): void {
  doc.transact(() => {
    for (const { id, ...input } of validObjects(objects)) createObject(doc, input, undefined, id);
  });
}

export interface RestoreResult {
  created: number;
  updated: number;
  deleted: number;
}

/**
 * Makes the board equal to the given objects, as one ordinary edit: objects
 * made since are deleted, deleted ones come back with their ids, and changed
 * fields get their old values. Only what differs is written, so everyone online
 * just receives the change and nothing else they did is touched.
 */
export function restoreObjects(doc: Y.Doc, objects: readonly unknown[], origin?: unknown): RestoreResult {
  // Checked before anything is written: a transaction cannot be rolled back halfway.
  const wanted = new Map(validObjects(objects).map((o) => [o.id, o]));
  const result: RestoreResult = { created: 0, updated: 0, deleted: 0 };
  const map = objectsOf(doc);
  doc.transact(() => {
    for (const id of [...map.keys()]) {
      if (!wanted.has(id)) {
        map.delete(id);
        result.deleted++;
      }
    }
    for (const [id, object] of wanted) {
      const current = map.get(id);
      if (current instanceof Y.Map) {
        if (overwrite(current, object)) result.updated++;
      } else {
        const { id: _, ...input } = object;
        createObject(doc, input, origin, id);
        result.created++;
      }
    }
  }, origin);
  return result;
}

/** Sets each field to the old value, removes fields the old object did not have. True if anything changed. */
function overwrite(current: ObjectMap, object: BoardObject): boolean {
  let changed = false;
  for (const key of FIELDS) {
    const value = object[key];
    if (value === undefined) {
      if (current.has(key)) {
        current.delete(key);
        changed = true;
      }
    } else if (current.get(key) !== value) {
      current.set(key, value);
      changed = true;
    }
  }
  const text = current.get("text");
  if (text instanceof Y.Text) {
    if (text.toString() !== object.text) {
      replaceText(text, object.text);
      changed = true;
    }
  } else {
    current.set("text", new Y.Text(object.text));
    changed = true;
  }
  return changed;
}
