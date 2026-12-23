/** A byte-budgeted LRU: the object cache and the object stream cache of the loader. */
export class SizedLru<K, V> {
  private readonly m = new Map<K, { v: V; size: number }>();
  private total = 0;
  constructor(private readonly budget: number) {}

  get(k: K): V | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    this.m.delete(k); // re-insert: Map order is the recency order
    this.m.set(k, e);
    return e.v;
  }
  /** The newest entry is always kept, even when it alone exceeds the budget. */
  set(k: K, v: V, size: number): void {
    const old = this.m.get(k);
    if (old) {
      this.total -= old.size;
      this.m.delete(k);
    }
    this.m.set(k, { v, size });
    this.total += size;
    while (this.total > this.budget && this.m.size > 1) {
      const first = this.m.keys().next().value as K;
      this.total -= this.m.get(first)!.size;
      this.m.delete(first);
    }
  }
  clear(): void {
    this.m.clear();
    this.total = 0;
  }
}
