/**
 * Hybrid Logical Clock (HLC) implementation for PROJECT NEXUS.
 * Format: `<isoMs>-<counterHex>-<deviceId>`
 * Example: `2026-12-12T13:35:00.123Z-0000-01JEXXXXXXXXXXXXXXXX`
 *
 * Fixed-width UTC ISO-8601 milliseconds (24 chars) + 4-char zero-padded uppercase hex counter
 * guarantees strict lexicographical sorting in SQLite `ORDER BY hlc ASC`.
 */

export interface HlcState {
  /** Physical wall-clock timestamp in Unix milliseconds */
  ts: number;
  /** Logical counter (0..65535) for causal ordering within the same millisecond */
  counter: number;
  /** Originating device identifier */
  deviceId: string;
}

const MAX_COUNTER = 0xffff;
const MAX_DRIFT_MS = 60_000; // 60s max future clock drift protection
const HLC_REGEX =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)-([0-9A-F]{4})-(.+)$/;

/**
 * Packs an HLC state into a lexicographically sortable string: `<isoMs>-<counterHex>-<deviceId>`.
 */
export function packHlc(state: HlcState): string {
  if (!Number.isFinite(state.ts) || state.ts < 0) {
    throw new RangeError(`Invalid HLC timestamp: ${state.ts}`);
  }
  if (!Number.isInteger(state.counter) || state.counter < 0 || state.counter > MAX_COUNTER) {
    throw new RangeError(`HLC counter out of range (0..${MAX_COUNTER}): ${state.counter}`);
  }
  if (!state.deviceId || state.deviceId.trim().length === 0) {
    throw new Error('HLC deviceId must be non-empty');
  }
  const isoMs = new Date(state.ts).toISOString();
  const counterHex = state.counter.toString(16).toUpperCase().padStart(4, '0');
  return `${isoMs}-${counterHex}-${state.deviceId}`;
}

/**
 * Unpacks an HLC string into its structured components.
 */
export function unpackHlc(hlc: string): HlcState {
  const match = HLC_REGEX.exec(hlc);
  if (!match) {
    throw new Error(`Invalid HLC string: ${hlc}`);
  }
  const isoMs = match[1]!;
  const counterHex = match[2]!;
  const deviceId = match[3]!;
  const ts = Date.parse(isoMs);
  if (Number.isNaN(ts)) {
    throw new Error(`Invalid ISO timestamp in HLC: ${isoMs}`);
  }
  const counter = Number.parseInt(counterHex, 16);
  return { ts, counter, deviceId };
}

/**
 * Advances a local HLC state for a new local write event.
 */
export function tickHlc(current: HlcState, nowMs: number = Date.now()): HlcState {
  if (nowMs > current.ts) {
    return {
      ts: nowMs,
      counter: 0,
      deviceId: current.deviceId,
    };
  }
  if (current.counter >= MAX_COUNTER) {
    // Advance physical clock by 1ms to avoid counter overflow
    return {
      ts: current.ts + 1,
      counter: 0,
      deviceId: current.deviceId,
    };
  }
  return {
    ts: current.ts,
    counter: current.counter + 1,
    deviceId: current.deviceId,
  };
}

/**
 * Merges a remote HLC timestamp into the local HLC state (for P2P/LAN sync).
 */
export function receiveHlc(
  local: HlcState,
  remote: HlcState | string,
  nowMs: number = Date.now(),
  maxDriftMs: number = MAX_DRIFT_MS,
): HlcState {
  const remoteState = typeof remote === 'string' ? unpackHlc(remote) : remote;

  if (remoteState.ts - nowMs > maxDriftMs) {
    throw new Error(
      `Remote HLC timestamp exceeds max drift (${maxDriftMs}ms): remote=${remoteState.ts}, now=${nowMs}`,
    );
  }

  const nextTs = Math.max(local.ts, remoteState.ts, nowMs);
  let nextCounter = 0;

  if (nextTs === local.ts && nextTs === remoteState.ts) {
    nextCounter = Math.max(local.counter, remoteState.counter) + 1;
  } else if (nextTs === local.ts) {
    nextCounter = local.counter + 1;
  } else if (nextTs === remoteState.ts) {
    nextCounter = remoteState.counter + 1;
  } else {
    nextCounter = 0;
  }

  if (nextCounter > MAX_COUNTER) {
    return {
      ts: nextTs + 1,
      counter: 0,
      deviceId: local.deviceId,
    };
  }

  return {
    ts: nextTs,
    counter: nextCounter,
    deviceId: local.deviceId,
  };
}

/**
 * Compares two packed HLC strings or HlcState objects.
 * Returns -1 if a < b, 0 if a === b, 1 if a > b.
 */
export function compareHlc(a: string | HlcState, b: string | HlcState): -1 | 0 | 1 {
  const aStr = typeof a === 'string' ? a : packHlc(a);
  const bStr = typeof b === 'string' ? b : packHlc(b);
  if (aStr < bStr) return -1;
  if (aStr > bStr) return 1;
  return 0;
}

/**
 * Stateful Hybrid Logical Clock instance bound to a specific deviceId.
 */
export class HlcClock {
  private state: HlcState;

  constructor(deviceId: string, initialTs: number = 0, initialCounter: number = 0) {
    if (!deviceId || deviceId.trim().length === 0) {
      throw new Error('HlcClock requires a non-empty deviceId');
    }
    this.state = {
      ts: initialTs,
      counter: initialCounter,
      deviceId,
    };
  }

  get deviceId(): string {
    return this.state.deviceId;
  }

  /** Returns the current HLC state snapshot. */
  current(): HlcState {
    return { ...this.state };
  }

  /** Returns the packed string of the current state (or ticks if uninitialized). */
  pack(): string {
    return packHlc(this.state);
  }

  /** Advances the clock for a local write and returns the packed HLC string. */
  tick(nowMs?: number): string {
    this.state = tickHlc(this.state, nowMs);
    return packHlc(this.state);
  }

  /** Merges a remote HLC and returns the updated packed HLC string. */
  receive(remote: string | HlcState, nowMs?: number, maxDriftMs?: number): string {
    this.state = receiveHlc(this.state, remote, nowMs, maxDriftMs);
    return packHlc(this.state);
  }

  /** Seeds the clock from the latest stored HLC in change_journal (if any). */
  seedFrom(latestHlc: string | null): void {
    if (!latestHlc) return;
    const parsed = unpackHlc(latestHlc);
    if (
      parsed.ts > this.state.ts ||
      (parsed.ts === this.state.ts && parsed.counter > this.state.counter)
    ) {
      this.state = {
        ts: parsed.ts,
        counter: parsed.counter,
        deviceId: this.state.deviceId,
      };
    }
  }
}

export const hlc = {
  pack: packHlc,
  unpack: unpackHlc,
  tick: tickHlc,
  receive: receiveHlc,
  compare: compareHlc,
};
