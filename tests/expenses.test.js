import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { test,before,after,beforeEach,afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID as uuid } from 'node:crypto';

let db;
const staff=uuid(),secondStaff=uuid(),outsider=uuid(),product=uuid(),location=uuid(),supplier=uuid();
const migration=()=>readFile(new URL('../supabase/011_financial_reporting_expenses.sql',import.meta.url),'utf8');
const q=async(sql,args=[])=>(await db.query(sql,args)).rows;
const one=async(sql,args=[])=>(await q(sql,args))[0];
const report=async()=>(await one('select financial_report(current_date,current_date) r')).r;
const record=(id=uuid(),amount=10.25,days=0)=>q("select record_operating_expense($1,current_date+$3::integer,'Utilities','Test electric bill',$2,'TEST-REF')",[id,amount,days]);
const bad=async(sql,args=[],pattern)=>{await db.exec('savepoint invalid');try{await assert.rejects(q(sql,args),pattern);}finally{await db.exec('rollback to invalid;release invalid');}};
before(async()=>{
  db=new PGlite();await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    grant usage on schema public,auth to anon,authenticated;`);
  for(const f of ['001_schema.sql','004_purchasing.sql','005_sales_orders.sql','006_supplier_planning_mrp.sql','008_customer_portal.sql','009_inventory_returns_exchanges.sql'])await db.exec(await readFile(new URL(`../supabase/${f}`,import.meta.url),'utf8'));
  await q('insert into auth.users(id) values($1),($2),($3)',[staff,secondStaff,outsider]);
  await q("insert into team_members values($1,'Staff'),($2,'Other staff')",[staff,secondStaff]);
  await q("insert into locations values($1,'Storefront')",[location]);await db.exec('insert into settings(tax_rate) values(0.10)');
  await q("insert into suppliers values($1,'Test supplier','orders@example.com','555-0100',5,30)",[supplier]);
  await q("insert into products(id,sku,barcode,name,category,supplier_id,standard_cost,price,reorder_point,lead_days) values($1,'PEN','PEN','Pen','Writing',$2,1,3,5,5)",[product,supplier]);
  await q('insert into stock values($1,$2,20,1)',[product,location]);
  await q("insert into movements(product_id,location_id,quantity,unit_cost,reason,note,created_at) values($1,$2,20,1,'OPENING','Test stock',now()-interval '2 days')",[product,location]);
  await q("select set_config('request.jwt.claim.sub',$1,false)",[staff]);
  const before=await report();await db.exec(await migration());const after=await report();
  for(const key of Object.keys(before))assert.deepEqual(after[key],before[key],key);
  assert.equal(after.operating_expenses,0);
});
after(async()=>{await db?.close();});
beforeEach(async()=>{await db.exec('begin');});afterEach(async()=>{await db.exec('rollback');});

test('expense reduces operating profit while preserving revenue, gross profit, COGS, stock and turnover',async()=>{
  const before=await report(),stock=await q('select * from stock');await record();const after=await report();
  assert.equal(after.operating_expenses,10.25);assert.equal(after.operating_profit,before.operating_profit-10.25);
  for(const key of ['net_sales','cogs','gross_profit','return_writeoff_expense','returns_net','returns_tax','opening_inventory','closing_inventory','current_inventory','turnover'])assert.deepEqual(after[key],before[key],key);
  assert.deepEqual(await q('select * from stock'),stock);
});
test('returns and quality write-offs remain in the financial report alongside expenses',async()=>{
  const sale=uuid();await q('select checkout($1,$2,null,$3::jsonb,0)',[sale,location,JSON.stringify([{product_id:product,quantity:3}])]);
  const line=(await one('select id from sale_lines where sale_id=$1',[sale])).id;
  for(const disposition of ['RESTOCK','WRITE_OFF'])await q('select process_customer_return($1,$2,$3,$4::jsonb)',[uuid(),sale,location,JSON.stringify([{sale_line_id:line,quantity:1,disposition,reason:disposition==='RESTOCK'?'UNWANTED':'QUALITY_FAILURE',note:'Test return reason'}])]);
  await record();const r=await report();
  assert.equal(r.net_sales,3);assert.equal(r.cogs,1);assert.equal(r.gross_profit,2);assert.equal(r.returns_net,6);assert.equal(r.returns_tax,.6);assert.equal(r.return_writeoff_expense,1);assert.equal(r.operating_expenses,10.25);assert.equal(r.operating_profit,-9.25);
  assert.equal((await one('select quantity from stock')).quantity,18);
});
test('date ranges use incurred date and voiding is auditable, repeat safe and excludes the original expense',async()=>{
  const id=uuid();await record(id);await record(uuid(),5,-1);
  assert.equal((await report()).operating_expenses,10.25);
  await q("select void_operating_expense($1,'Entered twice')",[id]);await q("select void_operating_expense($1,'Entered twice')",[id]);
  assert.equal((await report()).operating_expenses,0);
  const row=await one('select * from operating_expenses where id=$1',[id]);assert.equal(row.void_reason,'Entered twice');assert.equal(row.voided_by,staff);assert.equal(Number(row.amount),10.25);
  assert.equal((await one('select financial_report(current_date-1,current_date) r')).r.operating_expenses,5);
});
test('duplicate requests return the same expense and changed payloads or actors are rejected',async()=>{
  const id=uuid();await record(id);await record(id);assert.equal((await one('select count(*)::int n from operating_expenses')).n,1);
  await bad("select record_operating_expense($1,current_date,'Utilities','Test electric bill',99,'TEST-REF')",[id],/already used/);
  await q("select set_config('request.jwt.claim.sub',$1,true)",[secondStaff]);
  await bad("select record_operating_expense($1,current_date,'Utilities','Test electric bill',10.25,'TEST-REF')",[id],/already used/);
});
test('invalid amounts, dates, categories, descriptions and void reasons fail without partial records',async()=>{
  for(const amount of [0,-1,.001,'NaN','Infinity',null])await bad("select record_operating_expense($1,current_date,'Other','Valid description',$2,null)",[uuid(),amount]);
  await bad("select record_operating_expense($1,current_date+1,'Other','Valid description',1,null)",[uuid()],/no later than/);
  await bad("select record_operating_expense($1,current_date,'Invalid','Valid description',1,null)",[uuid()]);
  await bad("select record_operating_expense($1,current_date,'Other','',1,null)",[uuid()]);
  assert.equal((await one('select count(*)::int n from operating_expenses')).n,0);
  await bad("select void_operating_expense($1,'')",[uuid()]);
});
test('enrolled staff can use the RPC but direct writes and customer/anonymous access are denied',async()=>{
  await db.exec('set local role authenticated');await record();assert.equal((await q('select * from operating_expenses')).length,1);
  await bad('update operating_expenses set amount=99');await bad('delete from operating_expenses');
  await q("select set_config('request.jwt.claim.sub',$1,true)",[outsider]);assert.equal((await q('select * from operating_expenses')).length,0);
  await bad("select record_operating_expense($1,current_date,'Other','Blocked expense',1,null)",[uuid()],/Staff access/);
  await bad("select void_operating_expense($1,'Blocked void')",[uuid()],/Staff access/);
  await bad('select financial_report(current_date,current_date)',[],/Staff access/);
  await db.exec('set local role anon');await bad('select * from operating_expenses');await bad("select record_operating_expense($1,current_date,'Other','Blocked expense',1,null)",[uuid()]);
});
test('expense extension can be reapplied after a report replacement without losing records',async()=>{
  const id=uuid();await record(id);
  const stock=await q('select * from stock'),row=await one('select * from operating_expenses where id=$1',[id]),expected=await report();
  await db.exec((await migration()).replace(/^([\s\S]*?)\nbegin;\n/, '$1\n').replace('\ncommit;',''));
  assert.deepEqual(await one('select * from operating_expenses where id=$1',[id]),row);assert.deepEqual(await q('select * from stock'),stock);assert.deepEqual(await report(),expected);
});
test('production WIP and scrap are preserved when the production schema is present',async()=>{
  // Exact financial fields from the separate 010 production integration contract.
  await db.exec("create table production_orders(material_cost numeric,status text,quantity_good integer,started_at timestamptz,finished_at timestamptz)");
  await db.exec("insert into production_orders values(4,'In Progress',0,now()-interval '1 day',null),(3,'Completed',0,now()-interval '1 day',now())");
  await record();const r=await report();assert.equal(r.production_scrap_expense,3);assert.equal(r.current_inventory,24);assert.equal(r.operating_profit,-13.25);assert.equal(r.opening_inventory,27);
});
