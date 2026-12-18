import { describe, expect, it } from 'vitest';
import { ALL_FIXES } from '../src/fixes.ts';
import { forcedReleases, linesOf, requestSpans } from './support/invariants.ts';
import { b2 } from './support/scenarios.ts';

const from = (t: number) => (line: string) => Number(line.split(' ')[0]) >= t;

describe('B2 original: the refresh takes gate then mutex, a recompute takes mutex then gate', () => {
  it('the two wait for each other from 1100 until the watchdog forces the gate open at 8100', async () => {
    const s = await b2([]);
    expect(linesOf(s.trace, 'gate.', 'mutex.wait', 'request.send').filter(from(1100))).toEqual([
      '1100 gate.acquire stage=refresh',
      '1100 mutex.wait priority=10',
      '1100 gate.wait stage=check',
      '8100 gate.forcedRelease stage=refresh heldForMs=7000 waiting=1',
      '8100 gate.release wasHeld=true woke=1',
      '8100 gate.acquire stage=check',
      '8100 request.send req=2 kind=check targets=T1 admission=probe inherited=false',
      '8150 gate.release wasHeld=true woke=0',
      '8450 request.send req=3 kind=check targets=T1 admission=probe inherited=true',
    ]);
    expect(requestSpans(s.trace).filter((r) => r.sentAt > 1100 && r.sentAt < 8100)).toEqual([]);
    expect([s.r.at, s.p.at]).toEqual([8150, 8500]);
    expect(s.script.unexpected).toEqual([]);
  });
});

describe('B2 fixed: every slot request takes the gate before the mutex', () => {
  it('needs no forced release, and both finish within 500 ms of the end of the cooldown', async () => {
    const s = await b2(ALL_FIXES);
    expect(forcedReleases(s.trace)).toEqual([]);
    expect(s.p.at).toBeLessThanOrEqual(1600);
    expect(s.r.at).toBeLessThanOrEqual(1600);
  });
});
