import { describe, expect, it } from 'vitest';
import { ALL_FIXES } from '../src/fixes.ts';
import type { Fix } from '../src/fixes.ts';
import type { Setup } from './support/scenario.ts';
import { forcedReleases, linesOf, maxProbesInFlight, requestSpans } from './support/invariants.ts';
import { b3NonHolderFailure, b3RefreshInFlight, b3StaleSuccess } from './support/scenarios.ts';

const probes = (spans: ReturnType<typeof requestSpans>) =>
  spans.filter((r) => r.admission === 'probe').map((r) => [r.kind, r.targets, r.sentAt, r.doneAt]);
const at = (t: number) => (line: string) => line.startsWith(`${t} `);
const from = (t: number) => (line: string) => Number(line.split(' ')[0]) >= t;
const submitsOfT1 = (s: Setup) =>
  requestSpans(s.trace)
    .filter((r) => r.kind === 'submit' && r.targets === 'T1')
    .map((r) => [r.sentAt, r.admission]);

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

  it('a refresh that gets the gate and finds another refresh in flight returns still holding it; only an unrelated success frees it', async () => {
    const s = await b3RefreshInFlight([]);
    expect(linesOf(s.trace, 'gate.', 'breaker.').filter(from(1600))).toEqual([
      '1600 gate.acquire stage=refresh',
      '1700 gate.wait stage=submit',
      '2400 breaker.recovered stage=check',
      '2400 gate.release wasHeld=true woke=1',
    ]);
    expect(submitsOfT1(s)).toEqual([[2400, 'healthy']]);
    expect([s.c.at, s.d.at]).toEqual([2400, 2400]);
    expect(s.c.value).toBe(s.d.value);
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

describe('B3 fixed, boundary: a refresh that gets the gate and finds another refresh in flight releases it before returning', () => {
  // With an owned gate no other caller's success frees this hold any more; without the release
  // the gate would stay taken, unused, until the watchdog.
  it.each<[string, readonly Fix[]]>([
    ['B3 alone', ['B3']],
    ['all fixes', ALL_FIXES],
  ])('%s', async (_name, fixes) => {
    const s = await b3RefreshInFlight(fixes);
    expect(linesOf(s.trace, 'gate.').filter(at(1600))).toEqual([
      '1600 gate.acquire stage=refresh',
      '1600 gate.release wasHeld=true woke=0',
    ]);
    expect(submitsOfT1(s)).toEqual([[1700, 'probe']]);
    expect(forcedReleases(s.trace)).toEqual([]);
    expect(s.scheduler.breaker.gateHeld).toBe(false);
    expect([s.c.at, s.d.at]).toEqual([2400, 2400]);
    expect(s.c.value).toBe(s.d.value);
    expect(s.script.unexpected).toEqual([]);
  });
});
