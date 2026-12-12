import { describe, expect, it } from 'vitest';
import {
  HlcClock,
  compareHlc,
  createMonotonicUlid,
  decodeUlidTime,
  isValidUlid,
  packHlc,
  receiveHlc,
  tickHlc,
  ulid,
  unpackHlc,
} from '../src/index';

describe('ULID generator', () => {
  it('generates valid 26-char Crockford Base32 ULIDs and decodes timestamps', () => {
    const now = Date.parse('2026-12-12T13:30:00.123Z');
    const id = ulid(now);
    expect(id).toHaveLength(26);
    expect(isValidUlid(id)).toBe(true);
    expect(decodeUlidTime(id)).toBe(now);
  });

  it('guarantees strict lexicographical monotonicity within the same millisecond', () => {
    const gen = createMonotonicUlid();
    const fixedTime = 1797082200000;
    const ids: string[] = [];
    for (let i = 0; i < 100; i++) {
      ids.push(gen(fixedTime));
    }
    for (let i = 1; i < ids.length; i++) {
      expect(ids[i]! > ids[i - 1]!).toBe(true);
    }
  });
});

describe('Hybrid Logical Clock (HLC)', () => {
  it('packs and unpacks <isoMs>-<counterHex>-<deviceId> cleanly', () => {
    const state = {
      ts: Date.parse('2026-12-12T13:35:00.456Z'),
      counter: 26,
      deviceId: 'dev-android-01',
    };
    const packed = packHlc(state);
    expect(packed).toBe('2026-12-12T13:35:00.456Z-001A-dev-android-01');
    expect(unpackHlc(packed)).toEqual(state);
  });

  it('produces strictly increasing lexicographical ticks even when wall clock stalls', () => {
    const clock = new HlcClock('dev-a');
    const fixedMs = Date.parse('2026-12-12T13:35:00.000Z');
    const t1 = clock.tick(fixedMs);
    const t2 = clock.tick(fixedMs);
    const t3 = clock.tick(fixedMs - 5000); // clock went backwards
    const t4 = clock.tick(fixedMs + 10);

    expect(compareHlc(t1, t2)).toBe(-1);
    expect(compareHlc(t2, t3)).toBe(-1);
    expect(compareHlc(t3, t4)).toBe(-1);
    expect(unpackHlc(t2).counter).toBe(1);
    expect(unpackHlc(t3).counter).toBe(2);
    expect(unpackHlc(t4).counter).toBe(0);
  });

  it('merges remote HLC timestamps and rejects excessive future drift', () => {
    const now = Date.parse('2026-12-12T13:35:00.000Z');
    const local = tickHlc({ ts: now, counter: 0, deviceId: 'dev-a' }, now);
    const remoteAhead = packHlc({ ts: now + 500, counter: 3, deviceId: 'dev-b' });

    const merged = receiveHlc(local, remoteAhead, now);
    expect(merged.ts).toBe(now + 500);
    expect(merged.counter).toBe(4);
    expect(merged.deviceId).toBe('dev-a');

    const remoteWayAhead = packHlc({ ts: now + 120_000, counter: 0, deviceId: 'dev-b' });
    expect(() => receiveHlc(local, remoteWayAhead, now)).toThrow(/exceeds max drift/);
  });
});
