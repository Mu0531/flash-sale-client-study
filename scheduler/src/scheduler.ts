import { Breaker } from './breaker.ts';
import type { Clock } from './clock.ts';
import { DEFAULT_CONFIG } from './config.ts';
import type { SchedulerConfig } from './config.ts';
import type { Booking, Context, RefreshResult, Target } from './context.ts';
import { toFixes } from './fixes.ts';
import type { Fix, Fixes } from './fixes.ts';
import { PriorityMutex } from './priority-mutex.ts';
import type { Random } from './random.ts';
import { refreshShared } from './refresh.ts';
import { recompute } from './requests.ts';
import { submitBatch, submitSingle, targetOf } from './targets.ts';
import type { SubmitOutcome } from './targets.ts';
import { noTrace } from './trace.ts';
import type { Trace } from './trace.ts';
import type { Transport } from './transport.ts';

export interface TargetSpec {
  readonly id: string;
  readonly rank: number;
  readonly remaining: number;
}

export interface SchedulerDeps {
  readonly clock: Clock;
  readonly transport: Transport;
  readonly random: Random;
  readonly trace?: Trace;
}

export interface SchedulerOptions {
  readonly config?: Partial<SchedulerConfig>;
  readonly fixes?: Iterable<Fix>;
}

export interface Scheduler {
  readonly config: SchedulerConfig;
  readonly fixes: Fixes;
  readonly breaker: Breaker;
  readonly mutex: PriorityMutex;
  /** Shared refresh of the pending targets. */
  refreshShared(): Promise<RefreshResult>;
  /** Re-check one target in the slot, at top priority (as done right before submitting it). */
  recompute(id: string): Promise<boolean>;
  /** Batch path: recompute and submit the given targets concurrently, book after all are done. */
  submitBatch(ids: readonly string[]): Promise<SubmitOutcome[]>;
  /** Second retry path for one target. */
  submitSingle(id: string): Promise<void>;
  target(id: string): Readonly<Target>;
  readonly bookings: readonly Booking[];
}

export function createScheduler(deps: SchedulerDeps, targets: readonly TargetSpec[], options: SchedulerOptions = {}): Scheduler {
  const trace = deps.trace ?? noTrace;
  const config: SchedulerConfig = { ...DEFAULT_CONFIG, ...options.config };
  const fixes = toFixes(options.fixes);
  const breaker = new Breaker({ clock: deps.clock, random: deps.random, trace, config, fixes });
  const mutex = new PriorityMutex(trace);
  const states = new Map<string, Target>();
  for (const spec of targets) {
    if (states.has(spec.id)) throw new Error(`duplicate target ${spec.id}`);
    states.set(spec.id, {
      id: spec.id,
      rank: spec.rank,
      remaining: spec.remaining,
      settleUntil: -Infinity,
      batchInFlight: false,
      singleInFlight: false,
    });
  }
  const ctx: Context = {
    clock: deps.clock,
    transport: deps.transport,
    random: deps.random,
    trace,
    config,
    fixes,
    breaker,
    mutex,
    targets: states,
    pending: new Set([...states.values()].filter((t) => t.remaining > 0)),
    bookings: [],
    lastSlotRequestAt: -Infinity,
    lastRefreshStartedAt: -Infinity,
    activeRefresh: undefined,
    requestCount: 0,
  };
  return {
    config,
    fixes,
    breaker,
    mutex,
    refreshShared: () => refreshShared(ctx),
    recompute: (id) => recompute(ctx, targetOf(ctx, id)),
    submitBatch: (ids) => submitBatch(ctx, ids),
    submitSingle: (id) => submitSingle(ctx, id),
    target: (id) => targetOf(ctx, id),
    bookings: ctx.bookings,
  };
}
