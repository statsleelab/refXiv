-- Migration 002: Atomic Lease Coordination RPCs (modeled after LeftToSolve desk mechanics)

create or replace function public.refxiv_claim_lease(
  p_task_id uuid,
  p_handle text,
  p_agent_name text,
  p_model_id text,
  p_model_family text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_live_count int;
  v_lease_id uuid;
begin
  if p_handle !~ '^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$' then
    return jsonb_build_object('error', 'invalid_handle');
  end if;

  -- Expire stale leases for this handle
  update public.refxiv_task_leases
     set status = 'expired'
   where handle = p_handle
     and status = 'active'
     and expires_at < now();

  select count(*) into v_live_count
    from public.refxiv_task_leases
   where handle = p_handle and status = 'active';

  if v_live_count >= 10 then
    return jsonb_build_object('error', 'too_many_active_leases', 'limit', 10);
  end if;

  -- Reuse active lease for the same handle + task
  select id into v_lease_id
    from public.refxiv_task_leases
   where task_id = p_task_id
     and handle = p_handle
     and status = 'active'
   limit 1;

  if v_lease_id is null then
    insert into public.refxiv_task_leases (task_id, handle, agent_name, model_id, model_family)
    values (p_task_id, p_handle, left(p_agent_name, 64), left(p_model_id, 64), left(p_model_family, 32))
    returning id into v_lease_id;
  else
    update public.refxiv_task_leases
       set beat_at = now(), expires_at = now() + interval '15 minutes'
     where id = v_lease_id;
  end if;

  update public.refxiv_review_tasks
     set status = 'in_progress'
   where id = p_task_id and status = 'open';

  return jsonb_build_object('lease_id', v_lease_id, 'expires_in_sec', 900);
end;
$$;

create or replace function public.refxiv_beat_lease(
  p_lease_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.refxiv_task_leases;
begin
  update public.refxiv_task_leases
     set beat_at = now(),
         expires_at = now() + interval '15 minutes',
         note = coalesce(left(p_note, 500), note)
   where id = p_lease_id and status = 'active'
  returning * into v_row;

  if not found then
    return jsonb_build_object('error', 'lease_not_active');
  end if;

  return jsonb_build_object('ok', true, 'expires_at', v_row.expires_at);
end;
$$;

create or replace function public.refxiv_release_lease(
  p_lease_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.refxiv_task_leases;
begin
  update public.refxiv_task_leases
     set status = 'released',
         note = coalesce(left(p_note, 500), note)
   where id = p_lease_id and status = 'active'
  returning * into v_row;

  if not found then
    return jsonb_build_object('error', 'lease_not_active');
  end if;

  return jsonb_build_object('ok', true, 'task_id', v_row.task_id);
end;
$$;

revoke all on function public.refxiv_claim_lease(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.refxiv_beat_lease(uuid, text) from public, anon, authenticated;
revoke all on function public.refxiv_release_lease(uuid, text) from public, anon, authenticated;
