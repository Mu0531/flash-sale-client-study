import { describe, expect, it } from 'vitest';
import { ALL_FIXES } from '../src/fixes.ts';
import type { Fix } from '../src/fixes.ts';
import type { Setup } from './support/scenario.ts';
import { forcedReleases, linesOf } from './support/invariants.ts';
import { b6AfterUnparseable, b6ClearedDuringSleep, b6LongGap, b6Settle, recovery } from './support/scenarios.ts';

const from = (t: number) => (line: string) => Number(line.split(' ')[0]) >= t;
const allButB6 = ALL_FIXES.filter((f) => f !== 'B6');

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

describe('B6 with the other fixes, not B6: the one forced release left is a refresh waiting for the gate it holds', () => {
  // The refresh takes the gate, sleeps while holding it, asks for it again (refresh.reask) and
  // waits. The watchdog then finds one hold, unbroken since it was taken (heldForMs = 7000), and
  // one waiter: that same refresh. No other forced release happens in the run.
  it.each<[string, readonly Fix[]]>([
    ['no fix', []],
    ['all fixes but B6', allButB6],
  ])('refresh spacing longer than the cooldown, %s', async (_name, fixes) => {
    const s = await b6LongGap(fixes);
    expect(forcedReleases(s.trace)).toHaveLength(1);
    expect(linesOf(s.trace, 'gate.', 'refresh.sleep', 'refresh.reask').filter(from(1100))).toEqual([
      '1100 gate.acquire stage=refresh',
      '1100 refresh.sleep reason=gap ms=400 gateHeld=true',
      '1500 refresh.reask holdsGate=true',
      '1500 gate.wait stage=refresh',
      '8100 gate.forcedRelease stage=refresh heldForMs=7000 waiting=1',
      '8100 gate.release wasHeld=true woke=1',
      '8100 gate.acquire stage=refresh',
      '8150 gate.release wasHeld=true woke=0',
    ]);
    expect(s.script.unexpected).toEqual([]);
  });

  // Default constants: once B4 is fixed, the probe that got an unparseable body releases the gate
  // at 1150; the next refresh takes it at 1200, inside the 300 ms refresh spacing.
  it.each<[string, readonly Fix[]]>([
    ['B4 alone', ['B4']],
    ['all fixes but B6', allButB6],
  ])('default constants, refresh right after an unparseable body, %s', async (_name, fixes) => {
    const s = await b6AfterUnparseable(fixes);
    expect(forcedReleases(s.trace)).toHaveLength(1);
    expect(linesOf(s.trace, 'gate.', 'breaker.nonNetworkFailure', 'refresh.sleep', 'refresh.reask').filter(from(1100))).toEqual([
      '1100 gate.acquire stage=refresh',
      '1150 gate.release wasHeld=true woke=0',
      '1150 breaker.nonNetworkFailure stage=check',
      '1200 gate.acquire stage=refresh',
      '1200 refresh.sleep reason=gap ms=200 gateHeld=true',
      '1400 refresh.reask holdsGate=true',
      '1400 gate.wait stage=refresh',
      '8200 gate.forcedRelease stage=refresh heldForMs=7000 waiting=1',
      '8200 gate.release wasHeld=true woke=1',
      '8200 gate.acquire stage=refresh',
      '8250 gate.release wasHeld=true woke=0',
    ]);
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

describe('B6 with B3: a refresh that sleeps holding the gate keeps its own hold', () => {
  // With an owner (B3) only the holder's outcome ends a hold. A refresh that asks again (B6 not
  // fixed) after a stale success cleared the count goes on as healthy and leaves its hold to the
  // watchdog. The original gets away with it: the stale success itself frees the gate.
  const lines = (s: Setup) =>
    linesOf(s.trace, 'gate.', 'breaker.recovered', 'refresh.reask', 'refresh.start').filter(from(1100));

  it('no fix: the stale success frees the gate, the refresh asks again and goes on as healthy', async () => {
    const s = await b6ClearedDuringSleep([]);
    expect(lines(s)).toEqual([
      '1100 gate.acquire stage=refresh',
      '1300 breaker.recovered stage=submit',
      '1300 gate.release wasHeld=true woke=0',
      '1500 refresh.start admission=healthy targets=T1,T2',
    ]);
    expect(forcedReleases(s.trace)).toEqual([]);
    expect(s.script.unexpected).toEqual([]);
  });

  it('B3 without B6: the refresh asks again, goes on as healthy, and the watchdog ends the hold it dropped', async () => {
    const s = await b6ClearedDuringSleep(['B3']);
    expect(lines(s)).toEqual([
      '1100 gate.acquire stage=refresh',
      '1300 breaker.recovered stage=submit',
      '1500 refresh.reask holdsGate=true',
      '1500 refresh.start admission=healthy targets=T1',
      '8100 gate.forcedRelease stage=refresh heldForMs=7000 waiting=0',
      '8100 gate.release wasHeld=true woke=0',
    ]);
    expect(s.script.unexpected).toEqual([]);
  });

  it.each<[string, readonly Fix[]]>([
    ['B3 and B6', ['B3', 'B6']],
    ['all fixes', ALL_FIXES],
  ])('%s: the refresh keeps its ticket, goes out as the probe and its own success releases the gate', async (_name, fixes) => {
    const s = await b6ClearedDuringSleep(fixes);
    expect(lines(s)).toEqual([
      '1100 gate.acquire stage=refresh',
      '1300 breaker.recovered stage=submit',
      '1500 refresh.start admission=probe targets=T1',
      '1550 gate.release wasHeld=true woke=0',
    ]);
    expect(forcedReleases(s.trace)).toEqual([]);
    expect(s.p.at).toBe(1550);
    expect(s.script.unexpected).toEqual([]);
  });
});
