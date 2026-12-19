import { sleep } from './clock.ts';
import type { Clock, TimerId } from './clock.ts';
import type { SchedulerConfig } from './config.ts';
import { CircuitOpenError, isNetworkFailure } from './errors.ts';
import type { Fixes } from './fixes.ts';
import { uniformInt } from './random.ts';
import type { Random } from './random.ts';
import type { Trace } from './trace.ts';

/** How a caller got through: no failure pending ('healthy'), or as the single probe holding the gate. */
export type Admission = 'healthy' | 'probe';

/**
 * What waitForAdmission hands out. A probe's ticket stands for its hold on the gate; callers pass
 * it back when they report an outcome. The original ignores it; with the B3 fix it decides who
 * may release the gate.
 */
export interface Ticket {
  readonly admission: Admission;
}

/** Filled in by a request with the ticket it got, so that its caller can report a failure under it. */
export interface Admitted {
  ticket?: Ticket;
}

const HEALTHY: Ticket = { admission: 'healthy' };

export interface BreakerDeps {
  readonly clock: Clock;
  readonly random: Random;
  readonly trace: Trace;
  readonly config: SchedulerConfig;
  readonly fixes: Fixes;
}

/**
 * Circuit breaker with a probe gate.
 *
 * Healthy: every caller passes. After a network failure: a random soft cooldown, then one caller
 * at a time passes as the probe and holds the gate; the others wait for the gate to be released.
 * A watchdog forces the gate open after the lease. Two consecutive network failures open the
 * breaker for good.
 *
 * Faithful to the original, including its defects: the gate has no owner, so any success and any
 * non-network failure release it, whoever reports it (B3). With the B3 fix only the holder's
 * ticket, the watchdog or opening the breaker release it; a success reported by anyone else still
 * clears the failure count and wakes the waiters, which then pass as healthy.
 */
export class Breaker {
  readonly #deps: BreakerDeps;
  readonly #owned: boolean;
  #consecutiveFailures = 0;
  #cooldownUntil = 0;
  #isOpen = false;
  /** The probe ticket holding the gate; undefined while the gate is free. */
  #holder: Ticket | undefined;
  #gateHeldSince = 0;
  #watchdog: TimerId | undefined;
  readonly #waiters: Array<() => void> = [];

  constructor(deps: BreakerDeps) {
    this.#deps = deps;
    this.#owned = deps.fixes.has('B3');
  }

  get consecutiveFailures(): number {
    return this.#consecutiveFailures;
  }

  get cooldownUntil(): number {
    return this.#cooldownUntil;
  }

  get isOpen(): boolean {
    return this.#isOpen;
  }

  get gateHeld(): boolean {
    return this.#holder !== undefined;
  }

  /** Callers waiting for the gate. */
  get waiting(): number {
    return this.#waiters.length;
  }

  /** True if `ticket` holds the gate now. */
  holds(ticket: Ticket | undefined): ticket is Ticket {
    return ticket !== undefined && ticket === this.#holder;
  }

  async waitForAdmission(stage: string): Promise<Ticket> {
    const { clock, trace, config } = this.#deps;
    for (;;) {
      if (this.#isOpen) throw new CircuitOpenError(stage);
      const left = this.#cooldownUntil - clock.now();
      if (left > 0) {
        await sleep(clock, left);
        continue;
      }
      if (this.#consecutiveFailures === 0) return HEALTHY;
      if (this.#holder === undefined) {
        const ticket: Ticket = { admission: 'probe' };
        this.#holder = ticket;
        this.#gateHeldSince = clock.now();
        if (this.#watchdog !== undefined) clock.clearTimeout(this.#watchdog);
        this.#watchdog = clock.setTimeout(() => this.#leaseExpired(stage), config.gateLeaseMs);
        trace.emit('gate.acquire', { stage });
        return ticket;
      }
      trace.emit('gate.wait', { stage });
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
      });
    }
  }

  /**
   * Release the gate and wake every waiter (each re-checks the state when it resumes).
   * Original: whoever calls it. With the B3 fix: only the holder's ticket.
   */
  releaseGate(ticket?: Ticket): void {
    if (this.#owned && !this.holds(ticket)) return;
    this.#release();
  }

  openHard(stage: string): boolean {
    if (this.#isOpen) return true;
    this.#isOpen = true;
    this.#release();
    this.#deps.trace.emit('breaker.open', { stage });
    return true;
  }

  /** Returns true if the breaker is (now) open. */
  recordFailure(stage: string, error: unknown, ticket?: Ticket): boolean {
    const { clock, random, trace, config } = this.#deps;
    if (this.#isOpen) return true;
    if (!isNetworkFailure(error)) {
      this.releaseGate(ticket);
      trace.emit('breaker.nonNetworkFailure', { stage });
      return false;
    }
    this.#consecutiveFailures++;
    this.releaseGate(ticket);
    trace.emit('breaker.failure', { stage, consecutive: this.#consecutiveFailures });
    if (this.#consecutiveFailures >= config.failureThreshold) return this.openHard(stage);
    this.#cooldownUntil = clock.now() + uniformInt(random, config.cooldownMinMs, config.cooldownMaxMs);
    return false;
  }

  recordSuccess(stage: string, ticket?: Ticket): void {
    if (this.#isOpen) return;
    if (this.#consecutiveFailures > 0) this.#deps.trace.emit('breaker.recovered', { stage });
    this.#consecutiveFailures = 0;
    this.#cooldownUntil = 0;
    if (this.#owned && !this.holds(ticket)) {
      // B3 fix: the gate stays with its holder, but nobody needs it now that the count is clear.
      this.#wakeWaiters();
      return;
    }
    this.#release();
  }

  #release(): void {
    const wasHeld = this.#holder !== undefined;
    const woke = this.#waiters.length;
    if (this.#watchdog !== undefined) {
      this.#deps.clock.clearTimeout(this.#watchdog);
      this.#watchdog = undefined;
    }
    this.#holder = undefined;
    this.#gateHeldSince = 0;
    while (this.#waiters.length > 0) this.#waiters.shift()?.();
    if (wasHeld || woke > 0) this.#deps.trace.emit('gate.release', { wasHeld, woke });
  }

  #wakeWaiters(): void {
    const woke = this.#waiters.length;
    while (this.#waiters.length > 0) this.#waiters.shift()?.();
    if (woke > 0) this.#deps.trace.emit('gate.wake', { woke });
  }

  #leaseExpired(stage: string): void {
    if (this.#holder === undefined) return;
    this.#deps.trace.emit('gate.forcedRelease', {
      stage,
      heldForMs: Math.round(this.#deps.clock.now() - this.#gateHeldSince),
      waiting: this.#waiters.length,
    });
    this.#release();
  }
}
