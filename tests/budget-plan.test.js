import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { budgetCents, buildBudgetPlan } from '../src/budget-plan.js';
import { loadBudgetSnapshot } from '../src/budget-purchasing.js';

const order=(id,quantity=1,required_date='2026-12-15',product_id='c',location_id='store')=>({id,customer_id:'customer',location_id,required_date,status:'Order Placed',created_at:'2026-12-01T12:00:00Z',sales_order_lines:[{product_id,quantity}]});
const po=(quantity=5,date='2026-12-05',location='store',status='Order Sent')=>({id:'po',supplier_id:'s',status,delivery_location_id:location,expected_date:date,purchase_lines:[{product_id:'c',quantity,received:0,cancelled_quantity:0}]});
function data(){return {asOf:'2026-12-01',products:[{id:'c',name:'Component',sku:'COMP',supplier_id:'s',is_kit:false,standard_cost:1,lead_days:3},{id:'d',name:'Second part',sku:'PART',supplier_id:'s',is_kit:false,standard_cost:2,lead_days:3},{id:'kit',name:'Kit',sku:'KIT',is_kit:true,standard_cost:4,lead_days:2}],suppliers:[{id:'s',name:'Supplier',quoted_lead_days:4}],bom:[{parent_id:'kit',component_id:'c',quantity:2},{parent_id:'kit',component_id:'d',quantity:1}],stock:[],orders:[],purchases:[],builds:[]};}
const run=(s,budget='150',includeLate=false)=>buildBudgetPlan(s,{budget,includeLate});

test('budget validation uses cents, accepts zero, and rejects invalid or excessive money',()=>{
  assert.equal(budgetCents('0'),0);assert.equal(budgetCents('0.30'),30);assert.equal(budgetCents('1000000'),100000000);
  for(const value of ['-1','1.001','NaN','Infinity','','1e2','1000000.01'])assert.throws(()=>budgetCents(value));
});
test('due dates take priority over input order and a complete order fits exactly',()=>{
  const s=data();s.orders=[order('later',4,'2026-12-20'),order('urgent',3,'2026-12-10')];
  const r=run(s,'3');assert.equal(r.orders[0].id,'urgent');assert.equal(r.orders[0].plan_status,'funded');assert.equal(r.orders[1].plan_status,'budget');assert.equal(r.spent_cents,300);assert.equal(r.remaining_cents,0);
});
test('an unaffordable complete order gives its stock back so a smaller order can fit',()=>{
  const s=data();s.stock=[{product_id:'c',location_id:'store',quantity:2}];s.orders=[order('large',10,'2026-12-10'),order('small',5,'2026-12-11')];
  const r=run(s,'3');assert.equal(r.orders[0].plan_status,'budget');assert.equal(r.orders[1].plan_status,'funded');assert.equal(r.orders[1].allocations[0].stock,2);assert.equal(r.groups[0].lines[0].quantity,3);
});
test('kit stock is used first and complete BOM purchases are budgeted together',()=>{
  const s=data();s.stock=[{product_id:'kit',location_id:'store',quantity:1},{product_id:'c',location_id:'store',quantity:2}];s.purchases=[po(1)];s.orders=[order('kits',3,'2026-12-15','kit')];
  const r=run(s,'5');assert.equal(r.spent_cents,500);assert.equal(r.orders[0].builds[0].quantity,2);assert.equal(r.orders[0].allocations.find(a=>a.product_id==='c').incoming,1);
  assert.deepEqual(r.groups[0].lines.map(l=>[l.product_id,l.quantity]).sort(),[['c',1],['d',2]]);
  assert.equal(run(s,'4.99').spent_cents,0);assert.equal(run(s,'4.99').groups.length,0);
});
test('shared stock and incoming units cannot support two orders at once',()=>{
  const s=data();s.stock=[{product_id:'c',location_id:'store',quantity:2}];s.purchases=[po(2)];s.orders=[order('one',3),order('two',3)];
  const r=run(s,'2');assert.equal(r.spent_cents,200);assert.equal(r.groups[0].lines[0].quantity,2);assert.equal(r.orders.filter(o=>o.plan_status==='covered').length,1);
});
test('partial receipts and cancellations reduce incoming supply without double counting stock',()=>{
  const s=data();const incoming=po(10);incoming.purchase_lines[0].received=3;incoming.purchase_lines[0].cancelled_quantity=2;s.purchases=[incoming];s.stock=[{product_id:'c',location_id:'store',quantity:3}];s.orders=[order('one',9)];
  const r=run(s);assert.equal(r.groups[0].lines[0].quantity,1);assert.equal(r.orders[0].allocations[0].incoming,5);
});
test('wrong-location, late, overdue, unassigned and draft POs cannot cover timely demand',()=>{
  const s=data();s.orders=[order('one',3,'2026-12-10')];s.purchases=[po(10,'2026-12-11'),po(10,'2026-11-30'),po(10,'2026-12-05','other'),po(10,'2026-12-05',null),po(10,'2026-12-05','store','Draft')];
  const r=run(s);assert.equal(r.spent_cents,300);assert.equal(r.excluded_incoming,20);assert.equal(r.groups[0].existing_drafts.length,1);
  s.purchases=[{...po(3,'2026-12-20'),planning_date:'2026-12-06'}];assert.equal(run(s).spent_cents,0);
});
test('issued builds supply finished kits without buying already-issued components again',()=>{
  const s=data();s.orders=[order('one',3,'2026-12-15','kit')];s.builds=[{product_id:'kit',location_id:'store',due_date:'2026-12-10',status:'In Progress',quantity_started:3,quantity_good:0}];
  assert.equal(run(s,'0').orders[0].plan_status,'covered');assert.equal(run(s,'0').orders[0].builds.length,0);
  s.builds[0].status='Planned';assert.ok(run(s).spent_cents>0);
});
test('parent and component lead time include supplier quote and flag late funding explicitly',()=>{
  const s=data();s.orders=[order('rush',1,'2026-12-05','kit')];
  const r=run(s);assert.equal(r.orders[0].plan_status,'timing');assert.equal(r.orders[0].ready_date,'2026-12-07');assert.equal(r.spent_cents,0);
  const late=run(s,'150',true);assert.equal(late.orders[0].plan_status,'funded');assert.equal(late.orders[0].late,true);assert.equal(late.spent_cents,400);
});
test('zero budget can support stock-only orders and does not buy a partial shortage',()=>{
  const s=data();s.stock=[{product_id:'c',location_id:'store',quantity:2}];s.orders=[order('one',2),order('two',1)];
  const r=run(s,'0');assert.equal(r.orders[0].plan_status,'covered');assert.equal(r.orders[1].plan_status,'budget');assert.equal(r.spent_cents,0);
});
test('missing BOM, nested kit, supplier and estimated cost are actionable blockers',()=>{
  for(const change of [s=>{s.bom=[];},s=>{s.products.find(p=>p.id==='c').is_kit=true;},s=>{s.products.find(p=>p.id==='c').supplier_id=null;},s=>{s.products.find(p=>p.id==='c').standard_cost=0;}]){
    const s=data();s.orders=[order('bad',1,'2026-12-15','kit')];change(s);const r=run(s);assert.equal(r.orders[0].plan_status,'blocked');assert.equal(r.spent_cents,0);assert.equal(r.groups.length,0);
  }
});
test('cancelled, fulfilled and out-of-horizon orders are excluded and locations stay separate',()=>{
  const s=data();s.orders=[order('valid'),{...order('cancel'),status:'Cancelled'},{...order('fulfilled'),status:'Fulfilled'},order('future',1,'2027-01-01')];s.stock=[{product_id:'c',location_id:'other',quantity:100}];
  const r=run(s);assert.equal(r.orders.length,1);assert.equal(r.spent_cents,100);
});
test('cent arithmetic never overspends and planning leaves all source records unchanged',()=>{
  const s=data();s.products[0].standard_cost=.1;s.orders=[order('one',3),order('two',4),order('three',2)];const before=structuredClone(s);
  for(const budget of ['0','.29','0.30','0.60','0.90']){
    const r=run(s,budget==='.29'?'0.29':budget);assert.ok(r.spent_cents<=r.budget_cents);assert.equal(r.spent_cents+r.remaining_cents,r.budget_cents);assert.equal(r.groups.reduce((n,g)=>n+g.amount_cents,0),r.spent_cents);
  }
  assert.deepEqual(s,before);assert.equal(run(s,'0.29').orders[0].plan_status,'budget');assert.equal(run(s,'0.30').orders[0].plan_status,'funded');
});
test('draft lines group by supplier/location and trace purchases to supported orders',()=>{
  const s=data();s.orders=[order('one',1),order('two',2),order('three',1,'2026-12-15','c','other')];const r=run(s);
  assert.equal(r.groups.length,2);assert.equal(r.groups[0].lines[0].quantity,3);assert.deepEqual(r.groups[0].lines[0].order_ids,['one','two']);
});
test('snapshot loader pages beyond 200 orders and uses explicit FK joins and read-only requests',async()=>{
  const s=data(),orders=Array.from({length:401},(_,i)=>order(String(i).padStart(4,'0'))),requests=[];
  const tables={...s,sales_orders:orders,purchase_orders:[],production_orders:[]};
  const client=createClient('https://demo.supabase.co','sb_publishable_test',{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:async(input,init={})=>{
    const url=new URL(typeof input==='string'?input:input.url);requests.push({url,method:init.method||'GET'});
    const table=url.pathname.split('/').at(-1),offset=Number(url.searchParams.get('offset')||0),limit=Number(url.searchParams.get('limit')||1000);
    return new Response(JSON.stringify(tables[table].slice(offset,offset+limit)),{headers:{'content-type':'application/json'}});
  }}});
  const snapshot=await loadBudgetSnapshot(client,'2026-12-01');assert.equal(snapshot.orders.length,401);
  assert.equal(requests.filter(r=>r.url.pathname.endsWith('/sales_orders')).length,3);
  const query=requests.find(r=>r.url.pathname.endsWith('/sales_orders')).url.searchParams;
  assert.equal(query.get('status'),'eq.Order Placed');assert.equal(query.get('required_date'),'lte.2026-12-28');assert.match(query.get('select'),/!sales_order_lines_sales_order_id_fkey/);
  assert.ok(requests.every(r=>r.method==='GET'));
});
