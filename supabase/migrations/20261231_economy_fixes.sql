-- Economy fixes (2026-12-31)
-- 1) Signup trigger pre-created profiles with 0 runs, so ensure-account never granted base_free_runs.
-- 2) Used-up grants were never replaced; reports against them were rejected (grant_exceeded).
-- 3) Balance changes were read-modify-write from Edge; now done under a profile row lock.
-- 4) guidance_events was keyed by session_id alone (second-resolution, not unique across users).

begin;

drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_user();

alter table public.guidance_events drop constraint guidance_events_pkey;
alter table public.guidance_events add primary key (user_id, session_id);

create or replace function public.app_config_int(p_key text, p_default int)
returns int language sql stable set search_path = public as $$
  select coalesce(
    (select nullif(value #>> '{}', 'null')::int from public.app_config where key = p_key),
    p_default
  );
$$;

-- Return the unused part of grants to the balance. Caller must hold the profile row lock.
create or replace function public.app_return_grants(p_uid uuid, p_all boolean)
returns void language plpgsql set search_path = public as $$
declare
  g record;
  unused int;
  to_bonus int;
begin
  for g in
    select * from public.grants
    where user_id = p_uid and returned_at is null and (p_all or expires_at < now())
    order by created_at
    for update
  loop
    unused := g.granted - g.settled;
    -- Issuance takes bonus first, so runs are used bonus-first; what is left is base-first.
    to_bonus := greatest(0, unused - g.deducted_base);
    update public.profiles
      set base_remaining = base_remaining + (unused - to_bonus),
          bonus_remaining = bonus_remaining + to_bonus,
          updated_at = now()
      where id = p_uid;
    update public.grants set returned_at = now() where id = g.id;
  end loop;
end;
$$;

-- p_all = true is used by account deletion so unused offline runs are kept in the tombstone.
create or replace function public.app_settle_grants(p_uid uuid, p_all boolean)
returns void language plpgsql set search_path = public as $$
begin
  perform 1 from public.profiles where id = p_uid for update;
  if found then
    perform public.app_return_grants(p_uid, p_all);
  end if;
end;
$$;

create or replace function public.app_acquire_grant(p_uid uuid, p_device text)
returns jsonb language plpgsql set search_path = public as $$
declare
  p public.profiles;
  g public.grants;
  n int;
  take_bonus int;
  was_reused boolean := false;
begin
  select * into p from public.profiles where id = p_uid for update;
  if not found then
    return jsonb_build_object('error', 'account_required');
  end if;

  perform public.app_return_grants(p_uid, false);

  -- A used-up grant is closed so the next one can be issued.
  update public.grants set returned_at = now()
    where user_id = p_uid and device_id = p_device
      and returned_at is null and settled >= granted;

  select * into g from public.grants
    where user_id = p_uid and device_id = p_device and returned_at is null
    order by created_at limit 1;
  select * into p from public.profiles where id = p_uid;

  if g.id is not null then
    was_reused := true;
  else
    n := least(public.app_config_int('grant_size', 3), p.base_remaining + p.bonus_remaining);
    if n > 0 then
      take_bonus := least(n, p.bonus_remaining);
      insert into public.grants
        (user_id, device_id, granted, settled, deducted_base, deducted_bonus, expires_at)
      values
        (p_uid, p_device, n, 0, n - take_bonus, take_bonus,
         now() + make_interval(days => public.app_config_int('grant_ttl_days', 7)))
      returning * into g;
      update public.profiles
        set base_remaining = base_remaining - (n - take_bonus),
            bonus_remaining = bonus_remaining - take_bonus,
            updated_at = now()
        where id = p_uid
        returning * into p;
    end if;
  end if;

  return jsonb_build_object(
    'grant_id', g.id,
    'granted', coalesce(g.granted, 0),
    'settled', coalesce(g.settled, 0),
    'remaining', coalesce(g.granted - g.settled, 0),
    'expires_at', g.expires_at,
    'base_remaining', p.base_remaining,
    'bonus_remaining', p.bonus_remaining,
    'reused', was_reused
  );
end;
$$;

create or replace function public.app_report_guidance(
  p_uid uuid, p_session text, p_subscribed boolean, p_grant uuid
)
returns jsonb language plpgsql set search_path = public as $$
declare
  p public.profiles;
  g public.grants;
  ev public.guidance_events;
  used boolean := false;
  from_balance boolean := false;
  is_first boolean := false;
  reward int;
begin
  select * into p from public.profiles where id = p_uid for update;
  if not found then
    return jsonb_build_object('error', 'account_required');
  end if;

  select * into ev from public.guidance_events
    where user_id = p_uid and session_id = p_session;
  if found then
    return jsonb_build_object(
      'ok', true, 'replay', true,
      'consumed', ev.consumed, 'counted_as_first', ev.counted_as_first,
      'base_remaining', p.base_remaining, 'bonus_remaining', p.bonus_remaining,
      'first_guidance_at', p.first_guidance_at
    );
  end if;

  if not p_subscribed then
    if p_grant is not null then
      select * into g from public.grants where id = p_grant and user_id = p_uid for update;
    end if;
    if g.id is not null and g.returned_at is null and g.settled < g.granted then
      update public.grants set settled = settled + 1 where id = g.id;
      used := true;
    else
      from_balance := true;
    end if;
  end if;

  perform public.app_return_grants(p_uid, false);

  if from_balance then
    update public.profiles
      set base_remaining = base_remaining - (case when bonus_remaining > 0 then 0 else 1 end),
          bonus_remaining = bonus_remaining - (case when bonus_remaining > 0 then 1 else 0 end),
          updated_at = now()
      where id = p_uid and base_remaining + bonus_remaining > 0;
    -- Late report for a known grant with an empty balance is accepted (floor 0, design section 6).
    if not found and g.id is null then
      return jsonb_build_object('error', 'no_balance');
    end if;
    used := true;
  end if;

  if p.first_guidance_at is null then
    is_first := true;
    update public.profiles set first_guidance_at = now(), updated_at = now() where id = p_uid;
    if p.referred_by is not null then
      reward := public.app_config_int('inviter_bonus_runs', 9);
      if reward > 0 then
        insert into public.invite_rewards (inviter_id, invitee_id, amount)
          values (p.referred_by, p_uid, reward)
          on conflict (inviter_id, invitee_id) do nothing;
        if found then
          update public.profiles
            set bonus_remaining = bonus_remaining + reward, updated_at = now()
            where id = p.referred_by;
        end if;
      end if;
    end if;
  end if;

  insert into public.guidance_events (session_id, user_id, consumed, counted_as_first)
    values (p_session, p_uid, used, is_first);

  select * into p from public.profiles where id = p_uid;
  return jsonb_build_object(
    'ok', true, 'replay', false,
    'consumed', used, 'counted_as_first', is_first,
    'base_remaining', p.base_remaining, 'bonus_remaining', p.bonus_remaining,
    'first_guidance_at', p.first_guidance_at
  );
end;
$$;

-- Edge (service role) only.
revoke all on function public.app_config_int(text, int) from public, anon, authenticated;
revoke all on function public.app_return_grants(uuid, boolean) from public, anon, authenticated;
revoke all on function public.app_settle_grants(uuid, boolean) from public, anon, authenticated;
revoke all on function public.app_acquire_grant(uuid, text) from public, anon, authenticated;
revoke all on function public.app_report_guidance(uuid, text, boolean, uuid) from public, anon, authenticated;
grant execute on function public.app_config_int(text, int) to service_role;
grant execute on function public.app_return_grants(uuid, boolean) to service_role;
grant execute on function public.app_settle_grants(uuid, boolean) to service_role;
grant execute on function public.app_acquire_grant(uuid, text) to service_role;
grant execute on function public.app_report_guidance(uuid, text, boolean, uuid) to service_role;

-- Data repair: Apple accounts that were created with 0 by the trigger and never used a run.
update public.profiles p
  set base_remaining = public.app_config_int('base_free_runs', 9), updated_at = now()
  where p.apple_user_id is not null
    and p.base_remaining = 0 and p.bonus_remaining = 0
    and p.first_guidance_at is null
    and not exists (select 1 from public.grants g where g.user_id = p.id)
    and not exists (select 1 from public.guidance_events e where e.user_id = p.id);

-- Tombstones written while the trigger bug was live recorded 0 for accounts that never got runs.
update public.account_tombstones
  set base_remaining_at_delete = public.app_config_int('base_free_runs', 9),
      consumed_base_lifetime = 0
  where base_remaining_at_delete = 0
    and deleted_at < timestamptz '2026-12-31 00:00:00+00';

commit;
