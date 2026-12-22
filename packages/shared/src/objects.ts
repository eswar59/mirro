import { z } from "zod";

export const OBJECT_TYPES = ["sticky", "rect", "ellipse", "text", "connector", "frame"] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];

export interface BoardObject {
  id: string;
  type: ObjectType;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Layer. A higher number is drawn in front. */
  z: number;
  text: string;
  color?: string;
  /** Connectors only: ids of the objects at each end. */
  from?: string;
  to?: string;
}

const coordinate = z.number().finite().min(-1e7).max(1e7);
const text = z.string().max(10_000);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "must look like #rrggbb");
const objectId = z.string().min(1).max(64);

const fields = {
  x: coordinate,
  y: coordinate,
  w: coordinate,
  h: coordinate,
  z: z.number().finite(),
  text,
  color,
  from: objectId,
  to: objectId,
};

// A connector runs from (x, y) to (x + w, y + h), so only it may have negative sizes.
const NEGATIVE_SIZE = "w and h must not be negative";

export const createObjectSchema = z
  .object({
    type: z.enum(OBJECT_TYPES),
    ...fields,
    x: fields.x.default(0),
    y: fields.y.default(0),
    w: fields.w.default(160),
    h: fields.h.default(100),
    z: fields.z.optional(), // default: in front of everything
    text: fields.text.default(""),
    color: fields.color.optional(),
    from: fields.from.optional(),
    to: fields.to.optional(),
  })
  .refine((o) => o.type === "connector" || (o.w >= 0 && o.h >= 0), NEGATIVE_SIZE);

export const updateObjectSchema = z
  .object(fields)
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, "no known fields to update");

export type CreateObjectInput = z.input<typeof createObjectSchema>;
export type UpdateObjectInput = z.input<typeof updateObjectSchema>;
export { NEGATIVE_SIZE };
