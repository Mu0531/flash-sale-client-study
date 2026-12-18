import { describe, expect, it } from 'vitest';
import { ALL_FIXES } from '../src/fixes.ts';
import { forcedReleases, requestSpans } from './support/invariants.ts';
import { b4 } from './support/scenarios.ts';

const submitsOfT2 = (spans: ReturnType<typeof requestSpans>) =>
  spans.filter((r) => r.kind === 'submit' && r.targets === 'T2').map((r) => [r.sentAt, r.admission]);

describe('B4 original: a gate-holding check that gets an unparseable 2xx body keeps the gate', () => {
  it('the next caller waits until the watchdog forces the gate open at 8100', async () => {
    const s = await b4([]);
    expect([s.r.at, s.r.value?.malformed]).toEqual([1300, 1]);
    expect(forcedReleases(s.trace).map((e) => [e.at, e.data])).toEqual([
      [8100, { stage: 'refresh', heldForMs: 7000, waiting: 1 }],
    ]);
    expect(submitsOfT2(requestSpans(s.trace))).toEqual([[8100, 'probe']]);
    expect(s.script.unexpected).toEqual([]);
  });
});

describe('B4 fixed: a gate-holding check releases the gate however it ends', () => {
  it('needs no forced release, and the next caller goes out when it asks, at 1400', async () => {
    const s = await b4(ALL_FIXES);
    expect(forcedReleases(s.trace)).toEqual([]);
    expect(submitsOfT2(requestSpans(s.trace))).toEqual([[1400, 'probe']]);
  });
});
