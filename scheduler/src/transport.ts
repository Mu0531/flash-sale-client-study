/**
 * Network layer: sends a request and reports what came back. It makes no decisions; the
 * breaker, gate and mutex bookkeeping stays in the scheduler code, at the same places as in the
 * original client, so that the abstraction cannot fix any of the defects by accident.
 */

export type RequestKind = 'check' | 'submit';

export interface OutboundRequest {
  readonly kind: RequestKind;
  readonly targets: readonly string[];
  /** The transport gives up after this long and fails with a 'timeout' TransportError. */
  readonly timeoutMs: number;
}

export interface InboundResponse {
  readonly status: number;
  /** Raw response body; the scheduler code parses it (it may not be valid JSON). */
  readonly body: string;
}

export interface Transport {
  /** Resolves with any HTTP response (any status); rejects with TransportError if none arrived. */
  send(request: OutboundRequest): Promise<InboundResponse>;
}

export type TransportFailure = 'network' | 'timeout';

export class TransportError extends Error {
  readonly reason: TransportFailure;

  constructor(reason: TransportFailure) {
    super(`transport ${reason} error`);
    this.name = 'TransportError';
    this.reason = reason;
  }
}
