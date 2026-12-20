import { deferredTaskRuntimeName } from '@ontahi/core/runtime/server/tasks';

// Test-only RPCs for the transaction and observation boundaries of durable executions.
export const entityEventRpcFixtureSql = `
create schema rpc_task_fixture;

create table rpc_task_fixture.clock (instant timestamptz);
insert into rpc_task_fixture.clock values (null);
create function rpc_task_fixture.now() returns timestamptz
language sql volatile security invoker set search_path = ''
as $$ select coalesce(instant, clock_timestamp()) from rpc_task_fixture.clock $$;

create table rpc_task_fixture.executions (
  id text primary key,
  task_id text,
  run_id text,
  attributes jsonb not null default '{}'::jsonb,
  status text not null,
  revision integer not null,
  observation_sequence integer not null default 0,
  checkpoint jsonb,
  result jsonb,
  owner text,
  epoch integer not null default 0,
  lease_until timestamptz,
  worker_visible boolean not null
);

create table rpc_task_fixture.orders (id text primary key);
create table rpc_task_fixture.occurrences (id text primary key, event jsonb not null);
create table rpc_task_fixture.observations (
  execution_id text not null references rpc_task_fixture.executions(id),
  sequence integer not null,
  snapshot jsonb not null,
  primary key (execution_id, sequence)
);

create table rpc_task_fixture.deliveries (
  id text primary key,
  execution_id text not null references rpc_task_fixture.executions(id),
  wait_id text not null,
  subscription_id text not null,
  state text not null,
  occurrence_id text not null references rpc_task_fixture.occurrences(id),
  claim_id text,
  consumer_id text,
  lease_until timestamptz,
  attempt integer not null,
  acknowledged_at timestamptz
);

alter table rpc_task_fixture.executions enable row level security;
create policy worker_execution on rpc_task_fixture.executions for all to task_user
  using (worker_visible);
alter table rpc_task_fixture.deliveries enable row level security;
create policy worker_delivery on rpc_task_fixture.deliveries for all to task_user
  using (exists (
    select 1 from rpc_task_fixture.executions as execution
     where execution.id = execution_id
  ));
alter table rpc_task_fixture.observations enable row level security;
create policy worker_observation on rpc_task_fixture.observations for all to task_user
  using (exists (
    select 1 from rpc_task_fixture.executions as execution
     where execution.id = execution_id
  ));
grant usage on schema rpc_task_fixture to task_user;
grant select on all tables in schema rpc_task_fixture to task_user;
grant update on rpc_task_fixture.executions, rpc_task_fixture.deliveries to task_user;
grant insert on rpc_task_fixture.orders, rpc_task_fixture.occurrences,
  rpc_task_fixture.deliveries, rpc_task_fixture.observations to task_user;

create function rpc_task_fixture.matches_wait(pending jsonb, occurrence jsonb)
returns boolean
language sql
immutable
security invoker
set search_path = ''
as $$
  select occurrence ->> 'eventId' = pending ->> 'eventId'
     and occurrence -> 'eventVersion' = pending -> 'eventVersion'
     and not exists (
       select 1 from jsonb_each(coalesce(pending -> 'correlation', '{}'::jsonb)) as required
        where occurrence -> 'correlation' -> required.key is distinct from required.value
     );
$$;
revoke all on function rpc_task_fixture.matches_wait(jsonb, jsonb) from public;
grant execute on function rpc_task_fixture.matches_wait(jsonb, jsonb) to task_user;

create function public.ontahi_test_publish_order_event(order_id text, event jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  event_id text := event ->> 'occurrenceId';
begin
  insert into rpc_task_fixture.orders (id) values (order_id);
  insert into rpc_task_fixture.occurrences (id, event) values (event_id, event);

  -- The waiting runs stand in for already registered subscriptions in this fixture.
  insert into rpc_task_fixture.deliveries
    (id, execution_id, wait_id, subscription_id, state, occurrence_id, attempt)
  select 'delivery:' || task.id || ':' || event_id,
         task.id, task.checkpoint #>> '{eventWait,id}', 'subscription:' || task.id,
         'pending', event_id, 0
    from rpc_task_fixture.executions as task
   where task.status = 'waiting' and rpc_task_fixture.matches_wait(task.checkpoint -> 'eventWait', event);

  return jsonb_build_object('orderId', order_id, 'occurrenceId', event_id);
end;
$$;

create function rpc_task_fixture.snapshot(task rpc_task_fixture.executions)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object('executionId', task.id, 'status', task.status)
    || case when task.result is not null then jsonb_build_object('result', task.result)
            else '{}'::jsonb end;
$$;

create function rpc_task_fixture.append_observation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if rpc_task_fixture.snapshot(new) is distinct from rpc_task_fixture.snapshot(old) then
    new.observation_sequence := old.observation_sequence + 1;
    insert into rpc_task_fixture.observations (execution_id, sequence, snapshot)
      values (new.id, new.observation_sequence, rpc_task_fixture.snapshot(new));
  end if;
  return new;
end;
$$;

create trigger append_observation before update on rpc_task_fixture.executions
for each row execute function rpc_task_fixture.append_observation();

revoke all on function rpc_task_fixture.snapshot(rpc_task_fixture.executions),
  rpc_task_fixture.append_observation() from public;
grant execute on function rpc_task_fixture.snapshot(rpc_task_fixture.executions),
  rpc_task_fixture.append_observation() to task_user;

create function public.ontahi_test_observe_task(execution_id text, after_sequence integer)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  execution rpc_task_fixture.executions%rowtype;
  page jsonb;
begin
  select task.* into execution from rpc_task_fixture.executions as task where task.id = execution_id;
  if not found then return null; end if;
  if after_sequence is null then
    return jsonb_build_object(
      'sequence', execution.observation_sequence, 'snapshot', rpc_task_fixture.snapshot(execution)
    );
  end if;
  select coalesce(jsonb_agg(to_jsonb(entry) order by entry.sequence), '[]'::jsonb) into page
    from (
      select observation.sequence, observation.snapshot
        from rpc_task_fixture.observations as observation
       where observation.execution_id = execution.id and observation.sequence > after_sequence
       order by observation.sequence
       limit 1
    ) as entry;
  if after_sequence < execution.observation_sequence and
     ((page -> 0 ->> 'sequence')::integer is distinct from after_sequence + 1) then
    raise exception 'Task observation cursor fell behind the retained history';
  end if;
  return page;
end;
$$;

create function public.ontahi_test_finish_task(
  execution_id text, worker_id text, expected_epoch integer, expected_revision integer, result jsonb
)
returns boolean
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  update rpc_task_fixture.executions as task
     set status = 'completed', result = ontahi_test_finish_task.result,
         revision = task.revision + 1, owner = null, lease_until = null
   where task.id = execution_id and task.status = 'running'
     and task.owner = worker_id and task.epoch = expected_epoch
     and task.revision = expected_revision and task.lease_until > rpc_task_fixture.now();
  return found;
end;
$$;

create function public.ontahi_test_lease_task(
  execution_id text, worker_id text, expected_epoch integer
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  execution rpc_task_fixture.executions%rowtype;
begin
  if worker_id is null or worker_id = '' then return null; end if;
  update rpc_task_fixture.executions as task
     set owner = worker_id,
         epoch = case when expected_epoch is null then task.epoch + 1 else task.epoch end,
         lease_until = rpc_task_fixture.now() + interval '1 minute'
   where task.id = execution_id and task.status in ('queued', 'waiting', 'running')
     and (
       (expected_epoch is null and (task.lease_until is null or task.lease_until <= rpc_task_fixture.now()))
       or (task.owner = worker_id and task.epoch = expected_epoch and task.lease_until > rpc_task_fixture.now())
     )
   returning * into execution;
  if not found then return null; end if;
  return jsonb_build_object('epoch', execution.epoch, 'leaseUntil', execution.lease_until);
end;
$$;

create function public.ontahi_test_claim_task_event(
  execution_id text, wait_id text, worker_id text, expected_epoch integer
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  execution rpc_task_fixture.executions%rowtype;
  delivery rpc_task_fixture.deliveries%rowtype;
  pending jsonb;
begin
  select task.* into execution
    from rpc_task_fixture.executions as task
   where task.id = execution_id and task.status = 'waiting'
     and task.owner = worker_id and task.epoch = expected_epoch
     and task.checkpoint #>> '{eventWait,id}' = wait_id
   for update;
  if not found or execution.lease_until is null or execution.lease_until <= rpc_task_fixture.now()
    then return null;
  end if;

  pending := execution.checkpoint -> 'eventWait';
  select candidate.* into delivery
    from rpc_task_fixture.deliveries as candidate
    join rpc_task_fixture.occurrences as event on event.id = candidate.occurrence_id
   where candidate.execution_id = execution.id and candidate.wait_id = pending ->> 'id'
     and (candidate.state = 'pending'
          or (candidate.state = 'claimed' and candidate.lease_until <= rpc_task_fixture.now()))
     and rpc_task_fixture.matches_wait(pending, event.event)
   order by candidate.id
   limit 1
   for update of candidate;
  if not found or execution.lease_until <= rpc_task_fixture.now() then return null; end if;

  update rpc_task_fixture.deliveries as candidate
     set state = 'claimed', claim_id = gen_random_uuid()::text, consumer_id = worker_id,
         lease_until = least(execution.lease_until, rpc_task_fixture.now() + interval '1 minute'),
         attempt = candidate.attempt + 1
   where candidate.id = delivery.id
   returning * into delivery;
  return jsonb_build_object(
    'deliveryId', delivery.id, 'claimId', delivery.claim_id, 'consumerId', delivery.consumer_id,
    'leaseUntil', delivery.lease_until, 'attempt', delivery.attempt
  );
end;
$$;

create function public.ontahi_test_consume_task_event(
  execution_id text, wait_id text, expected_revision integer,
  delivery_id text, claim_id text, consumer_id text, expected_epoch integer
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  execution rpc_task_fixture.executions%rowtype;
  delivery rpc_task_fixture.deliveries%rowtype;
  pending jsonb;
  occurrence jsonb;
  resumed jsonb;
begin
  -- All consumers lock the execution first. A retry observes the new revision.
  select task.* into execution
    from rpc_task_fixture.executions as task
   where task.id = execution_id and task.status = 'waiting'
     and task.owner = consumer_id and task.epoch = expected_epoch
     and task.revision = expected_revision and task.checkpoint #>> '{eventWait,id}' = wait_id
   for update;
  if not found or execution.lease_until is null or execution.lease_until <= rpc_task_fixture.now()
    then return null;
  end if;

  pending := execution.checkpoint -> 'eventWait';
  select claimed.* into delivery
    from rpc_task_fixture.deliveries as claimed
   where claimed.id = delivery_id and claimed.execution_id = execution.id
     and claimed.wait_id = pending ->> 'id'
     and claimed.state = 'claimed'
     and claimed.claim_id = ontahi_test_consume_task_event.claim_id
     and claimed.consumer_id = ontahi_test_consume_task_event.consumer_id
   for update;
  if not found or delivery.lease_until is null or delivery.lease_until <= rpc_task_fixture.now()
    then return null;
  end if;

  select event.event into occurrence
    from rpc_task_fixture.occurrences as event where event.id = delivery.occurrence_id;
  if not rpc_task_fixture.matches_wait(pending, occurrence) then return null; end if;
  resumed := jsonb_build_object(
    'version', 1,
    'state', execution.checkpoint -> 'state',
    'eventOccurrence', occurrence,
    'eventSettled', true,
    'eventResume', jsonb_build_object(
      'kind', 'event', 'waitId', pending ->> 'id',
      'eventId', occurrence ->> 'eventId',
      'eventVersion', occurrence -> 'eventVersion',
      'occurrenceId', occurrence ->> 'occurrenceId',
      'occurredAt', occurrence ->> 'occurredAt',
      'deliveryId', delivery.id, 'subscriptionId', delivery.subscription_id,
      'attempt', delivery.attempt, 'claimId', delivery.claim_id,
      'consumerId', delivery.consumer_id, 'leaseExpiresAt', delivery.lease_until
    ) || case when occurrence #>> '{causation,kind}' = 'ingress' then
      jsonb_build_object('ingress', jsonb_strip_nulls(jsonb_build_object(
        'provider', occurrence #> '{causation,provider}',
        'receivedAt', occurrence #> '{causation,receivedAt}',
        'event', nullif(occurrence #>> '{causation,event}', ''),
        'deliveryId', nullif(occurrence #>> '{causation,deliveryId}', '')
      )))
    else '{}'::jsonb end
  );
  update rpc_task_fixture.executions as task
     set status = 'running', revision = task.revision + 1, checkpoint = resumed
   where task.id = execution.id;
  if not found then raise exception 'Task checkpoint could not be advanced'; end if;

  update rpc_task_fixture.deliveries as claimed
     set state = 'acknowledged', acknowledged_at = rpc_task_fixture.now(),
         claim_id = null, consumer_id = null, lease_until = null
   where claimed.id = delivery.id;
  if not found then raise exception 'Event delivery could not be acknowledged'; end if;

  return jsonb_build_object('executionId', execution.id, 'revision', execution.revision + 1);
end;
$$;

-- The shared claim is one atomic action even when a waiting run consumes a delivery.
create function public.ontahi_test_claim_checkpoint(execution_id text, worker_id text)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  lease jsonb;
  execution rpc_task_fixture.executions%rowtype;
  delivery jsonb;
  settled jsonb;
  epoch integer;
  wait_id text;
begin
  lease := public.ontahi_test_lease_task(execution_id, worker_id, null);
  if lease is null then return null; end if;
  epoch := (lease ->> 'epoch')::integer;
  select task.* into execution from rpc_task_fixture.executions as task where task.id = execution_id;
  wait_id := execution.checkpoint #>> '{eventWait,id}';
  if wait_id is not null then
    delivery := public.ontahi_test_claim_task_event(execution_id, wait_id, worker_id, epoch);
    if delivery is null then
      update rpc_task_fixture.executions as task set owner = null, lease_until = null
       where task.id = execution_id;
      return null;
    end if;
    settled := public.ontahi_test_consume_task_event(
      execution_id, wait_id, execution.revision,
      delivery ->> 'deliveryId', delivery ->> 'claimId', worker_id, epoch
    );
    if settled is null then raise exception 'Event settlement lost its claim'; end if;
  end if;
  return jsonb_build_object('lease', jsonb_build_object('id', execution_id, 'epoch', epoch));
end;
$$;

create function rpc_task_fixture.checkpoint_source(task rpc_task_fixture.executions)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select task.attributes || jsonb_build_object(
    'taskId', task.task_id, 'runId', task.run_id,
    'status', task.status, 'checkpoint', task.checkpoint, 'result', task.result,
    'runtime', jsonb_build_object('name', '${deferredTaskRuntimeName}'),
    'trigger', jsonb_build_object('cause', 'system'),
    'updatedAt', rpc_task_fixture.now()
  );
$$;

create function public.ontahi_test_load_checkpoint(
  execution_id text, worker_id text, expected_epoch integer
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select rpc_task_fixture.checkpoint_source(task)
    from rpc_task_fixture.executions as task
   where task.id = execution_id and task.owner = worker_id
     and task.epoch = expected_epoch and task.lease_until > rpc_task_fixture.now();
$$;

create function public.ontahi_test_list_checkpoint_runs(task_ids text[], page_size integer)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('taskId', candidate.task_id, 'runId', candidate.run_id)
    order by candidate.id), '[]'::jsonb)
    from (
      select task.id, task.task_id, task.run_id
        from rpc_task_fixture.executions as task
       where task.task_id = any(task_ids) and (task.lease_until is null or task.lease_until <= rpc_task_fixture.now())
         and (task.status in ('queued', 'running') or (
           task.status = 'waiting' and task.checkpoint ? 'eventWait' and exists (
             select 1 from rpc_task_fixture.deliveries as delivery
             join rpc_task_fixture.occurrences as event on event.id = delivery.occurrence_id
            where delivery.execution_id = task.id
              and delivery.wait_id = task.checkpoint #>> '{eventWait,id}'
              and rpc_task_fixture.matches_wait(task.checkpoint -> 'eventWait', event.event)
              and (delivery.state = 'pending'
                   or (delivery.state = 'claimed' and delivery.lease_until <= rpc_task_fixture.now()))
           )
         ))
       order by task.id
       limit least(greatest(page_size, 0), 64)
    ) as candidate;
$$;

revoke all on function rpc_task_fixture.checkpoint_source(rpc_task_fixture.executions) from public;
grant execute on function rpc_task_fixture.checkpoint_source(rpc_task_fixture.executions) to task_user;

create function public.ontahi_test_write_checkpoint(
  execution_id text, worker_id text, expected_epoch integer, changes jsonb
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  execution rpc_task_fixture.executions%rowtype;
  next_status text := changes ->> 'status';
begin
  if changes - array['status', 'checkpoint', 'result', 'progress', 'startedAt',
                     'completedAt', 'error', 'executionMetadata'] <> '{}'::jsonb then
    raise exception 'Unsupported checkpoint write in the PostgREST conformance fixture';
  end if;
  update rpc_task_fixture.executions as task
     set status = coalesce(next_status, task.status),
         revision = task.revision + 1,
         checkpoint = case when changes ? 'checkpoint'
                    then nullif(changes -> 'checkpoint', 'null'::jsonb)
                    else task.checkpoint end,
         result = coalesce(changes -> 'result', task.result),
         attributes = task.attributes || (changes - array['status', 'checkpoint', 'result']),
         owner = case when next_status in ('completed', 'waiting', 'failed', 'cancelled') then null else task.owner end,
         lease_until = case when next_status in ('completed', 'waiting', 'failed', 'cancelled') then null else task.lease_until end
   where task.id = execution_id and task.owner = worker_id and task.epoch = expected_epoch
     and task.lease_until > rpc_task_fixture.now()
   returning * into execution;
  if not found then return null; end if;
  return rpc_task_fixture.checkpoint_source(execution);
end;
$$;

revoke all on function
  public.ontahi_test_claim_checkpoint(text, text),
  public.ontahi_test_load_checkpoint(text, text, integer),
  public.ontahi_test_list_checkpoint_runs(text[], integer),
  public.ontahi_test_write_checkpoint(text, text, integer, jsonb),
  public.ontahi_test_publish_order_event(text, jsonb),
  public.ontahi_test_observe_task(text, integer),
  public.ontahi_test_finish_task(text, text, integer, integer, jsonb),
  public.ontahi_test_lease_task(text, text, integer),
  public.ontahi_test_claim_task_event(text, text, text, integer),
  public.ontahi_test_consume_task_event(text, text, integer, text, text, text, integer)
  from public;
grant execute on function
  public.ontahi_test_claim_checkpoint(text, text),
  public.ontahi_test_load_checkpoint(text, text, integer),
  public.ontahi_test_list_checkpoint_runs(text[], integer),
  public.ontahi_test_write_checkpoint(text, text, integer, jsonb),
  public.ontahi_test_publish_order_event(text, jsonb),
  public.ontahi_test_observe_task(text, integer),
  public.ontahi_test_finish_task(text, text, integer, integer, jsonb),
  public.ontahi_test_lease_task(text, text, integer),
  public.ontahi_test_claim_task_event(text, text, text, integer),
  public.ontahi_test_consume_task_event(text, text, integer, text, text, text, integer)
  to task_user;
`;
