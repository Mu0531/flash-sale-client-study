/**
 * Time source and timers. The model never touches global timers or the wall clock:
 * every wait goes through an injected Clock, so tests can drive time deterministically.
 */

export type TimerId = number;

export interface Clock {
  /** Current time in milliseconds (monotonic). */
  now(): number;
  /** Run `callback` as a separate task after `delayMs` (a delay <= 0 means "as soon as possible", never synchronously). */
  setTimeout(callback: () => void, delayMs: number): TimerId;
  clearTimeout(id: TimerId): void;
}

/** Resolve after `ms`. Like `new Promise(r => setTimeout(r, ms))`: the continuation runs in a later task. */
export function sleep(clock: Clock, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    clock.setTimeout(resolve, ms);
  });
}
