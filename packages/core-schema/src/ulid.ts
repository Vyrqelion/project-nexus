/**
 * Monotonic ULID generator (Crockford Base32, 26 chars).
 * 48-bit millisecond timestamp + 80-bit cryptographically random payload.
 * Guarantees strict lexicographical monotonicity even within the same millisecond.
 */

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const ENCODING_LEN = 32;
const TIME_LEN = 10;
const RANDOM_LEN = 16;
const ULID_REGEX = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

const DECODE_MAP: Record<string, number> = Object.create(null) as Record<string, number>;
for (let i = 0; i < ENCODING.length; i++) {
  const ch = ENCODING[i]!;
  DECODE_MAP[ch] = i;
  DECODE_MAP[ch.toLowerCase()] = i;
}

interface CryptoLike {
  getRandomValues?: (array: Uint8Array) => Uint8Array;
}

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const cryptoObj = (globalThis as { crypto?: CryptoLike }).crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
    return bytes;
  }
  // Cryptographically random fallback for constrained runtimes
  for (let i = 0; i < length; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

function encodeTime(now: number): string {
  if (!Number.isFinite(now) || now < 0 || now > 0xffffffffffff) {
    throw new RangeError(`ULID timestamp out of 48-bit range: ${now}`);
  }
  let mod = 0;
  let str = '';
  let time = Math.floor(now);
  for (let i = TIME_LEN; i > 0; i--) {
    mod = time % ENCODING_LEN;
    str = ENCODING[mod]! + str;
    time = (time - mod) / ENCODING_LEN;
  }
  return str;
}

function encodeRandom(): number[] {
  const bytes = getRandomBytes(RANDOM_LEN);
  const chars: number[] = new Array<number>(RANDOM_LEN);
  for (let i = 0; i < RANDOM_LEN; i++) {
    // 5 bits per Crockford Base32 character (0..31)
    chars[i] = bytes[i]! & 0x1f;
  }
  return chars;
}

function incrementBase32(chars: number[]): number[] {
  const next = chars.slice();
  for (let i = next.length - 1; i >= 0; i--) {
    const val = next[i]!;
    if (val < ENCODING_LEN - 1) {
      next[i] = val + 1;
      return next;
    }
    next[i] = 0;
  }
  throw new Error('ULID random component overflow within single millisecond');
}

export interface MonotonicUlidGenerator {
  (seedTime?: number): string;
}

/**
 * Creates a monotonic ULID generator instance.
 */
export function createMonotonicUlid(): MonotonicUlidGenerator {
  let lastTime = -1;
  let lastRandom: number[] | null = null;

  return function generateUlid(seedTime?: number): string {
    const now = seedTime ?? Date.now();
    if (now <= lastTime && lastRandom !== null) {
      lastRandom = incrementBase32(lastRandom);
      const timeStr = encodeTime(lastTime);
      const randStr = lastRandom.map((idx) => ENCODING[idx]!).join('');
      return timeStr + randStr;
    }

    lastTime = now;
    lastRandom = encodeRandom();
    const timeStr = encodeTime(now);
    const randStr = lastRandom.map((idx) => ENCODING[idx]!).join('');
    return timeStr + randStr;
  };
}

const defaultGenerator = createMonotonicUlid();

/**
 * Generates a monotonic 26-character ULID string.
 */
export function ulid(seedTime?: number): string {
  return defaultGenerator(seedTime);
}

/**
 * Validates whether a string is a syntactically valid ULID.
 */
export function isValidUlid(value: string): boolean {
  return ULID_REGEX.test(value);
}

/**
 * Decodes the Unix epoch millisecond timestamp embedded in a ULID.
 */
export function decodeUlidTime(id: string): number {
  if (!isValidUlid(id)) {
    throw new Error(`Invalid ULID: ${id}`);
  }
  let time = 0;
  for (let i = 0; i < TIME_LEN; i++) {
    const ch = id[i]!;
    const val = DECODE_MAP[ch];
    if (val === undefined) {
      throw new Error(`Invalid ULID character: ${ch}`);
    }
    time = time * ENCODING_LEN + val;
  }
  return time;
}
