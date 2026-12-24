/** Something that can look up its user's role again and act on the answer. */
export interface Watcher {
  recheck(): Promise<void>;
}

/** Every open connection, by user, so a role change can reach the ones already open. */
export class Connections {
  private readonly byUser = new Map<string, Set<Watcher>>();

  add(userId: string, watcher: Watcher): () => void {
    let set = this.byUser.get(userId);
    if (!set) this.byUser.set(userId, (set = new Set()));
    set.add(watcher);
    return () => {
      set.delete(watcher);
      if (set.size === 0 && this.byUser.get(userId) === set) this.byUser.delete(userId);
    };
  }

  /** Rechecks every open connection of this user. Returns how many there were. */
  async recheckUser(userId: string): Promise<number> {
    const watchers = [...(this.byUser.get(userId) ?? [])];
    await Promise.allSettled(watchers.map((w) => w.recheck()));
    return watchers.length;
  }
}
