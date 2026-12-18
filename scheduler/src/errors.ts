import { TransportError } from './transport.ts';
import type { InboundResponse } from './transport.ts';

export class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`http ${status}`);
    this.name = 'HttpStatusError';
    this.status = status;
  }
}

/** A 2xx response whose body is not a JSON object. */
export class MalformedBodyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedBodyError';
  }
}

export class CircuitOpenError extends Error {
  constructor(stage: string) {
    super(`circuit open (${stage})`);
    this.name = 'CircuitOpenError';
  }
}

/**
 * Failures that count toward opening the breaker: transport failures (network, timeout) and
 * HTTP 4xx/5xx. Everything else, including a 2xx with an unparseable body, does not.
 */
export function isNetworkFailure(error: unknown): boolean {
  if (error instanceof TransportError) return true;
  if (error instanceof HttpStatusError) return error.status >= 400 && error.status <= 599;
  return false;
}

/** Non-2xx: HttpStatusError. 2xx whose body is not a JSON object: MalformedBodyError. */
export function readJson(response: InboundResponse): Record<string, unknown> {
  if (response.status < 200 || response.status > 299) {
    throw new HttpStatusError(response.status);
  }
  let value: unknown;
  try {
    value = JSON.parse(response.body);
  } catch {
    throw new MalformedBodyError('body is not valid JSON');
  }
  if (value === null || typeof value !== 'object') {
    throw new MalformedBodyError('body is not a JSON object');
  }
  return value as Record<string, unknown>;
}

/** Short label for traces. */
export function failureKind(error: unknown): string {
  if (error instanceof TransportError) return error.reason;
  if (error instanceof HttpStatusError) return 'http';
  if (error instanceof MalformedBodyError) return 'malformed';
  if (error instanceof CircuitOpenError) return 'open';
  return 'other';
}
