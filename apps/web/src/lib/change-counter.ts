export function createChangeCounter() {
  const counts = new Map<string, number>();
  const watchers = new Set<() => void>();
  return {
    get: (id: string) => counts.get(id) ?? 0,
    add(id: string) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      for (const notify of watchers) notify();
    },
    watch(notify: () => void) {
      watchers.add(notify);
      return () => {
        watchers.delete(notify);
      };
    },
  };
}
