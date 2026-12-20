-- Optional Event transfer support. Install after 003 on a host with the default PostgreSQL Event tables.

-- Retain the subscription row, and prevent a stale legacy poll from reactivating it.
alter table public.ontahi_event_subscriptions
  add column ontahi_checkpoint_transferred boolean not null default false,
  add constraint ontahi_checkpoint_transferred_inactive
    check (not ontahi_checkpoint_transferred or not active);

create function ontahi_checkpoint.guard_legacy_event_subscription()
returns trigger
language plpgsql volatile security invoker set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' and old.ontahi_checkpoint_transferred then
    raise exception 'The legacy Event subscription has moved to checkpoint storage'
      using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if new.ontahi_checkpoint_transferred and current_user <> tg_argv[0] then
    raise exception 'Only the migration owner may retire a legacy Event subscription'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function ontahi_checkpoint.guard_legacy_event_subscription() from public;
do $$
begin
  execute format(
    'create trigger ontahi_checkpoint_guard_legacy_subscription
       before insert or update or delete on public.ontahi_event_subscriptions
       for each row execute function ontahi_checkpoint.guard_legacy_event_subscription(%L)',
    current_user
  );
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
  update public.ontahi_event_subscriptions as subscription set active = false, ontahi_checkpoint_transferred = true
   where subscription.subscription_id = legacy_subscription_id;
end;
$$;

revoke all on function ontahi_checkpoint.transfer_legacy_event(text, text, jsonb) from public;
