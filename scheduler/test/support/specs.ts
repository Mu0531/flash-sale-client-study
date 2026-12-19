import type { Fix } from '../../src/fixes.ts';
import type { Setup } from './scenario.ts';
import { acceptedSubmits, forcedReleases, linesOf, maxProbesInFlight, requestSpans } from './invariants.ts';
import { b1, b2, b3NonHolderFailure, b3RefreshInFlight, b3StaleSuccess, b4, b6AfterUnparseable, b6LongGap } from './scenarios.ts';

/**
 * The specifications of the fixes: for each defect, the invariant its fix restores, checked on
 * the defect's scenarios. A check returns the violations it found; none means the spec holds.
 * The spec tests run them with every fix on, the ablation test with fixes taken away.
 */
export interface Spec {
  readonly fix: Fix;
  /** Short label, used by the ablation test. */
  readonly key: string;
  readonly name: string;
  readonly check: (fixes: readonly Fix[]) => Promise<string[]>;
}

const bookedUnits = (s: Setup, id: string): number =>
  s.scheduler.bookings.filter((b) => b.target === id).reduce((sum, b) => sum + b.filled, 0);

const submitsOf = (s: Setup, id: string): string[] =>
  requestSpans(s.trace)
    .filter((r) => r.kind === 'submit' && r.targets === id)
    .map((r) => `${r.sentAt} ${r.admission}`);

const noForcedRelease = (s: Setup): string[] =>
  forcedReleases(s.trace).map((e) => `gate forced open at ${e.at} (held ${String(e.data['heldForMs'])} ms)`);

const doneBy = (what: string, at: number | undefined, limit: number): string[] =>
  at !== undefined && at <= limit ? [] : [`${what} done at ${String(at)}, after ${limit}`];

const B1_TRIGGERS = [50, 119, 120, 1000, 2999, 3000];

export const SPECS: readonly Spec[] = [
  ...B1_TRIGGERS.map(
    (at): Spec => ({
      fix: 'B1',
      key: `B1@${at}`,
      name: `second retry path at ${at} ms`,
      check: async (fixes) => {
        const s = await b1(fixes, at);
        return ['T1', 'T2'].flatMap((id) => {
          const accepted = acceptedSubmits(s.trace, id).length;
          const booked = bookedUnits(s, id);
          return [
            ...(accepted > 1 ? [`${id}: ${accepted} accepted submissions, 1 wanted`] : []),
            ...(booked > 1 ? [`${id}: ${booked} units booked, 1 wanted`] : []),
          ];
        });
      },
    }),
  ),
  {
    fix: 'B2',
    key: 'B2',
    name: 'refresh and recompute after a failure: no forced release, both done by 1600',
    check: async (fixes) => {
      const s = await b2(fixes);
      return [...noForcedRelease(s), ...doneBy('refresh', s.p.at, 1600), ...doneBy('recompute', s.r.at, 1600)];
    },
  },
  {
    fix: 'B3',
    key: 'B3 non-holder',
    name: 'a caller that does not hold the gate reports a non-network failure: one probe at a time',
    check: async (fixes) => {
      const probes = maxProbesInFlight((await b3NonHolderFailure(fixes)).trace);
      return probes > 1 ? [`${probes} probes in flight at once`] : [];
    },
  },
  {
    fix: 'B3',
    key: 'B3 stale',
    name: 'a stale success, then a new network failure: one probe at a time',
    check: async (fixes) => {
      const probes = maxProbesInFlight((await b3StaleSuccess(fixes)).trace);
      return probes > 1 ? [`${probes} probes in flight at once`] : [];
    },
  },
  {
    fix: 'B3',
    key: 'B3 in flight',
    name: 'a refresh that gets the gate while another is in flight lets it go at once',
    check: async (fixes) => {
      const s = await b3RefreshInFlight(fixes);
      const at1600 = linesOf(s.trace, 'gate.').filter((l) => l.startsWith('1600 '));
      const released = at1600.includes('1600 gate.release wasHeld=true woke=0');
      const submits = submitsOf(s, 'T1');
      return [
        ...(released ? [] : ['the refresh returned at 1600 still holding the gate']),
        ...(submits.join() === '1700 probe' ? [] : [`T1 submitted at [${submits.join(', ')}], not when asked (1700, as the probe)`]),
        ...noForcedRelease(s),
      ];
    },
  },
  {
    fix: 'B4',
    key: 'B4',
    name: 'unparseable body on a gate-holding check: no forced release, next caller out at 1400',
    check: async (fixes) => {
      const s = await b4(fixes);
      const submits = submitsOf(s, 'T2');
      return [
        ...noForcedRelease(s),
        ...(submits.join() === '1400 probe' ? [] : [`T2 submitted at [${submits.join(', ')}], not when asked (1400, as the probe)`]),
      ];
    },
  },
  {
    fix: 'B6',
    key: 'B6 spacing',
    name: 'refresh spacing longer than the cooldown: no forced release, done by 1600',
    check: async (fixes) => {
      const s = await b6LongGap(fixes);
      return [...noForcedRelease(s), ...doneBy('refresh', s.p.at, 1600)];
    },
  },
  {
    fix: 'B6',
    key: 'B6 default',
    name: 'default constants, refresh right after an unparseable body: no forced release, done by 1600',
    check: async (fixes) => {
      const s = await b6AfterUnparseable(fixes);
      return [...noForcedRelease(s), ...doneBy('refresh', s.b.at, 1600)];
    },
  },
];

export const specsOf = (fix: Fix): Spec[] => SPECS.filter((s) => s.fix === fix);
