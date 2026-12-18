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
 * non-network failure release it, whoever reports it (B3).
 */
export class Breaker {
  readonly #deps: BreakerDeps;
  #consecutiveFailures = 0;
  #cooldownUntil = 0;
  #isOpen = false;
  #gateHeld = false;
  #gateHeldSince = 0;
  #watchdog: TimerId | undefined;
  readonly #waiters: Array<() => void> = [];

  constructor(deps: BreakerDeps) {
    this.#deps = deps;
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
    return this.#gateHeld;
  }

  /** Callers waiting for the gate. */
  get waiting(): number {
    return this.#waiters.length;
  }

  async waitForAdmission(stage: string): Promise<Admission> {
    const { clock, trace, config } = this.#deps;
    for (;;) {
      if (this.#isOpen) throw new CircuitOpenError(stage);
      const left = this.#cooldownUntil - clock.now();
      if (left > 0) {
        await sleep(clock, left);
        continue;
      }
      if (this.#consecutiveFailures === 0) return 'healthy';
      if (!this.#gateHeld) {
        this.#gateHeld = true;
        this.#gateHeldSince = clock.now();
        if (this.#watchdog !== undefined) clock.clearTimeout(this.#watchdog);
        this.#watchdog = clock.setTimeout(() => this.#leaseExpired(stage), config.gateLeaseMs);
        trace.emit('gate.acquire', { stage });
        return 'probe';
      }
      trace.emit('gate.wait', { stage });
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
      });
    }
  }

  /** Release the gate and wake every waiter (each re-checks the state when it resumes). */
  releaseGate(): void {
    const wasHeld = this.#gateHeld;
    const woke = this.#waiters.length;
    if (this.#watchdog !== undefined) {
      this.#deps.clock.clearTimeout(this.#watchdog);
      this.#watchdog = undefined;
    }
    this.#gateHeld = false;
    this.#gateHeldSince = 0;
    while (this.#waiters.length > 0) this.#waiters.shift()?.();
    if (wasHeld || woke > 0) this.#deps.trace.emit('gate.release', { wasHeld, woke });
  }

  openHard(stage: string): boolean {
    if (this.#isOpen) return true;
    this.#isOpen = true;
    this.releaseGate();
    this.#deps.trace.emit('breaker.open', { stage });
    return true;
  }

  /** Returns true if the breaker is (now) open. */
  recordFailure(stage: string, error: unknown): boolean {
    const { clock, random, trace, config } = this.#deps;
    if (this.#isOpen) return true;
    if (!isNetworkFailure(error)) {
      this.releaseGate();
      trace.emit('breaker.nonNetworkFailure', { stage });
      return false;
    }
    this.#consecutiveFailures++;
    this.releaseGate();
    trace.emit('breaker.failure', { stage, consecutive: this.#consecutiveFailures });
    if (this.#consecutiveFailures >= config.failureThreshold) return this.openHard(stage);
    this.#cooldownUntil = clock.now() + uniformInt(random, config.cooldownMinMs, config.cooldownMaxMs);
    return false;
  }

  recordSuccess(stage: string): void {
    if (this.#isOpen) return;
    if (this.#consecutiveFailures > 0) this.#deps.trace.emit('breaker.recovered', { stage });
    this.#consecutiveFailures = 0;
    this.#cooldownUntil = 0;
    this.releaseGate();
  }

  #leaseExpired(stage: string): void {
    if (!this.#gateHeld) return;
    this.#deps.trace.emit('gate.forcedRelease', {
      stage,
      heldForMs: Math.round(this.#deps.clock.now() - this.#gateHeldSince),
      waiting: this.#waiters.length,
    });
    this.releaseGate();
  }
}
