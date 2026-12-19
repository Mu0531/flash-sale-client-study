/**
 * Defect switches. With no fixes the model keeps the original behaviour, defects included.
 *
 *   B1  book a success before clearing the target's in-flight flag
 *   B2  slot requests pass the gate before they take the mutex (the order the refresh uses)
 *   B3  the gate has an owner: only its holder, the watchdog or a hard open releases it
 *   B4  a gate-holding check that ends in a non-network error releases the gate
 *   B6  a refresh that already holds the gate does not wait for it again
 *
 * Wired: B1, B2. Not wired yet (accepted, no effect): B3, B4, B6.
 */

export type Fix = 'B1' | 'B2' | 'B3' | 'B4' | 'B6';

export const ALL_FIXES: readonly Fix[] = ['B1', 'B2', 'B3', 'B4', 'B6'];

export type Fixes = ReadonlySet<Fix>;

export function toFixes(fixes: Iterable<Fix> = []): Fixes {
  return new Set(fixes);
}
