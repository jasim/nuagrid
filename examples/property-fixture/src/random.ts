// Seeded randomness. Nothing in the fixture uses Math.random, Date.now or
// Temporal.Now: every draw comes from here, so the same URL gives the same
// data, delays and failures on every load.

/** mulberry32: a small, fast 32-bit generator. Returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One stateless draw in [0, 1) keyed by the seed and a list of parts, such as
 * an endpoint name, a level path and a call number. Failures and latency are
 * drawn this way, so an extra call in one level does not shift the draws of
 * another.
 */
export function keyedDraw(seed: number, ...parts: readonly (string | number)[]): number {
  let h = 0x811c9dc5 ^ (seed >>> 0);
  const text = parts.join("\u0000");
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return mulberry32(h)();
}

/** The jitter span of a call's wait, as factors of `latency`. */
const JITTER_LOW = 0.5;
const JITTER_HIGH = 1.5;

/**
 * A server call's wait: `latency` ms with seeded jitter between `JITTER_LOW`
 * and `JITTER_HIGH` times it (0 when `latency` is 0), keyed like
 * `keyedDraw`. Both fixture sources (src/sources/rest.ts,
 * src/sources/memory.ts) wait this way.
 */
export function jitteredLatency(seed: number, latency: number, ...parts: readonly (string | number)[]): number {
  if (latency <= 0) return 0;
  return Math.round(latency * (JITTER_LOW + (JITTER_HIGH - JITTER_LOW) * keyedDraw(seed, ...parts)));
}

/** The longest `jitteredLatency` waits for `latency`. */
export function maxJitteredLatency(latency: number): number {
  if (latency <= 0) return 0;
  return Math.round(latency * JITTER_HIGH);
}

export function intBelow(rng: () => number, n: number): number {
  return Math.floor(rng() * n);
}
