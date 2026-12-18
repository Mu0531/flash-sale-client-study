/** Injected source of randomness, so that randomized waits are reproducible in tests. */
export interface Random {
  /** A number in [0, 1). */
  next(): number;
}

/** Integer in [min, max): `floor(min + r * (max - min))`, the formula used by the original client. */
export function uniformInt(random: Random, min: number, max: number): number {
  return Math.floor(min + random.next() * (max - min));
}
