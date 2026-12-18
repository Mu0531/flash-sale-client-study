import type { Trace } from './trace.ts';

interface Waiter {
  readonly priority: number;
  readonly seq: number;
  readonly resolve: () => void;
}

/**
 * One slot for check requests. A free slot goes to the waiter with the lowest priority number,
 * then the earliest request. The winner is resolved synchronously, so it resumes in a microtask.
 */
export class PriorityMutex {
  readonly #trace: Trace;
  #busy = false;
  #seq = 0;
  readonly #waiters: Waiter[] = [];

  constructor(trace: Trace) {
    this.#trace = trace;
  }

  get busy(): boolean {
    return this.#busy;
  }

  acquire(priority: number): Promise<void> {
    return new Promise<void>((resolve) => {
      this.#waiters.push({ priority, seq: ++this.#seq, resolve });
      if (this.#busy) this.#trace.emit('mutex.wait', { priority });
      this.#pump();
    });
  }

  release(): void {
    this.#busy = false;
    this.#trace.emit('mutex.release');
    this.#pump();
  }

  #pump(): void {
    if (this.#busy || this.#waiters.length === 0) return;
    let best = 0;
    for (let i = 1; i < this.#waiters.length; i++) {
      const w = this.#waiters[i];
      const b = this.#waiters[best];
      if (w !== undefined && b !== undefined && (w.priority < b.priority || (w.priority === b.priority && w.seq < b.seq))) {
        best = i;
      }
    }
    const [winner] = this.#waiters.splice(best, 1);
    if (winner === undefined) return;
    this.#busy = true;
    this.#trace.emit('mutex.acquire', { priority: winner.priority });
    winner.resolve();
  }
}
