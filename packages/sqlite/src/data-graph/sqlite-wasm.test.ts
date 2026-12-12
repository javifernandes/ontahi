import { expect, it, vi } from 'vitest';

import { sqliteDatabaseFromWasm } from './sqlite-wasm.js';

it('forwards bound statements to the OO1 connection and preserves affected row counts', () => {
  const rows = [{ id: 'note', text: 'Updated' }];
  const connection = {
    exec: vi.fn(),
    selectObjects: vi.fn(() => rows),
    changes: vi.fn(() => 1),
  };
  const database = sqliteDatabaseFromWasm(connection);
  database.exec('BEGIN IMMEDIATE');
  expect(connection.exec).toHaveBeenLastCalledWith({ sql: 'BEGIN IMMEDIATE' });

  const read = 'SELECT id, text FROM notes WHERE id = ?';
  expect(database.prepare(read).all('note')).toEqual(rows);
  expect(connection.selectObjects).toHaveBeenCalledWith(read, ['note']);

  const update = 'UPDATE notes SET text = ? WHERE id = ?';
  expect(database.prepare(update).run('Updated', 'note')).toEqual({ changes: 1 });
  expect(connection.exec).toHaveBeenLastCalledWith({ sql: update, bind: ['Updated', 'note'] });
});
