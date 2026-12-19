import type { Admission, Admitted, Ticket } from './breaker.ts';
import { sleep } from './clock.ts';
import type { Context, SubmitPath, Target } from './context.ts';
import { failureKind, readJson } from './errors.ts';
import type { InboundResponse, OutboundRequest } from './transport.ts';

export interface CheckReply {
  readonly ok: boolean;
  readonly alive: readonly string[];
  readonly dead: readonly string[];
}

export interface SubmitReply {
  readonly ok: boolean;
  /** Units filled by this submission (1 when the reply does not say). */
  readonly filled: number;
}

export interface SlotOptions {
  /** Lower number = served first. */
  readonly priority?: number;
  /** The caller already passed the gate, with this ticket; the request does not wait for it again. */
  readonly inherited?: Ticket;
  /** Skip the minimum spacing between slot requests. */
  readonly bypassMinGap?: boolean;
  /** Receives the ticket the request gets at the gate (when it does not inherit one). */
  readonly admitted?: Admitted;
}

/**
 * A check request in the single slot. Original order: take the mutex, then (unless inherited)
 * pass the gate (B2: the refresh path does the opposite). With the B2 fix the gate comes first
 * here too. Then keep the minimum spacing. The mutex is released whatever the outcome.
 */
export async function slotRequest(ctx: Context, targets: readonly string[], options: SlotOptions = {}): Promise<CheckReply> {
  const { clock, config, mutex, breaker, fixes } = ctx;
  let ticket = options.inherited;
  if (ticket === undefined && fixes.has('B2')) ticket = noted(options.admitted, await breaker.waitForAdmission('check'));
  await mutex.acquire(options.priority ?? 10);
  try {
    ticket ??= noted(options.admitted, await breaker.waitForAdmission('check'));
    const gap = options.bypassMinGap === true ? 0 : config.slotMinGapMs;
    const wait = ctx.lastSlotRequestAt + gap - clock.now();
    if (wait > 0) await sleep(clock, wait);
    ctx.lastSlotRequestAt = clock.now();
    return await checkRequest(ctx, targets, ticket, options.inherited !== undefined);
  } finally {
    mutex.release();
  }
}

/**
 * Only a 2xx response with a JSON object body counts as a success, and it is recorded right where
 * the response is read. Failures are not recorded here: callers decide (see batchCheck, recompute).
 */
async function checkRequest(ctx: Context, targets: readonly string[], ticket: Ticket, inherited: boolean): Promise<CheckReply> {
  const request: OutboundRequest = { kind: 'check', targets, timeoutMs: ctx.config.slotTimeoutMs };
  const data = readJson(await exchange(ctx, request, ticket.admission, inherited));
  ctx.breaker.recordSuccess('check', ticket);
  return { ok: data['ok'] === true, alive: strings(data['alive']), dead: strings(data['dead']) };
}

/**
 * Pass the gate, send, read. Like a check, only a readable 2xx is recorded as a success here;
 * the caller reports a failure, under the ticket left in `admitted`.
 */
export async function submit(ctx: Context, target: Target, path: SubmitPath, admitted?: Admitted): Promise<SubmitReply> {
  const ticket = noted(admitted, await ctx.breaker.waitForAdmission('submit'));
  const request: OutboundRequest = { kind: 'submit', targets: [target.id], timeoutMs: ctx.config.submitTimeoutMs };
  const data = readJson(await exchange(ctx, request, ticket.admission, false));
  ctx.breaker.recordSuccess('submit', ticket);
  const filled = data['filled'];
  const reply: SubmitReply = { ok: data['ok'] === true, filled: typeof filled === 'number' && filled > 0 ? filled : 1 };
  ctx.trace.emit('submit.done', { target: target.id, path, ok: reply.ok });
  return reply;
}

/** Re-check one target right before submitting it: top priority, no spacing. */
export async function recompute(ctx: Context, target: Target): Promise<boolean> {
  const admitted: Admitted = {};
  try {
    const reply = await slotRequest(ctx, [target.id], { priority: 0, bypassMinGap: true, admitted });
    return reply.ok;
  } catch (error) {
    ctx.breaker.recordFailure('recompute', error, admitted.ticket);
    return false;
  }
}

/**
 * Trace the request and hand it to the transport. Returns the transport's own promise, so the
 * caller resumes exactly when the reply arrives; the done event is emitted from a reaction
 * registered first on that promise, i.e. before the caller resumes.
 */
function exchange(ctx: Context, request: OutboundRequest, admission: Admission, inherited: boolean): Promise<InboundResponse> {
  const req = ++ctx.requestCount;
  ctx.trace.emit('request.send', { req, kind: request.kind, targets: request.targets.join(','), admission, inherited });
  const reply = ctx.transport.send(request);
  reply.then(
    (response) => ctx.trace.emit('request.done', { req, result: `status ${response.status}` }),
    (error: unknown) => ctx.trace.emit('request.done', { req, result: failureKind(error) }),
  );
  return reply;
}

/** Leave the ticket where the caller can find it, and pass it on (synchronous: no extra await). */
function noted(admitted: Admitted | undefined, ticket: Ticket): Ticket {
  if (admitted !== undefined) admitted.ticket = ticket;
  return ticket;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}
