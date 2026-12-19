import type { Pool } from 'pg';

export const failPostgresEventConsumption = async (faultPool: Pick<Pool, 'query'>) => {
  await faultPool.query(`
    CREATE FUNCTION fail_event_consumption() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM ontahi_event_deliveries
         WHERE subscription_id = NEW.subscription_id AND state = 'acknowledged'
      ) AND EXISTS (
        SELECT 1 FROM ontahi_task_executions
         WHERE status = 'running' AND source -> 'checkpoint' ->> 'eventSettled' = 'true'
      ) THEN
        RAISE EXCEPTION 'forced event consumption rollback';
      END IF;
      RETURN NEW;
    END
    $$;
    CREATE TRIGGER fail_event_consumption BEFORE UPDATE OF active ON ontahi_event_subscriptions
    FOR EACH ROW WHEN (NOT NEW.active) EXECUTE FUNCTION fail_event_consumption();
  `);
  return async () => {
    await faultPool.query(`
      DROP TRIGGER fail_event_consumption ON ontahi_event_subscriptions;
      DROP FUNCTION fail_event_consumption();
    `);
  };
};
