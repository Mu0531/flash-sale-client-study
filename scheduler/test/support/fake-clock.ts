import type { Clock, TimerId } from '../../src/clock.ts';

/**
 * Deterministic clock for tests, written for this model instead of patching global timers.
 *
 * Event-loop model: each timer callback is one task, and after every task all pending
 * microtasks run before the next timer fires (the browser's "task + microtask checkpoint").
 * Timers fire in order of due time; timers with the same due time fire in registration order.
 *
 * Not modelled: minimum timer delays and nesting clamps, background-tab throttling, and
 * fractional delays. Tests use whole milliseconds.
 */

interface Timer {
  readonly id: TimerId;
  readonly due: number;
  readonly seq: number;
  readonly callback: () => void;
}

/**
 * Resolves after every microtask queued so far, and every microtask those queue, has run.
 * Node drains the whole microtask queue before it runs the next `setImmediate` callback.
 */
export function flushMicrotasks(): Promise<void> {
  return new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

export class FakeClock implements Clock {
  #now: number;
  #nextId = 1;
  #nextSeq = 0;
  #fired = 0;
  #running = false;
  readonly #timers = new Map<TimerId, Timer>();

  constructor(start = 0) {
    this.#now = start;
  }

  now(): number {
    return this.#now;
  }

  setTimeout(callback: () => void, delayMs: number): TimerId {
    const delay = Number.isFinite(delayMs) && delayMs > 0 ? delayMs : 0;
    const id = this.#nextId++;
    this.#timers.set(id, { id, due: this.#now + delay, seq: this.#nextSeq++, callback });
    return id;
  }

  clearTimeout(id: TimerId): void {
    this.#timers.delete(id);
  }

  /** Number of timers registered and not yet fired or cleared. */
  get pendingTimers(): number {
    return this.#timers.size;
  }

  /** Number of timer callbacks run so far. */
  get firedTimers(): number {
    return this.#fired;
  }

  /** Due time of the next timer, if any. */
  nextDue(): number | undefined {
    return this.#peek()?.due;
  }

  /**
   * Flush microtasks, then fire every timer due at or before `t` (including timers registered
   * while doing so), flushing microtasks after each one; finally set the time to `t`.
   */
  async advanceTo(t: number): Promise<void> {
    if (!Number.isFinite(t) || t < this.#now) {
      throw new RangeError(`cannot move the clock from ${this.#now} to ${t}`);
    }
    await this.#exclusive(async () => {
      await flushMicrotasks();
      for (let next = this.#peek(); next !== undefined && next.due <= t; next = this.#peek()) {
        await this.#fire(next);
      }
      this.#now = t;
    });
  }

  advanceBy(ms: number): Promise<void> {
    return this.advanceTo(this.#now + ms);
  }

  /** Fire timers until none is left. Throws after `maxSteps` timers (a loop that never ends). */
  async runUntilIdle(maxSteps = 100_000): Promise<void> {
    await this.#exclusive(async () => {
      await flushMicrotasks();
      for (let steps = 0, next = this.#peek(); next !== undefined; next = this.#peek()) {
        if (++steps > maxSteps) {
          throw new Error(`clock not idle after ${maxSteps} timers (now=${this.#now})`);
        }
        await this.#fire(next);
      }
    });
  }

  async #fire(timer: Timer): Promise<void> {
    this.#timers.delete(timer.id);
    this.#now = timer.due;
    this.#fired++;
    timer.callback();
    await flushMicrotasks();
  }

  #peek(): Timer | undefined {
    let best: Timer | undefined;
    for (const timer of this.#timers.values()) {
      if (best === undefined || timer.due < best.due || (timer.due === best.due && timer.seq < best.seq)) {
        best = timer;
      }
    }
    return best;
  }

  async #exclusive(body: () => Promise<void>): Promise<void> {
    if (this.#running) {
      throw new Error('the clock is already advancing (missing await?)');
    }
    this.#running = true;
    try {
      await body();
    } finally {
      this.#running = false;
    }
  }
}
