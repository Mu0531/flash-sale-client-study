import { describe, expect, it } from 'vitest';
import { CircuitOpenError, HttpStatusError, MalformedBodyError, isNetworkFailure, readJson } from '../src/errors.ts';
import { PriorityMutex } from '../src/priority-mutex.ts';
import { TraceLog } from '../src/trace.ts';
import { TransportError } from '../src/transport.ts';
import { FakeClock } from './support/fake-clock.ts';
import { requestSpans } from './support/invariants.ts';
import { alive, fail, ok, setup, track } from './support/scenario.ts';

describe('failure classification', () => {
  it('counts transport failures and HTTP 4xx/5xx as network failures, nothing else', () => {
    expect(isNetworkFailure(new TransportError('network'))).toBe(true);
    expect(isNetworkFailure(new TransportError('timeout'))).toBe(true);
    expect(isNetworkFailure(new HttpStatusError(429))).toBe(true);
    expect(isNetworkFailure(new HttpStatusError(503))).toBe(true);
    expect(isNetworkFailure(new HttpStatusError(302))).toBe(false);
    expect(isNetworkFailure(new MalformedBodyError('x'))).toBe(false);
    expect(isNetworkFailure(new CircuitOpenError('x'))).toBe(false);
    expect(isNetworkFailure(new Error('x'))).toBe(false);
  });

  it('reads only a 2xx response whose body is a JSON object', () => {
    expect(readJson({ status: 200, body: '{"ok":true}' })).toEqual({ ok: true });
    expect(() => readJson({ status: 503, body: '{}' })).toThrow(HttpStatusError);
    expect(() => readJson({ status: 200, body: '<html>' })).toThrow(MalformedBodyError);
    expect(() => readJson({ status: 200, body: 'null' })).toThrow(MalformedBodyError);
    expect(() => readJson({ status: 200, body: '42' })).toThrow(MalformedBodyError);
  });
});

describe('PriorityMutex', () => {
  it('serves the lowest priority number first, then first come first served; winners resume asynchronously', async () => {
    const clock = new FakeClock();
    const mutex = new PriorityMutex(new TraceLog(clock));
    const order: string[] = [];
    const take = async (name: string, priority: number) => {
      await mutex.acquire(priority);
      order.push(name);
    };
    void take('first', 10);
    expect(order).toEqual([]);
    void take('a10', 10);
    void take('b0', 0);
    void take('c10', 10);
    void take('d0', 0);
    await clock.advanceTo(1);
    expect(order).toEqual(['first']);
    for (let i = 0; i < 4; i++) {
      mutex.release();
      await clock.advanceTo(clock.now() + 1);
    }
    expect(order).toEqual(['first', 'b0', 'd0', 'a10', 'c10']);
  });
});

describe('breaker and refresh', () => {
  it('opens for good after two consecutive network failures; a waiting refresh is cancelled', async () => {
    const s = setup({
      targets: [{ id: 'T1', rank: 1, remaining: 1 }],
      replies: { 'check:T1': [fail(100), fail(100)] },
    });
    track(s.clock, s.scheduler.refreshShared());
    await s.clock.advanceTo(1000);
    const second = track(s.clock, s.scheduler.refreshShared());
    await s.clock.advanceTo(1300);
    expect(s.scheduler.breaker.isOpen).toBe(true);
    expect(second.value?.networkFailures).toBe(1);
    const third = track(s.clock, s.scheduler.refreshShared());
    await s.clock.runUntilIdle();
    expect(third.value?.cancelled).toBe(true);
    expect(s.trace.named('breaker.open')).toHaveLength(1);
  });

  it('shares one refresh between concurrent callers and keeps the spacing between slot requests', async () => {
    const s = setup({
      targets: [
        { id: 'T1', rank: 2, remaining: 1 },
        { id: 'T2', rank: 1, remaining: 1 },
      ],
      replies: { 'check:T2,T1': [ok(100, alive('T1')), ok(100, alive('T1', 'T2'))] },
    });
    const a = s.scheduler.refreshShared();
    const b = s.scheduler.refreshShared();
    await s.clock.advanceTo(100);
    expect(await a).toBe(await b);
    expect([...(await a).states]).toEqual([
      ['T2', 'unknown'],
      ['T1', 'alive'],
    ]);
    track(s.clock, s.scheduler.refreshShared());
    await s.clock.runUntilIdle();
    expect(requestSpans(s.trace).map((r) => [r.targets, r.sentAt])).toEqual([
      ['T2,T1', 0],
      ['T2,T1', 350],
    ]);
  });
});
