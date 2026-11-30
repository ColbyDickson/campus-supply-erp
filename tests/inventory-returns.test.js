import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { refundForQuantity } from '../src/returns.js';

let db;
const staff=randomUUID(),otherStaff=randomUUID(),outsider=randomUUID(),customer=randomUUID(),loc=randomUUID(),otherLoc=randomUUID(),thirdLoc=randomUUID(),pen=randomUUID(),book=randomUUID(),kit=randomUUID(),supplier=randomUUID();
const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
const one=async(sql,args=[]) => (await q(sql,args))[0];
const setUser=id=>q("select set_config('request.jwt.claim.sub',$1,true)",[id]);
const sell=async(items=[{product_id:pen,quantity:3},{product_id:book,quantity:2}],discount=1.01)=>{
  const id=randomUUID();await q('select checkout($1,$2,$3,$4::jsonb,$5)',[id,loc,customer,JSON.stringify(items),discount]);return id;
};
const receipt=async id=>(await one('select returnable_receipt($1) r',[id])).r;
const line=(id,quantity=1,extra={})=>({sale_line_id:id,quantity,disposition:'RESTOCK',reason:'UNWANTED',note:'Customer changed mind',...extra});
const processReturn=(id,sale,lines,replacements=[],discount=0,location=loc)=>q('select process_customer_return($1,$2,$3,$4::jsonb,$5::jsonb,$6)',[id,sale,location,JSON.stringify(lines),JSON.stringify(replacements),discount]);
const report=async()=>(await one('select financial_report(current_date,current_date) r')).r;
const availability=async()=>(await one('select inventory_availability() r')).r;
const stock=async(id=pen,location=loc)=>one('select * from stock where product_id=$1 and location_id=$2',[id,location]);
const number=(x)=>Number(x);
before(async()=>{
  db=new PGlite();
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema public,auth to anon,authenticated;`);
  for(const file of ['001_schema.sql','004_purchasing.sql','005_sales_orders.sql','006_supplier_planning_mrp.sql','008_customer_portal.sql','009_inventory_returns_exchanges.sql','011_financial_reporting_expenses.sql'])await db.exec(await readFile(new URL(`../supabase/${file}`,import.meta.url),'utf8'));
  await q('insert into auth.users(id) values($1),($2),($3)',[staff,otherStaff,outsider]);
  await q("insert into team_members values($1,'Staff'),($2,'Other staff')",[staff,otherStaff]);
  await db.exec(await readFile(new URL('../supabase/007_supplier_history.sql',import.meta.url),'utf8'));
  await q("insert into customers values($1,'Test customer','customer@example.com')",[customer]);
  await q('insert into customer_accounts(user_id,customer_id) values($1,$2)',[outsider,customer]);
  await q("insert into locations values($1,'Storefront'),($2,'Stockroom'),($3,'Campus kiosk')",[loc,otherLoc,thirdLoc]);
  await q("insert into suppliers values($1,'Supplier','supplier@example.com','555-0100',5,30)",[supplier]);
  await db.exec('insert into settings(tax_rate) values(0.0725)');
  for(const [id,sku,price,cost] of [[pen,'PEN',3,1.123456],[book,'BOOK',10,4],[kit,'KIT',20,8]]){
    await q("insert into products(id,sku,barcode,name,category,supplier_id,standard_cost,price,reorder_point,lead_days,is_kit) values($1,$2,$2,$2,'Test',$5,$4,$3,5,3,$6)",[id,sku,price,cost,supplier,id===kit]);
    await q('insert into stock values($1,$2,20,$4),($1,$3,30,$4),($1,$5,0,$4)',[id,loc,otherLoc,cost,thirdLoc]);
    await q("insert into movements(product_id,location_id,quantity,unit_cost,reason,note,created_at) values($1,$2,20,$4,'OPENING','Test stock',now()-interval '1 day'),($1,$3,30,$4,'OPENING','Test stock',now()-interval '1 day')",[id,loc,otherLoc,cost]);
  }
});
after(async()=>{await db?.close();});
beforeEach(async()=>{await db.exec('begin');await setUser(staff);});
afterEach(async()=>{await db.exec('rollback');});

test('partial returns refund original discount/tax, restock original costs and reconcile to full receipt',async()=>{
  const sale=await sell(),r=await receipt(sale),original=await one('select * from sales where id=$1',[sale]);
  await db.exec('update products set price=999;update settings set tax_rate=0.25');
  // Restock to another location with a different weighted cost.
  await q('update stock set average_cost=2 where product_id=$1 and location_id=$2',[pen,otherLoc]);
  const p=r.lines.find(l=>l.product_id===pen),estimate=refundForQuantity(p,1),id=randomUUID();
  await processReturn(id,sale,[line(p.id)],[],0,otherLoc);
  const first=await one('select * from customer_returns where id=$1',[id]);
  assert.equal(number(first.net_refund),estimate.net);assert.equal(number(first.tax_refund),estimate.tax);
  assert.equal((await stock(pen,loc)).quantity,17);assert.equal((await stock(pen,otherLoc)).quantity,31);
  assert.ok(Math.abs(number((await stock(pen,otherLoc)).average_cost)-(30*2+1.123456)/31)<0.000001);
  const remaining=(await receipt(sale)).lines.map(l=>line(l.id,l.remaining)).filter(l=>l.quantity);
  await processReturn(randomUUID(),sale,remaining);
  const totals=await one('select sum(net_refund) n,sum(tax_refund) t,sum(cost_reversed) c from customer_returns where sale_id=$1',[sale]);
  assert.equal(number(totals.n),number(original.subtotal)-number(original.discount));
  assert.equal(number(totals.t),number(original.tax));assert.equal(number(totals.c),number(original.cogs));
  assert.ok((await receipt(sale)).lines.every(l=>l.remaining===0));
  assert.equal(number((await report()).net_sales),0);assert.equal(number((await report()).cogs),0);
  assert.deepEqual(await one('select * from sales where id=$1',[sale]),original);
});

test('all one-unit partial refunds exhaust rounding cents exactly and accept free original receipts',async()=>{
  const sale=await sell([{product_id:pen,quantity:3}],0.01),r=await receipt(sale),l=r.lines[0];
  for(let i=0;i<3;i++)await processReturn(randomUUID(),sale,[line(l.id)]);
  assert.equal(number((await report()).net_sales),0);assert.equal(number((await report()).cogs),0);
  const free=await sell([{product_id:book,quantity:1}],10);
  await processReturn(randomUUID(),free,[line((await receipt(free)).lines[0].id)]);
  assert.equal(number((await report()).net_sales),0);
});

test('quality failure writes off unsaleable intake, reverses cost and records loss without increasing saleable stock',async()=>{
  const sale=await sell(),r=await receipt(sale),p=r.lines.find(l=>l.product_id===pen),before=await stock();
  const id=randomUUID();await processReturn(id,sale,[line(p.id,1,{reason:'QUALITY_FAILURE',disposition:'WRITE_OFF',note:'Ink cartridge leaks'})]);
  assert.deepEqual(await stock(),before);
  const ret=await one('select * from customer_returns where id=$1',[id]),rep=await report();
  assert.equal(number(ret.quality_loss),number(ret.cost_reversed));assert.equal(number(rep.return_writeoff_expense),number(ret.cost_reversed));
  const movements=await q('select reason,quantity from movements where customer_return_line_id in(select id from customer_return_lines where return_id=$1)',[id]);
  assert.equal(movements.length,2);assert.equal(movements.reduce((n,m)=>n+m.quantity,0),0);
  assert.equal(number(rep.operating_profit),Math.round((number(rep.net_sales)-number(rep.cogs)-number(rep.return_writeoff_expense))*100)/100);
});

test('exchange is atomic, links replacement sale and records net collection or refund',async()=>{
  const sale=await sell(),p=(await receipt(sale)).lines.find(l=>l.product_id===pen),id=randomUUID();
  await processReturn(id,sale,[line(p.id)], [{product_id:book,quantity:1}],0.5);
  const ret=await one('select * from customer_returns where id=$1',[id]),replacement=await one('select * from sales where id=$1',[id]);
  assert.equal(ret.exchange_sale_id,id);assert.equal(replacement.customer_id,customer);
  assert.equal(number(ret.settlement),Math.round((number(replacement.total)-number(ret.net_refund)-number(ret.tax_refund))*100)/100);
  assert.ok(number(ret.settlement)>0);assert.equal((await stock()).quantity,18);assert.equal((await stock(book)).quantity,17);
  const id2=randomUUID(),bookLine=(await receipt(sale)).lines.find(l=>l.product_id===book);
  await processReturn(id2,sale,[line(bookLine.id)], [{product_id:pen,quantity:1}]);
  assert.ok(number((await one('select settlement from customer_returns where id=$1',[id2])).settlement)<0);
});

test('same-item exchange can consume good returned stock, but failed-quality stock cannot fulfill it',async()=>{
  const sale=await sell([{product_id:pen,quantity:20}],0),p=(await receipt(sale)).lines[0];
  assert.equal((await stock()).quantity,0);
  await processReturn(randomUUID(),sale,[line(p.id)], [{product_id:pen,quantity:1}]);
  assert.equal((await stock()).quantity,0);
  await db.exec('savepoint failure');
  await assert.rejects(processReturn(randomUUID(),sale,[line(p.id,1,{reason:'QUALITY_FAILURE',disposition:'WRITE_OFF'})],[{product_id:pen,quantity:1}]),/Insufficient stock/);
  await db.exec('rollback to failure');assert.equal((await receipt(sale)).lines[0].returned,1);
});

test('failed replacement rejects the complete return and leaves stock, refund allowance and reports intact',async()=>{
  const sale=await sell(),r=await receipt(sale),before=await stock(),rep=await report(),id=randomUUID();
  await db.exec('savepoint failure');
  await assert.rejects(processReturn(id,sale,[line(r.lines[0].id)], [{product_id:book,quantity:999}]),/Insufficient stock/);
  await db.exec('rollback to failure');
  assert.deepEqual(await stock(),before);assert.deepEqual(await report(),rep);assert.deepEqual(await receipt(sale),r);
  assert.equal((await q('select id from customer_returns where id=$1',[id])).length,0);
  assert.equal((await q('select id from sales where id=$1',[id])).length,0);
});

test('identical retry has one effect and changed payload or another staff member cannot reuse request ID',async()=>{
  const sale=await sell(),l=(await receipt(sale)).lines[0],id=randomUUID(),lines=[line(l.id)];
  await processReturn(id,sale,lines);const before=await stock();await processReturn(id,sale,lines);assert.deepEqual(await stock(),before);
  await db.exec('savepoint failure');await assert.rejects(processReturn(id,sale,[line(l.id,2)]),/different return/);await db.exec('rollback to failure');
  await setUser(otherStaff);await db.exec('savepoint failure');await assert.rejects(processReturn(id,sale,lines),/different return/);await db.exec('rollback to failure');
  await processReturn(randomUUID(),sale,[line(l.id,l.remaining-1)]);assert.equal((await receipt(sale)).lines.find(x=>x.id===l.id).remaining,0);
});

test('rejects excess, unrelated/duplicate lines, invalid quantities, missing reasons, quality restock and invalid locations',async()=>{
  const sale=await sell(),l=(await receipt(sale)).lines[0],other=await sell(),otherLine=(await receipt(other)).lines[0];
  for(const lines of [[line(l.id,l.quantity+1)],[line(otherLine.id)],[line(l.id),line(l.id)],[line(l.id,0)],[line(l.id,1.5)],[],[line(l.id,1,{reason:null})],[line(l.id,1,{reason:'QUALITY_FAILURE'})],[line(l.id,1,{note:'a'})],[line(l.id,1,{disposition:'UNKNOWN'})]]){
    await db.exec('savepoint failure');await assert.rejects(processReturn(randomUUID(),sale,lines));await db.exec('rollback to failure');
  }
  await db.exec('savepoint failure');await assert.rejects(processReturn(randomUUID(),sale,[line(l.id)],[],0,randomUUID()),/location/);await db.exec('rollback to failure');
  assert.equal((await receipt(sale)).lines.find(x=>x.id===l.id).returned,0);
});

test('returns on later dates appear as negative revenue/cost and trend events without rewriting the original sale day',async()=>{
  const sale=await sell(),r=await receipt(sale);
  await q("update sales set created_at=now()-interval '2 days' where id=$1",[sale]);
  await processReturn(randomUUID(),sale,r.lines.map(l=>line(l.id,l.quantity)));
  const rep=await report();assert.ok(number(rep.net_sales)<0);assert.ok(number(rep.cogs)<0);
  const summary=(await one('select sales_summary(current_date,current_date) r')).r;
  assert.equal(summary.receipt_count,0);assert.equal(summary.return_count,1);assert.equal(number(summary.daily_sales[0].revenue),number(rep.net_sales));
  assert.ok(summary.top_items.every(x=>number(x.units)<0&&number(x.sales)<0));
  const previous=(await one('select financial_report(current_date-2,current_date-2) r')).r;assert.ok(number(previous.net_sales)>0);
  const all=(await one('select financial_report(current_date-2,current_date) r')).r;assert.equal(number(all.net_sales),0);assert.equal(number(all.cogs),0);
  const valuation=await one('select (select sum(quantity*average_cost) from stock) actual,(select sum(quantity*unit_cost) from movements) ledger');
  assert.ok(Math.abs(number(valuation.actual)-number(valuation.ledger))<0.0001);
});

test('staff can read returns but direct writes are denied; customer and anonymous RPC/table access is denied',async()=>{
  const sale=await sell(),r=await receipt(sale);await processReturn(randomUUID(),sale,[line(r.lines[0].id)]);
  await db.exec('set local role authenticated');assert.equal((await q('select * from customer_returns')).length,1);
  for(const sql of ['delete from customer_returns','update customer_return_lines set quantity=999','select * from sale_return_allocations(null)']){
    await db.exec('savepoint failure');await assert.rejects(q(sql),/permission denied/);await db.exec('rollback to failure');
  }
  await setUser(outsider);assert.equal((await q('select * from customer_returns')).length,0);assert.equal((await q('select * from customer_return_lines')).length,0);
  for(const sql of ['select returnable_receipt($1)','select process_customer_return($1,$1,$1,\'[]\')','select inventory_availability()']){
    await db.exec('savepoint failure');await assert.rejects(q(sql,sql.includes('$1')?[sale]:[]),/Staff access required/);await db.exec('rollback to failure');
  }
  await db.exec('set local role anon');
  for(const sql of ['select * from customer_returns','select returnable_receipt(null)','select inventory_availability()','select process_customer_return(null,null,null,\'[]\')']){
    await db.exec('savepoint failure');await assert.rejects(q(sql),/permission denied/);await db.exec('rollback to failure');
  }
});

async function place(quantity,date='current_date',location=loc,product=pen){
  const id=randomUUID();await q(`select create_sales_order($1,$2,$3,${date},$4::jsonb,0)`,[id,customer,location,JSON.stringify([{product_id:product,quantity}])]);return id;
}
async function purchase(quantity,days=4,location=loc){
  const id=randomUUID();await q("insert into purchase_orders(id,supplier_id,sent_at,quoted_lead_days,payment_term_days,expected_date,status,created_by,delivery_location_id) values($1,$2,now(),5,30,current_date+$4::integer,'Order Sent',$3,$5)",[id,supplier,staff,days,location]);
  await q('insert into purchase_lines(purchase_order_id,product_id,quantity,unit_cost) values($1,$2,$3,2)',[id,pen,quantity]);return id;
}
const rowFor=(a,product=pen,location=loc)=>a.rows.find(r=>r.product_id===product&&r.location_id===location);

test('backorders derive from open orders by location and priority without double allocating physical stock',async()=>{
  const first=await place(15),second=await place(12,'current_date+1');
  let a=await availability(),r=rowFor(a);assert.equal(number(r.committed),27);assert.equal(number(r.backordered),7);
  assert.equal(a.backorders.length,1);assert.equal(a.backorders[0].order_id,second);assert.equal(number(a.backorders[0].shortage),7);
  assert.equal(rowFor(a,pen,otherLoc).backordered,0);assert.equal(r.basis,'Estimate if ordered today');assert.equal(r.lead_days,5);
  await q("select transition_sales_order($1,'Cancelled')",[first]);a=await availability();assert.equal(number(rowFor(a).backordered),0);
  await q("select transition_sales_order($1,'Fulfilled')",[second]);assert.equal(number(rowFor(await availability()).committed),0);
});

test('scheduled supply uses sufficient cumulative assigned incoming quantity; wrong-location, draft, overdue and cancelled supply cannot promise dates',async()=>{
  await place(30);const po=await purchase(4,2);await purchase(6,4);await purchase(99,1,otherLoc);await purchase(99,-1);
  const draft=await purchase(99,1);await q("update purchase_orders set status='Draft' where id=$1",[draft]);
  let a=await availability(),r=rowFor(a);assert.equal(r.basis,'Scheduled supply');assert.equal(r.available_date,(await one('select (current_date+4)::text d')).d);assert.equal(number(r.overdue_incoming),99);
  await q('update purchase_lines set cancelled_quantity=quantity where purchase_order_id=$1',[po]);
  r=rowFor(await availability());assert.equal(r.basis,'Estimate if ordered today');assert.equal(r.available_date,(await one('select (current_date+5)::text d')).d);
  await q('update suppliers set quoted_lead_days=8 where id=$1',[supplier]);assert.equal(rowFor(await availability()).lead_days,8);
});

test('receipts, adjustments, transfers and good returns recompute shortages; quality writeoffs do not create availability',async()=>{
  const sale=await sell([{product_id:pen,quantity:3}],0),l=(await receipt(sale)).lines[0];await place(21);
  assert.equal(number(rowFor(await availability()).backordered),4);
  await processReturn(randomUUID(),sale,[line(l.id,1,{reason:'QUALITY_FAILURE',disposition:'WRITE_OFF'})]);assert.equal(number(rowFor(await availability()).backordered),4);
  await processReturn(randomUUID(),sale,[line(l.id)]);assert.equal(number(rowFor(await availability()).backordered),3);
  await q("select transfer_stock($1,$2,$3,1,'Restock storefront')",[pen,otherLoc,loc]);assert.equal(number(rowFor(await availability()).backordered),2);
  const po=await purchase(2),pl=await one('select id from purchase_lines where purchase_order_id=$1',[po]);
  await q('select receive_purchase($1,$2,$3,2)',[randomUUID(),pl.id,loc]);assert.equal(number(rowFor(await availability()).backordered),0);
  await q("select adjust_stock($1,$2,-1,'DAMAGE','Broken item')",[pen,loc]);assert.equal(number(rowFor(await availability()).backordered),1);
});

test('kits without issued supply never invent a supplier availability date; all three locations are represented',async()=>{
  await place(21,'current_date',loc,kit);const a=await availability();assert.equal(a.rows.length,9);
  assert.equal(rowFor(a,kit).available_date,null);assert.equal(rowFor(a,kit).basis,'Production schedule needed');
  assert.equal(rowFor(a,book,thirdLoc).basis,'Estimate if ordered today');
  await q('update products set supplier_id=null where id=$1',[book]);assert.equal(rowFor(await availability(),book,thirdLoc).available_date,null);
});
