import { type BoardObject, type CreateObjectInput, compareLayers, createObjectSchema } from "@mirro/shared";
import { z } from "zod";
import { type Lookup, type Point, connectorLine } from "./geometry";

/** Marks clipboard text as Mirro objects, so other text is pasted as a note instead. */
const KIND = "mirro/objects@1";
export const MAX_PASTE = 500;

const clipSchema = z.object({
  kind: z.literal(KIND),
  objects: z.array(z.looseObject({ id: z.string().min(1).max(64) })).max(MAX_PASTE),
});

export interface ClipObject extends CreateObjectInput {
  id: string;
}

/**
 * The objects as clipboard text. A connector's position is written from where
 * it really is on screen, so an end that loses its object on paste stays put.
 */
export function toClip(objects: readonly BoardObject[], lookup: Lookup): string {
  const items = [...objects].sort(compareLayers).map((original) => {
    const { z: _layer, ...object } = original;
    if (object.type !== "connector") return object;
    const { from, to } = connectorLine(original, lookup);
    return { ...object, x: from.x, y: from.y, w: to.x - from.x, h: to.y - from.y };
  });
  return JSON.stringify({ kind: KIND, objects: items });
}

/** The objects in clipboard text, or null if it is not ours or not valid. It may come from anywhere. */
export function parseClip(text: string): ClipObject[] | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const clip = clipSchema.safeParse(data);
  if (!clip.success) return null;
  const objects: ClipObject[] = [];
  for (const { id, ...rest } of clip.data.objects) {
    const object = createObjectSchema.safeParse(rest);
    if (!object.success) return null;
    objects.push({ ...object.data, id });
  }
  return objects;
}

/**
 * New objects for a paste: new ids, moved by `offset`. A connector stays
 * attached to an object that was copied with it (now its copy), and lets go of
 * one that was not.
 */
export function pasteInputs(
  objects: readonly ClipObject[],
  offset: Point,
  newId: () => string = () => crypto.randomUUID(),
): { id: string; input: CreateObjectInput }[] {
  const ids = new Map(objects.map((o) => [o.id, newId()]));
  return objects.map(({ id, from, to, ...object }) => {
    const input: CreateObjectInput = {
      ...object,
      x: (object.x ?? 0) + offset.x,
      y: (object.y ?? 0) + offset.y,
    };
    const source = from && ids.get(from);
    const target = to && ids.get(to);
    if (source) input.from = source;
    if (target) input.to = target;
    return { id: ids.get(id)!, input };
  });
}
