-- Install once as a migration owner. Expose public through PostgREST, never ontahi_checkpoint.
create role ontahi_checkpoint_worker nologin;
create role ontahi_checkpoint_producer nologin;
create schema ontahi_checkpoint;
revoke all on schema ontahi_checkpoint from public;
grant usage on schema ontahi_checkpoint to ontahi_checkpoint_worker, ontahi_checkpoint_producer;

create table ontahi_checkpoint.executions (
  id text primary key,
  task_id text not null,
  run_id text not null,
  status text not null check (status in ('queued', 'running', 'waiting', 'completed', 'failed', 'cancelled')),
  source jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  owner text,
  epoch integer not null default 0,
  lease_until timestamptz,
  unique (task_id, run_id)
);

create index ontahi_checkpoint_runnable
  on ontahi_checkpoint.executions (task_id, created_at, id)
  where status in ('queued', 'running', 'waiting');

create table ontahi_checkpoint.events (
  sequence bigint generated always as identity primary key,
  id text not null unique,
  event jsonb not null
);

create table ontahi_checkpoint.consumed_events (
  execution_id text not null references ontahi_checkpoint.executions(id),
  wait_id text not null,
  occurrence_id text not null references ontahi_checkpoint.events(id),
  acknowledged_at timestamptz not null default clock_timestamp(),
  primary key (execution_id, wait_id, occurrence_id)
);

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

grant select, update on ontahi_checkpoint.executions to ontahi_checkpoint_worker;
grant select on ontahi_checkpoint.events to ontahi_checkpoint_worker;
grant select, insert on ontahi_checkpoint.consumed_events to ontahi_checkpoint_worker;
grant select, insert on ontahi_checkpoint.executions to ontahi_checkpoint_producer;
grant insert on ontahi_checkpoint.events to ontahi_checkpoint_producer;
grant usage on sequence ontahi_checkpoint.events_sequence_seq to ontahi_checkpoint_producer;

create function ontahi_checkpoint.valid_checkpoint(checkpoint jsonb, is_waiting boolean)
returns boolean
language sql immutable security invoker set search_path = ''
as $$
  select coalesce(
    jsonb_typeof(checkpoint) = 'object'
    and checkpoint -> 'version' = '1'::jsonb
    and jsonb_typeof(checkpoint #> '{state,step}') = 'string'
    and length(checkpoint #>> '{state,step}') > 0
    and case
    when not is_waiting then not (checkpoint ?| array['timer', 'interaction', 'eventWait'])
    when checkpoint ? 'timer' then
      not (checkpoint ?| array['interaction', 'eventWait', 'response'])
      and jsonb_typeof(checkpoint #> '{timer,dueAtMs}') = 'number'
      and (checkpoint #>> '{timer,dueAtMs}') ~ '^-?[0-9]{1,16}$'
      and (checkpoint #>> '{timer,dueAtMs}')::numeric between -8640000000000000 and 8640000000000000
    when checkpoint ? 'interaction' then
      not (checkpoint ?| array['eventWait', 'response'])
      and length(checkpoint #>> '{interaction,id}') > 0
      and checkpoint #>> '{interaction,kind}' in ('choice', 'input', 'approval')
    else
      checkpoint #>> '{eventWait,kind}' = 'event'
      and length(checkpoint #>> '{eventWait,id}') > 0
      and length(checkpoint #>> '{eventWait,eventId}') > 0
      and jsonb_typeof(checkpoint #> '{eventWait,eventVersion}') = 'number'
      and not ((checkpoint -> 'eventWait') ? 'timeoutAt')
      and jsonb_typeof(coalesce(checkpoint #> '{eventWait,correlation}', '{}'::jsonb)) = 'object'
    end,
    false
  );
$$;

-- All wait matching uses data already persisted by the producer or the worker.
create function ontahi_checkpoint.next_event(execution_id text, pending jsonb)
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

create function public.ontahi_enqueue_checkpoint(
  task_id text, run_id text, checkpoint jsonb, input jsonb default 'null'::jsonb
)
returns jsonb
language plpgsql volatile security invoker set search_path = ''
as $$
declare
  waiting boolean := coalesce(checkpoint ? 'eventWait', false);
  state text := case when waiting then 'waiting' else 'queued' end;
  execution_id text;
  created timestamptz := clock_timestamp();
begin
  if coalesce(length(btrim(task_id)), 0) = 0 or coalesce(length(btrim(run_id)), 0) = 0
    or not ontahi_checkpoint.valid_checkpoint(checkpoint, waiting)
    or checkpoint ? 'eventOccurrence' or checkpoint ? 'eventResume' or checkpoint ? 'eventSettled'
  then
    raise exception 'Invalid initial durable checkpoint' using errcode = '22023';
  end if;
  execution_id := '[' || to_json(task_id)::text || ',' || to_json(run_id)::text || ']';
  insert into ontahi_checkpoint.executions as execution (id, task_id, run_id, status, source, created_at)
  values (
    execution_id, task_id, run_id, state,
    jsonb_build_object(
      'taskId', task_id, 'runId', run_id, 'status', state, 'input', input,
      'runtime', jsonb_build_object('name', 'deferred-worker'),
      'trigger', jsonb_build_object('cause', 'system'), 'checkpoint', checkpoint,
      'createdAt', created, 'updatedAt', created
    ),
    created
  );
  return jsonb_build_object('taskId', task_id, 'runId', run_id);
end;
$$;

create function public.ontahi_publish_checkpoint_event(event jsonb)
returns jsonb
language plpgsql volatile security invoker set search_path = ''
as $$
begin
  if event ->> 'kind' is distinct from 'event-occurrence'
    or coalesce(length(btrim(event ->> 'occurrenceId')), 0) = 0
    or coalesce(length(btrim(event ->> 'eventId')), 0) = 0
    or jsonb_typeof(event -> 'eventVersion') is distinct from 'number'
    or (event ->> 'eventVersion') !~ '^[1-9][0-9]*$'
    or coalesce(length(btrim(event ->> 'occurredAt')), 0) = 0
    or not (event ? 'payload')
    or jsonb_typeof(coalesce(event -> 'correlation', '{}'::jsonb)) <> 'object'
  then
    raise exception 'Invalid retained Event occurrence' using errcode = '22023';
  end if;
  insert into ontahi_checkpoint.events (id, event) values (event ->> 'occurrenceId', event);
  return jsonb_build_object('occurrenceId', event ->> 'occurrenceId');
end;
$$;

create function ontahi_checkpoint.timer_now_ms()
returns numeric
language sql stable security invoker set search_path = ''
as $$
  select extract(epoch from statement_timestamp()) * 1000;
$$;

create function ontahi_checkpoint.timer_due(timer jsonb, current_time_ms numeric)
returns boolean
language sql immutable security invoker set search_path = ''
as $$
  select coalesce((timer ->> 'dueAtMs')::numeric <= current_time_ms, false);
$$;

create function public.ontahi_list_checkpoint_runs(task_ids text[], page_size integer)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('taskId', candidate.task_id, 'runId', candidate.run_id)
    order by candidate.created_at, candidate.id), '[]'::jsonb)
  from (
    select execution.task_id, execution.run_id, execution.created_at, execution.id
    from ontahi_checkpoint.executions as execution
    where execution.task_id = any(task_ids)
      and (execution.lease_until is null or execution.lease_until <= statement_timestamp())
      and (
        execution.status in ('queued', 'running') or
        (execution.status = 'waiting'
         and (
           ontahi_checkpoint.timer_due(execution.source #> '{checkpoint,timer}',
             ontahi_checkpoint.timer_now_ms())
           or ontahi_checkpoint.next_event(execution.id, execution.source #> '{checkpoint,eventWait}') is not null
         ))
      )
    order by execution.created_at, execution.id
    limit least(greatest(page_size, 0), 64)
  ) as candidate;
$$;

create function public.ontahi_claim_checkpoint(execution_id text, worker_id text)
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
    if not ontahi_checkpoint.timer_due(checkpoint -> 'timer', ontahi_checkpoint.timer_now_ms())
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
      ) || case when occurrence #>> '{causation,kind}' = 'ingress' then
        jsonb_build_object('ingress', jsonb_strip_nulls(jsonb_build_object(
          'provider', occurrence #> '{causation,provider}',
          'receivedAt', occurrence #> '{causation,receivedAt}',
          'event', nullif(occurrence #>> '{causation,event}', ''),
          'deliveryId', nullif(occurrence #>> '{causation,deliveryId}', '')
        )))
      else '{}'::jsonb end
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

create function public.ontahi_load_checkpoint(execution_id text, worker_id text, expected_epoch integer)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select execution.source
  from ontahi_checkpoint.executions as execution
  where execution.id = execution_id and execution.owner = worker_id
    and execution.epoch = expected_epoch and execution.lease_until > statement_timestamp();
$$;

create function public.ontahi_renew_checkpoint(execution_id text, worker_id text, expected_epoch integer)
returns jsonb
language sql volatile security invoker set search_path = ''
as $$
  update ontahi_checkpoint.executions as execution
  set lease_until = greatest(execution.lease_until, clock_timestamp() + interval '30 seconds')
  where execution.id = execution_id and execution.owner = worker_id
    and execution.epoch = expected_epoch and execution.lease_until > clock_timestamp()
  returning jsonb_build_object('epoch', execution.epoch);
$$;

create function public.ontahi_write_checkpoint(
  execution_id text, worker_id text, expected_epoch integer, changes jsonb
)
returns jsonb
language plpgsql volatile security invoker set search_path = ''
as $$
declare
  execution ontahi_checkpoint.executions%rowtype;
  next_status text;
  next_checkpoint jsonb;
  next_source jsonb;
  released boolean;
begin
  if jsonb_typeof(changes) is distinct from 'object' or
     changes - array['status', 'checkpoint', 'result', 'progress', 'startedAt',
                     'completedAt', 'error', 'executionMetadata'] <> '{}'::jsonb
  then
    raise exception 'Unsupported checkpoint write' using errcode = '22023';
  end if;
  select candidate.* into execution from ontahi_checkpoint.executions as candidate
   where candidate.id = execution_id and candidate.owner = worker_id
     and candidate.epoch = expected_epoch and candidate.lease_until > clock_timestamp()
   for update;
  if not found or execution.lease_until <= clock_timestamp() then return null; end if;

  next_status := coalesce(changes ->> 'status', execution.status);
  next_checkpoint := coalesce(changes -> 'checkpoint', execution.source -> 'checkpoint');
  if next_status not in ('running', 'waiting', 'completed', 'failed', 'cancelled')
     or (next_status in ('running', 'waiting') and
       not ontahi_checkpoint.valid_checkpoint(next_checkpoint, next_status = 'waiting'))
  then
    raise exception 'Unsupported checkpoint transition' using errcode = '22023';
  end if;
  released := next_status <> 'running';
  next_source := execution.source || changes || jsonb_build_object('status', next_status, 'updatedAt', clock_timestamp());
  if jsonb_typeof(changes -> 'progress') = 'object' then
    next_source := jsonb_set(next_source, '{progress}', coalesce(execution.source -> 'progress', '{}'::jsonb) || (changes -> 'progress'));
  end if;
  update ontahi_checkpoint.executions as candidate
     set status = next_status, source = next_source,
         owner = case when released then null else candidate.owner end,
         lease_until = case when released then null else candidate.lease_until end
   where candidate.id = execution.id;
  return next_source;
end;
$$;

create function public.ontahi_inspect_checkpoint(task_id text, run_id text)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'taskId', execution.task_id, 'runId', execution.run_id, 'status', execution.status,
    'interaction', execution.source #> '{checkpoint,interaction}',
    'dueAtMs', execution.source #> '{checkpoint,timer,dueAtMs}',
    'result', execution.source -> 'result', 'error', execution.source -> 'error',
    'settledEvents', coalesce((
      select jsonb_agg(consumed.occurrence_id order by consumed.acknowledged_at, consumed.occurrence_id)
      from ontahi_checkpoint.consumed_events as consumed where consumed.execution_id = execution.id
    ), '[]'::jsonb)
  )
  from ontahi_checkpoint.executions as execution
  where execution.task_id = ontahi_inspect_checkpoint.task_id and execution.run_id = ontahi_inspect_checkpoint.run_id;
$$;

create function public.ontahi_respond_checkpoint_interaction(task_id text, run_id text, response jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  execution ontahi_checkpoint.executions%rowtype;
  interaction jsonb;
  valid boolean;
begin
  select candidate.* into execution
    from ontahi_checkpoint.executions as candidate
   where candidate.task_id = ontahi_respond_checkpoint_interaction.task_id
     and candidate.run_id = ontahi_respond_checkpoint_interaction.run_id
   for update;
  interaction := execution.source #> '{checkpoint,interaction}';
  if not found or execution.status <> 'waiting' or interaction is null
     or response ->> 'interactionId' is distinct from interaction ->> 'id'
  then return null; end if;

  valid := case interaction ->> 'kind'
    when 'choice' then response - array['interactionId', 'optionId'] = '{}'::jsonb
      and exists (
        select 1 from jsonb_array_elements(interaction -> 'options') as option
        where option -> 'id' = response -> 'optionId'
      )
    when 'approval' then response - array['interactionId', 'decision', 'reason'] = '{}'::jsonb
      and response ->> 'decision' in ('approve', 'reject')
      and (not (response ? 'reason') or jsonb_typeof(response -> 'reason') = 'string')
    when 'input' then response - array['interactionId', 'value'] = '{}'::jsonb
      and case
        when response -> 'value' = 'null'::jsonb then interaction #> '{input,nullable}' = 'true'::jsonb
        when interaction #>> '{input,type}' = 'enum'
          then interaction #> '{input,values}' @> jsonb_build_array(response -> 'value')
               and response ? 'value'
        else jsonb_typeof(response -> 'value') = interaction #>> '{input,type}'
      end
    else false
  end;
  if jsonb_typeof(response) is distinct from 'object' or not coalesce(valid, false) then
    raise exception 'Invalid durable Interaction response' using errcode = '22023';
  end if;

  update ontahi_checkpoint.executions as candidate
     set status = 'running',
         source = execution.source || jsonb_build_object(
           'status', 'running',
           'checkpoint', jsonb_build_object(
             'version', 1, 'state', execution.source #> '{checkpoint,state}', 'response', response
           ),
           'updatedAt', clock_timestamp()
         )
   where candidate.id = execution.id;
  return jsonb_build_object('taskId', execution.task_id, 'runId', execution.run_id);
end;
$$;

revoke all on all tables in schema ontahi_checkpoint from public;
revoke all on all sequences in schema ontahi_checkpoint from public;
revoke all on all functions in schema ontahi_checkpoint from public;
grant execute on function ontahi_checkpoint.valid_checkpoint(jsonb, boolean)
  to ontahi_checkpoint_worker, ontahi_checkpoint_producer;
grant execute on function
  ontahi_checkpoint.next_event(text, jsonb),
  ontahi_checkpoint.timer_due(jsonb, numeric),
  ontahi_checkpoint.timer_now_ms()
  to ontahi_checkpoint_worker;
grant select on ontahi_checkpoint.consumed_events to ontahi_checkpoint_producer;

revoke all on function
  public.ontahi_list_checkpoint_runs(text[], integer),
  public.ontahi_claim_checkpoint(text, text),
  public.ontahi_load_checkpoint(text, text, integer),
  public.ontahi_renew_checkpoint(text, text, integer),
  public.ontahi_write_checkpoint(text, text, integer, jsonb),
  public.ontahi_enqueue_checkpoint(text, text, jsonb, jsonb),
  public.ontahi_publish_checkpoint_event(jsonb),
  public.ontahi_inspect_checkpoint(text, text),
  public.ontahi_respond_checkpoint_interaction(text, text, jsonb)
  from public;
grant execute on function
  public.ontahi_list_checkpoint_runs(text[], integer),
  public.ontahi_claim_checkpoint(text, text),
  public.ontahi_load_checkpoint(text, text, integer),
  public.ontahi_renew_checkpoint(text, text, integer),
  public.ontahi_write_checkpoint(text, text, integer, jsonb)
  to ontahi_checkpoint_worker;
grant execute on function
  public.ontahi_enqueue_checkpoint(text, text, jsonb, jsonb),
  public.ontahi_publish_checkpoint_event(jsonb),
  public.ontahi_inspect_checkpoint(text, text),
  public.ontahi_respond_checkpoint_interaction(text, text, jsonb)
  to ontahi_checkpoint_producer;

-- Hosted Supabase projects can grant these roles EXECUTE through default privileges.
-- Keep those grants off this migration's RPCs without changing defaults for the project.
do $$
declare
  role_name text;
begin
  for role_name in
    select rolname from pg_catalog.pg_roles where rolname in ('anon', 'authenticated', 'service_role')
  loop
    execute format('revoke all on schema ontahi_checkpoint from %I', role_name);
    execute format('revoke all on all tables in schema ontahi_checkpoint from %I', role_name);
    execute format('revoke all on all sequences in schema ontahi_checkpoint from %I', role_name);
    execute format('revoke all on all functions in schema ontahi_checkpoint from %I', role_name);
    execute format(
      'revoke all on function
        public.ontahi_list_checkpoint_runs(text[], integer),
        public.ontahi_claim_checkpoint(text, text),
        public.ontahi_load_checkpoint(text, text, integer),
        public.ontahi_renew_checkpoint(text, text, integer),
        public.ontahi_write_checkpoint(text, text, integer, jsonb),
        public.ontahi_enqueue_checkpoint(text, text, jsonb, jsonb),
        public.ontahi_publish_checkpoint_event(jsonb),
        public.ontahi_inspect_checkpoint(text, text),
        public.ontahi_respond_checkpoint_interaction(text, text, jsonb)
       from %I',
      role_name
    );
  end loop;
end;
$$;

grant usage on schema public to ontahi_checkpoint_worker, ontahi_checkpoint_producer;
