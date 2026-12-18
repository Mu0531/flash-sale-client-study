import { describe, expect, it } from 'vitest';
import { TransportError } from '../src/transport.ts';
import type { InboundResponse, OutboundRequest } from '../src/transport.ts';
import { FakeClock } from './support/fake-clock.ts';
import { FakeTransport, fail, ok, raw } from './support/fake-transport.ts';

const check = (targets: string[], timeoutMs = 5000): OutboundRequest => ({ kind: 'check', targets, timeoutMs });

describe('FakeTransport', () => {
  it('delivers a response through the clock, as a separate task', async () => {
    const clock = new FakeClock();
    const transport = new FakeTransport(clock, () => ok(100, { ok: true }));
    let got: InboundResponse | undefined;
    void transport.send(check(['t1'])).then((r) => {
      got = r;
    });
    await clock.advanceTo(99);
    expect(got).toBeUndefined();
    expect(transport.sent[0]?.outcome).toBe('pending');
    await clock.advanceTo(100);
    expect(got).toEqual({ status: 200, body: '{"ok":true}' });
    expect(transport.sent[0]).toMatchObject({ id: 1, sentAt: 0, settledAt: 100, outcome: 'response', status: 200 });
  });

  it('passes any status and any body through unchanged', async () => {
    const clock = new FakeClock();
    const transport = new FakeTransport(clock, () => raw(10, 200, '<html>not json</html>'));
    const reply = transport.send(check(['t1']));
    await clock.advanceTo(10);
    await expect(reply).resolves.toEqual({ status: 200, body: '<html>not json</html>' });
  });

  it('rejects with a TransportError at the reply time when the network fails', async () => {
    const clock = new FakeClock();
    const transport = new FakeTransport(clock, () => fail(30));
    const reply = transport.send(check(['t1']));
    const settled = reply.catch((e: unknown) => e);
    await clock.advanceTo(30);
    const error = await settled;
    expect(error).toBeInstanceOf(TransportError);
    expect((error as TransportError).reason).toBe('network');
    expect(transport.sent[0]).toMatchObject({ settledAt: 30, outcome: 'network' });
  });

  it("times out at the request's timeout when the reply would come later; a reply exactly at it arrives", async () => {
    const clock = new FakeClock();
    const transport = new FakeTransport(clock, (req) => ok(req.targets[0] === 'late' ? 301 : 300, {}));
    const late = transport.send(check(['late'], 300)).catch((e: unknown) => e);
    const onTime = transport.send(check(['on-time'], 300));
    await clock.advanceTo(300);
    expect(((await late) as TransportError).reason).toBe('timeout');
    await expect(onTime).resolves.toMatchObject({ status: 200 });
    expect(transport.sent.map((s) => [s.outcome, s.settledAt])).toEqual([
      ['timeout', 300],
      ['response', 300],
    ]);
  });

  it('delivers replies due at the same time in send order', async () => {
    const clock = new FakeClock();
    const transport = new FakeTransport(clock, (req) => ok(req.targets[0] === 'a' ? 50 : 40, {}));
    const order: string[] = [];
    void transport.send(check(['a'])).then(() => order.push('a'));
    await clock.advanceTo(10);
    void transport.send(check(['b'])).then(() => order.push('b'));
    await clock.advanceTo(100);
    expect(order).toEqual(['a', 'b']);
  });

  it('counts requests in flight; one ending when another starts does not overlap it', async () => {
    const clock = new FakeClock();
    const transport = new FakeTransport(clock, () => ok(100, {}));
    void transport.send(check(['a']));
    await clock.advanceTo(50);
    void transport.send(check(['b']));
    await clock.advanceTo(100);
    void transport.send(check(['c']));
    await clock.runUntilIdle();
    expect(transport.inFlightAt(75).map((s) => s.id)).toEqual([1, 2]);
    expect(transport.inFlightAt(100).map((s) => s.id)).toEqual([2, 3]);
    expect(transport.maxInFlight()).toBe(2);
    expect(transport.maxInFlight((s) => s.id !== 2)).toBe(1);
  });

  it('lets a test change the responder for later requests', async () => {
    const clock = new FakeClock();
    const transport = new FakeTransport(clock, () => ok(10, { n: 1 }));
    const first = transport.send(check(['a']));
    transport.respondWith(() => fail(10, 'timeout'));
    const second = transport.send(check(['a'])).catch((e: unknown) => (e as TransportError).reason);
    await clock.runUntilIdle();
    await expect(first).resolves.toMatchObject({ body: '{"n":1}' });
    await expect(second).resolves.toBe('timeout');
  });
});
