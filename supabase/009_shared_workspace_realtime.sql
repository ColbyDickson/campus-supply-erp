-- Extend the shared-workspace live update feed to records used by staff reports and planning.
-- Apply after 008_customer_portal.sql. This changes only Realtime publication membership;
-- it does not modify business rows or touch the connected Supabase project by itself.
begin;
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['stock','sales','movements','sales_orders','purchase_orders','purchase_receipts'] loop
      if to_regclass(format('public.%I', t)) is not null
        and not exists (
          select 1 from pg_publication_tables
          where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
        ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
commit;
