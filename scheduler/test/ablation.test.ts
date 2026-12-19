import { describe, expect, it } from 'vitest';
import { ALL_FIXES } from '../src/fixes.ts';
import type { Fix } from '../src/fixes.ts';
import { SPECS } from './support/specs.ts';

/**
 * Ablation: every specification of the fixes (support/specs.ts, the same checks the spec tests
 * run) under configurations with fixes taken away. Each row lists exactly the specifications
 * that fail; all the others must hold.
 *
 * Reading the table: taking away one fix fails its own specifications and nothing else, and each
 * fix alone passes its own specifications. One dependency: the default-constants B6 scenario
 * reaches the self-wait only once B4 is fixed (before that, B4 keeps the earlier probe's gate and
 * the watchdog fires for that reason). B1 at 50, 119 and 3000 ms lies outside the B1 window and
 * holds in every configuration.
 */

const but = (fix: Fix): Fix[] => ALL_FIXES.filter((f) => f !== fix);

const B1 = ['B1@120', 'B1@1000', 'B1@2999'];
const B3 = ['B3 non-holder', 'B3 stale', 'B3 in flight'];
const B6 = ['B6 spacing', 'B6 default'];

const TABLE: ReadonlyArray<readonly [string, readonly Fix[], readonly string[]]> = [
  ['no fix', [], [...B1, 'B2', ...B3, 'B4', ...B6]],
  ['all fixes', ALL_FIXES, []],
  ['all but B1', but('B1'), B1],
  ['all but B2', but('B2'), ['B2']],
  ['all but B3', but('B3'), B3],
  ['all but B4', but('B4'), ['B4', 'B6 default']],
  ['all but B6', but('B6'), B6],
  ['B1 alone', ['B1'], ['B2', ...B3, 'B4', ...B6]],
  ['B2 alone', ['B2'], [...B1, ...B3, 'B4', ...B6]],
  ['B3 alone', ['B3'], [...B1, 'B2', 'B4', ...B6]],
  ['B4 alone', ['B4'], [...B1, 'B2', ...B3, ...B6]],
  ['B6 alone', ['B6'], [...B1, 'B2', ...B3, 'B4', 'B6 default']],
];

async function failing(fixes: readonly Fix[]): Promise<string[]> {
  const failed: string[] = [];
  for (const spec of SPECS) {
    if ((await spec.check(fixes)).length > 0) failed.push(spec.key);
  }
  return failed;
}

describe('ablation: which specifications fail when fixes are taken away', () => {
  it('the table names every specification, each once', () => {
    const keys = SPECS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    const named = new Set(TABLE.flatMap(([, , failed]) => failed));
    expect([...named].every((k) => keys.includes(k))).toBe(true);
  });

  it.each(TABLE)('%s', async (_name, fixes, expected) => {
    expect(await failing(fixes)).toEqual(expected);
  });
});
