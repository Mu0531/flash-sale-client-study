import { describe, expect, it } from 'vitest';
import type { Setup } from './support/scenario.ts';
import {
  b1,
  b2,
  b3NonHolderFailure,
  b3RefreshInFlight,
  b3StaleSuccess,
  b4,
  b6ClearedDuringSleep,
  b6LongGap,
  b6Settle,
  recovery,
} from './support/scenarios.ts';

const scenarios: Array<[string, () => Promise<Setup>]> = [
  ['B1', () => b1([], 500)],
  ['B2', () => b2([])],
  ['B3 non-holder failure', () => b3NonHolderFailure([])],
  ['B3 stale success', () => b3StaleSuccess([])],
  ['B3 refresh in flight', () => b3RefreshInFlight([])],
  ['B4', () => b4([])],
  ['B6 long gap', () => b6LongGap([])],
  ['B6 settle', () => b6Settle([])],
  ['B6 cleared during sleep', () => b6ClearedDuringSleep([])],
  ['recovery', () => recovery([])],
];

describe('determinism', () => {
  it.each(scenarios)('%s: 20 runs give the same trace, event for event', async (_name, run) => {
    const first = (await run()).trace.lines();
    expect(first.length).toBeGreaterThan(0);
    for (let i = 1; i < 20; i++) expect((await run()).trace.lines()).toEqual(first);
  });
});
