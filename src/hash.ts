/** Low bits of a number hashed under one key; the rest is hashed under another. */
export const HASH_LOW_BITS = 19;

export const HASH_LOW_MASK = (1 << HASH_LOW_BITS) - 1;

/**
 * Random factors for a hash that nobody can craft collisions for without knowing them.
 *
 * A number is split between two keys, because a difference in the high bits of a
 * factor survives only in the high bits of a product. At worst, two inputs that
 * differ only in the top bit of a 19-bit half collide with a chance of 1 in 2^14.
 */
export function createHashKeys(count: number): Int32Array {
  return Int32Array.from({ length: count }, () => Math.random() * 2 ** 32);
}

/** MurmurHash3's finalizer: spreads every bit into the low ones, which pick the slot. */
export function mixBits(value: number): number {
  let mixed = value;
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return mixed ^ (mixed >>> 16);
}
