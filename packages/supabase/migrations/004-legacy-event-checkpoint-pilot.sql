-- Install after 003 on a host with the default PostgreSQL Event tables in public.
-- Lock and transfer one existing delivery. This table scopes the import to its original wait.
create table ontahi_checkpoint.transferred_events (
  execution_id text not null references ontahi_checkpoint.executions(id),
  wait_id text not null,
  occurrence_id text not null,
  delivery_id text not null unique,
  event jsonb not null,
  primary key (execution_id, wait_id, occurrence_id),
  unique (execution_id, wait_id)
);

-- Keep the same one-consumption key and referential integrity for both Event sources.
alter table ontahi_checkpoint.consumed_events
  drop constraint consumed_events_occurrence_id_fkey,
  add column transferred_occurrence_id text,
  add column retained_occurrence_id text generated always as (
    case when transferred_occurrence_id is null then occurrence_id end
  ) stored references ontahi_checkpoint.events(id),
  add check (transferred_occurrence_id is null or transferred_occurrence_id = occurrence_id),
  add foreign key (execution_id, wait_id, transferred_occurrence_id)
    references ontahi_checkpoint.transferred_events(execution_id, wait_id, occurrence_id);

revoke all on ontahi_checkpoint.transferred_events from public;
grant select on ontahi_checkpoint.transferred_events to ontahi_checkpoint_worker;

create or replace function ontahi_checkpoint.next_event(execution_id text, pending jsonb)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select event.event
  from (
    select imported.occurrence_id as id, imported.event, 0::bigint as sequence
    from ontahi_checkpoint.transferred_events as imported
    where imported.execution_id = next_event.execution_id and imported.wait_id = pending ->> 'id'
    union all
    select retained.id, retained.event, retained.sequence
    from ontahi_checkpoint.events as retained
  ) as event
  where event.event ->> 'eventId' = pending ->> 'eventId'
    and event.event -> 'eventVersion' = pending -> 'eventVersion'
    and not exists (
      select 1 from jsonb_each(coalesce(pending -> 'correlation', '{}'::jsonb)) as required
      where (event.event -> 'correlation' -> required.key) is distinct from required.value
    )
    and not exists (
      select 1 from ontahi_checkpoint.consumed_events as consumed
      where consumed.execution_id = next_event.execution_id
        and consumed.wait_id = pending ->> 'id'
        and consumed.occurrence_id = event.id
    )
  order by event.sequence
  limit 1;
$$;

create or replace function public.ontahi_claim_checkpoint(execution_id text, worker_id text)
returns jsonb
language plpgsql volatile security invoker set search_path = ''
as $$
declare
  execution ontahi_checkpoint.executions%rowtype;
  pending jsonb;
  occurrence jsonb;
  original_delivery_id text;
  checkpoint jsonb;
  next_epoch integer;
  deadline timestamptz;
begin
  if coalesce(length(btrim(worker_id)), 0) = 0 then
    raise exception 'Worker ID is required' using errcode = '22023';
  end if;
  select candidate.* into execution
  from ontahi_checkpoint.executions as candidate
  where candidate.id = execution_id
    and candidate.status in ('queued', 'running', 'waiting')
    and (candidate.lease_until is null or candidate.lease_until <= clock_timestamp())
  for update;
  if not found then return null; end if;

  next_epoch := execution.epoch + 1;
  deadline := clock_timestamp() + interval '30 seconds';
  if execution.status = 'waiting' and (execution.source -> 'checkpoint') ? 'timer' then
    checkpoint := execution.source -> 'checkpoint';
    if not ontahi_checkpoint.timer_due(checkpoint -> 'timer', extract(epoch from clock_timestamp()) * 1000)
    then return null; end if;
    execution.status := 'running';
    execution.source := execution.source || jsonb_build_object(
      'status', execution.status,
      'checkpoint', (checkpoint - 'timer') || jsonb_build_object('timerResume', true)
    );
  elsif execution.status = 'waiting' then
    pending := execution.source #> '{checkpoint,eventWait}';
    occurrence := ontahi_checkpoint.next_event(execution.id, pending);
    if occurrence is null then return null; end if;
    select imported.delivery_id into original_delivery_id
      from ontahi_checkpoint.transferred_events as imported
     where imported.execution_id = execution.id and imported.wait_id = pending ->> 'id'
       and imported.occurrence_id = occurrence ->> 'occurrenceId';
    checkpoint := jsonb_build_object(
      'version', 1,
      'state', execution.source #> '{checkpoint,state}',
      'eventOccurrence', occurrence,
      'eventSettled', true,
      'eventResume', jsonb_build_object(
        'kind', 'event', 'waitId', pending ->> 'id',
        'eventId', occurrence ->> 'eventId', 'eventVersion', occurrence -> 'eventVersion',
        'occurrenceId', occurrence ->> 'occurrenceId', 'occurredAt', occurrence ->> 'occurredAt',
        'deliveryId', coalesce(original_delivery_id,
          jsonb_build_array(execution.id, pending ->> 'id', occurrence ->> 'occurrenceId')::text),
        'subscriptionId', 'task:' || execution.task_id || ':' || execution.run_id || ':event-wait:' || (pending ->> 'id'),
        'attempt', 1, 'claimId', gen_random_uuid()::text, 'consumerId', worker_id,
        'leaseExpiresAt', deadline
      )
    );
    insert into ontahi_checkpoint.consumed_events (
      execution_id, wait_id, occurrence_id, transferred_occurrence_id
    ) values (
      execution.id, pending ->> 'id', occurrence ->> 'occurrenceId',
      case when original_delivery_id is not null then occurrence ->> 'occurrenceId' end
    );
    execution.status := 'running';
    execution.source := execution.source || jsonb_build_object('status', execution.status, 'checkpoint', checkpoint);
  end if;
  update ontahi_checkpoint.executions as candidate
     set owner = worker_id, epoch = next_epoch, lease_until = deadline,
         status = execution.status,
         source = execution.source || jsonb_build_object('updatedAt', clock_timestamp())
   where candidate.id = execution.id;
  return jsonb_build_object('lease', jsonb_build_object('id', execution.id, 'epoch', next_epoch));
end;
$$;

create function ontahi_checkpoint.transfer_legacy_event(
  target_execution_id text, legacy_subscription_id text, pending jsonb
)
returns void
language plpgsql volatile security invoker set search_path = ''
as $$
declare
  delivery public.ontahi_event_deliveries%rowtype;
  occurrence public.ontahi_event_occurrences%rowtype;
begin
  -- Serialize with acceptance and subscription registration in the default PostgreSQL Event runtime.
  perform pg_advisory_xact_lock(hashtext(
    'ontahi.events:ontahi_event_occurrences:ontahi_event_subscriptions:ontahi_event_deliveries'
  ));
  perform 1 from public.ontahi_event_subscriptions as subscription
   where subscription.subscription_id = legacy_subscription_id and subscription.active
     and subscription.event_id = pending ->> 'eventId'
     and to_jsonb(subscription.event_version) = pending -> 'eventVersion'
     and subscription.correlation = coalesce(pending -> 'correlation', '{}'::jsonb)
   for update;
  if not found then
    raise exception 'Pilot requires an active matching legacy Event subscription' using errcode = '55000';
  end if;

  -- A legacy claim that wins the lock first aborts the migration.
  begin
    select candidate.* into strict delivery from public.ontahi_event_deliveries as candidate
     where candidate.subscription_id = legacy_subscription_id
     for update;
  exception
    when no_data_found or too_many_rows then
      raise exception 'Pilot requires exactly one legacy Event delivery' using errcode = '55000';
  end;
  if delivery.state <> 'pending' or delivery.attempt <> 0 or delivery.available_at > clock_timestamp()
  then
    raise exception 'Pilot requires a ready, never-claimed Event delivery' using errcode = '55000';
  end if;

  select accepted.* into strict occurrence from public.ontahi_event_occurrences as accepted
   where accepted.occurrence_id = delivery.occurrence_id;
  if occurrence.event_id is distinct from pending ->> 'eventId'
     or to_jsonb(occurrence.event_version) is distinct from pending -> 'eventVersion'
     or exists (
       select 1 from jsonb_each(coalesce(pending -> 'correlation', '{}'::jsonb)) as required
       where (occurrence.correlation -> required.key) is distinct from required.value
     )
  then
    raise exception 'Legacy Event occurrence does not match the checkpoint' using errcode = '55000';
  end if;

  insert into ontahi_checkpoint.transferred_events (execution_id, wait_id, occurrence_id, delivery_id, event)
  values (
    target_execution_id, pending ->> 'id', occurrence.occurrence_id, delivery.delivery_id,
    jsonb_build_object(
      'kind', 'event-occurrence', 'occurrenceId', occurrence.occurrence_id,
      'eventId', occurrence.event_id, 'eventVersion', occurrence.event_version,
      'occurredAt', to_char(occurrence.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'payload', occurrence.payload
    )
    || case when occurrence.correlation is null then '{}'::jsonb
            else jsonb_build_object('correlation', occurrence.correlation) end
    || case when occurrence.causation is null then '{}'::jsonb
            else jsonb_build_object('causation', occurrence.causation) end
  );
  -- Retire the legacy delivery without acknowledging it. Only the new claim records consumption.
  update public.ontahi_event_deliveries as candidate
     set state = 'failed', failed_at = clock_timestamp(), failure_reason = 'ontahi-checkpoint-transfer'
   where candidate.delivery_id = delivery.delivery_id;
  update public.ontahi_event_subscriptions as subscription set active = false
   where subscription.subscription_id = legacy_subscription_id;
end;
$$;

revoke all on function ontahi_checkpoint.transfer_legacy_event(text, text, jsonb) from public;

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
     or not (legacy.checkpoint ?| array['interaction', 'eventWait'])
     or legacy.checkpoint ?| array['eventOccurrence', 'eventResume', 'eventSettled', 'timerResume']
  then
    raise exception 'Pilot requires a parked legacy Interaction or Event without an execution lease'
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
