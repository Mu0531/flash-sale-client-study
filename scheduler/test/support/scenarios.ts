import type { SubmitOutcome } from '../../src/targets.ts';
import type { RefreshResult } from '../../src/context.ts';
import type { Fix } from '../../src/fixes.ts';
import { alive, fail, filled, ok, raw, setup, track } from './scenario.ts';
import type { Setup, Tracked } from './scenario.ts';

/**
 * The defect scenarios. Times are in ms from the start; the soft cooldown is always 1000 ms.
 * Each scenario runs until the clock is idle and returns what the tests assert on.
 */

const one = (id: string, rank: number, remaining = 1) => ({ id, rank, remaining });

/**
 * B1. T1 and T2 want one unit each and go out in one batch. T1's submission succeeds at 120;
 * T2's takes until 3000. At `triggerAt` the second retry path is started for T1.
 */
export async function b1(fixes: Iterable<Fix>, triggerAt: number): Promise<Setup & { batch: Tracked<SubmitOutcome[]> }> {
  const s = setup({
    targets: [one('T1', 1), one('T2', 2)],
    replies: {
      'check:T1': [ok(20, alive('T1'))],
      'check:T2': [ok(20, alive('T2'))],
      'submit:T1': [ok(100, filled(1)), ok(100, filled(1))],
      'submit:T2': [ok(2960, filled(1))],
    },
    fixes,
  });
  const batch = track(s.clock, s.scheduler.submitBatch(['T1', 'T2']));
  await s.clock.advanceTo(triggerAt);
  track(s.clock, s.scheduler.submitSingle('T1'));
  await s.clock.runUntilIdle();
  return { ...s, batch };
}

/**
 * B2. A refresh's check fails at 100 (cooldown until 1100). At 200 refresh P starts and waits out
 * the cooldown; at 300 recompute R takes the slot mutex and then waits out the cooldown too.
 */
export async function b2(fixes: Iterable<Fix>): Promise<Setup & { p: Tracked<RefreshResult>; r: Tracked<boolean> }> {
  const s = setup({
    targets: [one('T1', 1)],
    replies: { 'check:T1': [fail(100), ok(50, alive('T1')), ok(50, alive('T1'))] },
    fixes,
  });
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(200);
  const p = track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(300);
  const r = track(s.clock, s.scheduler.recompute('T1'));
  await s.clock.runUntilIdle();
  return { ...s, p, r };
}

/**
 * B3, first trigger. X (second retry path for T2, sent at 50) is still in flight when a refresh's
 * check fails at 100 (cooldown until 1100). Refresh P becomes the probe at 1100; its check takes
 * 2400 ms. W (second retry path for T3) waits for the gate from 1200. At 1500 X ends with an
 * unparseable 2xx body: a non-network failure reported by a caller that does not hold the gate.
 */
export async function b3NonHolderFailure(fixes: Iterable<Fix>): Promise<Setup> {
  const s = setup({
    targets: [one('T1', 1), one('T2', 2), one('T3', 3)],
    replies: {
      'check:T1,T2,T3': [fail(100)],
      'submit:T2': [raw(1450, 200, '<html>busy</html>')],
      'check:T1': [ok(2400, alive('T1'))],
      'submit:T3': [ok(100, filled(1))],
    },
    fixes,
  });
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(50);
  track(s.clock, s.scheduler.submitSingle('T2'));
  await s.clock.advanceTo(1000);
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(1200);
  track(s.clock, s.scheduler.submitSingle('T3'));
  await s.clock.runUntilIdle();
  return s;
}

/**
 * B3, second trigger. X (sent at 50) and Z (sent at 60) were sent before the failure at 100.
 * P is the probe from 1100 to 3500. X succeeds at 1500 (stale success: clears the count and
 * releases P's gate); Z fails at 1600 (new cooldown until 2600). V asks at 1700.
 */
export async function b3StaleSuccess(fixes: Iterable<Fix>): Promise<Setup> {
  const s = setup({
    targets: [one('T1', 1), one('T2', 2), one('T3', 3), one('T4', 4)],
    replies: {
      'check:T1,T2,T3,T4': [fail(100)],
      'submit:T2': [ok(1450, filled(1))],
      'submit:T3': [fail(1540)],
      'check:T1': [ok(2400, alive('T1'))],
      'submit:T4': [ok(100, filled(1))],
    },
    fixes,
  });
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(50);
  track(s.clock, s.scheduler.submitSingle('T2'));
  await s.clock.advanceTo(60);
  track(s.clock, s.scheduler.submitSingle('T3'));
  await s.clock.advanceTo(1000);
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(1700);
  track(s.clock, s.scheduler.submitSingle('T4'));
  await s.clock.runUntilIdle();
  return s;
}

/**
 * B3, boundary of the fix: a refresh that gets the gate while another refresh is in flight.
 * At 0 the second retry path sends T2, T3 and T4: T2 fails at 100 (cooldown until 1100), T3
 * succeeds at 300 (count back to 0), T4 fails at 600 (cooldown until 1600). Refresh C asks at 200
 * and sleeps out both cooldowns. Refresh D starts at 400 while healthy; its check takes until
 * 2400. At 1600 C gets the gate, finds D in flight and returns D's result. W (second retry path
 * for T1) asks at 1700.
 */
export async function b3RefreshInFlight(
  fixes: Iterable<Fix>,
): Promise<Setup & { c: Tracked<RefreshResult>; d: Tracked<RefreshResult> }> {
  const s = setup({
    targets: [one('T1', 1), one('T2', 2), one('T3', 3), one('T4', 4)],
    replies: {
      'submit:T2': [fail(100)],
      'submit:T3': [ok(300, filled(1))],
      'submit:T4': [fail(600)],
      'check:T1,T2,T4': [ok(2000, alive('T1'))],
      'submit:T1': [ok(100, filled(1))],
    },
    fixes,
  });
  for (const id of ['T2', 'T3', 'T4']) track(s.clock, s.scheduler.submitSingle(id));
  await s.clock.advanceTo(200);
  const c = track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(400);
  const d = track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(1700);
  track(s.clock, s.scheduler.submitSingle('T1'));
  await s.clock.runUntilIdle();
  return { ...s, c, d };
}

/**
 * B4. A refresh's check fails at 100 (cooldown until 1100). Refresh R becomes the probe at 1100;
 * its check gets a 2xx with an unparseable body at 1300. W (second retry path for T2) asks at 1400.
 */
export async function b4(fixes: Iterable<Fix>): Promise<Setup & { r: Tracked<RefreshResult> }> {
  const s = setup({
    targets: [one('T1', 1), one('T2', 2)],
    replies: {
      'check:T1,T2': [fail(100)],
      'check:T1': [raw(200, 200, '<html>busy</html>')],
      'submit:T2': [ok(100, filled(1))],
    },
    fixes,
  });
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(1000);
  const r = track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(1400);
  track(s.clock, s.scheduler.submitSingle('T2'));
  await s.clock.runUntilIdle();
  return { ...s, r };
}

/**
 * B6 with a changed constant (refresh spacing 1500 ms, longer than any cooldown). A refresh runs
 * from 0 to 50; the second retry path for T2 (sent at 10) fails at 100 (cooldown until 1100).
 * Refresh P starts at 200, becomes the probe at 1100 and still has to keep the spacing.
 */
export async function b6LongGap(fixes: Iterable<Fix>): Promise<Setup & { p: Tracked<RefreshResult> }> {
  const s = setup({
    targets: [one('T1', 1), one('T2', 2)],
    replies: {
      'check:T1,T2': [ok(50, alive('T1', 'T2'))],
      'submit:T2': [fail(90)],
      'check:T1': [ok(50, alive('T1'))],
    },
    config: { refreshMinGapMs: 1500 },
    fixes,
  });
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(10);
  track(s.clock, s.scheduler.submitSingle('T2'));
  await s.clock.advanceTo(200);
  const p = track(s.clock, s.scheduler.refreshShared());
  await s.clock.runUntilIdle();
  return { ...s, p };
}

/**
 * B6 with the default constants, gap route. A refresh's check fails at 100 (cooldown until 1100).
 * Refresh A becomes the probe at 1100; its check gets an unparseable 2xx body at 1150. Refresh B
 * starts at 1200, within the 300 ms refresh spacing of A.
 */
export async function b6AfterUnparseable(fixes: Iterable<Fix>): Promise<Setup & { b: Tracked<RefreshResult> }> {
  const s = setup({
    targets: [one('T1', 1), one('T2', 2)],
    replies: {
      'check:T1,T2': [fail(100)],
      'check:T1': [raw(50, 200, '<html>busy</html>'), ok(50, alive('T1'))],
    },
    fixes,
  });
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(1000);
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(1200);
  const b = track(s.clock, s.scheduler.refreshShared());
  await s.clock.runUntilIdle();
  return { ...s, b };
}

/**
 * B6 with the default constants, settle route (original model). T1 (2 units) and T2 go out in one
 * batch; the second retry path for T3 is sent at 0. T1 fills 1 unit at 80. T3 fails at 200
 * (cooldown until 1200). T2's submission, sent at 40 while healthy, ends at 1500 with an
 * unparseable 2xx body (count stays 1, nothing held). The batch then books T1's partial fill,
 * which starts the 200 ms settle wait, and a refresh is asked for right away.
 */
export async function b6Settle(fixes: Iterable<Fix>): Promise<Setup & { p: Tracked<RefreshResult> }> {
  const s = setup({
    targets: [one('T1', 1, 2), one('T2', 2), one('T3', 3)],
    replies: {
      'check:T1': [ok(20, alive('T1')), ok(50, alive('T1'))],
      'check:T2': [ok(20, alive('T2'))],
      'submit:T1': [ok(60, filled(1))],
      'submit:T2': [raw(1460, 200, '<html>busy</html>')],
      'submit:T3': [fail(200)],
    },
    fixes,
  });
  const batch = s.scheduler.submitBatch(['T1', 'T2']);
  track(s.clock, s.scheduler.submitSingle('T3'));
  await s.clock.advanceTo(1500);
  await batch;
  const p = track(s.clock, s.scheduler.refreshShared());
  await s.clock.runUntilIdle();
  return { ...s, p };
}

/**
 * B6 together with B3: a stale success clears the count while a refresh sleeps holding the gate.
 * Refresh spacing 1500 ms, as in b6LongGap. A refresh runs from 0 to 50; the second retry path
 * sends T2 at 10 (fails at 100: cooldown until 1100) and T3 at 20 (succeeds at 1300). Refresh P
 * starts at 200, takes the gate at 1100 and sleeps for the spacing until 1500.
 */
export async function b6ClearedDuringSleep(fixes: Iterable<Fix>): Promise<Setup & { p: Tracked<RefreshResult> }> {
  const s = setup({
    targets: [one('T1', 1), one('T2', 2), one('T3', 3)],
    replies: {
      'check:T1,T2,T3': [ok(50, alive('T1', 'T2', 'T3'))],
      'submit:T2': [fail(90)],
      'submit:T3': [ok(1280, filled(1))],
      // T1 alone while the gate is held, T1 and T2 (T3 is filled) when it is not.
      'check:T1': [ok(50, alive('T1'))],
      'check:T1,T2': [ok(50, alive('T1'))],
    },
    config: { refreshMinGapMs: 1500 },
    fixes,
  });
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(10);
  track(s.clock, s.scheduler.submitSingle('T2'));
  await s.clock.advanceTo(20);
  track(s.clock, s.scheduler.submitSingle('T3'));
  await s.clock.advanceTo(200);
  const p = track(s.clock, s.scheduler.refreshShared());
  await s.clock.runUntilIdle();
  return { ...s, p };
}

/**
 * A recovery that never makes a gate holder sleep: failure at 100, probe refresh at 1100 succeeds;
 * then a batch fills 1 of T1's 2 units and a healthy refresh sleeps out the settle wait.
 */
export async function recovery(fixes: Iterable<Fix>): Promise<Setup> {
  const s = setup({
    targets: [one('T1', 1, 2), one('T2', 2)],
    replies: {
      'check:T1,T2': [fail(100), ok(50, alive('T1', 'T2'))],
      'check:T1': [ok(50, alive('T1')), ok(20, alive('T1'))],
      'submit:T1': [ok(30, filled(1))],
    },
    fixes,
  });
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(1000);
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.advanceTo(1200);
  const batch = s.scheduler.submitBatch(['T1']);
  await s.clock.advanceTo(1250);
  await batch;
  track(s.clock, s.scheduler.refreshShared());
  await s.clock.runUntilIdle();
  return s;
}
