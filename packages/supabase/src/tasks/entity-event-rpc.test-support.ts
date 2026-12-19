// Test-only RPCs for execution leases, delivery claims, and atomic settlement.
export const entityEventRpcFixtureSql = `
create schema rpc_task_fixture;

create table rpc_task_fixture.executions (
  id text primary key,
  status text not null,
  revision integer not null,
  checkpoint jsonb not null,
  owner text,
  epoch integer not null default 0,
  lease_until timestamptz,
  worker_visible boolean not null
);

create table rpc_task_fixture.deliveries (
  id text primary key,
  execution_id text not null references rpc_task_fixture.executions(id),
  wait_id text not null,
  subscription_id text not null,
  state text not null,
  occurrence jsonb not null,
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
grant usage on schema rpc_task_fixture to task_user;
grant select, update on all tables in schema rpc_task_fixture to task_user;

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
         lease_until = clock_timestamp() + interval '1 minute'
   where task.id = execution_id and task.status in ('waiting', 'running')
     and (
       (expected_epoch is null and (task.lease_until is null or task.lease_until <= clock_timestamp()))
       or (task.owner = worker_id and task.epoch = expected_epoch and task.lease_until > clock_timestamp())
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
  if not found or execution.lease_until is null or execution.lease_until <= clock_timestamp()
    then return null;
  end if;

  pending := execution.checkpoint -> 'eventWait';
  select candidate.* into delivery
    from rpc_task_fixture.deliveries as candidate
   where candidate.execution_id = execution.id and candidate.wait_id = pending ->> 'id'
     and (candidate.state = 'pending'
          or (candidate.state = 'claimed' and candidate.lease_until <= clock_timestamp()))
     and rpc_task_fixture.matches_wait(pending, candidate.occurrence)
   order by candidate.id
   limit 1
   for update;
  if not found then return null; end if;

  update rpc_task_fixture.deliveries as candidate
     set state = 'claimed', claim_id = gen_random_uuid()::text, consumer_id = worker_id,
         lease_until = least(execution.lease_until, clock_timestamp() + interval '1 minute'),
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
  resumed jsonb;
begin
  -- All consumers lock the execution first. A retry observes the new revision.
  select task.* into execution
    from rpc_task_fixture.executions as task
   where task.id = execution_id and task.status = 'waiting'
     and task.owner = consumer_id and task.epoch = expected_epoch
     and task.revision = expected_revision and task.checkpoint #>> '{eventWait,id}' = wait_id
   for update;
  if not found or execution.lease_until is null or execution.lease_until <= clock_timestamp()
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
     and rpc_task_fixture.matches_wait(pending, claimed.occurrence)
   for update;
  if not found or delivery.lease_until is null or delivery.lease_until <= clock_timestamp()
    then return null;
  end if;

  resumed := jsonb_build_object(
    'version', 1,
    'state', execution.checkpoint -> 'state',
    'eventOccurrence', delivery.occurrence,
    'eventSettled', true,
    'eventResume', jsonb_build_object(
      'kind', 'event', 'waitId', pending ->> 'id',
      'eventId', delivery.occurrence ->> 'eventId',
      'eventVersion', delivery.occurrence -> 'eventVersion',
      'occurrenceId', delivery.occurrence ->> 'occurrenceId',
      'occurredAt', delivery.occurrence ->> 'occurredAt',
      'deliveryId', delivery.id, 'subscriptionId', delivery.subscription_id,
      'attempt', delivery.attempt, 'claimId', delivery.claim_id,
      'consumerId', delivery.consumer_id, 'leaseExpiresAt', delivery.lease_until
    )
  );
  update rpc_task_fixture.executions as task
     set status = 'running', revision = task.revision + 1, checkpoint = resumed
   where task.id = execution.id;
  if not found then raise exception 'Task checkpoint could not be advanced'; end if;

  update rpc_task_fixture.deliveries as claimed
     set state = 'acknowledged', acknowledged_at = clock_timestamp(),
         claim_id = null, consumer_id = null, lease_until = null
   where claimed.id = delivery.id;
  if not found then raise exception 'Event delivery could not be acknowledged'; end if;

  return jsonb_build_object('executionId', execution.id, 'revision', execution.revision + 1);
end;
$$;

revoke all on function
  public.ontahi_test_lease_task(text, text, integer),
  public.ontahi_test_claim_task_event(text, text, text, integer),
  public.ontahi_test_consume_task_event(text, text, integer, text, text, text, integer)
  from public;
grant execute on function
  public.ontahi_test_lease_task(text, text, integer),
  public.ontahi_test_claim_task_event(text, text, text, integer),
  public.ontahi_test_consume_task_event(text, text, integer, text, text, text, integer)
  to task_user;
`;
