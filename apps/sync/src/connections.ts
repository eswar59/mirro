import type { Change } from "@mirro/sync-client";

/** One open connection, as the rest of the server sees it. */
export interface Watcher {
  readonly boardId: string;
  /** Looks up the user's role again and acts on the answer. */
  recheck(): Promise<void>;
  /** Tells the browser to fetch comments or notifications again. */
  signal(change: Change): void;
}

/** Every open connection, by user and by board, so changes can reach the ones already open. */
export class Connections {
  private readonly byUser = new Map<string, Set<Watcher>>();
  private readonly byBoard = new Map<string, Set<Watcher>>();

  add(userId: string, watcher: Watcher): () => void {
    const leaveUser = join(this.byUser, userId, watcher);
    const leaveBoard = join(this.byBoard, watcher.boardId, watcher);
    return () => {
      leaveUser();
      leaveBoard();
    };
  }

  /** Rechecks every open connection of this user. Returns how many there were. */
  async recheckUser(userId: string): Promise<number> {
    const watchers = [...(this.byUser.get(userId) ?? [])];
    await Promise.allSettled(watchers.map((w) => w.recheck()));
    return watchers.length;
  }

  /** Signals everyone who has this board open. Returns how many connections. */
  signalBoard(boardId: string, change: Change): number {
    return signal(this.byBoard.get(boardId), change);
  }

  /** Signals every open connection of this user, on any board. */
  signalUser(userId: string, change: Change): number {
    return signal(this.byUser.get(userId), change);
  }
}

function join(map: Map<string, Set<Watcher>>, key: string, watcher: Watcher): () => void {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  set.add(watcher);
  return () => {
    set.delete(watcher);
    if (set.size === 0 && map.get(key) === set) map.delete(key);
  };
}

function signal(watchers: Set<Watcher> | undefined, change: Change): number {
  for (const watcher of watchers ?? []) watcher.signal(change);
  return watchers?.size ?? 0;
}
