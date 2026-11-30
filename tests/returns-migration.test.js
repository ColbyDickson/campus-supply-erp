import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

test('009 preserves seeded business records and reports, and allocates every legacy receipt exactly',async()=>{
  const db=new PGlite(),staff=randomUUID();
  const query=async(sql,args=[])=>(await db.query(sql,args)).rows;
  const one=async(sql,args=[])=>(await query(sql,args))[0];
  const apply=async file=>db.exec(await readFile(new URL(`../supabase/${file}`,import.meta.url),'utf8'));
  try{
    await db.exec(`create role anon;create role authenticated;create schema auth;
      create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      grant usage on schema public,auth to anon,authenticated;`);
    await apply('001_schema.sql');await apply('002_seed.sql');
    await query('insert into auth.users(id) values($1)',[staff]);await query("insert into team_members values($1,'Test staff')",[staff]);
    for(const file of ['004_purchasing.sql','005_sales_orders.sql','006_supplier_planning_mrp.sql','007_supplier_history.sql','008_customer_portal.sql'])await apply(file);
    await query("select set_config('request.jwt.claim.sub',$1,false)",[staff]);
    const snapshots=async()=>{
      const result={};
      for(const table of ['sales','sale_lines','movements','purchase_orders','purchase_lines','purchase_receipts','supplier_payments','sales_orders'])result[table]=await one(`select count(*)::int n,md5(coalesce(jsonb_agg(to_jsonb(t)-'customer_return_line_id' order by id)::text,'')) hash from ${table} t`);
      result.stock=await one("select count(*)::int n,md5(jsonb_agg(to_jsonb(t) order by product_id,location_id)::text) hash from stock t");return result;
    };
    const before=await snapshots(),report=(await one("select financial_report((current_date-interval '1 year')::date,current_date) r")).r;
    await apply('009_inventory_returns_exchanges.sql');
    assert.deepEqual(await snapshots(),before);
    const after=(await one("select financial_report((current_date-interval '1 year')::date,current_date) r")).r;
    for(const key of Object.keys(report))assert.equal(after[key],report[key],key);
    const bad=await one(`select count(*)::int n from (
      select s.id from sales s cross join lateral sale_return_allocations(s.id) a
      group by s.id having sum(a.net_amount)<>s.subtotal-s.discount or sum(a.tax_amount)<>s.tax
    ) mismatches`);assert.equal(bad.n,0);
    const summary=(await one("select sales_summary((current_date-interval '1 year')::date,current_date) r")).r;
    assert.equal(summary.receipt_count,before.sales.n);assert.equal(summary.return_count,0);
    assert.ok(Math.abs(summary.daily_sales.reduce((n,x)=>n+Number(x.revenue),0)-Number(report.net_sales))<0.001);
    const availability=(await one('select inventory_availability() r')).r;assert.equal(availability.rows.length,75);
    const old=await one('select * from sales order by created_at,id limit 1');
    const r=(await one('select returnable_receipt($1) r',[old.id])).r;
    assert.ok(r.lines.length>0);
    await query('select process_customer_return($1,$2,$3,$4::jsonb)',[randomUUID(),old.id,old.location_id,JSON.stringify(r.lines.map(l=>({sale_line_id:l.id,quantity:l.remaining,disposition:'RESTOCK',reason:'UNWANTED',note:'Legacy receipt return'})))]);
    const refunded=await one('select * from customer_returns where sale_id=$1',[old.id]);
    assert.equal(Number(refunded.net_refund),Number(old.subtotal)-Number(old.discount));assert.equal(Number(refunded.tax_refund),Number(old.tax));assert.equal(Number(refunded.cost_reversed),Number(old.cogs));
  }finally{await db.close();}
});
