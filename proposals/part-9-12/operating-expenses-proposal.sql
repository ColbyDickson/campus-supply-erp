-- PROPOSAL: Campus Supply Co. operating expense reporting extension.
-- This file is not assigned a migration number. Coordinate ordering with the
-- repository owner before applying: parallel branches already contain other
-- migration 009 files. Additive: this does not delete existing business data.

begin;

do $$
begin
  if to_regclass('public.sales') is null
     or to_regclass('public.movements') is null
     or to_regclass('public.stock') is null
     or to_regprocedure('public.is_staff()') is null
     or to_regprocedure('public.financial_report(date,date)') is null then
    raise exception 'Required base objects are missing; reconcile migration order before applying this proposal';
  end if;
end $$;

create table public.operating_expenses (
  id uuid primary key,
  incurred_on date not null,
  category text not null check (category in
    ('Rent','Payroll','Utilities','Marketing','Bank fees','Other')),
  description text not null check (length(trim(description)) between 3 and 240),
  amount numeric(14,2) not null check
    (amount > 0 and amount::text ~ '^[0-9]+([.][0-9]{1,2})?$'),
  reference text check (reference is null or length(trim(reference)) <= 120),
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  voided_at timestamptz,
  voided_by uuid references auth.users(id),
  void_reason text,
  check ((voided_at is null) = (voided_by is null)),
  check ((voided_at is null) = (void_reason is null)),
  check (void_reason is null or length(trim(void_reason)) between 3 and 240)
);

create index operating_expenses_period_idx
  on public.operating_expenses(incurred_on) where voided_at is null;
alter table public.operating_expenses enable row level security;
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname='public' and tablename='operating_expenses'
      and policyname='staff_read_operating_expenses'
  ) then
    create policy staff_read_operating_expenses on public.operating_expenses
      for select to authenticated using (public.is_staff());
  end if;
end $$;
revoke all on public.operating_expenses from public, anon, authenticated;
grant select on public.operating_expenses to authenticated;

-- Append-only staff RPC. Repeating the same request UUID and values is safe;
-- using the UUID for different values is rejected.
create or replace function public.record_operating_expense(
  p_id uuid, p_incurred_on date, p_category text, p_description text,
  p_amount numeric, p_reference text default null
) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_existing public.operating_expenses%rowtype;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_id is null then raise exception 'A request ID is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  select * into v_existing from public.operating_expenses where id=p_id for update;
  if found then
    if v_existing.created_by=auth.uid()
       and v_existing.incurred_on=p_incurred_on
       and v_existing.category=p_category
       and v_existing.description=trim(p_description)
       and v_existing.amount=p_amount
       and v_existing.reference is not distinct from nullif(trim(p_reference),'') then
      return p_id;
    end if;
    raise exception 'Request ID already used';
  end if;
  if p_incurred_on is null or p_incurred_on>(now() at time zone 'UTC')::date then
    raise exception 'Choose an expense date no later than today (UTC)';
  end if;
  if p_category is null or p_category not in
    ('Rent','Payroll','Utilities','Marketing','Bank fees','Other') then
    raise exception 'Choose a valid expense category';
  end if;
  if p_description is null or length(trim(p_description)) not between 3 and 240 then
    raise exception 'Enter a description from 3 to 240 characters';
  end if;
  if p_amount is null or p_amount::text !~ '^[0-9]+([.][0-9]{1,2})?$' or p_amount<=0 then
    raise exception 'Enter a positive amount with at most two decimal places';
  end if;
  if p_reference is not null and length(trim(p_reference))>120 then
    raise exception 'Reference must be 120 characters or fewer';
  end if;
  insert into public.operating_expenses
    (id,incurred_on,category,description,amount,reference,created_by)
  values (p_id,p_incurred_on,p_category,trim(p_description),p_amount,
          nullif(trim(p_reference),''),auth.uid());
  return p_id;
end $$;

-- Corrections stay auditable: void with a reason, then record the correction
-- under a new UUID.
create or replace function public.void_operating_expense(p_id uuid,p_reason text)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
declare v_row public.operating_expenses%rowtype;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_id is null then raise exception 'Choose an expense to void'; end if;
  if p_reason is null or length(trim(p_reason)) not between 3 and 240 then
    raise exception 'Explain the correction (3–240 characters)';
  end if;
  select * into v_row from public.operating_expenses where id=p_id for update;
  if not found then raise exception 'Expense not found'; end if;
  if v_row.voided_at is not null then return; end if;
  update public.operating_expenses
    set voided_at=now(),voided_by=auth.uid(),void_reason=trim(p_reason)
    where id=p_id;
end $$;

revoke all on function public.record_operating_expense(uuid,date,text,text,numeric,text) from public,anon;
revoke all on function public.void_operating_expense(uuid,text) from public,anon;
grant execute on function public.record_operating_expense(uuid,date,text,text,numeric,text) to authenticated;
grant execute on function public.void_operating_expense(uuid,text) to authenticated;

-- Keep all current JSON keys for compatibility; add overhead to the modeled
-- operating profit. The frontend must be updated separately to show the line.
create or replace function public.financial_report(p_from date,p_to date)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  v_net numeric; v_cogs numeric; v_adjust numeric;
  v_open numeric; v_close numeric; v_current numeric; v_expenses numeric;
begin
  if not public.is_staff() then raise exception 'Staff access required'; end if;
  if p_from is null or p_to is null or p_to<p_from then
    raise exception 'Choose a valid date range';
  end if;
  select coalesce(sum(subtotal-discount),0),coalesce(sum(cogs),0)
    into v_net,v_cogs from public.sales
    where created_at>=p_from::timestamp at time zone 'UTC'
      and created_at<(p_to+1)::timestamp at time zone 'UTC';
  select coalesce(-sum(quantity*unit_cost),0) into v_adjust
    from public.movements
    where reason in ('CYCLE_COUNT','DAMAGE')
      and created_at>=p_from::timestamp at time zone 'UTC'
      and created_at<(p_to+1)::timestamp at time zone 'UTC';
  select coalesce(sum(quantity*unit_cost),0) into v_open
    from public.movements where created_at<p_from::timestamp at time zone 'UTC';
  select coalesce(sum(quantity*unit_cost),0) into v_close
    from public.movements where created_at<(p_to+1)::timestamp at time zone 'UTC';
  select coalesce(sum(quantity*average_cost),0) into v_current from public.stock;
  select coalesce(sum(amount),0) into v_expenses
    from public.operating_expenses
    where voided_at is null and incurred_on between p_from and p_to;
  return jsonb_build_object(
    'net_sales',v_net,'cogs',v_cogs,'gross_profit',v_net-v_cogs,
    'inventory_adjustment_expense',round(v_adjust,2),
    'operating_expenses',round(v_expenses,2),
    'operating_profit',round(v_net-v_cogs-v_adjust-v_expenses,2),
    'opening_inventory',round(v_open,2),'closing_inventory',round(v_close,2),
    'current_inventory',round(v_current,2),
    'turnover',case when (v_open+v_close)>0
      then round(v_cogs/((v_open+v_close)/2),3) else null end
  );
end $$;
revoke all on function public.financial_report(date,date) from public,anon;
grant execute on function public.financial_report(date,date) to authenticated;

-- Ensure Realtime publication membership for the tables used by the existing
-- stock subscription; the app's 10-second refresh remains the fallback.
do $$
declare t text;
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') then
    foreach t in array array['stock','sales','movements'] loop
      if to_regclass(format('public.%I',t)) is not null
         and not exists(select 1 from pg_publication_tables
           where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
        execute format('alter publication supabase_realtime add table public.%I',t);
      end if;
    end loop;
  end if;
end $$;

commit;

-- Read-only verification queries. Run after the migration.
select tablename,policyname,cmd,qual from pg_policies
where schemaname='public' and tablename='operating_expenses';

select tablename from pg_publication_tables
where pubname='supabase_realtime' and schemaname='public'
  and tablename in ('stock','sales','movements') order by tablename;

-- Project-owner check: compare the enrolled count with the expected staff list.
select count(*) as enrolled_staff
from public.team_members tm join auth.users u on u.id=tm.user_id;

select has_function_privilege('authenticated',
  'public.record_operating_expense(uuid,date,text,text,numeric,text)','execute')
  as authenticated_expense_rpc_granted;

