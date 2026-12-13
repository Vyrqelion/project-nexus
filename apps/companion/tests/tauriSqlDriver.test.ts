import { describe, expect, it } from 'vitest';
import {
  BLOB_ENVELOPE_KEY,
  deserializeSqlRow,
  serializeSqlParam,
  TauriSqlDriver,
  type TauriInvokeFn,
} from '../src/db/tauriSqlDriver';

describe('TauriSqlDriver', () => {
  it('serializes booleans and Uint8Array BLOB parameters and decodes BLOB rows deterministically', async () => {
    const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
    const bytes = new Uint8Array([10, 20, 30, 255]);
    const expectedEnvelope = serializeSqlParam(bytes);

    const mockInvoke: TauriInvokeFn = async (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === 'nexus_sql_run') {
        return { changes: 1, lastInsertRowid: 42 } as never;
      }
      if (cmd === 'nexus_sql_query') {
        return [{ id: 'row-1', active: 1, payload: expectedEnvelope }] as never;
      }
      return undefined as never;
    };

    const driver = new TauriSqlDriver(mockInvoke);
    const runRes = await driver.run(
      'INSERT INTO test (id, active, payload) VALUES (?, ?, ?)',
      ['row-1', true, bytes],
    );
    expect(runRes.changes).toBe(1);
    expect(runRes.lastInsertRowid).toBe(42);
    expect(calls[0]?.args?.params).toEqual(['row-1', 1, expectedEnvelope]);

    const row = await driver.getFirst<{ id: string; active: number; payload: Uint8Array }>(
      'SELECT * FROM test WHERE id = ?',
      ['row-1'],
    );
    expect(row?.id).toBe('row-1');
    expect(row?.payload).toBeInstanceOf(Uint8Array);
    expect(Array.from(row?.payload ?? [])).toEqual([10, 20, 30, 255]);

    const decoded = deserializeSqlRow({ bin: { [BLOB_ENVELOPE_KEY]: 'AQID' } });
    expect(Array.from(decoded.bin as Uint8Array)).toEqual([1, 2, 3]);
  });

  it('queues overlapping top-level transactions strictly FIFO without interleaving', async () => {
    const trace: string[] = [];
    const mockInvoke: TauriInvokeFn = async (cmd, args) => {
      if (cmd === 'nexus_sql_tx_begin') trace.push('BEGIN');
      else if (cmd === 'nexus_sql_tx_commit') trace.push('COMMIT');
      else if (cmd === 'nexus_sql_tx_rollback') trace.push('ROLLBACK');
      else if (cmd === 'nexus_sql_run') trace.push(String(args?.sql));
      return { changes: 1, lastInsertRowid: 1 } as never;
    };

    const driver = new TauriSqlDriver(mockInvoke);

    const tx1 = driver.withTransaction(async (tx) => {
      await tx.run('TX1_STEP_1');
      await new Promise((r) => setTimeout(r, 15));
      await tx.run('TX1_STEP_2');
      return 'tx1-done';
    });

    const tx2 = driver.withTransaction(async (tx) => {
      await tx.run('TX2_STEP_1');
      return 'tx2-done';
    });

    const [r1, r2] = await Promise.all([tx1, tx2]);
    expect(r1).toBe('tx1-done');
    expect(r2).toBe('tx2-done');
    expect(trace).toEqual([
      'BEGIN',
      'TX1_STEP_1',
      'TX1_STEP_2',
      'COMMIT',
      'BEGIN',
      'TX2_STEP_1',
      'COMMIT',
    ]);
  });

  it('supports nested SAVEPOINT transactions and rolls back cleanly on error', async () => {
    const trace: string[] = [];
    const mockInvoke: TauriInvokeFn = async (cmd, args) => {
      if (cmd === 'nexus_sql_tx_begin') trace.push('BEGIN');
      else if (cmd === 'nexus_sql_tx_commit') trace.push('COMMIT');
      else if (cmd === 'nexus_sql_tx_rollback') trace.push('ROLLBACK');
      else if (cmd === 'nexus_sql_exec') trace.push(String(args?.sql));
      else if (cmd === 'nexus_sql_run') {
        trace.push(String(args?.sql));
        if (args?.sql === 'FAIL_SQL') {
          throw new Error('UNIQUE constraint failed');
        }
      }
      return { changes: 1, lastInsertRowid: 1 } as never;
    };

    const driver = new TauriSqlDriver(mockInvoke);

    await expect(
      driver.withTransaction(async (outer) => {
        await outer.run('OUTER_INSERT');
        await outer.withTransaction(async (inner) => {
          await inner.run('INNER_INSERT');
          await inner.run('FAIL_SQL');
        });
      }),
    ).rejects.toThrow('UNIQUE constraint failed');

    expect(trace).toEqual([
      'BEGIN',
      'OUTER_INSERT',
      'SAVEPOINT nexus_sp_1',
      'INNER_INSERT',
      'FAIL_SQL',
      'ROLLBACK TO SAVEPOINT nexus_sp_1',
      'RELEASE SAVEPOINT nexus_sp_1',
      'ROLLBACK',
    ]);
  });
});
