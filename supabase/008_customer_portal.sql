-- Customer sign-in, safe catalog access, and pickup-order requests.
-- Run after 001–007 in the shared project. This does not seed or reset data.
begin;

create table public.customer_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  customer_id uuid unique not null references public.customers(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.customer_accounts enable row level security;
revoke all on public.customer_accounts from public, anon, authenticated;

create function public.is_customer() returns boolean
language sql stable security definer set search_path = public as $$
  select exists(select 1 from customer_accounts where user_id=auth.uid());
$$;

create function public.customer_owns_order(p_customer uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_customer is not null and exists(
    select 1 from customer_accounts where user_id=auth.uid() and customer_id=p_customer
  );
$$;

create policy customer_read_own_orders on public.sales_orders
  for select to authenticated using (public.customer_owns_order(customer_id));
create policy customer_read_own_order_lines on public.sales_order_lines
  for select to authenticated using (
    exists(select 1 from public.sales_orders o
      where o.id=sales_order_lines.sales_order_id and public.customer_owns_order(o.customer_id))
  );

create function public.register_customer(p_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_email text; v_name text; v_customer uuid;
begin
  if auth.uid() is null then raise exception 'Sign in before creating a customer account'; end if;
  if public.is_staff() then raise exception 'Staff accounts use the staff workspace'; end if;
  select lower(trim(u.email)), nullif(trim(p_name),'')
    into v_email,v_name from auth.users u
    where u.id=auth.uid() and u.email_confirmed_at is not null;
  if v_email is null then raise exception 'Verify your email before opening the customer portal'; end if;
  select customer_id into v_customer from customer_accounts where user_id=auth.uid();
  if v_customer is not null then return v_customer; end if;
  if v_name is null or length(v_name)>150 then v_name:=split_part(v_email,'@',1); end if;
  select id into v_customer from customers where lower(email)=v_email;
  if v_customer is null then
    insert into customers(name,email) values(v_name,v_email) returning id into v_customer;
  end if;
  if exists(select 1 from customer_accounts where customer_id=v_customer) then
    raise exception 'This customer record is already linked to another login. Ask staff for help.';
  end if;
  insert into customer_accounts(user_id,customer_id) values(auth.uid(),v_customer);
  return v_customer;
end $$;

create function public.customer_catalog()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_customer() then raise exception 'Customer account required'; end if;
  return jsonb_build_object(
    'tax_rate',(select tax_rate from settings where id),
    'locations',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name) from locations),'[]'::jsonb),
    'products',coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.id,'sku',p.sku,'name',p.name,'category',p.category,'price',p.price,'is_kit',p.is_kit,
      'locations',coalesce((select jsonb_agg(jsonb_build_object(
        'id',l.id,'name',l.name,'available',coalesce(s.quantity,0)
      ) order by l.name) from locations l left join stock s on s.location_id=l.id and s.product_id=p.id),'[]'::jsonb)
    ) order by p.name) from products p),'[]'::jsonb)
  );
end $$;

create function public.create_customer_pickup_order(
  p_id uuid,p_location uuid,p_required_date date,p_items jsonb
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_customer uuid; v_subtotal numeric:=0; v_rate numeric; v_tax numeric; r record; s stock%rowtype;
begin
  if not is_customer() then raise exception 'Customer account required'; end if;
  select customer_id into strict v_customer from customer_accounts where user_id=auth.uid();
  if p_id is null then raise exception 'Order request ID is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
  if exists(select 1 from sales_orders where id=p_id) then
    if exists(select 1 from sales_orders where id=p_id and customer_id=v_customer) then return p_id; end if;
    raise exception 'Order request ID already used';
  end if;
  if not exists(select 1 from locations where id=p_location) then raise exception 'Choose a pickup location'; end if;
  if p_required_date is null or p_required_date<(now() at time zone 'UTC')::date then raise exception 'Choose today or a later pickup date'; end if;
  if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'Choose between 1 and 100 item lines';
  end if;
  for r in select value x from jsonb_array_elements(p_items) loop
    if r.x->>'product_id' is null or r.x->>'quantity' is null or (r.x->>'quantity') !~ '^[0-9]+$' then
      raise exception 'Each item needs a whole-number quantity';
    end if;
    if (r.x->>'quantity')::numeric not between 1 and 10000 then raise exception 'Quantity must be 1–10000'; end if;
    if not exists(select 1 from products where id=(r.x->>'product_id')::uuid) then raise exception 'Item not found'; end if;
  end loop;
  for r in
    select (x->>'product_id')::uuid product_id,sum((x->>'quantity')::integer)::integer quantity
    from jsonb_array_elements(p_items) x group by 1 order by 1
  loop
    select * into s from stock where product_id=r.product_id and location_id=p_location for update;
    if not found or s.quantity<r.quantity then
      raise exception 'Not enough stock for % at this pickup location',
        (select name from products where id=r.product_id);
    end if;
    v_subtotal:=v_subtotal+r.quantity*(select price from products where id=r.product_id);
  end loop;
  select tax_rate into strict v_rate from settings where id;
  v_tax:=round(v_subtotal*v_rate,2);
  insert into sales_orders(id,customer_id,location_id,required_date,created_by,subtotal,discount,tax_rate,tax,total)
    values(p_id,v_customer,p_location,p_required_date,auth.uid(),v_subtotal,0,v_rate,v_tax,v_subtotal+v_tax);
  insert into sales_order_lines(sales_order_id,product_id,quantity,unit_price,product_name,sku)
    select p_id,p.id,sum((x->>'quantity')::integer)::integer,p.price,p.name,p.sku
    from jsonb_array_elements(p_items) x join products p on p.id=(x->>'product_id')::uuid group by p.id;
  return p_id;
end $$;

revoke all on function public.is_customer() from public,anon;
revoke all on function public.customer_owns_order(uuid) from public,anon;
revoke all on function public.register_customer(text) from public,anon;
revoke all on function public.customer_catalog() from public,anon;
revoke all on function public.create_customer_pickup_order(uuid,uuid,date,jsonb) from public,anon;
grant execute on function public.is_customer(),public.customer_owns_order(uuid),public.register_customer(text),
  public.customer_catalog(),public.create_customer_pickup_order(uuid,uuid,date,jsonb) to authenticated;
commit;
