// Exercise the real Supabase query builder against a simulated PostgREST
// transport. Live Supabase and a real browser remain separate manual checks.
import { createClient } from '@supabase/supabase-js';
import { Window } from 'happy-dom';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productionModule } from '../src/production.js';

const product='11111111-1111-4111-8111-111111111111';
const location='22222222-2222-4222-8222-222222222222';
const order={id:'33333333-3333-4333-8333-333333333333',product_id:product,location_id:location,
  quantity_planned:5,quantity_started:0,status:'Planned',created_at:'2026-11-30T12:00:00Z',due_date:'2026-12-02'};
const ambiguity={code:'PGRST201',message:"Could not embed because more than one relationship was found for 'production_orders' and 'products'"};

function fixture(t) {
  const window=new Window();
  t.after(()=>window.happyDOM.close());
  const root=window.document.createElement('main');
  let ordersError=null,reportError=null;
  const queries=[];
  const client=createClient('https://demo.supabase.co','sb_publishable_test',{
    auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
    global:{fetch:async(input)=>{
      const url=new URL(typeof input==='string'?input:input.url);
      let result,error;
      if(url.pathname==='/rest/v1/production_orders') {
        const select=url.searchParams.get('select');queries.push(select);
        // Migration 010 has both a direct finished-product FK and an indirect
        // products relationship through production_order_materials.
        error=ordersError||(!select.includes('products!production_orders_product_id_fkey(')?ambiguity:null);
        result=[{...order,products:{name:'Study kit',sku:'KIT-01'},locations:{name:'Storefront'}}];
      }else if(url.pathname==='/rest/v1/rpc/production_report') {
        error=reportError;result={orders:[],metrics:{}};
      }else throw new Error(`Unexpected request: ${url.pathname}`);
      return new Response(JSON.stringify(error||result),{status:error?400:200,headers:{'content-type':'application/json'}});
    }},
  });
  const module=productionModule({
    S:{client,from:'2026-11-01',to:'2026-12-02',products:[],locations:[],bom:[]},
    modal:window.document.createElement('dialog'),button:(label)=>`<button>${label}</button>`,
    options:()=>'',locationName:()=>'',load:async()=>{},render:()=>{},notify:()=>{},
  });
  return {queries,module,root,
    failOrders:error=>{ordersError=error;},failReport:error=>{reportError=error;},
    render:async()=>{await module.refresh();root.innerHTML=module.view();return root;},
  };
}

test('production loads the finished product when the materials relationship is also present',async t=>{
  const f=fixture(t),root=await f.render();
  assert.match(root.textContent,/Open production orders/);
  assert.match(root.textContent,/Study kit/);
  assert.match(root.textContent,/KIT-01/);
  assert.match(root.textContent,/Storefront/);
  assert.match(root.textContent,/Issue components/);
  assert.doesNotMatch(root.textContent,/setup needed|could not load/i);
  assert.equal(f.queries.length,1);
});

test('relationship and permission errors do not advise rerunning migrations, and refresh can recover',async t=>{
  const f=fixture(t);
  for(const error of [ambiguity,{code:'42501',message:'Permission denied <script>alert(1)</script>'}]) {
    f.failOrders(error);const root=await f.render();
    assert.match(root.textContent,/Production could not load/);
    assert.ok(root.textContent.includes(error.message));
    assert.doesNotMatch(root.textContent,/setup needed|\.sql/);
    assert.equal(root.querySelector('script'),null);
  }
  f.failOrders(null);
  assert.match((await f.render()).textContent,/Open production orders/);
});

test('missing production table or report identifies migration 010 and the expense reporting follow-up',async t=>{
  const f=fixture(t);
  for(const code of ['42P01','PGRST205']) {
    f.failOrders({code,message:'Production table is unavailable'});
    const root=await f.render();
    assert.match(root.textContent,/Production setup needed/);
    assert.match(root.textContent,/010_production\.sql/);
    assert.match(root.textContent,/011_financial_reporting_expenses\.sql/);
    assert.doesNotMatch(root.textContent,/009_production\.sql/);
  }
  f.failOrders(null);
  for(const code of ['42883','PGRST202']) {
    f.failReport({code,message:'Production report is unavailable'});
    assert.match((await f.render()).textContent,/Production setup needed/);
  }
  f.module.reset();f.root.innerHTML=f.module.view();
  assert.match(f.root.textContent,/Open production orders/);
});
