import type { Ticket } from './breaker.ts';
import { sleep } from './clock.ts';
import type { Context, RefreshResult, TargetState } from './context.ts';
import { isNetworkFailure } from './errors.ts';
import { slotRequest } from './requests.ts';

const CANCELLED: RefreshResult = { cancelled: true, deferred: false, states: new Map(), networkFailures: 0, malformed: 0 };
const DEFERRED: RefreshResult = { cancelled: false, deferred: true, states: new Map(), networkFailures: 0, malformed: 0 };

/**
 * Shared refresh: concurrent callers share the one in flight. A caller passes the gate first and
 * then may still sleep (state settling, minimum spacing) and loop back to the top, where it asks
 * for the gate again even if it already holds it, and then waits for itself (B6). With the B6
 * fix a caller that holds the gate keeps it instead.
 *
 * A caller that got the gate and then finds another refresh in flight returns that one, still
 * holding the gate. The original gets away with it because any success releases the gate; once
 * the gate has an owner (B3 fix) nobody else can, so that caller lets go itself.
 */
export async function refreshShared(ctx: Context): Promise<RefreshResult> {
  const { clock, config, breaker, trace, fixes } = ctx;
  let ticket: Ticket | undefined;
  for (;;) {
    if (breaker.isOpen) return CANCELLED;
    if (ctx.activeRefresh !== undefined) {
      if (fixes.has('B3') && breaker.holds(ticket)) breaker.releaseGate(ticket);
      return ctx.activeRefresh;
    }
    // B6 fix: a caller that already holds the gate keeps it instead of asking for it again.
    if (!(fixes.has('B6') && breaker.holds(ticket))) {
      if (breaker.holds(ticket)) trace.emit('refresh.reask', { holdsGate: true });
      try {
        ticket = await breaker.waitForAdmission('refresh');
      } catch {
        return CANCELLED;
      }
      if (ctx.activeRefresh !== undefined) continue;
    }
    const settle = latestSettle(ctx) - clock.now();
    if (settle > 0) {
      trace.emit('refresh.sleep', { reason: 'settle', ms: settle, gateHeld: breaker.gateHeld });
      await sleep(clock, settle);
      continue;
    }
    const gap = ctx.lastRefreshStartedAt + config.refreshMinGapMs - clock.now();
    if (gap > 0) {
      trace.emit('refresh.sleep', { reason: 'gap', ms: gap, gateHeld: breaker.gateHeld });
      await sleep(clock, gap);
      continue;
    }
    ctx.lastRefreshStartedAt = clock.now();
    const current = batchCheck(ctx, ticket);
    ctx.activeRefresh = current;
    void current.finally(() => {
      if (ctx.activeRefresh === current) ctx.activeRefresh = undefined;
    });
    return current;
  }
}

/**
 * One check request for the pending targets (only the first one while the gate is held).
 * Only a network failure is reported to the breaker; any other error is just counted and leaves
 * the gate as it is (B4). With the B4 fix it is reported too, as every other caller does, so a
 * gate holder releases the gate.
 */
async function batchCheck(ctx: Context, ticket: Ticket): Promise<RefreshResult> {
  const { breaker, trace, fixes } = ctx;
  const pending = [...ctx.targets.values()].filter((t) => t.remaining > 0).sort((a, b) => a.rank - b.rank);
  const wanted = breaker.gateHeld ? pending.slice(0, 1) : pending;
  if (wanted.length === 0) {
    breaker.releaseGate(ticket);
    return DEFERRED;
  }
  trace.emit('refresh.start', { admission: ticket.admission, targets: wanted.map((t) => t.id).join(',') });
  const states = new Map<string, TargetState>(wanted.map((t) => [t.id, 'unknown']));
  let networkFailures = 0;
  let malformed = 0;
  let firstNetworkError: unknown;
  try {
    const reply = await slotRequest(
      ctx,
      wanted.map((t) => t.id),
      { inherited: ticket },
    );
    if (reply.ok) {
      for (const id of reply.alive) if (states.has(id)) states.set(id, 'alive');
      for (const id of reply.dead) if (states.has(id)) states.set(id, 'dead');
    }
  } catch (error) {
    if (isNetworkFailure(error)) {
      networkFailures++;
      firstNetworkError ??= error;
    } else {
      malformed++;
      if (fixes.has('B4')) breaker.recordFailure('check', error, ticket);
    }
  }
  if (networkFailures > 0 && !breaker.isOpen) breaker.recordFailure('check', firstNetworkError, ticket);
  trace.emit('refresh.done', { networkFailures, malformed });
  return { cancelled: false, deferred: false, states, networkFailures, malformed };
}

function latestSettle(ctx: Context): number {
  let latest = -Infinity;
  for (const t of ctx.targets.values()) latest = Math.max(latest, t.settleUntil);
  return latest;
}
