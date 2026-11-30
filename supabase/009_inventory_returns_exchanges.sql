-- Apply ONCE after 008_customer_portal.sql. No reset, reseed or live execution.
-- Coordinate the 009 number with other feature owners before applying.
begin;

create table public.customer_returns (
  id uuid primary key,
  sale_id uuid not null references public.sales(id),
  location_id uuid not null references public.locations(id),
  exchange_sale_id uuid unique references public.sales(id),
  net_refund numeric(14,2) not null default 0 check(net_refund>=0),
  tax_refund numeric(14,2) not null default 0 check(tax_refund>=0),
  cost_reversed numeric(14,2) not null default 0 check(cost_reversed>=0),
  quality_loss numeric(14,2) not null default 0 check(quality_loss>=0),
  settlement numeric(14,2) not null default 0,
  request_payload jsonb not null,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id)
);
create table public.customer_return_lines (
  id uuid primary key default gen_random_uuid(),
  return_id uuid not null references public.customer_returns(id),
  sale_line_id uuid not null references public.sale_lines(id),
  product_id uuid not null references public.products(id),
  quantity integer not null check(quantity between 1 and 10000),
  disposition text not null check(disposition in('RESTOCK','WRITE_OFF')),
  reason text not null check(reason in('UNWANTED','WRONG_ITEM','QUALITY_FAILURE','OTHER')),
  note text not null check(length(trim(note)) between 3 and 500),
  product_name text not null,
  sku text not null,
  unit_cost numeric(14,6) not null check(unit_cost>=0),
  net_refund numeric(14,2) not null check(net_refund>=0),
  tax_refund numeric(14,2) not null check(tax_refund>=0),
  cost_reversed numeric(14,2) not null check(cost_reversed>=0),
  unique(return_id,sale_line_id),
  check(reason<>'QUALITY_FAILURE' or disposition='WRITE_OFF')
);
create index customer_returns_sale_idx on public.customer_returns(sale_id);
create index customer_returns_date_idx on public.customer_returns(created_at);
create index customer_return_lines_source_idx on public.customer_return_lines(sale_line_id);
alter table public.movements add column customer_return_line_id uuid references public.customer_return_lines(id);
alter table public.movements drop constraint movements_reason_check;
alter table public.movements add constraint movements_reason_check check(reason in
 ('OPENING','HISTORICAL_RECEIPT','SALE','TRANSFER_IN','TRANSFER_OUT','CYCLE_COUNT','DAMAGE','PO_RECEIPT','CUSTOMER_RETURN','RETURN_WRITE_OFF'));
do $$ declare t text; begin
  foreach t in array array['customer_returns','customer_return_lines'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('create policy staff_read on public.%I for select to authenticated using(public.is_staff())',t);
    execute format('revoke all on public.%I from public,anon,authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
  end loop;
end $$;

-- Internal allocation: assign the original receipt's net and tax in cents,
-- deterministically by line ID. Cumulative differences allocate rounding cents
-- exactly once. Zero-price receipts allocate zero net/tax. Never use today's tax.
create function public.sale_return_allocations(p_sale uuid)
returns table(line_id uuid,product_id uuid,quantity integer,unit_cost numeric,net_amount numeric,tax_amount numeric,returned integer)
language sql stable set search_path=public,pg_temp as $$
  with weights as (
    select l.*,s.subtotal,s.discount,s.tax,
      sum(l.quantity*l.unit_price) over(order by l.id) running
    from sale_lines l join sales s on s.id=l.sale_id where s.id=p_sale
  )
  select w.id,w.product_id,w.quantity,w.unit_cost,
    case when w.subtotal=0 then 0 else round(w.running*(w.subtotal-w.discount)/w.subtotal,2)-round((w.running-w.quantity*w.unit_price)*(w.subtotal-w.discount)/w.subtotal,2) end,
    case when w.subtotal=0 then 0 else round(w.running*w.tax/w.subtotal,2)-round((w.running-w.quantity*w.unit_price)*w.tax/w.subtotal,2) end,
    coalesce((select sum(r.quantity)::integer from customer_return_lines r where r.sale_line_id=w.id),0)
  from weights w;
$$;
revoke all on function public.sale_return_allocations(uuid) from public,anon,authenticated;

create function public.returnable_receipt(p_sale uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare result jsonb;
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  select jsonb_build_object('id',s.id,'location_id',s.location_id,'created_at',s.created_at,'total',s.total,
    'lines',coalesce((select jsonb_agg(jsonb_build_object('id',a.line_id,'product_id',a.product_id,
      'name',p.name,'sku',p.sku,'quantity',a.quantity,'returned',a.returned,'remaining',a.quantity-a.returned,
      'net_amount',a.net_amount,'tax_amount',a.tax_amount) order by p.sku)
      from sale_return_allocations(s.id) a join products p on p.id=a.product_id),'[]'::jsonb)) into result
  from sales s where s.id=p_sale;
  if result is null then raise exception 'Receipt not found. Enter the full receipt ID.'; end if;
  return result;
end $$;

create function public.process_customer_return(p_id uuid,p_sale uuid,p_location uuid,p_lines jsonb,p_replacements jsonb default '[]',p_discount numeric default 0)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare
  original sales%rowtype; previous customer_returns%rowtype; a record; r record; s stock%rowtype;
  qty integer; net numeric; tax numeric; cost numeric; disposition text; reason_code text; note_text text;
  payload jsonb:=jsonb_build_object('sale',p_sale,'location',p_location,'lines',p_lines,'replacements',p_replacements,'discount',p_discount);
  replacement_sale uuid; replacement_total numeric:=0; v_line_id uuid;
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  if p_id is null then raise exception 'Request ID required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  select * into previous from customer_returns where id=p_id;
  if found then
    if previous.created_by is distinct from auth.uid() or previous.request_payload is distinct from payload then
      raise exception 'Request ID already used for a different return';
    end if;
    return p_id;
  end if;
  if exists(select 1 from sales where id=p_id) or exists(select 1 from sales_orders where id=p_id) then raise exception 'Request ID already used'; end if;
  -- Serialize every return against the same receipt, even across staff accounts.
  select * into original from sales where id=p_sale for update;
  if not found then raise exception 'Receipt not found'; end if;
  if not exists(select 1 from locations where id=p_location) then raise exception 'Choose a return location'; end if;
  if p_lines is null or jsonb_typeof(p_lines)<>'array' then raise exception 'Return lines must be a list'; end if;
  if jsonb_array_length(p_lines) not between 1 and 100 then raise exception 'Choose 1–100 return lines'; end if;
  if p_replacements is null or jsonb_typeof(p_replacements)<>'array' then raise exception 'Replacement items must be a list'; end if;
  if jsonb_array_length(p_replacements)>100 then raise exception 'Choose up to 100 replacement lines'; end if;
  if p_discount is null or p_discount::text in('NaN','Infinity','-Infinity') or p_discount<0 or p_discount<>round(p_discount,2) then raise exception 'Enter a valid replacement discount'; end if;
  if jsonb_array_length(p_replacements)=0 and p_discount<>0 then raise exception 'A replacement discount requires replacement items'; end if;
  if (select count(distinct x->>'sale_line_id') from jsonb_array_elements(p_lines) x)<>jsonb_array_length(p_lines) then
    raise exception 'Select each original receipt line once';
  end if;
  -- Lock all affected inventory rows in the same product order as checkout.
  -- Missing stock records are rejected; setup never fabricates on-hand stock.
  perform 1 from stock where location_id=p_location and product_id in(
    select l.product_id from sale_lines l join jsonb_array_elements(p_lines) x on l.id=(x->>'sale_line_id')::uuid where l.sale_id=p_sale
    union select (x->>'product_id')::uuid from jsonb_array_elements(p_replacements) x
  ) order by product_id for update;
  insert into customer_returns(id,sale_id,location_id,request_payload,created_by)
    values(p_id,p_sale,p_location,payload,auth.uid());
  for r in select x from jsonb_array_elements(p_lines) x loop
    if r.x->>'quantity' is null or (r.x->>'quantity')!~'^[0-9]+$' then raise exception 'Return quantity must be a whole number'; end if;
    if (r.x->>'quantity')::numeric not between 1 and 10000 then raise exception 'Return quantity must be 1–10000'; end if;
    qty:=(r.x->>'quantity')::integer;
    select * into a from sale_return_allocations(p_sale) where line_id=(r.x->>'sale_line_id')::uuid;
    if not found then raise exception 'Line does not belong to this receipt'; end if;
    if a.returned+qty>a.quantity then raise exception 'Return exceeds remaining sold quantity'; end if;
    disposition:=r.x->>'disposition';reason_code:=r.x->>'reason';note_text:=trim(r.x->>'note');
    if disposition is null or disposition not in('RESTOCK','WRITE_OFF') then raise exception 'Choose a stock disposition'; end if;
    if reason_code is null or reason_code not in('UNWANTED','WRONG_ITEM','QUALITY_FAILURE','OTHER') then raise exception 'Choose a return reason'; end if;
    if reason_code='QUALITY_FAILURE' and disposition<>'WRITE_OFF' then raise exception 'Quality failures must be written off'; end if;
    if note_text is null or length(note_text) not between 3 and 500 then raise exception 'Explain the return in 3–500 characters'; end if;
    -- Cumulative rounding makes partial returns sum to the original amounts.
    net:=round(a.net_amount*(a.returned+qty)/a.quantity,2)-round(a.net_amount*a.returned/a.quantity,2);
    tax:=round(a.tax_amount*(a.returned+qty)/a.quantity,2)-round(a.tax_amount*a.returned/a.quantity,2);
    cost:=round(a.unit_cost*(a.returned+qty),2)-round(a.unit_cost*a.returned,2);
    select * into s from stock where product_id=a.product_id and location_id=p_location;
    if not found then raise exception 'Stock record not found at the return location'; end if;
    insert into customer_return_lines(return_id,sale_line_id,product_id,quantity,disposition,reason,note,product_name,sku,unit_cost,net_refund,tax_refund,cost_reversed)
      select p_id,a.line_id,a.product_id,qty,disposition,reason_code,note_text,p.name,p.sku,a.unit_cost,net,tax,cost from products p where p.id=a.product_id
      returning id into v_line_id;
    -- Failed quality is explicitly received then immediately written off; it is
    -- never made available for sale. The movement pair has zero inventory value.
    insert into movements(product_id,location_id,quantity,unit_cost,reason,note,sale_id,customer_return_line_id,created_by)
      values(a.product_id,p_location,qty,a.unit_cost,'CUSTOMER_RETURN',reason_code||': '||note_text,p_sale,v_line_id,auth.uid());
    if disposition='RESTOCK' then
      update stock set quantity=s.quantity+qty,average_cost=(s.quantity*s.average_cost+qty*a.unit_cost)/(s.quantity+qty)
        where product_id=a.product_id and location_id=p_location;
    else
      insert into movements(product_id,location_id,quantity,unit_cost,reason,note,sale_id,customer_return_line_id,created_by)
        values(a.product_id,p_location,-qty,a.unit_cost,'RETURN_WRITE_OFF',reason_code||': '||note_text,p_sale,v_line_id,auth.uid());
    end if;
    update customer_returns set net_refund=net_refund+net,tax_refund=tax_refund+tax,cost_reversed=cost_reversed+cost,
      quality_loss=quality_loss+case when disposition='WRITE_OFF' then cost else 0 end where id=p_id;
  end loop;
  if jsonb_array_length(p_replacements)>0 then
    -- Existing checkout enforces current prices/tax/stock. Any failure rolls
    -- back the entire return, its movements, and the replacement sale.
    replacement_sale:=checkout(p_id,p_location,original.customer_id,p_replacements,p_discount);
    select total into strict replacement_total from sales where id=replacement_sale;
  end if;
  update customer_returns set exchange_sale_id=replacement_sale,settlement=replacement_total-net_refund-tax_refund where id=p_id;
  return p_id;
end $$;

-- Backorder means outstanding confirmed demand beyond physical stock; it is
-- derived, never a second demand ledger or a hard stock reservation.
create function public.inventory_availability()
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare today date:=(now() at time zone 'UTC')::date;
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  return (with demand as (
    select o.id order_id,o.required_date,o.location_id,l.product_id,l.quantity,
      sum(l.quantity) over(partition by l.product_id,o.location_id order by o.required_date,o.created_at,o.id) cumulative
    from sales_orders o join sales_order_lines l on l.sales_order_id=o.id where o.status='Order Placed'
  ), supplies as (
    select l.product_id,o.delivery_location_id location_id,coalesce(o.planning_date,o.expected_date) available_date,
      sum(l.quantity-l.received-l.cancelled_quantity)::numeric quantity
    from purchase_lines l join purchase_orders o on o.id=l.purchase_order_id
    where o.status='Order Sent' and o.delivery_location_id is not null and l.quantity>l.received+l.cancelled_quantity
    group by 1,2,3
    union all select product_id,location_id,available_date,quantity from mrp_firm_build_supply where quantity>0
  ), future_supply as (
    select product_id,location_id,available_date,sum(sum(quantity)) over(partition by product_id,location_id order by available_date) cumulative
    from supplies where available_date>=today group by 1,2,3
  ), inventory as (
    select p.id product_id,l.id location_id,coalesce(s.quantity,0) on_hand,p.is_kit,
      coalesce(su.quoted_lead_days,p.lead_days) lead_days,su.id supplier_id,
      coalesce((select sum(d.quantity) from demand d where d.product_id=p.id and d.location_id=l.id),0) committed
    from products p cross join locations l left join stock s on s.product_id=p.id and s.location_id=l.id
      left join suppliers su on su.id=p.supplier_id
  ), estimates as (
    select i.*,greatest(0,i.committed-i.on_hand) backordered,
      (select min(f.available_date) from future_supply f where f.product_id=i.product_id and f.location_id=i.location_id
       and f.cumulative+i.on_hand>=greatest(i.committed,1)) supply_date,
      coalesce((select sum(quantity) from supplies f where f.product_id=i.product_id and f.location_id=i.location_id and f.available_date<today),0) overdue_incoming
    from inventory i
  ) select jsonb_build_object('as_of',today,'rows',coalesce((select jsonb_agg(jsonb_build_object(
    'product_id',i.product_id,'location_id',i.location_id,'on_hand',i.on_hand,'committed',i.committed,'backordered',i.backordered,
    'lead_days',i.lead_days,'overdue_incoming',i.overdue_incoming,
    'available_date',case when i.on_hand>=greatest(i.committed,1) then today when i.supply_date is not null then i.supply_date
      when not i.is_kit and i.supplier_id is not null then today+i.lead_days else null end,
    'basis',case when i.on_hand>=greatest(i.committed,1) then 'On hand' when i.supply_date is not null then 'Scheduled supply'
      when not i.is_kit and i.supplier_id is not null then 'Estimate if ordered today' when i.is_kit then 'Production schedule needed' else 'Supplier needed' end
  )) from estimates i),'[]'::jsonb),'backorders',coalesce((select jsonb_agg(jsonb_build_object(
    'order_id',d.order_id,'product_id',d.product_id,'location_id',d.location_id,'required_date',d.required_date,'ordered',d.quantity,
    'shortage',least(d.quantity,greatest(0,d.cumulative-coalesce(s.quantity,0)))
  ) order by d.required_date,d.order_id) from demand d left join stock s on s.product_id=d.product_id and s.location_id=d.location_id
    where d.cumulative>coalesce(s.quantity,0)),'[]'::jsonb)));
end $$;

create or replace function public.financial_report(p_from date,p_to date)
returns jsonb language plpgsql security definer set search_path = public,pg_temp as $$
declare v_net numeric; v_cogs numeric; v_adjust numeric; v_open numeric; v_close numeric; v_current numeric; v_refund numeric; v_return_cost numeric; v_loss numeric; v_tax_refund numeric;
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  if p_from is null or p_to is null or p_to<p_from then raise exception 'Choose a valid date range'; end if;
  select coalesce(sum(subtotal-discount),0),coalesce(sum(cogs),0) into v_net,v_cogs
    from sales where created_at >= p_from::timestamp at time zone 'UTC' and created_at < (p_to+1)::timestamp at time zone 'UTC';
  select coalesce(sum(net_refund),0),coalesce(sum(cost_reversed),0),coalesce(sum(quality_loss),0),coalesce(sum(tax_refund),0)
    into v_refund,v_return_cost,v_loss,v_tax_refund from customer_returns
    where created_at >= p_from::timestamp at time zone 'UTC' and created_at < (p_to+1)::timestamp at time zone 'UTC';
  v_net:=v_net-v_refund; v_cogs:=v_cogs-v_return_cost;
  select coalesce(-sum(quantity*unit_cost),0) into v_adjust from movements
    where reason in('CYCLE_COUNT','DAMAGE') and created_at >= p_from::timestamp at time zone 'UTC' and created_at < (p_to+1)::timestamp at time zone 'UTC';
  select coalesce(sum(quantity*unit_cost),0) into v_open from movements where created_at < p_from::timestamp at time zone 'UTC';
  select coalesce(sum(quantity*unit_cost),0) into v_close from movements where created_at < (p_to+1)::timestamp at time zone 'UTC';
  select coalesce(sum(quantity*average_cost),0) into v_current from stock;
  return jsonb_build_object('net_sales',v_net,'cogs',v_cogs,'gross_profit',v_net-v_cogs,
    'inventory_adjustment_expense',round(v_adjust,2),'return_writeoff_expense',v_loss,
    'returns_net',v_refund,'returns_tax',v_tax_refund,'operating_profit',round(v_net-v_cogs-v_adjust-v_loss,2),
    'opening_inventory',round(v_open,2),'closing_inventory',round(v_close,2),'current_inventory',round(v_current,2),
    'turnover',case when (v_open+v_close)>0 then round(v_cogs/((v_open+v_close)/2),3) else null end);
end $$;

-- Sales trends include returns on the day processed, including return-only days.
create or replace function public.sales_summary(p_from date,p_to date)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if not is_staff() then raise exception 'Staff access required'; end if;
  if p_from is null or p_to is null or p_to<p_from then raise exception 'Choose a valid date range'; end if;
  return jsonb_build_object(
    'receipt_count',(select count(*) from sales where (created_at at time zone 'UTC')::date between p_from and p_to),
    'return_count',(select count(*) from customer_returns where (created_at at time zone 'UTC')::date between p_from and p_to),
    'daily_sales',coalesce((select jsonb_agg(x order by x.day) from (
      select day,sum(revenue) revenue from (
        select (created_at at time zone 'UTC')::date as day,subtotal-discount revenue from sales
        union all select (created_at at time zone 'UTC')::date,-net_refund from customer_returns
      ) events where day between p_from and p_to group by day
    ) x),'[]'::jsonb),
    'top_items',coalesce((select jsonb_agg(x order by x.units desc,x.sku) from (
      select p.name,p.sku,sum(events.units) units,sum(events.revenue) sales from (
        select a.product_id,a.quantity units,a.net_amount revenue,(s.created_at at time zone 'UTC')::date as day
          from sales s cross join lateral sale_return_allocations(s.id) a
        union all select l.product_id,-l.quantity,-l.net_refund,(r.created_at at time zone 'UTC')::date
          from customer_return_lines l join customer_returns r on r.id=l.return_id
      ) events join products p on p.id=events.product_id where day between p_from and p_to
      group by p.id order by sum(events.units) desc,p.sku limit 8
    ) x),'[]'::jsonb)
  );
end $$;

revoke all on function public.returnable_receipt(uuid),public.process_customer_return(uuid,uuid,uuid,jsonb,jsonb,numeric),public.inventory_availability() from public,anon;
grant execute on function public.returnable_receipt(uuid),public.process_customer_return(uuid,uuid,uuid,jsonb,jsonb,numeric),public.inventory_availability() to authenticated;
commit;
