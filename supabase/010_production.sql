-- Apply once after migration 009. Production is staff-only and preserves
-- both component issues and finished-good receipts in the inventory ledger.
begin;

create table public.production_orders(
  id uuid primary key,
  product_id uuid not null references public.products(id),
  location_id uuid not null references public.locations(id),
  quantity_planned integer not null check(quantity_planned between 1 and 10000),
  quantity_started integer not null default 0 check(quantity_started>=0),
  quantity_good integer not null default 0 check(quantity_good>=0),
  quantity_scrapped integer not null default 0 check(quantity_scrapped>=0),
  quantity_reworked integer not null default 0 check(quantity_reworked>=0),
  material_cost numeric(14,2) not null default 0 check(material_cost>=0),
  due_date date not null,
  status text not null default 'Planned' check(status in('Planned','In Progress','Completed','Cancelled')),
  quality_reason_code text check(quality_reason_code is null or quality_reason_code in('QUALITY_FAILURE','MATERIAL_DEFECT','PROCESS_ERROR','OTHER')),
  quality_note text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  created_by uuid not null references auth.users(id),
  check(quantity_good+quantity_scrapped+quantity_reworked<=quantity_started),
  check((quantity_scrapped+quantity_reworked=0) or (quality_reason_code is not null and length(trim(coalesce(quality_note,'')))>=3))
);
create index production_orders_status_idx on public.production_orders(status,due_date);
create index production_orders_started_idx on public.production_orders(started_at desc);

create table public.production_order_materials(
  order_id uuid not null references public.production_orders(id) on delete cascade,
  product_id uuid not null references public.products(id),
  quantity_issued integer not null check(quantity_issued>0),
  unit_cost numeric(14,6) not null check(unit_cost>=0),
  extended_cost numeric(14,2) not null check(extended_cost>=0),
  primary key(order_id,product_id)
);

alter table public.movements add column production_order_id uuid references public.production_orders(id);
alter table public.movements drop constraint if exists movements_reason_check;
alter table public.movements add constraint movements_reason_check check(reason in
  ('OPENING','HISTORICAL_RECEIPT','SALE','TRANSFER_IN','TRANSFER_OUT','CYCLE_COUNT','DAMAGE','PO_RECEIPT','CUSTOMER_RETURN','RETURN_WRITE_OFF','PRODUCTION_ISSUE','PRODUCTION_OUTPUT'));
create index movements_production_idx on public.movements(production_order_id) where production_order_id is not null;

do $$ declare t text; begin
  foreach t in array array['production_orders','production_order_materials'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy staff_read on public.%I for select to authenticated using(public.is_staff())',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
  end loop;
end $$;

create or replace function public.create_production_order(p_id uuid,p_product uuid,p_location uuid,p_quantity integer,p_due_date date)
returns uuid language plpgsql security definer set search_path=public as $$
declare v_product products%rowtype;
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  if p_id is null then raise exception 'A work-order ID is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  if exists(select 1 from production_orders where id=p_id) then
    if not exists(select 1 from production_orders where id=p_id and created_by=auth.uid() and product_id=p_product and location_id=p_location and quantity_planned=p_quantity and due_date=p_due_date) then
      raise exception 'Work-order ID already used for a different build';
    end if;
    return p_id;
  end if;
  select * into v_product from products where id=p_product and is_kit;
  if not found then raise exception 'Choose an item marked for production'; end if;
  if not exists(select 1 from bom where parent_id=p_product) then raise exception 'This parent item has no bill of materials'; end if;
  if not exists(select 1 from locations where id=p_location) then raise exception 'Choose a production location'; end if;
  if p_quantity is null or p_quantity not between 1 and 10000 then raise exception 'Quantity must be between 1 and 10000'; end if;
  if p_due_date is null or p_due_date<(now() at time zone 'UTC')::date or p_due_date>(now() at time zone 'UTC')::date+365 then
    raise exception 'Choose a finish date within the next year';
  end if;
  insert into production_orders(id,product_id,location_id,quantity_planned,due_date,created_by)
    values(p_id,p_product,p_location,p_quantity,p_due_date,auth.uid());
  return p_id;
end $$;

create or replace function public.issue_production_order(p_order uuid)
returns uuid language plpgsql security definer set search_path=public as $$
declare o production_orders%rowtype; r record; s stock%rowtype; v_total numeric:=0; v_need integer;
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  select * into o from production_orders where id=p_order for update;
  if not found then raise exception 'Production order not found'; end if;
  if o.status='In Progress' then return p_order; end if;
  if o.status<>'Planned' then raise exception 'Only a planned order can be issued'; end if;
  if not exists(select 1 from bom where parent_id=o.product_id) then raise exception 'This parent item has no bill of materials'; end if;
  -- Lock component stock in a stable order to prevent competing issues from
  -- consuming the same quantity at the same time.
  for r in select b.component_id,b.quantity*o.quantity_planned quantity
    from bom b where b.parent_id=o.product_id order by b.component_id loop
    select * into s from stock where product_id=r.component_id and location_id=o.location_id for update;
    if not found or s.quantity<r.quantity then
      raise exception 'Insufficient component stock for %', (select name from products where id=r.component_id);
    end if;
    v_total:=v_total+round(r.quantity*s.average_cost,2);
  end loop;
  for r in select b.component_id,b.quantity*o.quantity_planned quantity
    from bom b where b.parent_id=o.product_id order by b.component_id loop
    select * into strict s from stock where product_id=r.component_id and location_id=o.location_id;
    v_need:=r.quantity;
    update stock set quantity=quantity-v_need where product_id=r.component_id and location_id=o.location_id;
    insert into production_order_materials(order_id,product_id,quantity_issued,unit_cost,extended_cost)
      values(p_order,r.component_id,v_need,s.average_cost,round(v_need*s.average_cost,2));
    insert into movements(product_id,location_id,quantity,unit_cost,reason,note,production_order_id,created_by)
      values(r.component_id,o.location_id,-v_need,s.average_cost,'PRODUCTION_ISSUE','Components issued to work order '||left(p_order::text,8),p_order,auth.uid());
  end loop;
  update production_orders set status='In Progress',quantity_started=quantity_planned,material_cost=round(v_total,2),started_at=now()
    where id=p_order;
  return p_order;
end $$;

create or replace function public.complete_production_order(p_order uuid,p_good integer,p_scrapped integer,p_reworked integer,p_reason text,p_note text)
returns uuid language plpgsql security definer set search_path=public as $$
declare o production_orders%rowtype; s stock%rowtype; v_unit numeric(14,6);
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  select * into o from production_orders where id=p_order for update;
  if not found then raise exception 'Production order not found'; end if;
  if o.status='Completed' then
    if o.quantity_good=p_good and o.quantity_scrapped=p_scrapped and o.quantity_reworked=p_reworked then return p_order; end if;
    raise exception 'Production order is already completed';
  end if;
  if o.status<>'In Progress' then raise exception 'Issue components before completing the order'; end if;
  if p_good is null or p_scrapped is null or p_reworked is null or p_good<0 or p_scrapped<0 or p_reworked<0
    or p_good+p_scrapped+p_reworked<>o.quantity_started then raise exception 'Good, scrap, and rework quantities must equal the quantity started'; end if;
  if p_scrapped+p_reworked>0 then
    if p_reason is null or p_reason not in('QUALITY_FAILURE','MATERIAL_DEFECT','PROCESS_ERROR','OTHER') or p_note is null or length(trim(p_note))<3 then
      raise exception 'Choose a quality reason and explain the issue';
    end if;
  elsif p_reason is not null or nullif(trim(coalesce(p_note,'')),'') is not null then
    raise exception 'A quality reason is only needed when units are scrapped or reworked';
  end if;
  select * into s from stock where product_id=o.product_id and location_id=o.location_id for update;
  if not found then raise exception 'Finished-item stock record is missing at this location'; end if;
  if p_good>0 then
    -- The full material cost of this work order is allocated across good output;
    -- this absorbs the material cost of scrap into the sellable units.
    v_unit:=round(o.material_cost/p_good,6);
    update stock set average_cost=case when quantity+p_good=0 then v_unit
        else (quantity*average_cost+p_good*v_unit)/(quantity+p_good) end,
      quantity=quantity+p_good where product_id=o.product_id and location_id=o.location_id;
    insert into movements(product_id,location_id,quantity,unit_cost,reason,note,production_order_id,created_by)
      values(o.product_id,o.location_id,p_good,v_unit,'PRODUCTION_OUTPUT','Finished goods received from work order '||left(p_order::text,8),p_order,auth.uid());
  end if;
  update production_orders set status='Completed',quantity_good=p_good,quantity_scrapped=p_scrapped,quantity_reworked=p_reworked,
      quality_reason_code=case when p_scrapped+p_reworked>0 then p_reason else null end,
      quality_note=case when p_scrapped+p_reworked>0 then trim(p_note) else null end,finished_at=now()
    where id=p_order;
  return p_order;
end $$;

create or replace function public.cancel_production_order(p_order uuid)
returns void language plpgsql security definer set search_path=public as $$
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  update production_orders set status='Cancelled' where id=p_order and status='Planned';
  if not found and not exists(select 1 from production_orders where id=p_order and status='Cancelled') then
    raise exception 'Only a planned order can be cancelled';
  end if;
end $$;

-- Keep issued material value in inventory as work in progress until output is
-- received. An all-scrap order has no finished inventory and is an expense.
create or replace function public.financial_report(p_from date,p_to date)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_net numeric; v_cogs numeric; v_adjust numeric; v_scrap numeric; v_open numeric; v_close numeric; v_current numeric;
  v_refund numeric; v_return_cost numeric; v_loss numeric; v_tax_refund numeric;
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  if p_from is null or p_to is null or p_to<p_from then raise exception 'Choose a valid date range'; end if;
  select coalesce(sum(subtotal-discount),0),coalesce(sum(cogs),0) into v_net,v_cogs
    from sales where created_at>=p_from::timestamp at time zone 'UTC' and created_at<(p_to+1)::timestamp at time zone 'UTC';
  select coalesce(sum(net_refund),0),coalesce(sum(cost_reversed),0),coalesce(sum(quality_loss),0),coalesce(sum(tax_refund),0)
    into v_refund,v_return_cost,v_loss,v_tax_refund from customer_returns
    where created_at>=p_from::timestamp at time zone 'UTC' and created_at<(p_to+1)::timestamp at time zone 'UTC';
  v_net:=v_net-v_refund;v_cogs:=v_cogs-v_return_cost;
  select coalesce(-sum(quantity*unit_cost),0) into v_adjust from movements
    where reason in('CYCLE_COUNT','DAMAGE') and created_at>=p_from::timestamp at time zone 'UTC' and created_at<(p_to+1)::timestamp at time zone 'UTC';
  select coalesce(sum(material_cost),0) into v_scrap from production_orders
    where status='Completed' and quantity_good=0 and finished_at>=p_from::timestamp at time zone 'UTC' and finished_at<(p_to+1)::timestamp at time zone 'UTC';
  select coalesce(sum(quantity*unit_cost),0) into v_open from movements where created_at<p_from::timestamp at time zone 'UTC';
  select coalesce(sum(quantity*unit_cost),0) into v_close from movements where created_at<(p_to+1)::timestamp at time zone 'UTC';
  select coalesce(sum(quantity*average_cost),0) into v_current from stock;
  v_open:=v_open+coalesce((select sum(material_cost) from production_orders where started_at<p_from::timestamp at time zone 'UTC'
    and (finished_at is null or finished_at>=p_from::timestamp at time zone 'UTC')),0);
  v_close:=v_close+coalesce((select sum(material_cost) from production_orders where started_at<(p_to+1)::timestamp at time zone 'UTC'
    and (finished_at is null or finished_at>=(p_to+1)::timestamp at time zone 'UTC')),0);
  v_current:=v_current+coalesce((select sum(material_cost) from production_orders where status='In Progress'),0);
  return jsonb_build_object('net_sales',v_net,'cogs',v_cogs,'gross_profit',v_net-v_cogs,
    'inventory_adjustment_expense',round(v_adjust,2),'return_writeoff_expense',v_loss,'production_scrap_expense',round(v_scrap,2),
    'returns_net',v_refund,'returns_tax',v_tax_refund,'operating_profit',round(v_net-v_cogs-v_adjust-v_loss-v_scrap,2),'opening_inventory',round(v_open,2),
    'closing_inventory',round(v_close,2),'current_inventory',round(v_current,2),
    'turnover',case when(v_open+v_close)>0 then round(v_cogs/((v_open+v_close)/2),3) else null end);
end $$;

create or replace function public.production_report(p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path=public as $$
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  if p_from is null or p_to is null or p_to<p_from then raise exception 'Choose a valid date range'; end if;
  return (with scoped as(
    select o.*,p.name product_name,p.sku,l.name location_name
    from production_orders o join products p on p.id=o.product_id join locations l on l.id=o.location_id
    where coalesce(o.started_at,o.created_at)>=p_from::timestamp at time zone 'UTC'
      and coalesce(o.started_at,o.created_at)<(p_to+1)::timestamp at time zone 'UTC'
  ),totals as(
    select count(*) orders,count(*) filter(where status='Completed') completed_orders,
      coalesce(sum(quantity_started),0) started,coalesce(sum(quantity_good),0) good,
      coalesce(sum(quantity_scrapped),0) scrapped,coalesce(sum(quantity_reworked),0) reworked,
      coalesce(sum(material_cost) filter(where status='Completed'),0) material_cost,
      avg(extract(epoch from(finished_at-started_at))/3600) filter(where status='Completed') average_cycle_hours
    from scoped
  ) select jsonb_build_object('metrics',jsonb_build_object('orders',orders,'completed_orders',completed_orders,
      'started',started,'good',good,'scrapped',scrapped,'reworked',reworked,'material_cost',round(material_cost,2),
      'yield_rate',case when started>0 then round(good::numeric/started*100,1) else null end,
      'scrap_rate',case when started>0 then round(scrapped::numeric/started*100,1) else null end,
      'average_cycle_hours',round(average_cycle_hours::numeric,1)),
    'orders',coalesce((select jsonb_agg(jsonb_build_object('id',id,'product_id',product_id,'product_name',product_name,'sku',sku,
      'location_id',location_id,'location_name',location_name,'quantity_planned',quantity_planned,'quantity_started',quantity_started,
      'quantity_good',quantity_good,'quantity_scrapped',quantity_scrapped,'quantity_reworked',quantity_reworked,'material_cost',material_cost,
      'status',status,'due_date',due_date,'created_at',created_at,'started_at',started_at,'finished_at',finished_at,
      'quality_reason_code',quality_reason_code,'quality_note',quality_note)
      order by coalesce(started_at,created_at) desc) from scoped),'[]'::jsonb)) from totals);
end $$;

-- Issued work is firm finished-item supply for MRP; suggested/unissued builds
-- do not count as supply. Components are already deducted at issue time.
create or replace view public.mrp_firm_build_supply with(security_invoker=true) as
  select product_id,location_id,due_date available_date,quantity_started-quantity_good quantity
  from public.production_orders where status='In Progress' and quantity_started>quantity_good;
revoke all on public.mrp_firm_build_supply from public,anon,authenticated;
grant select on public.mrp_firm_build_supply to authenticated;

revoke all on function public.create_production_order(uuid,uuid,uuid,integer,date),public.issue_production_order(uuid),
  public.complete_production_order(uuid,integer,integer,integer,text,text),public.cancel_production_order(uuid),
  public.production_report(date,date) from public,anon;
grant execute on function public.create_production_order(uuid,uuid,uuid,integer,date),public.issue_production_order(uuid),
  public.complete_production_order(uuid,integer,integer,integer,text,text),public.cancel_production_order(uuid),
  public.production_report(date,date) to authenticated;

do $$ begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime') and not exists(
    select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='production_orders') then
    alter publication supabase_realtime add table public.production_orders;
  end if;
end $$;
commit;
