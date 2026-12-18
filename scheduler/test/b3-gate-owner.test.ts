import { describe, expect, it } from 'vitest';
import { ALL_FIXES } from '../src/fixes.ts';
import { linesOf, maxProbesInFlight, requestSpans } from './support/invariants.ts';
import { b3NonHolderFailure, b3StaleSuccess } from './support/scenarios.ts';

const probes = (spans: ReturnType<typeof requestSpans>) =>
  spans.filter((r) => r.admission === 'probe').map((r) => [r.kind, r.targets, r.sentAt, r.doneAt]);
const at = (t: number) => (line: string) => line.startsWith(`${t} `);

describe('B3 original: the gate has no owner', () => {
  it('a non-network failure from a caller that does not hold the gate releases it; a second probe overlaps the first', async () => {
    const s = await b3NonHolderFailure([]);
    expect(linesOf(s.trace, 'gate.', 'breaker.').filter(at(1500))).toEqual([
      '1500 gate.release wasHeld=true woke=1',
      '1500 breaker.nonNetworkFailure stage=single',
      '1500 gate.acquire stage=submit',
    ]);
    expect(probes(requestSpans(s.trace))).toEqual([
      ['check', 'T1', 1100, 3500],
      ['submit', 'T3', 1500, 1600],
    ]);
    expect(maxProbesInFlight(s.trace)).toBe(2);
    expect(s.script.unexpected).toEqual([]);
  });

  it('a stale success releases the gate and clears the count; after a new failure a second probe overlaps the first', async () => {
    const s = await b3StaleSuccess([]);
    expect(linesOf(s.trace, 'gate.', 'breaker.').filter((l) => at(1500)(l) || at(1600)(l))).toEqual([
      '1500 breaker.recovered stage=submit',
      '1500 gate.release wasHeld=true woke=0',
      '1600 breaker.failure stage=single consecutive=1',
    ]);
    expect(probes(requestSpans(s.trace))).toEqual([
      ['check', 'T1', 1100, 3500],
      ['submit', 'T4', 2600, 2700],
    ]);
    expect(maxProbesInFlight(s.trace)).toBe(2);
    expect(s.script.unexpected).toEqual([]);
  });
});

describe('B3 fixed: at most one probe in flight', () => {
  it('when a caller that does not hold the gate reports a non-network failure', async () => {
    const s = await b3NonHolderFailure(ALL_FIXES);
    expect(maxProbesInFlight(s.trace)).toBeLessThanOrEqual(1);
  });

  it('when a stale success is followed by a new network failure', async () => {
    const s = await b3StaleSuccess(ALL_FIXES);
    expect(maxProbesInFlight(s.trace)).toBeLessThanOrEqual(1);
  });
});
