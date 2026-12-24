import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { clearLocalBoards, indexedDbStore } from "../src/local";

const bytes = (...values: number[]) => new Uint8Array(values);

describe("the copy on this device", () => {
  it("starts empty and saved", async () => {
    expect(await indexedDbStore("empty").load()).toEqual({ updates: [], saved: true });
  });

  it("keeps updates in order, per board, with the saved flag", async () => {
    const a = indexedDbStore("a");
    await a.append(bytes(1));
    await a.append(bytes(2));
    await a.setSaved(false);
    await indexedDbStore("b").append(bytes(9));
    expect(await a.load()).toEqual({ updates: [bytes(1), bytes(2)], saved: false });
  });

  it("replaces many updates with one, and clears one board only", async () => {
    const c = indexedDbStore("c");
    const d = indexedDbStore("d");
    await c.append(bytes(1));
    await c.append(bytes(2));
    await d.append(bytes(4));
    await c.replace(bytes(3));
    expect((await c.load()).updates).toEqual([bytes(3)]);
    await c.clear();
    expect(await c.load()).toEqual({ updates: [], saved: true });
    expect((await d.load()).updates).toEqual([bytes(4)]);
  });

  it("deletes every copy on logout", async () => {
    await indexedDbStore("e").append(bytes(5));
    await clearLocalBoards();
    expect((await indexedDbStore("e").load()).updates).toEqual([]);
  });
});
