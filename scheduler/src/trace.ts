import type { Clock } from './clock.ts';

/**
 * Structured event log. Tests assert on invariants over these events and on short sequences of
 * generic event names, not on snapshots.
 */

export type TraceValue = string | number | boolean | null;
export type TraceData = Readonly<Record<string, TraceValue>>;

export interface TraceEvent {
  readonly at: number;
  readonly name: string;
  readonly data: TraceData;
}

export interface Trace {
  emit(name: string, data?: TraceData): void;
}

export const noTrace: Trace = {
  emit() {},
};

/** Keeps every event, stamped with the clock's time. */
export class TraceLog implements Trace {
  readonly events: TraceEvent[] = [];
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  emit(name: string, data: TraceData = {}): void {
    this.events.push({ at: this.#clock.now(), name, data });
  }

  named(name: string): TraceEvent[] {
    return this.events.filter((e) => e.name === name);
  }

  /** One line per event, e.g. `1100 gate.acquire stage=refresh`; handy in assertion messages. */
  lines(): string[] {
    return this.events.map((e) => {
      const fields = Object.entries(e.data).map(([k, v]) => `${k}=${String(v)}`);
      return [String(e.at), e.name, ...fields].join(' ');
    });
  }
}
