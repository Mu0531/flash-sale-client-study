import { describe, expect, it } from 'vitest';
import { ALL_FIXES } from '../src/fixes.ts';
import { forcedReleases, linesOf } from './support/invariants.ts';
import { b6AfterUnparseable, b6LongGap, b6Settle, recovery } from './support/scenarios.ts';

const from = (t: number) => (line: string) => Number(line.split(' ')[0]) >= t;

describe('B6 original: a refresh that holds the gate and sleeps asks for the gate again', () => {
  it('with a refresh spacing longer than the cooldown, it waits for itself until the watchdog fires', async () => {
    const s = await b6LongGap([]);
    expect(linesOf(s.trace, 'gate.', 'refresh.sleep').filter(from(1100))).toEqual([
      '1100 gate.acquire stage=refresh',
      '1100 refresh.sleep reason=gap ms=400 gateHeld=true',
      '1500 gate.wait stage=refresh',
      '8100 gate.forcedRelease stage=refresh heldForMs=7000 waiting=1',
      '8100 gate.release wasHeld=true woke=1',
      '8100 gate.acquire stage=refresh',
      '8150 gate.release wasHeld=true woke=0',
    ]);
    expect(s.p.at).toBe(8150);
    expect(s.script.unexpected).toEqual([]);
  });

  it('with the default constants too: a partial fill booked at the end of a batch starts a settle wait', async () => {
    const s = await b6Settle([]);
    // Preconditions: T1 booked at the end of the batch with a unit still wanted; T2's submission
    // ended with an unparseable body (count stays 1, gate free); the cooldown ended at 1200.
    expect(s.scheduler.bookings.map((b) => [b.target, b.at, b.path])).toEqual([['T1', 1500, 'batch']]);
    expect(linesOf(s.trace, 'breaker.').filter((l) => !from(1501)(l))).toEqual([
      '200 breaker.failure stage=single consecutive=1',
      '1500 breaker.nonNetworkFailure stage=submit',
    ]);
    expect(linesOf(s.trace, 'gate.', 'refresh.sleep').filter(from(1500))).toEqual([
      '1500 gate.acquire stage=refresh',
      '1500 refresh.sleep reason=settle ms=200 gateHeld=true',
      '1700 gate.wait stage=refresh',
      '8500 gate.forcedRelease stage=refresh heldForMs=7000 waiting=1',
      '8500 gate.release wasHeld=true woke=1',
      '8500 gate.acquire stage=refresh',
      '8550 gate.release wasHeld=true woke=0',
    ]);
    expect(s.p.at).toBe(8550);
    expect(s.script.unexpected).toEqual([]);
  });
});

describe('B6 fixed: a refresh never waits for a gate it holds', () => {
  it('with a refresh spacing longer than the cooldown', async () => {
    const s = await b6LongGap(ALL_FIXES);
    expect(forcedReleases(s.trace)).toEqual([]);
    expect(s.p.at).toBeLessThanOrEqual(1600);
  });

  it('with the default constants, when a refresh follows a gate-holding check that got an unparseable body', async () => {
    const s = await b6AfterUnparseable(ALL_FIXES);
    expect(forcedReleases(s.trace)).toEqual([]);
    expect(s.b.at).toBeLessThanOrEqual(1600);
  });

  it('changes nothing when no gate holder sleeps (default constants, same trace as the original)', async () => {
    const original = await recovery([]);
    const fixed = await recovery(['B6']);
    expect(forcedReleases(original.trace)).toEqual([]);
    expect(fixed.trace.lines()).toEqual(original.trace.lines());
    expect(original.script.unexpected).toEqual([]);
  });
});
