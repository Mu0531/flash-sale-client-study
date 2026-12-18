import { describe, expect, it } from 'vitest';
import { ALL_FIXES } from '../src/fixes.ts';
import type { Setup } from './support/scenario.ts';
import { acceptedSubmits } from './support/invariants.ts';
import { b1 } from './support/scenarios.ts';

const bookedUnits = (s: Setup, id: string): number =>
  s.scheduler.bookings.filter((b) => b.target === id).reduce((sum, b) => sum + b.filled, 0);

describe('B1 original: the batch path clears its in-flight flag before it books the success', () => {
  it('a second retry path started while the batch is still running submits T1 again', async () => {
    const s = await b1([], 500);
    expect(acceptedSubmits(s.trace, 'T1').map((e) => e.at)).toEqual([120, 600]);
    expect(s.scheduler.bookings.filter((b) => b.target === 'T1').map((b) => [b.at, b.path])).toEqual([
      [600, 'single'],
      [3000, 'batch'],
    ]);
    expect(bookedUnits(s, 'T1')).toBe(2);
    expect(s.batch.at).toBe(3000);
    expect(s.script.unexpected).toEqual([]);
  });

  it.each([
    [50, 1],
    [119, 1],
    [120, 2],
    [1000, 2],
    [2999, 2],
    [3000, 1],
  ])('second retry path at %i ms: %i accepted submissions of T1 (window: 120 to 3000)', async (at, accepted) => {
    const s = await b1([], at);
    expect(acceptedSubmits(s.trace, 'T1')).toHaveLength(accepted);
  });
});

describe('B1 fixed: never more accepted submissions than wanted units', () => {
  it.each([50, 119, 120, 1000, 2999, 3000])('second retry path at %i ms', async (at) => {
    const s = await b1(ALL_FIXES, at);
    for (const id of ['T1', 'T2']) {
      expect(acceptedSubmits(s.trace, id).length, `accepted submissions of ${id}`).toBeLessThanOrEqual(1);
      expect(bookedUnits(s, id), `booked units of ${id}`).toBeLessThanOrEqual(1);
    }
  });
});
