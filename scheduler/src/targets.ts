import type { Admitted } from './breaker.ts';
import type { Context, SubmitPath, Target } from './context.ts';
import { recompute, submit } from './requests.ts';
import type { SubmitReply } from './requests.ts';

export interface SubmitOutcome {
  readonly target: string;
  readonly ok: boolean;
  readonly filled: number;
  /** The submission failed (as opposed to being refused or skipped). */
  readonly failed: boolean;
}

/** Record a success: fewer units remain, a partial fill makes refreshes wait, a full one ends the target. */
export function book(ctx: Context, target: Target, filled: number, path: SubmitPath): void {
  const now = ctx.clock.now();
  target.remaining = Math.max(0, target.remaining - filled);
  ctx.bookings.push({ target: target.id, filled, at: now, path });
  ctx.trace.emit('book', { target: target.id, filled, path, remaining: target.remaining });
  if (target.remaining > 0) target.settleUntil = Math.max(target.settleUntil, now + ctx.config.settleMs);
  if (target.remaining === 0) ctx.pending.delete(target);
}

async function submitOne(ctx: Context, target: Target): Promise<SubmitOutcome> {
  const ready = await recompute(ctx, target);
  if (!ready) return { target: target.id, ok: false, filled: 0, failed: false };
  if (target.singleInFlight || target.remaining === 0) return { target: target.id, ok: false, filled: 0, failed: false };
  const admitted: Admitted = {};
  try {
    const reply = await submit(ctx, target, 'batch', admitted);
    return { target: target.id, ok: reply.ok, filled: reply.ok ? reply.filled : 0, failed: false };
  } catch (error) {
    ctx.breaker.recordFailure('submit', error, admitted.ticket);
    return { target: target.id, ok: false, filled: 0, failed: true };
  }
}

/**
 * Batch path: submit every ready target concurrently. Each target's in-flight flag is cleared as
 * soon as that target is done, but successes are booked only after the whole batch is done (B1).
 * With the B1 fix each success is booked before its target's flag is cleared.
 */
export async function submitBatch(ctx: Context, ids: readonly string[]): Promise<SubmitOutcome[]> {
  const bookEach = ctx.fixes.has('B1');
  const ready = ids.map((id) => targetOf(ctx, id));
  const outcomes = await Promise.all(
    ready.map(async (target) => {
      target.batchInFlight = true;
      try {
        const outcome = await submitOne(ctx, target);
        if (bookEach && outcome.ok) book(ctx, target, outcome.filled, 'batch');
        return outcome;
      } finally {
        target.batchInFlight = false;
      }
    }),
  );
  if (!bookEach) {
    for (const outcome of outcomes) {
      if (outcome.ok) book(ctx, targetOf(ctx, outcome.target), outcome.filled, 'batch');
    }
  }
  return outcomes;
}

/**
 * Second retry path: one target, started at any time. Its guard trusts the batch path's
 * in-flight flag and the pending set.
 */
export async function submitSingle(ctx: Context, id: string): Promise<void> {
  const target = targetOf(ctx, id);
  if (!ctx.pending.has(target) || target.batchInFlight) {
    ctx.trace.emit('single.skip', { target: id, reason: ctx.pending.has(target) ? 'batch-in-flight' : 'not-pending' });
    return;
  }
  if (target.remaining === 0) return;
  target.singleInFlight = true;
  const admitted: Admitted = {};
  let reply: SubmitReply;
  try {
    reply = await submit(ctx, target, 'single', admitted);
  } catch (error) {
    ctx.breaker.recordFailure('single', error, admitted.ticket);
    return;
  } finally {
    target.singleInFlight = false;
  }
  if (reply.ok) book(ctx, target, reply.filled, 'single');
}

export function targetOf(ctx: Context, id: string): Target {
  const target = ctx.targets.get(id);
  if (target === undefined) throw new Error(`unknown target ${id}`);
  return target;
}
