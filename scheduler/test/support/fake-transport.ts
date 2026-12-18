import type { Clock } from '../../src/clock.ts';
import { TransportError } from '../../src/transport.ts';
import type { InboundResponse, OutboundRequest, Transport, TransportFailure } from '../../src/transport.ts';

/**
 * Scripted transport. Every reply is delivered by a clock timer, i.e. as its own task, like a
 * request's load/error event in the browser. The transport only reports outcomes: it never
 * calls back into the breaker, the gate or the mutex.
 */

export type Reply =
  | { readonly afterMs: number; readonly status: number; readonly body: string }
  | { readonly afterMs: number; readonly fail: TransportFailure };

export type Outcome = 'pending' | 'response' | TransportFailure;

export interface SentRequest {
  /** 1-based, in send order. */
  readonly id: number;
  readonly request: OutboundRequest;
  readonly sentAt: number;
  settledAt: number | undefined;
  outcome: Outcome;
  status: number | undefined;
}

/** Chooses the reply for each request; `sent` is the log entry of that request. */
export type Responder = (request: OutboundRequest, sent: SentRequest) => Reply;

export const ok = (afterMs: number, value: unknown): Reply => ({ afterMs, status: 200, body: JSON.stringify(value) });
export const raw = (afterMs: number, status: number, body: string): Reply => ({ afterMs, status, body });
export const fail = (afterMs: number, reason: TransportFailure = 'network'): Reply => ({ afterMs, fail: reason });

export class FakeTransport implements Transport {
  readonly sent: SentRequest[] = [];
  readonly #clock: Clock;
  #responder: Responder;

  constructor(clock: Clock, responder: Responder) {
    this.#clock = clock;
    this.#responder = responder;
  }

  /** Replace the responder for requests sent from now on. */
  respondWith(responder: Responder): void {
    this.#responder = responder;
  }

  send(request: OutboundRequest): Promise<InboundResponse> {
    const entry: SentRequest = {
      id: this.sent.length + 1,
      request,
      sentAt: this.#clock.now(),
      settledAt: undefined,
      outcome: 'pending',
      status: undefined,
    };
    this.sent.push(entry);
    const reply = this.#responder(request, entry);
    // The request's own timeout wins if the reply would arrive later than it.
    const timedOut = reply.afterMs > request.timeoutMs;
    return new Promise<InboundResponse>((resolve, reject) => {
      this.#clock.setTimeout(
        () => {
          entry.settledAt = this.#clock.now();
          if (timedOut) {
            entry.outcome = 'timeout';
            reject(new TransportError('timeout'));
          } else if ('fail' in reply) {
            entry.outcome = reply.fail;
            reject(new TransportError(reply.fail));
          } else {
            entry.outcome = 'response';
            entry.status = reply.status;
            resolve({ status: reply.status, body: reply.body });
          }
        },
        timedOut ? request.timeoutMs : reply.afterMs,
      );
    });
  }

  /** Requests sent at or before `t` and not settled by then. */
  inFlightAt(t: number): SentRequest[] {
    return this.sent.filter((s) => s.sentAt <= t && (s.settledAt === undefined || s.settledAt > t));
  }

  /** Largest number of requests in flight at the same time, among those that `include` accepts. */
  maxInFlight(include: (s: SentRequest) => boolean = () => true): number {
    const points: Array<[number, number]> = [];
    for (const s of this.sent.filter(include)) {
      points.push([s.sentAt, +1]);
      if (s.settledAt !== undefined) points.push([s.settledAt, -1]);
    }
    // At equal times, settle before send: a request that ends when another starts does not overlap it.
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let current = 0;
    let max = 0;
    for (const [, delta] of points) {
      current += delta;
      max = Math.max(max, current);
    }
    return max;
  }
}
