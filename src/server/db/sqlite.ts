/**
 * Bun SQLite adapter.
 *
 * Implements the same async `Db` interface as the D1 adapter so the test suite,
 * local scripts and the Bun server exercise the exact same repositories and
 * migrations as the Cloudflare Worker. The Worker bundle never imports this
 * module (it uses D1), so `bun:sqlite` stays out of the Workers bundle.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import type { Db, DbStatement, SqlStatement } from './client';

class SqliteStatement<T> implements DbStatement<T> {
  constructor(
    private readonly database: Database,
    private readonly sql: string,
  ) {}

  get(...params: unknown[]): Promise<T | null> {
    const row = this.database.query(this.sql).get(...(params as unknown as SQLQueryBindings[])) as T | null;
    return Promise.resolve(row ?? null);
  }

  all(...params: unknown[]): Promise<T[]> {
    return Promise.resolve(this.database.query(this.sql).all(...(params as unknown as SQLQueryBindings[])) as T[]);
  }

  run(...params: unknown[]): Promise<{ changes: number; lastInsertRowid: number }> {
    const result = this.database.query(this.sql).run(...(params as unknown as SQLQueryBindings[]));
    return Promise.resolve({ changes: result.changes, lastInsertRowid: Number(result.lastInsertRowid) });
  }
}

class SqliteDb implements Db {
  constructor(private readonly database: Database) {}

  query<T = unknown>(sql: string): DbStatement<T> {
    return new SqliteStatement<T>(this.database, sql);
  }

  /**
   * Statements run synchronously between BEGIN and COMMIT, so no other request
   * can interleave a write into this transaction: there is no await inside the
   * critical section. IMMEDIATE takes the write lock up front, which turns a
   * concurrent writer into a bounded wait rather than a late failure.
   */
  batch(statements: SqlStatement[]): Promise<void> {
    if (statements.length === 0) return Promise.resolve();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      for (const statement of statements) {
        const query = this.database.query(statement.sql);
        if (statement.params && statement.params.length > 0) {
          query.run(...(statement.params as unknown as SQLQueryBindings[]));
        } else {
          query.run();
        }
      }
      this.database.exec('COMMIT');
      return Promise.resolve();
    } catch (error) {
      this.database.exec('ROLLBACK');
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  close(): void {
    this.database.close();
  }
}

export function openSqliteDatabase(path: string): Db {
  // A fresh checkout has no `data/` directory (it is gitignored), so creating
  // the file would fail before the schema could run.
  if (path !== ':memory:' && !path.startsWith('file:')) {
    mkdirSync(dirname(path), { recursive: true });
  }
  const database = new Database(path);
  database.exec('PRAGMA foreign_keys = ON');
  return new SqliteDb(database);
}
