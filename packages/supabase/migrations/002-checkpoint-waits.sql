-- Install after 001-checkpoint-worker.sql.

create or replace function ontahi_checkpoint.valid_checkpoint(checkpoint jsonb, is_waiting boolean)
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

create function ontahi_checkpoint.timer_due(timer jsonb, current_time_ms numeric)
returns boolean
language sql immutable security invoker set search_path = ''
as $$
  select coalesce((timer ->> 'dueAtMs')::numeric <= current_time_ms, false);
$$;

revoke all on function ontahi_checkpoint.timer_due(jsonb, numeric) from public;
grant execute on function ontahi_checkpoint.timer_due(jsonb, numeric) to ontahi_checkpoint_worker;

create or replace function public.ontahi_list_checkpoint_runs(task_ids text[], page_size integer)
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
             extract(epoch from statement_timestamp()) * 1000)
           or ontahi_checkpoint.next_event(execution.id, execution.source #> '{checkpoint,eventWait}') is not null
         ))
      )
    order by execution.created_at, execution.id
    limit least(greatest(page_size, 0), 64)
  ) as candidate;
$$;

create or replace function public.ontahi_claim_checkpoint(execution_id text, worker_id text)
returns jsonb
language plpgsql volatile security invoker set search_path = ''
as $$
declare
  execution ontahi_checkpoint.executions%rowtype;
  pending jsonb;
  occurrence jsonb;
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
    checkpoint := jsonb_build_object(
      'version', 1,
      'state', execution.source #> '{checkpoint,state}',
      'eventOccurrence', occurrence,
      'eventSettled', true,
      'eventResume', jsonb_build_object(
        'kind', 'event', 'waitId', pending ->> 'id',
        'eventId', occurrence ->> 'eventId', 'eventVersion', occurrence -> 'eventVersion',
        'occurrenceId', occurrence ->> 'occurrenceId', 'occurredAt', occurrence ->> 'occurredAt',
        'deliveryId', jsonb_build_array(execution.id, pending ->> 'id', occurrence ->> 'occurrenceId')::text,
        'subscriptionId', 'task:' || execution.task_id || ':' || execution.run_id || ':event-wait:' || (pending ->> 'id'),
        'attempt', 1, 'claimId', gen_random_uuid()::text, 'consumerId', worker_id,
        'leaseExpiresAt', deadline
      )
    );
    insert into ontahi_checkpoint.consumed_events (execution_id, wait_id, occurrence_id)
      values (execution.id, pending ->> 'id', occurrence ->> 'occurrenceId');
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

create or replace function public.ontahi_inspect_checkpoint(task_id text, run_id text)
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

-- A trusted producer authorizes the caller before submitting a response.
-- The row lock makes competing responses and worker discovery see the same checkpoint.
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

revoke all on function public.ontahi_respond_checkpoint_interaction(text, text, jsonb) from public;
do $$
declare
  role_name text;
begin
  for role_name in
    select rolname from pg_catalog.pg_roles where rolname in ('anon', 'authenticated', 'service_role')
  loop
    execute format(
      'revoke all on function public.ontahi_respond_checkpoint_interaction(text, text, jsonb) from %I',
      role_name
    );
    execute format(
      'revoke all on function ontahi_checkpoint.timer_due(jsonb, numeric) from %I',
      role_name
    );
  end loop;
end;
$$;
grant execute on function public.ontahi_respond_checkpoint_interaction(text, text, jsonb)
  to ontahi_checkpoint_producer;
