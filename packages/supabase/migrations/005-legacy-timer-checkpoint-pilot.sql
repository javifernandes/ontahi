-- Install after 003, or after 004 if the host is also transferring legacy Events.
-- Preserve the original timer instant and let the target claim check the database clock.

create or replace function public.ontahi_migrate_legacy_checkpoint(task_id text, run_id text)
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
