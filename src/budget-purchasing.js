import { money, escapeHtml as e, utcDay } from './domain.js';
import { budgetCents, buildBudgetPlan, shiftDay } from './budget-plan.js';

// Page every source independently; a customer's order can be beyond the first
// UI page. All reads use the signed-in staff client's existing RLS permissions.
async function allRows(query) {
  const rows = [];
  for (let offset = 0; ; offset += 200) {
    const { data, error } = await query().range(offset, offset + 199);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 200) return rows;
  }
}
export async function loadBudgetSnapshot(client, asOf = utcDay()) {
  const through = shiftDay(asOf, 27);
  const sources = {
    products: () => client.from('products').select('id,name,sku,is_kit,supplier_id,standard_cost,lead_days').order('id'),
    suppliers: () => client.from('suppliers').select('id,name,quoted_lead_days').order('id'),
    stock: () => client.from('stock').select('product_id,location_id,quantity').order('product_id').order('location_id'),
    bom: () => client.from('bom').select('parent_id,component_id,quantity').order('parent_id').order('component_id'),
    orders: () => client.from('sales_orders').select('id,customer_id,location_id,required_date,status,created_at,subtotal,discount,sales_order_lines!sales_order_lines_sales_order_id_fkey(product_id,quantity)').eq('status','Order Placed').lte('required_date',through).order('required_date').order('created_at').order('id'),
    purchases: () => client.from('purchase_orders').select('id,supplier_id,status,delivery_location_id,expected_date,planning_date,purchase_lines!purchase_lines_purchase_order_id_fkey(product_id,quantity,received,cancelled_quantity)').in('status',['Order Sent','Draft']).order('id'),
    builds: () => client.from('production_orders').select('id,product_id,location_id,due_date,status,quantity_started,quantity_good').eq('status','In Progress').order('id'),
  };
  return { asOf, ...Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([key, query]) => [key, await allRows(query)]))) };
}

export function budgetPurchasingModule({ S, modal, button, locationName, render, draftPurchase, refreshCatalog, scorecards }) {
  let snapshot = null, plan = null, error = '', loading = false, generation = 0;
  let draftBudget = '150.00', draftLate = false, applied = { budget: '150.00', includeLate: false }, loadedAt = '';
  const p = id => snapshot?.products.find(p => p.id === id);
  const supplier = id => snapshot?.suppliers.find(s => s.id === id);
  const cost = cents => money(cents / 100);
  const orderCode = id => id.slice(0,8).toUpperCase();
  const statusLabel = order => ({ funded:'Funded', covered:'No new purchasing', budget:'Over budget', timing:'Timing risk', blocked:'Needs setup' }[order.plan_status]);
  async function refresh() {
    const request = ++generation, user = S.session?.user?.id;
    loading = true;
    try {
      const next = await loadBudgetSnapshot(S.client);
      if (request !== generation || user !== S.session?.user?.id) return;
      const result = buildBudgetPlan(next, applied);
      snapshot = next; plan = result; error = ''; loadedAt = new Date().toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
    } catch (err) {
      if (request === generation) { error = err.message || 'Budget data could not load.'; plan = null; snapshot = null; }
    } finally { if (request === generation) loading = false; }
  }
  function dirty() {
    try { return plan && (budgetCents(draftBudget) !== plan.budget_cents || draftLate !== plan.includeLate); } catch { return true; }
  }
  function view(pending = false) {
    const form = `<section class="panel planning-panel budget-intro"><div class="panel-heading"><div><p class="eyebrow">PURCHASING DECISION TOOL</p><h2>Spend your budget on complete orders</h2><p>Choose which confirmed customer orders to support with new material purchases over the next four weeks.</p></div></div>
      <form id="sp-budget-form" class="budget-form"><label>New purchasing budget ($)<input id="budget-amount" name="budget" type="number" min="0" max="1000000" step="0.01" value="${e(draftBudget)}" required></label><label class="budget-checkbox"><input id="budget-late" name="late" type="checkbox" ${draftLate?'checked':''}>Allow purchases for orders forecast late</label><button class="primary" ${loading?'disabled':''}>${loading?'Checking records…':'Build plan'}</button></form>
      <p>Earlier due dates come first. An order is funded in full or skipped so a smaller order can still fit. Existing stock and timely incoming supply are allocated once, at the order’s location. Stock left by skipped orders can support later orders in this scenario.</p>
      <p class="hint">This is a materials estimate at catalog cost, excluding tax, freight, existing bills and ordering overhead. It does not reserve stock, spend money or send orders. Quotes and arrival dates need supplier confirmation. ${button('Refresh records','sp-budget-refresh','secondary',loading?'disabled':'')}</p></section>`;
    if (error) return `${form}<section class="panel planning-panel"><h2>Budget data could not load</h2><p>${e(error)}</p><p>Check your connection and existing sales-order, purchasing and production setup, then Refresh records. Existing purchasing remains available.</p></section>`;
    if (!plan) return `${form}<section class="panel"><p>${loading?'Loading the planning records…':'Build a plan to see the recommendation.'}</p></section>`;
    const supported = plan.orders.filter(o => ['funded','covered'].includes(o.plan_status));
    const funded = supported.filter(o => o.plan_status === 'funded');
    return `${form}${dirty()?'<div class="pending-note">Inputs changed. Select Build plan to apply them; the results below still use the previous budget.</div>':''}
      <section class="metrics budget-metrics">${metric('PLAN BUDGET',cost(plan.budget_cents),'For new materials')}${metric('SUGGESTED PURCHASES',cost(plan.spent_cents),`${funded.length} orders need new purchasing`,'highlight')}${metric('BUDGET LEFT',cost(plan.remaining_cents),'Unspent in this scenario')}${metric('ORDERS SUPPORTED',`${supported.length} / ${plan.orders.length}`,`${supported.filter(o=>!o.late).length} forecast on time; production may still be needed`)}</section>
      <section class="panel planning-panel"><div class="panel-heading"><div><h2>Customer orders and trade-offs</h2><p>${e(plan.asOf)} — ${e(plan.through)} UTC · includes overdue open orders · loaded ${e(loadedAt)}</p></div></div>
      ${plan.excluded_incoming?`<p class="pending-note">${plan.excluded_incoming} overdue or unassigned incoming units were excluded. Update their delivery plans before relying on them.</p>`:''}
      <div class="table-wrap"><table><thead><tr><th>ORDER / CUSTOMER</th><th>LOCATION / REQUIRED</th><th>NEW MATERIALS</th><th>PLAN RESULT</th><th>FORECAST READY</th><th></th></tr></thead><tbody>${plan.orders.map((o,index)=>`<tr><td><strong>${e(orderCode(o.id))}</strong><small>${e(S.customers.find(c=>c.id===o.customer_id)?.name||'Customer order')}</small></td><td>${e(locationName(o.location_id))}<small>${e(o.required_date)}</small></td><td>${o.plan_status==='blocked'?'Unconfirmed':cost(o.cost_cents)}</td><td><span class="badge ${['budget','timing','blocked'].includes(o.plan_status)?'warning':''}">${statusLabel(o)}</span>${o.late?'<small class="negative">Customer date at risk</small>':''}</td><td>${o.plan_status==='blocked'?'Unconfirmed':e(o.ready_date)}</td><td>${button('Explain',`sp-budget-explain:${index}`,'small-button')} ${button('View order',`so-open:${o.id}`,'small-button')}</td></tr>`).join('')||'<tr><td colspan="6" class="empty">No confirmed orders in the next four weeks. Create a sales order to plan its materials.</td></tr>'}</tbody></table></div></section>
      <section class="panel planning-panel"><div class="panel-heading"><div><h2>Recommended purchasing basket</h2><p>Grouped by supplier and delivery location. Review quantities and prices before saving each draft.</p></div></div>
      ${plan.groups.map((g,index)=>{const card=scorecards().find(c=>c.id===g.supplier_id);const tooLarge=g.lines.some(l=>l.quantity>10000);return `<article class="budget-group"><div class="panel-heading"><div><h3>${e(supplier(g.supplier_id)?.name)} · ${e(locationName(g.location_id))}</h3><p>${cost(g.amount_cents)} estimated ${card?`· Supplier rating: ${e(card.rating)}`:''}</p></div>${g.existing_drafts.length?button('Review existing drafts','sp-tab:orders','secondary'):button('Review PO draft',`sp-budget-draft:${index}`,'primary',pending||dirty()||tooLarge?'disabled':'')}</div>
      ${g.existing_drafts.length?'<p class="pending-note">An existing draft includes an item in this basket at this location. Review it before creating another. Drafts are not counted as incoming stock.</p>':''}${tooLarge?'<p>Split quantities above 10,000 units into separate orders.</p>':''}
      <div class="table-wrap"><table><thead><tr><th>ITEM</th><th>BUY</th><th>EST. UNIT COST</th><th>EST. TOTAL</th><th>ORDER BY (UTC)</th><th>SUPPORTS ORDERS</th></tr></thead><tbody>${g.lines.map(l=>`<tr><td>${e(p(l.product_id)?.name)}<small>${e(p(l.product_id)?.sku)}</small></td><td>${l.quantity}</td><td>${cost(l.unit_cents)}</td><td>${cost(l.amount_cents)}</td><td>${e(l.order_by)}${l.order_by<plan.asOf?'<small class="negative">Past order-by date</small>':''}</td><td>${[...new Set(l.order_ids)].map(id=>e(orderCode(id))).join(', ')}</td></tr>`).join('')}</tbody></table></div></article>`;}).join('')||'<p>No new purchases are recommended within this budget. See order explanations for stock coverage, timing, setup or budget limits.</p>'}
      <details><summary>How the plan decides</summary><p>The plan uses confirmed open orders, each kit’s BOM, location stock, remaining sent-PO quantities and issued production output. Only incoming supply arriving by the material requirement date is used. New purchases use the slower of item lead time and supplier quoted lead time. Missing kits need their build lead time after components are available. Supplier dates are estimates.</p><p>This due-date rule does not guarantee the best possible combination of orders. A skipped order leaves its scenario stock available to later candidates. No order is reserved or fulfilled. Recalculate after stock, dates, costs or order status change. Existing drafts do not reduce a shortage; review or dispatch them rather than duplicating them.</p></details></section>`;
  }
  const metric = (label,value,description,accent='') => `<article class="metric ${accent}"><span>${label}</span><strong>${value}</strong><small>${description}</small></article>`;
  function explain(index) {
    const o = plan?.orders[index]; if (!o) throw new Error('Refresh the budget plan first.');
    modal.innerHTML = `<div class="dialog-heading"><div><p class="eyebrow">BUDGET EXPLANATION</p><h2>Order ${e(orderCode(o.id))}</h2></div>${button('×','close','icon-button','aria-label="Close explanation"')}</div><p><strong>${statusLabel(o)}</strong> · ${o.plan_status==='blocked'?'Unconfirmed cost':cost(o.cost_cents)+' new materials'} · Required ${e(o.required_date)} · Forecast ready ${o.plan_status==='blocked'?'unconfirmed':e(o.ready_date)}</p><p>${e(o.explanation)}</p>
      ${o.late?'<p class="pending-note">This order is forecast late. Buying materials does not guarantee the customer’s date.</p>':''}
      ${o.builds.map(b=>`<p>Build ${b.quantity} × ${e(p(b.product_id)?.name)} · ${b.lead_days} build days · forecast ready ${e(b.ready_date)}</p>`).join('')}
      <div class="table-wrap"><table><thead><tr><th>ITEM</th><th>NEED DATE</th><th>NEEDED</th><th>ON HAND USED</th><th>INCOMING USED</th><th>BUY</th></tr></thead><tbody>${o.allocations.map(a=>`<tr><td>${e(p(a.product_id)?.name)}</td><td>${e(a.need_date)}</td><td>${a.required}</td><td>${a.stock}</td><td>${a.incoming}</td><td>${a.buy}</td></tr>`).join('')}</tbody></table></div><p>These allocations describe this order at its turn in the priority list. An unfunded order keeps none of them in the scenario. Existing stock and incoming units require no new purchasing budget.</p>`;
    modal.classList.add('planning-dialog'); if (!modal.open) modal.showModal();
  }
  async function action(name,id) {
    if (name==='sp-budget-refresh') { await refresh(); render(); }
    if (name==='sp-budget-explain') explain(Number(id));
    if (name==='sp-budget-draft') {
      if (dirty()) throw new Error('Build the plan with your changed inputs first.');
      let group=plan?.groups[Number(id)]; if (!group) throw new Error('Refresh the budget plan first.');
      const supplierId=group.supplier_id,locationId=group.location_id;
      const signature=g=>JSON.stringify(g.lines.map(l=>[l.product_id,l.quantity,l.unit_cents]).sort());
      const previous=signature(group);
      await refreshCatalog();await refresh();render();
      group=plan?.groups.find(g=>g.supplier_id===supplierId&&g.location_id===locationId);
      if (!group||signature(group)!==previous||dirty()) throw new Error('Planning records changed. Review the refreshed recommendation before drafting.');
      if (group.existing_drafts.length) throw new Error('Review the existing draft in Purchase orders first.');
      if (group.lines.some(l=>l.quantity>10000)) throw new Error('Split quantities above 10,000 units into separate orders.');
      if(group.lines.some(l=>!S.products.some(p=>p.id===l.product_id&&p.supplier_id===group.supplier_id&&!p.is_kit)))throw new Error('The catalog changed. Refresh Purchasing and rebuild the plan before drafting.');
      draftPurchase(group.supplier_id,{items:group.lines.map(l=>({product_id:l.product_id,quantity:l.quantity,unit_cost:l.unit_cents/100})),location_id:group.location_id,origin:'budget planner; estimated basket '+cost(group.amount_cents)});
    }
  }
  async function submit(form) {
    const data=new FormData(form);const next=String(data.get('budget')).trim();budgetCents(next);
    draftBudget=next;draftLate=data.get('late')==='on';applied={budget:next,includeLate:draftLate};
    await refresh();render();
  }
  function change(target) { if(target.id==='budget-amount')draftBudget=target.value;if(target.id==='budget-late')draftLate=target.checked; }
  function reset() { generation++;snapshot=null;plan=null;error='';loading=false;draftBudget='150.00';draftLate=false;applied={budget:'150.00',includeLate:false};loadedAt=''; }
  return { refresh,view,action,submit,change,reset };
}
