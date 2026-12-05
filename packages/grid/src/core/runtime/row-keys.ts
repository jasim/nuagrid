// The grid's default key for a new row: a UUIDv7, unique across clients, as
// the adapter's keys-are-unique obligation asks. A host passes its own
// `makeRowKey` to name drafts otherwise.
//
// Tests that spell out keys install a deterministic factory
// (`setDefaultRowKeyFactory`); the product's default doesn't change for them.

import type { GridPath, RowKey } from "../types/identity";

let factory: ((path: GridPath) => RowKey) | null = null;

export function defaultRowKey(path: GridPath): RowKey {
  return factory ? factory(path) : uuidv7();
}

/** Replaces the default key factory, or restores the UUIDv7 one with null. */
export function setDefaultRowKeyFactory(
  next: ((path: GridPath) => RowKey) | null,
): void {
  factory = next;
}

// RFC 9562 UUIDv7: 48 bits of Unix milliseconds, then random bits, with
// the version and variant set.
export function uuidv7(now: number = Date.now()): string {
  const bytes = new Uint8Array(16);
  const random = globalThis.crypto?.getRandomValues
    ? globalThis.crypto.getRandomValues(new Uint8Array(10))
    : Uint8Array.from({ length: 10 }, () => Math.floor(Math.random() * 256));
  let ms = Math.max(0, Math.floor(now));
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ms % 256;
    ms = Math.floor(ms / 256);
  }
  bytes.set(random, 6);
  bytes[6] = 0x70 | (bytes[6] & 0x0f);
  bytes[8] = 0x80 | (bytes[8] & 0x3f);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
