/** Timing constants. The defaults are the original client's values. */
export interface SchedulerConfig {
  /** A gate holder that has not released the gate after this long is forced out by a watchdog. */
  readonly gateLeaseMs: number;
  /** After a network failure, new requests wait a random soft cooldown in [min, max). */
  readonly cooldownMinMs: number;
  readonly cooldownMaxMs: number;
  /** This many consecutive network failures open the breaker for good. */
  readonly failureThreshold: number;
  /** Minimum spacing between two slot requests (unless the caller bypasses it), and their timeout. */
  readonly slotMinGapMs: number;
  readonly slotTimeoutMs: number;
  readonly submitTimeoutMs: number;
  /** Minimum spacing between the starts of two shared refreshes. */
  readonly refreshMinGapMs: number;
  /** After a partial fill is booked, refreshes wait this long for the state to settle. */
  readonly settleMs: number;
}

export const DEFAULT_CONFIG: SchedulerConfig = {
  gateLeaseMs: 7000,
  cooldownMinMs: 800,
  cooldownMaxMs: 1200,
  failureThreshold: 2,
  slotMinGapMs: 350,
  slotTimeoutMs: 5000,
  submitTimeoutMs: 8000,
  refreshMinGapMs: 300,
  settleMs: 200,
};
