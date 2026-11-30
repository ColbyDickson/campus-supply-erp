-- Run once after 007_supplier_history.sql. Adds customer-owned authentication,
-- a safe inventory view, and pickup orders without exposing staff-only data.
begin;

create table public.customer_portal_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  customer_id uuid not null unique references public.customers(id) on delete cascade,
  linked_at timestamptz not null default now()
);
alter table public.customer_portal_accounts enable row level security;
revoke all on public.customer_portal_accounts from public,anon,authenticated;
alter table public.locations add column pickup_enabled boolean not null default false;
update public.locations set pickup_enabled=(lower(name)<>'stockroom');

create function public.link_customer_account() returns uuid
language plpgsql security definer set search_path=public,pg_temp as $$
declare v_customer uuid; v_email text; v_confirmed timestamptz; v_existing uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select email,email_confirmed_at into v_email,v_confirmed from auth.users where id=auth.uid();
  if v_confirmed is null then raise exception 'Confirm your customer email before using the portal'; end if;
  select id into v_customer from customers where lower(email)=lower(coalesce(v_email,'')) order by id limit 1;
  if v_customer is null then raise exception 'This email is not linked to a customer record'; end if;
  insert into customer_portal_accounts(user_id,customer_id) values(auth.uid(),v_customer) on conflict(user_id) do nothing;
  select customer_id into v_existing from customer_portal_accounts where user_id=auth.uid();
  if v_existing<>v_customer then raise exception 'This account is already linked to another customer'; end if;
  return v_existing;
end $$;

create function public.current_customer_id() returns uuid
language sql stable security definer set search_path=public,pg_temp as $$
  select a.customer_id from customer_portal_accounts a where a.user_id=auth.uid();
$$;

create function public.is_customer() returns boolean
language sql stable security definer set search_path=public,pg_temp as $$
  select public.current_customer_id() is not null;
$$;

revoke all on function public.current_customer_id() from public,anon;
revoke all on function public.is_customer() from public,anon;
revoke all on function public.link_customer_account() from public,anon;
grant execute on function public.link_customer_account(),public.current_customer_id(),public.is_customer() to authenticated;

create policy customer_read on public.customers for select to authenticated
  using (id=public.current_customer_id());
create policy customer_orders_read on public.sales_orders for select to authenticated
  using (customer_id=public.current_customer_id());
create policy customer_order_lines_read on public.sales_order_lines for select to authenticated
  using (exists(select 1 from public.sales_orders o
    where o.id=sales_order_lines.sales_order_id and o.customer_id=public.current_customer_id()));

grant select on public.products,public.locations,public.stock,public.customers,
  public.sales_orders,public.sales_order_lines to authenticated;

create function public.customer_catalog() returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $$
begin
  if not is_customer() then raise exception 'Customer access required'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'id',p.id,'sku',p.sku,'name',p.name,'category',p.category,'price',p.price,'is_kit',p.is_kit,
    'locations',(select coalesce(jsonb_agg(jsonb_build_object(
      'id',l.id,'name',l.name,'available',greatest(coalesce(s.quantity,0)-coalesce(reserved.quantity,0),0)
    ) order by l.name),'[]'::jsonb)
      from locations l left join stock s on s.product_id=p.id and s.location_id=l.id
      left join lateral(
        select sum(line.quantity)::integer quantity from sales_orders o
        join sales_order_lines line on line.sales_order_id=o.id
        where o.location_id=l.id and o.status='Order Placed' and line.product_id=p.id
      ) reserved on true where l.pickup_enabled)
  ) order by p.name) from products p),'[]'::jsonb);
end $$;

create function public.create_customer_order(p_id uuid,p_location uuid,p_required_date date,p_items jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
declare v_customer uuid; v_rate numeric; v_subtotal numeric:=0; v_tax numeric; v_existing sales_orders%rowtype; r record; v_available integer;
begin
  if not is_customer() then raise exception 'Customer access required'; end if;
  v_customer:=current_customer_id();
  if p_id is null then raise exception 'Request ID required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  select * into v_existing from sales_orders where id=p_id;
  if found then
    if v_existing.created_by<>auth.uid() or v_existing.customer_id<>v_customer then raise exception 'Request ID already used'; end if;
    return p_id;
  end if;
  if not exists(select 1 from locations where id=p_location and pickup_enabled) then raise exception 'Choose an available pickup location'; end if;
  if p_required_date is null or p_required_date<(now() at time zone 'UTC')::date then raise exception 'Pickup date must be today (UTC) or later'; end if;
  if p_items is null or jsonb_typeof(p_items)<>'array' then raise exception 'Items must be a list'; end if;
  if jsonb_array_length(p_items) not between 1 and 100 then raise exception 'Add 1–100 item lines'; end if;
  if exists(select 1 from jsonb_array_elements(p_items) x where not coalesce((x->>'product_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',false)
    or not coalesce((x->>'quantity') ~ '^[0-9]+$',false)) then
    raise exception 'Each item needs a whole quantity from 1 to 10,000';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x where (x->>'quantity')::numeric not between 1 and 10000) then
    raise exception 'Each item needs a whole quantity from 1 to 10,000';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) x group by (x->>'product_id')::uuid having count(*)>1) then raise exception 'Each item can appear only once'; end if;
  if exists(select 1 from jsonb_array_elements(p_items) x left join products p on p.id=(x->>'product_id')::uuid where p.id is null) then raise exception 'An item is no longer available'; end if;

  -- Serialize orders at this pickup location so the displayed availability is
  -- checked again before an order is accepted. Open orders count as reservations.
  perform 1 from stock where location_id=p_location
    and product_id in(select (x->>'product_id')::uuid from jsonb_array_elements(p_items) x)
    order by product_id for update;
  for r in select (x->>'product_id')::uuid product_id,(x->>'quantity')::integer quantity
    from jsonb_array_elements(p_items) x order by 1 loop
    select greatest(coalesce(s.quantity,0)-coalesce((select sum(line.quantity) from sales_orders o
      join sales_order_lines line on line.sales_order_id=o.id
      where o.location_id=p_location and o.status='Order Placed' and line.product_id=r.product_id),0),0)::integer
      into v_available from (select 1) anchor left join stock s on s.product_id=r.product_id and s.location_id=p_location;
    if r.quantity>v_available then raise exception 'Only % units of this item are currently available at the selected pickup location',v_available; end if;
  end loop;

  select sum((x->>'quantity')::integer*p.price) into v_subtotal
    from jsonb_array_elements(p_items) x join products p on p.id=(x->>'product_id')::uuid;
  select tax_rate into strict v_rate from settings where id;
  v_tax:=round(v_subtotal*v_rate,2);
  insert into sales_orders(id,customer_id,location_id,required_date,created_by,subtotal,discount,tax_rate,tax,total)
    values(p_id,v_customer,p_location,p_required_date,auth.uid(),v_subtotal,0,v_rate,v_tax,v_subtotal+v_tax);
  insert into sales_order_lines(sales_order_id,product_id,quantity,unit_price,product_name,sku)
    select p_id,p.id,(x->>'quantity')::integer,p.price,p.name,p.sku
    from jsonb_array_elements(p_items) x join products p on p.id=(x->>'product_id')::uuid;
  return p_id;
end $$;

revoke all on function public.customer_catalog() from public,anon;
revoke all on function public.create_customer_order(uuid,uuid,date,jsonb) from public,anon;
grant execute on function public.customer_catalog(),public.create_customer_order(uuid,uuid,date,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
