import type { TraceEvent, TraceLog } from '../../src/trace.ts';

export interface RequestSpan {
  readonly req: number;
  readonly kind: string;
  readonly targets: string;
  readonly admission: string;
  readonly inherited: boolean;
  readonly sentAt: number;
  readonly doneAt: number | undefined;
}

/** Every request with its admission and in-flight interval, from request.send / request.done. */
export function requestSpans(trace: TraceLog): RequestSpan[] {
  const done = new Map<number, number>();
  for (const e of trace.named('request.done')) done.set(Number(e.data['req']), e.at);
  return trace.named('request.send').map((e) => ({
    req: Number(e.data['req']),
    kind: String(e.data['kind']),
    targets: String(e.data['targets']),
    admission: String(e.data['admission']),
    inherited: e.data['inherited'] === true,
    sentAt: e.at,
    doneAt: done.get(Number(e.data['req'])),
  }));
}

/** Largest number of requests in flight together among `spans` (one ending as another starts does not overlap it). */
export function maxConcurrent(spans: readonly RequestSpan[]): number {
  const points: Array<[number, number]> = [];
  for (const s of spans) {
    points.push([s.sentAt, +1]);
    points.push([s.doneAt ?? Infinity, -1]);
  }
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let max = 0;
  for (const [, delta] of points) {
    current += delta;
    max = Math.max(max, current);
  }
  return max;
}

/** B3 invariant: requests let through as the gate's probe never overlap. */
export function maxProbesInFlight(trace: TraceLog): number {
  return maxConcurrent(requestSpans(trace).filter((s) => s.admission === 'probe'));
}

/** B2/B4/B6 invariant: the watchdog never has to force the gate open. */
export function forcedReleases(trace: TraceLog): TraceEvent[] {
  return trace.named('gate.forcedRelease');
}

/** B1 invariant input: accepted submissions per target. */
export function acceptedSubmits(trace: TraceLog, target: string): TraceEvent[] {
  return trace.named('submit.done').filter((e) => e.data['target'] === target && e.data['ok'] === true);
}

/** Trace lines whose event name starts with one of `prefixes`. */
export function linesOf(trace: TraceLog, ...prefixes: string[]): string[] {
  return trace.lines().filter((line) => {
    const name = line.split(' ')[1] ?? '';
    return prefixes.some((p) => name.startsWith(p));
  });
}
