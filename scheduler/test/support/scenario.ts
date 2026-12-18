import type { SchedulerConfig } from '../../src/config.ts';
import type { Fix } from '../../src/fixes.ts';
import type { Random } from '../../src/random.ts';
import { createScheduler } from '../../src/scheduler.ts';
import type { Scheduler, TargetSpec } from '../../src/scheduler.ts';
import { TraceLog } from '../../src/trace.ts';
import type { OutboundRequest } from '../../src/transport.ts';
import { FakeClock } from './fake-clock.ts';
import { FakeTransport, fail, ok } from './fake-transport.ts';
import type { Reply } from './fake-transport.ts';

/** Makes every soft cooldown exactly 1000 ms (800 + 0.5 * 400). */
export const HALF: Random = { next: () => 0.5 };

export const alive = (...ids: string[]) => ({ ok: true, alive: ids, dead: [] });
export const filled = (units: number) => ({ ok: true, filled: units });
export { fail, ok };
export { raw } from './fake-transport.ts';

/**
 * Replies keyed by `kind:targets`, consumed in order. A request with no reply left is recorded
 * as unexpected (and fails with a network error, which tests then notice).
 */
export class Script {
  readonly unexpected: string[] = [];
  readonly #queues = new Map<string, Reply[]>();

  constructor(table: Readonly<Record<string, readonly Reply[]>>) {
    for (const [key, replies] of Object.entries(table)) this.#queues.set(key, [...replies]);
  }

  readonly respond = (request: OutboundRequest): Reply => {
    const key = `${request.kind}:${request.targets.join(',')}`;
    const next = this.#queues.get(key)?.shift();
    if (next !== undefined) return next;
    this.unexpected.push(key);
    return fail(1);
  };
}

export interface Setup {
  readonly clock: FakeClock;
  readonly trace: TraceLog;
  readonly transport: FakeTransport;
  readonly script: Script;
  readonly scheduler: Scheduler;
}

export function setup(options: {
  readonly targets: readonly TargetSpec[];
  readonly replies: Readonly<Record<string, readonly Reply[]>>;
  readonly fixes?: Iterable<Fix>;
  readonly config?: Partial<SchedulerConfig>;
}): Setup {
  const clock = new FakeClock();
  const trace = new TraceLog(clock);
  const script = new Script(options.replies);
  const transport = new FakeTransport(clock, script.respond);
  const scheduler = createScheduler({ clock, transport, random: HALF, trace }, options.targets, {
    config: options.config ?? {},
    fixes: options.fixes ?? [],
  });
  return { clock, trace, transport, script, scheduler };
}

export interface Tracked<T> {
  readonly settled: boolean;
  readonly at: number | undefined;
  readonly value: T | undefined;
}

/** Records when (in clock time) and with what a promise settled. Rejections are a test failure. */
export function track<T>(clock: FakeClock, promise: Promise<T>): Tracked<T> {
  const state: { settled: boolean; at: number | undefined; value: T | undefined } = {
    settled: false,
    at: undefined,
    value: undefined,
  };
  promise.then(
    (value) => {
      state.settled = true;
      state.at = clock.now();
      state.value = value;
    },
    (error: unknown) => {
      state.settled = true;
      state.at = clock.now();
      throw error;
    },
  );
  return state;
}
