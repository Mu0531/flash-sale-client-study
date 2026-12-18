import { describe, expect, it } from 'vitest';
import { uniformInt } from '../src/random.ts';
import type { Random } from '../src/random.ts';
import { TraceLog, noTrace } from '../src/trace.ts';
import { FakeClock } from './support/fake-clock.ts';

const constant = (value: number): Random => ({ next: () => value });

describe('uniformInt', () => {
  it('maps [0, 1) onto [min, max) with the original formula', () => {
    expect(uniformInt(constant(0), 800, 1200)).toBe(800);
    expect(uniformInt(constant(0.5), 800, 1200)).toBe(1000);
    expect(uniformInt(constant(0.999999), 800, 1200)).toBe(1199);
  });
});

describe('TraceLog', () => {
  it('stamps events with the clock time and renders one line per event', async () => {
    const clock = new FakeClock();
    const trace = new TraceLog(clock);
    trace.emit('gate.acquire', { stage: 'refresh' });
    await clock.advanceTo(7000);
    trace.emit('gate.forcedRelease', { stage: 'refresh', heldForMs: 7000, waiting: 1 });
    trace.emit('gate.release');
    expect(trace.named('gate.forcedRelease')).toHaveLength(1);
    expect(trace.lines()).toEqual([
      '0 gate.acquire stage=refresh',
      '7000 gate.forcedRelease stage=refresh heldForMs=7000 waiting=1',
      '7000 gate.release',
    ]);
  });

  it('has a no-op variant', () => {
    expect(() => noTrace.emit('anything', { n: 1 })).not.toThrow();
  });
});
