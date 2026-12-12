export type SqliteEventDatabase = {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...parameters: (string | number | null)[]): unknown;
    all(...parameters: (string | number | null)[]): unknown[];
    run(...parameters: (string | number | null)[]): { changes: number | bigint };
  };
};

export const initializeEventSchema = (database: SqliteEventDatabase) =>
  database.exec(`
    CREATE TABLE IF NOT EXISTS ontahi_event_occurrences (
      sequence INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      event_id TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version > 0),
      correlation TEXT NOT NULL CHECK (json_valid(correlation)),
      occurrence TEXT NOT NULL CHECK (json_valid(occurrence))
    );
    CREATE INDEX IF NOT EXISTS ontahi_events_by_type
      ON ontahi_event_occurrences (event_id, version, sequence);
    CREATE TABLE IF NOT EXISTS ontahi_event_subscriptions (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version > 0),
      correlation TEXT NOT NULL CHECK (json_valid(correlation)),
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS ontahi_event_subscriptions_by_type
      ON ontahi_event_subscriptions (event_id, version, active);
    CREATE TABLE IF NOT EXISTS ontahi_event_deliveries (
      id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES ontahi_event_subscriptions(id),
      occurrence_sequence INTEGER NOT NULL REFERENCES ontahi_event_occurrences(sequence),
      state TEXT NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending', 'claimed', 'acknowledged', 'failed')),
      attempt INTEGER NOT NULL DEFAULT 0,
      claim_id TEXT,
      consumer_id TEXT,
      lease_expires_at INTEGER,
      created_at INTEGER NOT NULL,
      available_at INTEGER NOT NULL,
      acknowledged_at INTEGER,
      failed_at INTEGER,
      failure_reason TEXT,
      UNIQUE (subscription_id, occurrence_sequence)
    );
  `);
