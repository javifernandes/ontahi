-- Install after 001-checkpoint-worker.sql on a host with the documented legacy public.task_runs.
create role ontahi_checkpoint_migrator nologin;
alter table public.task_runs add column ontahi_checkpoint_migrated boolean not null default false;

-- Only the migration owner may retire a row. Everybody, including the old worker,
-- sees the same tombstone after a concurrent update has acquired the row lock.
create function ontahi_checkpoint.guard_legacy_task_run()
returns trigger
language plpgsql volatile security invoker set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' and old.ontahi_checkpoint_migrated then
    raise exception 'The legacy Task run has moved to checkpoint storage' using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.ontahi_checkpoint_migrated and current_user <> tg_argv[0] then
    raise exception 'Only the migration owner may retire a legacy Task run' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function ontahi_checkpoint.guard_legacy_task_run() from public;
do $$
begin
  execute format(
    'create trigger ontahi_checkpoint_guard_legacy
       before insert or update or delete on public.task_runs
       for each row execute function ontahi_checkpoint.guard_legacy_task_run(%L)',
    current_user
  );
end;
$$;

create function public.ontahi_migrate_legacy_checkpoint(task_id text, run_id text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  legacy public.task_runs%rowtype;
  execution_id text;
  migration_time timestamptz;
  source jsonb;
begin
  select run.* into legacy
    from public.task_runs as run
   where run.task_id = ontahi_migrate_legacy_checkpoint.task_id
     and run.run_id = ontahi_migrate_legacy_checkpoint.run_id
   for update;
  if not found then return null; end if;
  if legacy.ontahi_checkpoint_migrated then
    return jsonb_build_object('taskId', legacy.task_id, 'runId', legacy.run_id);
  end if;
  if legacy.status <> 'waiting'
     or legacy.runtime ->> 'name' is distinct from 'deferred-worker'
     or (legacy.runtime ? 'executionLease') is distinct from false
     or not ontahi_checkpoint.valid_checkpoint(legacy.checkpoint, true)
     or not (legacy.checkpoint ?| array['interaction', 'eventWait', 'timer'])
     or legacy.checkpoint ?| array['eventOccurrence', 'eventResume', 'eventSettled', 'timerResume']
  then
    raise exception 'Pilot requires a parked legacy Interaction, Event, or Timer without an execution lease'
      using errcode = '55000';
  end if;

  execution_id := '[' || to_json(legacy.task_id)::text || ',' || to_json(legacy.run_id)::text || ']';
  migration_time := clock_timestamp();
  source := jsonb_build_object(
    'taskId', legacy.task_id, 'runId', legacy.run_id, 'status', legacy.status,
    'input', legacy.input, 'trigger', legacy.trigger, 'subject', legacy.subject,
    'runtime', legacy.runtime, 'progress', legacy.progress, 'checkpoint', legacy.checkpoint,
    'result', legacy.result, 'executionMetadata', legacy.execution_metadata, 'error', legacy.error,
    'createdAt', legacy.created_at, 'startedAt', legacy.started_at,
    'updatedAt', migration_time, 'completedAt', legacy.completed_at
  );
  -- Omit absent optional fields without stripping nulls inside business data.
  select jsonb_object_agg(field.key, field.value) into source
    from jsonb_each(source) as field where field.value <> 'null'::jsonb;
  insert into ontahi_checkpoint.executions (id, task_id, run_id, status, source, created_at)
  values (execution_id, legacy.task_id, legacy.run_id, legacy.status, source, legacy.created_at);

  if legacy.checkpoint ? 'eventWait' then
    if to_regprocedure('ontahi_checkpoint.transfer_legacy_event(text,text,jsonb)') is null then
      raise exception 'Install the legacy Event transfer migration before transferring an Event'
        using errcode = '55000';
    end if;
    perform ontahi_checkpoint.transfer_legacy_event(
      execution_id,
      'task:' || legacy.task_id || ':' || legacy.run_id || ':event-wait:' || (legacy.checkpoint #>> '{eventWait,id}'),
      legacy.checkpoint -> 'eventWait'
    );
  end if;

  update public.task_runs as run
     set status = 'cancelled', checkpoint = null, ontahi_checkpoint_migrated = true,
         updated_at = migration_time, completed_at = migration_time
   where run.task_id = legacy.task_id and run.run_id = legacy.run_id;
  return jsonb_build_object('taskId', legacy.task_id, 'runId', legacy.run_id);
end;
$$;

revoke all on function public.ontahi_migrate_legacy_checkpoint(text, text) from public;
do $$
declare
  role_name text;
begin
  for role_name in
    select rolname from pg_catalog.pg_roles where rolname in ('anon', 'authenticated', 'service_role')
  loop
    execute format(
      'revoke all on function public.ontahi_migrate_legacy_checkpoint(text, text) from %I',
      role_name
    );
  end loop;
end;
$$;
grant usage on schema public to ontahi_checkpoint_migrator;
grant execute on function public.ontahi_migrate_legacy_checkpoint(text, text)
  to ontahi_checkpoint_migrator;
