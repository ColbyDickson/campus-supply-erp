const today = () => new Date().toISOString().slice(0, 10);
const dateLabel = value => value ? new Date(`${value}T00:00:00Z`).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}) : '—';
const stamp = value => value ? new Date(value).toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : '—';
const qty = value => Number(value||0).toLocaleString('en-US');
const rate = (a,b) => b ? `${(Number(a)/Number(b)*100).toFixed(1)}%` : '—';
const cycle = value => value==null ? '—' : `${Number(value).toFixed(1)} hrs`;

export function productionModule({S,modal,button,options,locationName,load,render,notify}) {
  let orders=[], report=null, loadError=null;
  const p=id=>S.products.find(x=>x.id===id);
  const bomFor=id=>S.bom.filter(x=>x.parent_id===id);
  const open=html=>{modal.innerHTML=html;modal.showModal();};
  const code=id=>`WO-${id.slice(0,8).toUpperCase()}`;
  const heading=(title,subtitle='')=>`<div class="dialog-heading"><div><p class="eyebrow">PRODUCTION ORDER</p><h2>${title}</h2>${subtitle?`<p>${subtitle}</p>`:''}</div>${button('×','close','icon-button','aria-label="Close dialog"')}</div>`;
  const kitOptions=()=>S.products.filter(x=>x.is_kit).map(x=>({...x,name:`${x.name} · ${x.sku}`}));
  function preview(id,quantity=1){
    const components=bomFor(id);
    return components.length?`<div class="bom-preview"><strong>Bill of materials for ${qty(quantity)} planned</strong>${components.map(row=>`<div><span>${escape(p(row.component_id)?.name||'Component')}</span><span>${qty(Number(row.quantity)*Number(quantity))} × ${escape(p(row.component_id)?.sku||'')}</span></div>`).join('')}<small>Issuing the order deducts these components from the selected location.</small></div>`:'<p class="pending-note">This item has no bill of materials. Add a BOM before production.</p>';
  }
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  async function refresh(){
    const [a,b]=await Promise.all([
      // Products also relate through production_order_materials. Select the
      // direct finished-product FK so PostgREST does not report PGRST201.
      S.client.from('production_orders').select('*,products!production_orders_product_id_fkey(name,sku),locations!production_orders_location_id_fkey(name)').order('created_at',{ascending:false}).limit(100),
      S.client.rpc('production_report',{p_from:S.from,p_to:S.to}),
    ]);
    loadError=a.error||b.error||null;
    orders=a.data||[];report=loadError?null:b.data||null;
  }
  function newOrder(){
    const products=kitOptions(), defaultProduct=products[0]?.id;
    if(!products.length)throw new Error('No kit or parent items are available to build.');
    open(`${heading('Create a build','Choose a parent item, quantity, location, and target finish date.')}
      <form id="production-create-form"><label>Item to build<select name="product" id="production-product" required>${options(products,defaultProduct)}</select></label>
      <label>Build at<select name="location" required>${options(S.locations,S.location)}</select></label>
      <label>Quantity to start<input name="quantity" id="production-quantity" type="number" min="1" max="10000" step="1" value="5" required></label>
      <label>Target finish date<input name="due" type="date" min="${today()}" value="${today()}" required></label>
      <div class="production-bom-preview">${preview(defaultProduct,5)}</div><button class="primary wide">Create production order</button></form>`);
  }
  function completeOrder(id){
    const order=orders.find(x=>x.id===id);if(!order)throw new Error('Production order is no longer available. Refresh and try again.');
    open(`${heading('Record production results',`${code(id)} · ${order.products?.name||p(order.product_id)?.name} · ${qty(order.quantity_started)} started`)}
      <form id="production-complete-form" data-order="${id}">
      <div class="three-fields"><label>Good quantity<input name="good" type="number" min="0" max="${order.quantity_started}" step="1" value="${order.quantity_started}" required></label>
      <label>Scrapped<input name="scrapped" type="number" min="0" max="${order.quantity_started}" step="1" value="0" required></label>
      <label>Reworked<input name="reworked" type="number" min="0" max="${order.quantity_started}" step="1" value="0" required></label></div>
      <label>Quality reason<select name="reason"><option value="">No quality issue</option><option value="QUALITY_FAILURE">Quality failure</option><option value="MATERIAL_DEFECT">Material defect</option><option value="PROCESS_ERROR">Process error</option><option value="OTHER">Other</option></select></label>
      <label>Quality notes<textarea name="note" maxlength="500" placeholder="What caused scrap or rework? Required when either quantity is above zero."></textarea></label>
      <p>Good + scrapped + reworked must equal quantity started. Component cost is rolled into good finished items.</p><button class="primary wide">Complete production order</button></form>`);
  }
  async function action(name,id){
    if(name==='prod-new')return newOrder();
    if(name==='prod-start'){
      const order=orders.find(x=>x.id===id),lines=bomFor(order?.product_id)||[];
      if(!lines.length)throw new Error('This parent item has no bill of materials.');
      const list=lines.map(row=>`${qty(Number(row.quantity)*Number(order.quantity_planned))} ${p(row.component_id)?.name||'component'}`).join(', ');
      if(!confirm(`Issue ${code(id)}? This consumes ${list} from ${order.locations?.name||locationName(order.location_id)}.`))return;
      const {error}=await S.client.rpc('issue_production_order',{p_order:id});if(error)throw error;
      await load();await refresh();render();notify('Production started. Components were issued to the work order.');return;
    }
    if(name==='prod-complete')return completeOrder(id);
    if(name==='prod-cancel'){
      if(!confirm(`Cancel ${code(id)}? Only a planned order can be cancelled.`))return;
      const {error}=await S.client.rpc('cancel_production_order',{p_order:id});if(error)throw error;
      await refresh();render();notify('Production order cancelled.');
    }
  }
  async function submit(form){
    const data=new FormData(form);
    if(form.id==='production-create-form'){
      const id=crypto.randomUUID(),{error}=await S.client.rpc('create_production_order',{p_id:id,p_product:data.get('product'),p_location:data.get('location'),p_quantity:Number(data.get('quantity')),p_due_date:data.get('due')});
      if(error)throw error;modal.close();await refresh();render();notify(`Production order ${code(id)} created.`);return;
    }
    if(form.id==='production-complete-form'){
      const {error}=await S.client.rpc('complete_production_order',{p_order:form.dataset.order,p_good:Number(data.get('good')),p_scrapped:Number(data.get('scrapped')),p_reworked:Number(data.get('reworked')),p_reason:data.get('reason')||null,p_note:String(data.get('note')).trim()||null});
      if(error)throw error;modal.close();await load();await refresh();render();notify('Finished goods received. Production and quality history were updated.');return;
    }
    if(form.id==='production-report-form'){
      if(data.get('to')<data.get('from'))throw new Error('End date must be on or after start date.');
      S.from=data.get('from');S.to=data.get('to');await refresh();render();
    }
  }
  function change(target){
    if(target.id==='production-product'||target.id==='production-quantity'){
      const el=modal.querySelector('.production-bom-preview');if(el)el.innerHTML=preview(modal.querySelector('#production-product').value,Number(modal.querySelector('#production-quantity').value)||0);
    }
  }
  function view(){
    if(loadError){
      const missingSetup=['42P01','42883','PGRST202','PGRST205'].includes(loadError.code);
      return `<section class="panel"><div class="panel-heading"><div><h2>${missingSetup?'Production setup needed':'Production could not load'}</h2><p>${missingSetup?'The production table or reporting function is unavailable.':'Try refreshing. If the problem continues, share the message below with the project owner.'}</p></div></div>${missingSetup?'<p>Ask the project owner to check whether <code>supabase/010_production.sql</code> was applied after migration 009. Apply it only if it has not already been run. After installing production, apply or reapply <code>supabase/011_financial_reporting_expenses.sql</code> to preserve expense reporting.</p>':''}<p>${escape(loadError.message)}</p></section>`;
    }
    const reportRows=report?.orders||[],active=orders.filter(x=>['Planned','In Progress'].includes(x.status));
    const m=report?.metrics||{};
    return `<section class="metrics">${metric('MATERIAL COST / GOOD UNIT',Number(m.good)?money(Number(m.material_cost)/Number(m.good)):'—',`${qty(m.completed_orders)} completed builds · ${qty(m.good)} good units`)}${metric('FIRST-PASS YIELD',m.yield_rate==null?'—':`${Number(m.yield_rate).toFixed(1)}%`,`${qty(m.good)} good of ${qty(m.started)} started`,'highlight')}${metric('SCRAP RATE',m.scrap_rate==null?'—':`${Number(m.scrap_rate).toFixed(1)}%`,`${qty(m.scrapped)} scrapped · ${qty(m.reworked)} reworked`)}${metric('AVERAGE CYCLE',cycle(m.average_cycle_hours),'Start to finish')}</section>
      <form id="production-report-form" class="date-filter"><label>From (UTC)<input name="from" type="date" value="${escape(S.from)}" required></label><label>Through (UTC)<input name="to" type="date" value="${escape(S.to)}" required></label><button class="primary">Apply dates</button><span class="report-cost">Material cost of completed builds: <strong>${money(m.material_cost||0)}</strong></span></form>
      <section class="panel"><div class="panel-heading"><div><h2>Open production orders</h2><p>Issuing a build consumes BOM components at its location; completion receives good units at rolled-up component cost.</p></div>${button('＋ New production order','prod-new','primary')}</div>
      <div class="table-wrap"><table><thead><tr><th>WORK ORDER</th><th>ITEM</th><th>LOCATION</th><th>PLANNED</th><th>STARTED</th><th>DUE</th><th>STATUS</th><th>ACTION</th></tr></thead><tbody>${active.map(o=>`<tr><td><span class="mono">${code(o.id)}</span><small>Created ${dateLabel(o.created_at.slice(0,10))}</small></td><td><strong>${escape(o.products?.name||p(o.product_id)?.name)}</strong><small>${escape(o.products?.sku||p(o.product_id)?.sku)}</small></td><td>${escape(o.locations?.name||locationName(o.location_id))}</td><td>${qty(o.quantity_planned)}</td><td>${qty(o.quantity_started)}</td><td>${dateLabel(o.due_date)}</td><td><span class="badge">${escape(o.status)}</span></td><td>${o.status==='Planned'?button('Issue components',`prod-start:${o.id}`,'small-button')+' '+button('Cancel',`prod-cancel:${o.id}`,'small-button'):button('Complete build',`prod-complete:${o.id}`,'small-button')}</td></tr>`).join('')||'<tr><td colspan="8" class="empty">No open production orders. Create a build to get started.</td></tr>'}</tbody></table></div></section>
      <section class="panel"><div class="panel-heading"><div><h2>Production report</h2><p>${escape(S.from)} — ${escape(S.to)} · orders grouped by start date</p></div><span class="badge">${qty(m.orders)} orders</span></div><div class="table-wrap"><table><thead><tr><th>WORK ORDER / DATES</th><th>ITEM / LOCATION</th><th>STARTED</th><th>GOOD</th><th>SCRAP</th><th>REWORK</th><th>YIELD</th><th>MATERIAL COST</th><th>QUALITY NOTES</th></tr></thead><tbody>${reportRows.map(o=>`<tr><td><span class="mono">${code(o.id)}</span><small>${stamp(o.started_at)} · ${stamp(o.finished_at)}</small></td><td><strong>${escape(o.product_name)}</strong><small>${escape(o.location_name)}</small></td><td>${qty(o.quantity_started)}</td><td>${qty(o.quantity_good)}</td><td>${qty(o.quantity_scrapped)}</td><td>${qty(o.quantity_reworked)}</td><td>${o.quantity_started?rate(o.quantity_good,o.quantity_started):'—'}</td><td>${money(o.material_cost)}</td><td>${o.quality_reason_code?`<span class="badge warning">${escape(o.quality_reason_code.replaceAll('_',' '))}</span><small>${escape(o.quality_note)}</small>`:'—'}</td></tr>`).join('')||'<tr><td colspan="9" class="empty">No production orders in this range.</td></tr>'}</tbody></table></div><p class="hint">Yield = good units ÷ started units. Scrap rate = scrapped units ÷ started units. Reworked units are reported separately and are not counted as good output until a future build records them.</p></section>`;
  }
  const metric=(label,value,description,accent='')=>`<article class="metric ${accent}"><span>${label}</span><strong>${value}</strong><small>${description}</small></article>`;
  const money=value=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(value||0));
  function reset(){orders=[];report=null;loadError=null;}
  return {refresh,view,action,submit,change,reset};
}
