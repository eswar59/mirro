import { expect, it } from "vitest";
import { type Permission, type Role, atLeast, can } from "../src";

const table: [Role, Record<Permission, boolean>][] = [
  ["owner", { read: true, comment: true, edit: true, manage: true }],
  ["editor", { read: true, comment: true, edit: true, manage: false }],
  ["commenter", { read: true, comment: true, edit: false, manage: false }],
  ["viewer", { read: true, comment: false, edit: false, manage: false }],
];

it.each(table)("%s has exactly the expected permissions", (role, expected) => {
  for (const [permission, allowed] of Object.entries(expected)) {
    expect(can(role, permission as Permission), permission).toBe(allowed);
  }
});

it("compares roles from owner down to viewer", () => {
  expect(atLeast("owner", "editor")).toBe(true);
  expect(atLeast("editor", "editor")).toBe(true);
  expect(atLeast("viewer", "commenter")).toBe(false);
});
