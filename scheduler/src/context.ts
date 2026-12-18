import type { Breaker } from './breaker.ts';
import type { Clock } from './clock.ts';
import type { SchedulerConfig } from './config.ts';
import type { Fixes } from './fixes.ts';
import type { PriorityMutex } from './priority-mutex.ts';
import type { Random } from './random.ts';
import type { Trace } from './trace.ts';
import type { Transport } from './transport.ts';

/** Something to buy: `remaining` units are still wanted. Lower rank = checked first. */
export interface Target {
  readonly id: string;
  readonly rank: number;
  remaining: number;
  /** Refreshes wait until this time after a partial fill was booked. */
  settleUntil: number;
  /** Set while the batch path is submitting this target. */
  batchInFlight: boolean;
  /** Set while the second retry path is submitting this target. */
  singleInFlight: boolean;
}

export type SubmitPath = 'batch' | 'single';

export interface Booking {
  readonly target: string;
  readonly filled: number;
  readonly at: number;
  readonly path: SubmitPath;
}

export type TargetState = 'alive' | 'dead' | 'unknown';

export interface RefreshResult {
  readonly cancelled: boolean;
  /** Nothing left to check. */
  readonly deferred: boolean;
  readonly states: ReadonlyMap<string, TargetState>;
  readonly networkFailures: number;
  readonly malformed: number;
}

/** Shared state of one scheduler instance. */
export interface Context {
  readonly clock: Clock;
  readonly transport: Transport;
  readonly random: Random;
  readonly trace: Trace;
  readonly config: SchedulerConfig;
  readonly fixes: Fixes;
  readonly breaker: Breaker;
  readonly mutex: PriorityMutex;
  readonly targets: ReadonlyMap<string, Target>;
  /** Targets not filled yet. */
  readonly pending: Set<Target>;
  readonly bookings: Booking[];
  /** Start of the last slot request; -Infinity before the first one. */
  lastSlotRequestAt: number;
  /** Start of the last shared refresh; -Infinity before the first one. */
  lastRefreshStartedAt: number;
  activeRefresh: Promise<RefreshResult> | undefined;
  /** Numbers requests in traces. */
  requestCount: number;
}
