import { describe, expect, it } from 'vitest';
import { sleep } from '../src/clock.ts';
import { FakeClock } from './support/fake-clock.ts';

describe('FakeClock', () => {
  it('starts at the given time and moves to the target even without timers', async () => {
    const clock = new FakeClock(5);
    expect(clock.now()).toBe(5);
    await clock.advanceTo(40);
    expect(clock.now()).toBe(40);
    await clock.advanceBy(10);
    expect(clock.now()).toBe(50);
  });

  it('fires timers by due time, and timers with the same due time in registration order', async () => {
    const clock = new FakeClock();
    const log: string[] = [];
    clock.setTimeout(() => log.push(`c@${clock.now()}`), 30);
    clock.setTimeout(() => log.push(`a@${clock.now()}`), 10);
    clock.setTimeout(() => log.push(`b1@${clock.now()}`), 20);
    clock.setTimeout(() => log.push(`b2@${clock.now()}`), 20);
    await clock.advanceTo(100);
    expect(log).toEqual(['a@10', 'b1@20', 'b2@20', 'c@30']);
  });

  it('fires a timer registered during a callback in the same advance, after timers already due then', async () => {
    const clock = new FakeClock();
    const log: string[] = [];
    clock.setTimeout(() => {
      log.push('first');
      clock.setTimeout(() => log.push(`nested@${clock.now()}`), 0);
    }, 10);
    clock.setTimeout(() => log.push('second'), 10);
    await clock.advanceTo(10);
    expect(log).toEqual(['first', 'second', 'nested@10']);
  });

  it('never runs a callback synchronously, even with a zero or negative delay', async () => {
    const clock = new FakeClock(7);
    const log: string[] = [];
    clock.setTimeout(() => log.push(`zero@${clock.now()}`), 0);
    clock.setTimeout(() => log.push(`negative@${clock.now()}`), -5);
    clock.setTimeout(() => log.push(`nan@${clock.now()}`), Number.NaN);
    expect(log).toEqual([]);
    await clock.advanceTo(7);
    expect(log).toEqual(['zero@7', 'negative@7', 'nan@7']);
  });

  it('fires a timer due exactly at the target time, and not one due after it', async () => {
    const clock = new FakeClock();
    const log: number[] = [];
    clock.setTimeout(() => log.push(clock.now()), 100);
    clock.setTimeout(() => log.push(clock.now()), 101);
    await clock.advanceTo(99);
    expect(log).toEqual([]);
    await clock.advanceTo(100);
    expect(log).toEqual([100]);
    expect(clock.pendingTimers).toBe(1);
    expect(clock.nextDue()).toBe(101);
  });

  it('shows each callback its own due time, then ends at the target time', async () => {
    const clock = new FakeClock();
    const seen: number[] = [];
    clock.setTimeout(() => seen.push(clock.now()), 25);
    await clock.advanceTo(60);
    expect(seen).toEqual([25]);
    expect(clock.now()).toBe(60);
  });

  it('does not fire a cleared timer; clearing an unknown or fired id is a no-op', async () => {
    const clock = new FakeClock();
    const log: string[] = [];
    const a = clock.setTimeout(() => log.push('a'), 10);
    const b = clock.setTimeout(() => log.push('b'), 20);
    clock.clearTimeout(a);
    clock.clearTimeout(12345);
    await clock.advanceTo(30);
    clock.clearTimeout(b);
    expect(log).toEqual(['b']);
    expect(clock.firedTimers).toBe(1);
  });

  it('runs a long await chain started by a timer before the next timer, even one due at the same time', async () => {
    const clock = new FakeClock();
    const log: string[] = [];
    clock.setTimeout(() => {
      void (async () => {
        for (let i = 0; i < 200; i++) await Promise.resolve();
        log.push('chain done');
      })();
    }, 10);
    clock.setTimeout(() => log.push('next timer'), 10);
    await clock.advanceTo(10);
    expect(log).toEqual(['chain done', 'next timer']);
  });

  it('lets work started before an advance register its timers at the time it was started', async () => {
    const clock = new FakeClock();
    const log: number[] = [];
    void (async () => {
      await Promise.resolve();
      await Promise.resolve();
      await sleep(clock, 10);
      log.push(clock.now());
    })();
    await clock.advanceTo(100);
    expect(log).toEqual([10]);
  });

  it('resumes code awaiting sleep in a later task at the due time', async () => {
    const clock = new FakeClock();
    const log: string[] = [];
    const sleeper = (async () => {
      await sleep(clock, 100);
      log.push(`woke@${clock.now()}`);
    })();
    await clock.advanceTo(99);
    expect(log).toEqual([]);
    await clock.advanceTo(150);
    await sleeper;
    expect(log).toEqual(['woke@100']);
  });

  it('runs until idle, and stops a loop that never becomes idle', async () => {
    const clock = new FakeClock();
    let count = 0;
    clock.setTimeout(() => count++, 5);
    clock.setTimeout(() => count++, 500);
    await clock.runUntilIdle();
    expect(count).toBe(2);
    expect(clock.now()).toBe(500);

    const tick = (): void => {
      clock.setTimeout(tick, 1);
    };
    tick();
    await expect(clock.runUntilIdle(50)).rejects.toThrow(/not idle after 50 timers/);
  });

  it('rejects moving backwards and overlapping advances', async () => {
    const clock = new FakeClock(10);
    await expect(clock.advanceTo(9)).rejects.toThrow(RangeError);
    clock.setTimeout(() => {}, 5);
    const first = clock.advanceTo(20);
    await expect(clock.advanceTo(30)).rejects.toThrow(/already advancing/);
    await first;
    expect(clock.now()).toBe(20);
  });

  it('replays the same interleaving on every run', async () => {
    const run = async (): Promise<string[]> => {
      const clock = new FakeClock();
      const log: string[] = [];
      const worker = async (name: string, waits: number[]): Promise<void> => {
        for (const w of waits) {
          await sleep(clock, w);
          log.push(`${name}@${clock.now()}`);
        }
      };
      void worker('x', [3, 3, 3]);
      void worker('y', [2, 4, 3]);
      void worker('z', [9]);
      await clock.runUntilIdle();
      return log;
    };
    const first = await run();
    // At 6 and at 9, the timer registered first fires first: y's (at 2) before x's (at 3), z's (at 0) first.
    expect(first).toEqual(['y@2', 'x@3', 'y@6', 'x@6', 'z@9', 'y@9', 'x@9']);
    for (let i = 0; i < 5; i++) expect(await run()).toEqual(first);
  });
});
