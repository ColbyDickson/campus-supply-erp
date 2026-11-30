import { createClient } from '@supabase/supabase-js';
import JsBarcode from 'jsbarcode';
import { money, escapeHtml as e, utcDay, monthStart, validateConnection, cartTotals } from './domain.js';
import './style.css';
import { salesOrdersModule } from './sales-orders.js';
import { supplierPlanningModule } from './supplier-planning.js';

const root = document.querySelector('#app');
const modal = document.querySelector('#modal');
const S = {
  client: null, session: null, nav: 'dashboard', products: [], locations: [], stock: [], customers: [],
  sales: [], movements: [], suppliers: [], purchases: [], purchaseError: '', settings: {}, cart: [], discount: 0, location: '', query: '', posQuery: '',
  from: monthStart(), to: utcDay(), report: {}, summary: {}, pending: null, busy: false, refreshing: false,
  mode: 'staff', loginRole: 'staff', customer: null, customerCatalog: [], customerOrders: [], customerNav: 'catalog', customerCart: {}, customerLocation: '', customerPending: null,
};
let timer, channel, noticeTimer;
const icons = {
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  inventory: '<path d="m3 7 9-4 9 4-9 4-9-4Zm0 0v10l9 4 9-4V7M12 11v10M7 5l10 5"/>',
  checkout: '<path d="M3 3h2l3 12h11l2-8H6M9 20h.01M18 20h.01"/><circle cx="9" cy="20" r="1"/><circle cx="18" cy="20" r="1"/>',
  reports: '<path d="M4 3v18h17M9 16v-5M14 16V7M19 16v-8"/>',
  guide: '<path d="M4 4h6a3 3 0 0 1 3 3v14a4 4 0 0 0-4-2H4V4Zm9 3a3 3 0 0 1 3-3h5v15h-4a4 4 0 0 0-4 2"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">${icons[name] || icons.inventory}</svg>`;
const button = (label, action, cls = '', attrs = '') => `<button class="${cls}" data-act="${action}" ${attrs}>${label}</button>`;
const options = (rows, selected) => rows.map(x => `<option value="${e(x.id)}" ${x.id === selected ? 'selected' : ''}>${e(x.name)}</option>`).join('');
const product = id => S.products.find(x => x.id === id);
const locationName = id => S.locations.find(x => x.id === id)?.name || 'Location';
const stockAt = (id, loc = S.location) => S.stock.find(x => x.product_id === id && x.location_id === loc) || { quantity: 0, average_cost: 0 };
const formatTime = value => new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const salesOrders = salesOrdersModule({ S, modal, button, options, locationName, load, render, notify });
const supplierPlanning = supplierPlanningModule({ S, modal, button, options, locationName, load, render, notify });
const pendingKey = () => `campus-pending-sale:${S.session.user.id}`;
function notify(message, error = false) {
  const n = document.querySelector('#notice');
  clearTimeout(noticeTimer); n.textContent = message; n.className = error ? 'visible error' : 'visible';
  noticeTimer = setTimeout(() => { n.className = ''; }, error ? 14000 : 7000);
}
function showError(error) { notify(error.message || String(error), true); }
function authFrame(content) {
  root.innerHTML = `<main class="onboarding"><section class="brand-story"><a class="brand" href="#">${icon('inventory')}<span>campus<span class="brand-light">supply.</span></span></a>
    <div><p class="eyebrow light">CAMPUS SUPPLY CO.</p><h1>Small supplies.<br>Connected operations.</h1><p>From the stockroom to the checkout counter, keep the whole business on the same page.</p>
    <div class="brand-flow"><span>Receive</span><span>→</span><span>Build</span><span>→</span><span>Sell</span></div></div>
    <small>A fictional business. A real learning project.</small></section><section class="onboarding-form">${content}</section></main>`;
}
function connectionScreen() {
  authFrame(`<div class="form-card"><p class="eyebrow">LET’S GET CONNECTED</p><h2>Your shared workspace</h2><p>Connect this browser to your team’s Supabase project. Run the database setup first; the steps are in the repository’s README.</p>
    <form id="connection-form"><label>Supabase Project URL<input name="url" type="url" placeholder="https://your-project.supabase.co" required></label>
    <label>Publishable or legacy anon key<textarea name="key" rows="3" placeholder="sb_publishable_…" required></textarea></label>
    <p class="hint">Find these in Supabase → Project Settings → API Keys. Use a public key. Never enter a database password, secret key, or service_role key.</p>
    <button class="primary wide">Save connection</button></form><div class="setup-note"><strong>One shared database</strong><p>Each teammate connects to the same project and signs in with their own staff account. These public connection settings are saved in this browser.</p></div></div>`);
}
function loginScreen() {
  if(S.loginRole==='customer')return customerLoginScreen();
  authFrame(`<div class="form-card"><p class="eyebrow">WELCOME TO CAMPUS SUPPLY</p><h2>Good to see you.</h2><p>Sign in with your enrolled teammate account.</p><form id="login-form">
    <label>Email<input name="email" type="email" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <button class="primary wide">Sign in</button></form><p class="hint">First time? Your project owner must create your account and enroll your user ID using the SQL setup guide.</p>${button('Customer sign in / create account','customer-auth','secondary wide')}${button('Change database connection','disconnect','text-button')}</div>`);
}
function customerLoginScreen() {
  const signup=Boolean(S.customerSignup);
  authFrame(`<div class="form-card"><p class="eyebrow">CAMPUS SUPPLY CUSTOMER</p><h2>${signup?'Create your account':'Welcome back.'}</h2><p>${signup?'Use the email address on your customer account.':'Sign in to browse pickup availability and place an order.'}</p>
    <form id="${signup?'customer-signup-form':'customer-login-form'}"><label>Email<input name="email" type="email" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="${signup?'new-password':'current-password'}" minlength="8" required></label><button class="primary wide">${signup?'Create account':'Customer sign in'}</button></form>
    ${button(signup?'Already have an account? Sign in':'New customer? Create an account','customer-signup-toggle','text-button')}${button('Teammate sign in','auth-staff','text-button')}</div>`);
}
async function connect(config) {
  S.client = createClient(config.url, config.key);
  S.client.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') { S.session = null; S.customer=null; stopSync(); salesOrders.reset(); supplierPlanning.reset(); modal.close(); loginScreen(); }
    if (event === 'TOKEN_REFRESHED') S.session = session;
  });
  const { data, error } = await S.client.auth.getSession();
  if (error) throw error;
  if (data.session) await startSession(data.session); else loginScreen();
}
function stopSync() {
  clearInterval(timer);
  if (channel) { S.client.removeChannel(channel); channel = null; }
}
async function startSession(session) {
  S.session = session;
  root.innerHTML = '<main class="loading"><span class="spinner"></span><p>Opening your workspace…</p></main>';
  try {
    const { data, error } = await S.client.rpc('is_staff');
    if (error) throw new Error(`Database setup is incomplete or unavailable. ${error.message}`);
    if (!data) {
      const linked=await S.client.rpc('link_customer_account');
      if(linked.error)throw new Error(linked.error.message);
      const check=await S.client.rpc('is_customer');
      if(check.error)throw new Error(`Customer portal setup is incomplete. Apply migration 008_customer_portal.sql after migration 007. ${check.error.message}`);
      if(!check.data)throw new Error('This email is not linked to a customer record. Use the email address on your customer account.');
      S.mode='customer';S.loginRole='customer';S.customerSignup=false;S.customerNav='catalog';S.customerCart={};S.customerPending=null;
      await loadCustomerPortal();renderCustomerPortal();stopSync();
      timer=setInterval(async()=>{if(S.mode!=='customer'||S.busy||['INPUT','SELECT','TEXTAREA'].includes(document.activeElement?.tagName))return;try{await loadCustomerPortal();if(S.mode==='customer')renderCustomerPortal();}catch(error){showError(error);}},15000);
      return;
    }
    S.mode='staff';S.loginRole='staff';S.customer=null;S.nav='dashboard';S.cart=[];S.discount=0;S.customer='';S.pending=null;salesOrders.reset(); supplierPlanning.reset();
    const stored = localStorage.getItem(pendingKey());
    S.pending = stored ? JSON.parse(stored) : null;
    if (S.pending) { S.cart = S.pending.items; S.discount = S.pending.discount; S.location = S.pending.location; S.nav = 'checkout'; }
    await load(); render(); stopSync();
    channel = S.client.channel('shared-stock').on('postgres_changes', { event: '*', schema: 'public', table: 'stock' }, () => refresh()).subscribe();
    timer = setInterval(() => refresh(), 10000);
  } catch (error) {
    await S.client.auth.signOut(); loginScreen(); showError(error);
  }
}
async function loadCustomerPortal() {
  const [catalog,customer,orders]=await Promise.all([
    S.client.rpc('customer_catalog'),
    S.client.from('customers').select('id,name,email').single(),
    S.client.from('sales_orders').select('id,status,required_date,created_at,location_id,total,sales_order_lines(product_name,sku,quantity,unit_price)').order('created_at',{ascending:false}).limit(50),
  ]);
  for(const result of [catalog,customer,orders])if(result.error)throw result.error;
  S.customerCatalog=catalog.data||[];S.customer=customer.data;S.customerOrders=orders.data||[];
  S.customerLocations=S.customerCatalog[0]?.locations||[];
  if(!S.customerLocation)S.customerLocation=S.customerLocations[0]?.id||'';
  S.customerUpdated=new Date();
}
function renderCustomerPortal() {
  const locations=S.customerLocations||[];
  const byLocation=product=>product.locations||[];
  const cartLines=Object.entries(S.customerCart).filter(([,qty])=>qty>0).map(([id,quantity])=>({product:S.customerCatalog.find(p=>p.id===id),quantity})).filter(x=>x.product);
  const subtotal=cartLines.reduce((sum,line)=>sum+Number(line.product.price)*line.quantity,0);
  root.innerHTML=`<div class="app-shell"><aside class="sidebar"><div class="brand">${icon('inventory')}<span>campus<span class="brand-light">supply.</span></span></div><div class="workspace-tag">CUSTOMER PORTAL</div><nav aria-label="Customer navigation">${button(`${icon('inventory')}<span>Shop items</span>`,'customer-nav:catalog',S.customerNav==='catalog'?'active':'')}${button(`${icon('reports')}<span>My orders</span>`,'customer-nav:orders',S.customerNav==='orders'?'active':'')}</nav><div class="sidebar-bottom"><span class="avatar">${e(S.customer?.name?.[0]?.toUpperCase()||'C')}</span><div><strong>${e(S.customer?.name||'Customer')}</strong><small>${e(S.customer?.email||'')}</small></div>${button('↪','logout','icon-button','aria-label="Sign out"')}</div></aside>
    <main class="main"><header class="topbar"><span>CUSTOMER PORTAL <span class="slash">/</span> ${S.customerNav==='catalog'?'Shop items':'My orders'}</span><div class="sync"><span class="sync-dot"></span>Updated ${S.customerUpdated?.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})||'—'}${button('Sign out','logout','text-button')}</div></header><div class="page"><div class="page-heading"><div><p class="eyebrow">CAMPUS SUPPLY CO.</p><h1>${S.customerNav==='catalog'?'Pickup catalog':'Your orders'}</h1><p>${S.customerNav==='catalog'?'Check what is available at each location and request pickup.':'Track the status and pickup details for your orders.'}</p></div></div>
    ${S.customerNav==='catalog'?`<div class="customer-shop-layout"><section class="panel"><div class="toolbar"><div><h2>Available items</h2><p>Availability updates regularly. Orders are requests; staff confirms fulfillment.</p></div><span class="badge">${S.customerCatalog.length} items</span></div><div class="customer-product-grid">${S.customerCatalog.map(p=>`<article class="customer-product"><div class="customer-product-header"><span class="item-mark ${p.is_kit?'kit':''}">${p.is_kit?'KIT':'SUP'}</span><span class="badge">${e(p.category)}</span></div><h3>${e(p.name)}</h3><small>${e(p.sku)}</small><strong class="customer-price">${money(p.price)}</strong><div class="customer-stock"><strong>Available by location</strong>${byLocation(p).map(l=>`<div><span>${e(l.name)}</span><strong>${l.available} in stock</strong></div>`).join('')}</div>${button('Add to order','customer-add:'+p.id,'primary wide',Number(byLocation(p).find(l=>l.id===S.customerLocation)?.available||0)>0?'':'disabled')}</article>`).join('')||'<p class="empty">No items are currently listed.</p>'}</div></section>
      <section class="panel customer-cart"><div class="panel-heading"><div><h2>Pickup order</h2><p>${cartLines.reduce((n,x)=>n+x.quantity,0)} items</p></div></div><form id="customer-order-form"><label>Pickup location<select name="location" id="customer-pickup-location" required>${locations.map(l=>`<option value="${e(l.id)}" ${l.id===S.customerLocation?'selected':''}>${e(l.name)}</option>`).join('')}</select></label><label>Pickup date<input id="customer-required-date" name="required_date" type="date" min="${utcDay()}" value="${utcDay()}" required></label><div class="customer-cart-lines">${cartLines.map(({product:p,quantity})=>`<div class="customer-cart-line"><div><strong>${e(p.name)}</strong><small>${money(p.price)} each</small></div><div class="quantity-control">${button('−',`customer-qty:${p.id}:-1`,'','type="button" aria-label="Reduce quantity"')}<span>${quantity}</span>${button('＋',`customer-qty:${p.id}:1`,'','type="button" aria-label="Increase quantity"')}</div></div>`).join('')||'<p class="empty">Add available items to begin.</p>'}</div><div class="customer-total"><span>Estimated subtotal before tax</span><strong>${money(subtotal)}</strong></div><button class="primary wide" ${cartLines.length?'':'disabled'}>Place pickup order</button><p class="hint">No payment is collected. Availability is checked again when your order is placed; staff confirms pickup.</p></form></section></div>`:
    `<section class="panel"><div class="table-wrap"><table><thead><tr><th>ORDER</th><th>PLACED</th><th>PICKUP LOCATION</th><th>PICKUP DATE</th><th>STATUS</th><th>TOTAL</th></tr></thead><tbody>${S.customerOrders.map(o=>`<tr><td class="mono">${e(o.id.slice(0,8).toUpperCase())}</td><td>${new Date(o.created_at).toLocaleDateString('en-US',{year:'numeric',month:'short',day:'numeric'})}</td><td>${e(locations.find(l=>l.id===o.location_id)?.name||'Pickup location')}</td><td>${e(o.required_date)}</td><td><span class="badge">${e(o.status)}</span></td><td>${money(o.total)}</td></tr><tr class="customer-order-lines"><td colspan="6">${(o.sales_order_lines||[]).map(line=>`${e(line.product_name)} · ${line.quantity} × ${money(line.unit_price)}`).join(' · ')}</td></tr>`).join('')||'<tr><td colspan="6" class="empty">You have not placed an order yet.</td></tr>'}</tbody></table></div></section>`}</div><footer>Campus Supply Co. · Customer pickup portal <span>Orders are requests; staff confirms fulfillment and pickup.</span></footer></main></div>`;
}
async function load() {
  const tasks = [
    ['products',S.client.from('products').select('*').order('name')],
    ['locations',S.client.from('locations').select('*').order('name')],
    ['stock',S.client.from('stock').select('*')],
    ['customers',S.client.from('customers').select('*').order('name')],
    ['settings',S.client.from('settings').select('*').single()],
    ['sales',S.client.from('sales').select('*').order('created_at',{ ascending:false }).limit(12)],
    ['movements',S.client.from('movements').select('*').order('created_at',{ ascending:false }).limit(30)],
    ['report',S.client.rpc('financial_report',{ p_from:S.from,p_to:S.to })],
    ['summary',S.client.rpc('sales_summary',{ p_from:S.from,p_to:S.to })],
    ['replenishment',S.client.rpc('replenishment_plan')],
  ];
  const results = await Promise.all(tasks.map(async ([key,task]) => {
    const { data,error }=await task; if (error&&key!=='replenishment') throw error; return [key,data||[]];
  }));
  for(const [key,data] of results) S[key] = data;
  S.products=S.products.map(p=>({...p,reorder_point:S.replenishment.find(r=>r.id===p.id)?.reorder_point??p.reorder_point}));
  if (!S.location) S.location = S.locations.find(x=>x.name==='Storefront')?.id || S.locations[0]?.id;
  S.updated = new Date();
}
async function refresh(force = false) {
  if (!S.session || S.refreshing || S.busy) return;
  if (!force && (modal.open || ['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName))) return;
  S.refreshing = true;
  try { await load(); if(['purchasing','mrp','reports'].includes(S.nav))await supplierPlanning.refresh(); if(S.nav==='orders')await salesOrders.refresh(); render(); } catch(error) { showError(new Error(`Refresh failed. ${error.message}`)); }
  finally { S.refreshing=false; }
}
function render() {
  const titles = { dashboard:['Business overview','Your operations, in one place.'],inventory:['Inventory','Know what’s on hand. Keep it moving.'],checkout:['Point of sale','A smooth checkout. Connected to your stock.'],orders:['Sales orders','Record customer demand. Fulfill once. Follow the receipt.'],purchasing:['Purchasing','Suppliers, orders, payments and replenishment.'],mrp:['MRP','Plan materials from confirmed customer demand.'],reports:['Manager reports','Sales, stock, and supplier performance in one place.'],guide:['Project guide','Build it. Verify it. Explain it.'] };
  root.innerHTML = `<div class="app-shell"><aside class="sidebar"><div class="brand">${icon('inventory')}<span>campus<span class="brand-light">supply.</span></span></div>
    <div class="workspace-tag">CAMPUS SUPPLY CO. <span>ERP</span></div><nav aria-label="Main navigation">${Object.keys(titles).map(key=>button(`${icon(key)}<span>${key==='dashboard'?'Overview':key==='checkout'?'Checkout':key==='guide'?'Project guide':titles[key][0]}</span>`,`nav:${key}`,S.nav===key?'active':'',S.nav===key?'aria-current="page"':'')).join('')}</nav>
    <div class="sidebar-bottom"><span class="avatar">${e(S.session.user.email?.[0]?.toUpperCase() || 'C')}</span><div><strong>Team workspace</strong><small>${e(S.session.user.email)}</small></div>${button('↪','logout','icon-button','aria-label="Sign out"')}</div></aside>
    <main class="main"><header class="topbar"><span>WORKSPACE <span class="slash">/</span> ${e(titles[S.nav][0])}</span><div class="sync"><span class="sync-dot"></span>Checked ${S.updated?.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}) || '—'}${button('↻','refresh','icon-button','aria-label="Refresh data"')}${button('Sign out','logout','text-button mobile-signout')}</div></header>
    <div class="page"><div class="page-heading"><div><p class="eyebrow">CAMPUS SUPPLY CO.</p><h1>${titles[S.nav][0]}</h1><p>${titles[S.nav][1]}</p></div>${['inventory','checkout'].includes(S.nav)?`<label class="location-picker">WORKING LOCATION<select id="location" ${S.pending?'disabled':''}>${options(S.locations,S.location)}</select></label>`:S.nav==='dashboard'?button('＋ New sale','nav:checkout','primary'):''}</div>
    ${S.nav==='dashboard'?dashboard():S.nav==='inventory'?inventory():S.nav==='checkout'?checkoutView():S.nav==='purchasing'?supplierPlanning.view():S.nav==='mrp'?supplierPlanning.mrpView():S.nav==='orders'?salesOrders.view():S.nav==='reports'?reports():guide()}</div>
    <footer>Campus Supply Co. · Class ERP foundation <span>All report dates use UTC · Sample company, fictional data</span></footer></main></div>`;
}
const metric = (label,value,description,accent='') => `<article class="metric ${accent}"><span>${label}</span><strong>${value}</strong><small>${description}</small></article>`;
function chart() {
  const days=S.summary.daily_sales || [], max=Math.max(1,...days.map(x=>Number(x.revenue)));
  return `<div class="chart" role="img" aria-label="Net sales by day for the selected date range">${days.length?days.map(x=>`<div class="bar-wrap" title="${e(x.day)}: ${money(x.revenue)}"><div class="bar" style="height:${Math.max(2,Number(x.revenue)/max*100)}%"></div></div>`).join(''):'<p class="empty">No sales in this range. Complete a checkout to get started.</p>'}</div><div class="chart-labels"><span>${e(S.from)}</span><span>Daily net sales · ${S.summary.receipt_count || 0} receipts</span><span>${e(S.to)}</span></div>`;
}
function dashboard() {
  const low = S.products.filter(p=>S.stock.filter(s=>s.product_id===p.id).reduce((n,s)=>n+s.quantity,0)<=p.reorder_point);
  return `<div class="range-note">Reporting period: ${e(S.from)} — ${e(S.to)} ${button('Change dates','nav:reports','text-button')}</div>
    <section class="metrics">${metric('NET SALES',money(S.report.net_sales),'Sales less discounts; excludes tax','highlight')}${metric('GROSS PROFIT',money(S.report.gross_profit),'Net sales minus recorded product costs')}${metric('INVENTORY VALUE',money(S.report.current_inventory),'Current stock at weighted average cost')}${metric('LOW STOCK ITEMS',low.length,'Across all three locations')}</section>
    <div class="dashboard-grid"><section class="panel"><div class="panel-heading"><div><h2>Sales at a glance</h2><p>Actual receipts, grouped by day.</p></div><span class="badge">${e(S.from.slice(0,7))}</span></div>${chart()}</section>
    <section class="panel"><div class="panel-heading"><div><h2>Across your locations</h2><p>Current inventory value</p></div></div><div class="locations-list">${S.locations.map((l,i)=>{const rows=S.stock.filter(s=>s.location_id===l.id);return `<div class="location-card"><span class="location-number">0${i+1}</span><div><strong>${e(l.name)}</strong><small>${rows.reduce((n,s)=>n+s.quantity,0)} units on hand</small></div><strong>${money(rows.reduce((n,s)=>n+s.quantity*Number(s.average_cost),0))}</strong></div>`;}).join('')}</div>${button('Manage inventory →','nav:inventory','text-button')}</section></div>
    <section class="panel"><div class="panel-heading"><div><h2>Recent sales</h2><p>Every checkout connects inventory and financial reporting.</p></div>${button('Open checkout →','nav:checkout','text-button')}</div>${salesTable()}</section>
    <div class="foundation-note"><span>IN PROGRESS</span><p>Working foundation: manager reports and customer pickup ordering are available after migration 008. Production, returns, and purchasing/MRP live checks remain.</p>${button('View project checklist →','nav:guide','text-button')}</div>`;
}
function salesTable() {
  return `<div class="table-wrap"><table><thead><tr><th>RECEIPT</th><th>DATE</th><th>LOCATION</th><th>NET SALES</th><th>TOTAL WITH TAX</th><th></th></tr></thead><tbody>${S.sales.map(s=>`<tr><td><span class="mono">${e(s.id.slice(0,8).toUpperCase())}</span></td><td>${formatTime(s.created_at)}</td><td>${e(locationName(s.location_id))}</td><td>${money(Number(s.subtotal)-Number(s.discount))}</td><td><strong>${money(s.total)}</strong></td><td>${button('Receipt',`receipt:${s.id}`,'small-button')}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No sales yet.</td></tr>'}</tbody></table></div>`;
}
function inventory() {
  const q=S.query.trim().toLowerCase(), items=S.products.filter(p=>`${p.name} ${p.sku} ${p.barcode}`.toLowerCase().includes(q));
  return `<section class="panel"><div class="toolbar"><div class="search"><span>⌕</span><input id="inventory-search" placeholder="Search items, SKU, or scan a barcode…" value="${e(S.query)}" aria-label="Search inventory"></div>${button('Print barcode labels','labels','secondary')}</div>
    <p class="table-caption">${items.length} items · ${e(locationName(S.location))} · Reorder points apply to company-wide stock. Scan then press Enter to adjust an exact match.</p>
    <div class="table-wrap"><table><thead><tr><th>ITEM / SKU</th><th>BARCODE</th><th>ON HAND</th><th>AVG. COST</th><th>PRICE</th><th>REORDER POINT</th><th>LEAD TIME</th><th>ACTIONS</th></tr></thead><tbody>${items.map(p=>{const s=stockAt(p.id),all=S.stock.filter(x=>x.product_id===p.id).reduce((n,x)=>n+x.quantity,0);return `<tr><td><div class="item-name"><span class="item-mark ${p.is_kit?'kit':''}">${p.is_kit?'K':'S'}</span><div><strong>${e(p.name)}</strong><small>${e(p.sku)} · ${e(p.category)}</small></div></div></td><td class="mono">${e(p.barcode)}</td><td><span class="stock-number">${s.quantity}</span>${all<=p.reorder_point?'<span class="badge warning">Low overall</span>':''}</td><td>${money(s.average_cost)}</td><td>${money(p.price)}</td><td>${p.reorder_point}</td><td>${p.lead_days} days</td><td><div class="row-actions">${button('Adjust',`adjust:${p.id}`,'small-button')}${button('Transfer',`transfer:${p.id}`,'small-button')}</div></td></tr>`;}).join('') || '<tr><td colspan="8" class="empty">No matching items.</td></tr>'}</tbody></table></div></section>
    <section class="panel"><div class="panel-heading"><div><h2>Inventory activity</h2><p>Latest 30 movements · quantities, reasons, and explanations.</p></div></div><div class="table-wrap"><table><thead><tr><th>WHEN</th><th>ITEM</th><th>LOCATION</th><th>CHANGE</th><th>REASON</th><th>NOTE</th></tr></thead><tbody>${S.movements.map(m=>`<tr><td>${formatTime(m.created_at)}</td><td>${e(product(m.product_id)?.name)}</td><td>${e(locationName(m.location_id))}</td><td class="${m.quantity>0?'positive':'negative'}">${m.quantity>0?'+':''}${m.quantity}</td><td><span class="badge">${e(m.reason.replaceAll('_',' '))}</span></td><td>${e(m.note)}</td></tr>`).join('')}</tbody></table></div></section>`;
}
function checkoutView() {
  const q=S.posQuery.toLowerCase(), items=S.products.filter(p=>`${p.name} ${p.sku} ${p.barcode}`.toLowerCase().includes(q));
  const totals=cartTotals(S.cart,S.products,S.discount,S.settings.tax_rate);
  return `${S.pending?'<div class="pending-note">This checkout is awaiting confirmation. Retry the same request to check its result safely; it will not charge inventory twice.</div>':''}<div class="checkout-grid"><section class="panel catalog"><div class="search"><span>⌕</span><input id="pos-search" placeholder="Scan barcode + Enter, or search products…" value="${e(S.posQuery)}" aria-label="Scan or search products" ${S.pending?'disabled':''}></div><p class="hint">A USB barcode scanner works like a keyboard. Print labels from Inventory.</p><div class="product-grid">${items.map(p=>{const s=stockAt(p.id);return `<button class="product-card" data-act="add:${p.id}" ${!s.quantity||S.pending?'disabled':''}><div class="product-card-top"><span class="item-mark ${p.is_kit?'kit':''}">${p.is_kit?'KIT':'SUP'}</span><span>${s.quantity} available</span></div><strong>${e(p.name)}</strong><small>${e(p.sku)}</small><div class="product-price">${money(p.price)}<span>＋</span></div></button>`;}).join('') || '<p class="empty">No matching products.</p>'}</div></section>
    <section class="panel sale-panel"><div class="panel-heading"><div><h2>Current sale</h2><p>${e(locationName(S.location))}</p></div><span class="badge">${S.cart.reduce((n,l)=>n+l.quantity,0)} units</span></div>
    <form id="sale-form"><fieldset ${S.pending?'disabled':''}><label>Customer<select id="customer"><option value="">Walk-in customer</option>${options(S.customers,S.customer)}</select></label><div class="cart-lines">${S.cart.map(l=>{const p=product(l.product_id);return `<div class="cart-line"><div><strong>${e(p.name)}</strong><small>${money(p.price)} each · ${stockAt(p.id).quantity} available</small></div><div class="quantity-control">${button('−',`qty:${p.id}:-1`,'','type="button" aria-label="Reduce quantity"')}<span>${l.quantity}</span>${button('＋',`qty:${p.id}:1`,'','type="button" aria-label="Increase quantity"')}</div><strong>${money(Number(p.price)*l.quantity)}</strong></div>`;}).join('') || '<div class="empty-cart">'+icon('checkout')+'<strong>Ready when you are.</strong><p>Scan a barcode or choose an item to start a sale.</p></div>'}</div><label>Discount amount ($)<input id="discount" type="number" min="0" max="${totals.subtotal}" step="0.01" value="${S.discount}"></label></fieldset>
    <div class="totals"><div><span>Subtotal</span><span>${money(totals.subtotal)}</span></div><div><span>Discount</span><span>−${money(S.discount)}</span></div><div><span>Tax (${(Number(S.settings.tax_rate)*100).toFixed(2)}%)</span><span>${money(totals.tax)}</span></div><div class="grand-total"><span>Total</span><span>${money(totals.total)}</span></div></div>
    <button class="primary wide" ${S.cart.length&&!S.busy?'':'disabled'}>${S.pending?'Retry / confirm checkout':'Complete sale'}</button><p class="hint center">Class simulation · no card payment processing.<br>The database calculates the final receipt.</p></form></section></div>`;
}
function reports() {
  const data=supplierPlanning.managerData(), weekly=new Map();
  for(const day of S.summary.daily_sales||[]){const d=new Date(`${day.day}T00:00:00Z`);d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));const monday=d.toISOString().slice(0,10);weekly.set(monday,(weekly.get(monday)||0)+Number(day.revenue));}
  const recommendations=(data.plan||[]).filter(r=>Number(r.suggested_quantity)>0).sort((a,b)=>String(a.order_by).localeCompare(String(b.order_by)));
  return `<form id="report-form" class="date-filter"><label>From (UTC)<input name="from" type="date" value="${e(S.from)}" required></label><label>Through (UTC)<input name="to" type="date" value="${e(S.to)}" required></label><button class="primary">Apply dates</button></form>
    <section class="metrics">${metric('NET SALES',money(S.report.net_sales),'Excludes sales tax','highlight')}${metric('GROSS PROFIT',money(S.report.gross_profit),'Revenue less cost of goods sold')}${metric('INVENTORY TURNOVER',S.report.turnover===null?'—':`${Number(S.report.turnover).toFixed(3)}×`,'Selected period; not annualized')}${metric('CURRENT INVENTORY',money(S.report.current_inventory),'Current value, independent of report dates')}</section>
    <div class="dashboard-grid"><section class="panel"><div class="panel-heading"><div><h2>Profit & loss</h2><p>${e(S.from)} — ${e(S.to)} · USD</p></div></div><div class="pnl">${[['Net sales',S.report.net_sales],['Cost of goods sold',-Number(S.report.cogs)],['Gross profit',S.report.gross_profit],['Inventory adjustment expense',-Number(S.report.inventory_adjustment_expense)],['Modeled operating profit',S.report.operating_profit]].map(([label,value],i)=>`<div class="${i===2||i===4?'pnl-total':''}"><span>${label}</span><strong>${money(value)}</strong></div>`).join('')}</div><p class="hint">This foundation records sales, product costs, and inventory adjustments. Rent, payroll, supplier payments, returns, and other expenses are not implemented.</p></section>
    <section class="panel"><div class="panel-heading"><div><h2>What’s selling</h2><p>Units sold · product sales before discounts and tax</p></div></div><div class="top-items">${(S.summary.top_items||[]).map((p,i)=>`<div><span class="rank">${i+1}</span><div><strong>${e(p.name)}</strong><small>${p.units} units</small></div><strong>${money(p.sales)}</strong></div>`).join('') || '<p class="empty">No sales in this range.</p>'}</div></section></div>
    <div class="dashboard-grid"><section class="panel"><div class="panel-heading"><div><h2>Sales by day</h2><p>Net receipts in the selected date range.</p></div></div><div class="table-wrap"><table><thead><tr><th>DATE (UTC)</th><th>NET SALES</th></tr></thead><tbody>${(S.summary.daily_sales||[]).map(day=>`<tr><td>${e(day.day)}</td><td><strong>${money(day.revenue)}</strong></td></tr>`).join('')||'<tr><td colspan="2" class="empty">No sales in this range.</td></tr>'}</tbody></table></div></section>
    <section class="panel"><div class="panel-heading"><div><h2>Sales by week</h2><p>Net sales grouped by UTC Monday week start.</p></div></div><div class="table-wrap"><table><thead><tr><th>WEEK STARTING</th><th>NET SALES</th></tr></thead><tbody>${[...weekly].sort(([a],[b])=>a.localeCompare(b)).map(([week,sales])=>`<tr><td>${e(week)}</td><td><strong>${money(sales)}</strong></td></tr>`).join('')||'<tr><td colspan="2" class="empty">No sales in this range.</td></tr>'}</tbody></table></div></section></div>
    <div class="dashboard-grid"><section class="panel"><div class="panel-heading"><div><h2>Inventory by location</h2><p>On-hand units and current weighted value.</p></div></div><div class="table-wrap"><table><thead><tr><th>LOCATION</th><th>UNITS</th><th>INVENTORY VALUE</th></tr></thead><tbody>${S.locations.map(l=>{const rows=S.stock.filter(s=>s.location_id===l.id);return `<tr><td>${e(l.name)}</td><td>${rows.reduce((n,s)=>n+Number(s.quantity),0).toLocaleString()}</td><td>${money(rows.reduce((n,s)=>n+Number(s.quantity)*Number(s.average_cost),0))}</td></tr>`;}).join('')}</tbody></table></div></section></div>
    <section class="panel"><div class="panel-heading"><div><h2>Replenishment recommendations</h2><p>Suggested order quantities and latest order-by dates from the current six-month demand plan.</p></div></div><div class="table-wrap"><table><thead><tr><th>ITEM</th><th>ON HAND</th><th>OPEN PO</th><th>SUGGESTED ORDER</th><th>ORDER BY (UTC)</th></tr></thead><tbody>${recommendations.map(r=>`<tr><td><strong>${e(r.name)}</strong><small>${e(r.sku)}</small></td><td>${Number(r.on_hand).toLocaleString()}</td><td>${Number(r.incoming).toLocaleString()}</td><td><span class="badge warning">${Number(r.suggested_quantity).toLocaleString()}</span></td><td>${e(r.order_by||'Review now')}</td></tr>`).join('')||'<tr><td colspan="5" class="empty">No order recommendations right now.</td></tr>'}</tbody></table></div></section>
    <section class="panel"><div class="panel-heading"><div><h2>Supplier lead-time performance</h2><p>Weighted actual versus quoted days across recorded receipts.</p></div></div><div class="table-wrap"><table><thead><tr><th>SUPPLIER</th><th>ACTUAL LEAD TIME</th><th>QUOTED LEAD TIME</th><th>ON-TIME</th><th>FILL RATE</th></tr></thead><tbody>${(data.cards||[]).map(c=>`<tr><td><strong>${e(c.name)}</strong><small>${e(c.rating)} · ${c.orders} sent orders</small></td><td>${c.actual_days===null?'No receipts':`${Number(c.actual_days).toFixed(1)} days`}</td><td>${c.quoted_days===null?'—':`${Number(c.quoted_days).toFixed(1)} days`}</td><td>${c.on_time_rate===null?'—':`${(Number(c.on_time_rate)*100).toFixed(1)}%`}</td><td>${c.fill_rate===null?'—':`${(Number(c.fill_rate)*100).toFixed(1)}%`}</td></tr>`).join('')||'<tr><td colspan="5" class="empty">Apply migrations 006/007 to load supplier history.</td></tr>'}</tbody></table></div><p class="hint">Supplier measures include generated historical examples where labeled in Purchasing. Check that sample history matches the team’s reporting assumptions.</p></section>
    <section class="panel"><div class="panel-heading"><div><h2>How the calculations connect</h2><p>These results are computed in the database.</p></div></div><div class="formula-grid"><div><strong>Net sales</strong><p>Stored sale subtotals − discounts. Tax is excluded.</p></div><div><strong>Inventory valuation</strong><p>Quantity on hand × weighted average unit cost, summed across locations.</p></div><div><strong>Inventory turnover</strong><p>Period COGS ÷ average of opening and closing inventory values, reconstructed from movement history.</p><small>Opening ${money(S.report.opening_inventory)} · Closing ${money(S.report.closing_inventory)}</small></div></div></section>`;
}
function guide() {
  const rows=[['1','Point of sale','Foundation ready','Multi-line sales, tax, discounts, stored receipts, stock reduction and COGS.'],['2','Inventory','Partly ready','Three locations, quantities, transfers and reason-coded adjustments. Backorders and availability dates remain.'],['3','Barcodes','Hardware check needed','Code 128 labels and keyboard/USB scan-to-add and scan-to-adjust. Verify printed labels with your actual scanner.'],['4','Sales orders','Implemented · verify live','Customer orders, required dates, fixed quotes, atomic fulfillment, receipts, closing and cancellation (migration 005). Orders do not reserve stock.'],['5','Returns & exchanges','To build','Original-sale links, refund limits, quality dispositions, revenue and cost reversals.'],['6','Production','To build','BOMs are seeded; issue/build/scrap, cost rollup, timestamps and metrics remain.'],['7','Purchasing & suppliers','Implemented · verify live','Supplier editing, drafts, email preparation and recorded dispatch, PO/receipt/payment history, computed scorecards, EOQ and periodic manual review (006/007). Sending occurs in your email app.'],['8','MRP','Implemented · verify live','Four-week, location-specific demand netting, finished-kit stock allocation, BOM explosion, timely open POs, buy/build quantities and lead-time dates. Production must connect its firm-supply adapter.'],['9','Financial reporting','Partly ready','P&L for implemented events, weighted inventory valuation, and period inventory turnover. Extend for later modules.'],['10','Manager reporting','Implemented · verify live','Daily and weekly sales, top items, inventory by location, replenishment quantity/order-by dates, and supplier lead-time comparisons.'],['11','Customer portal','Implemented · verify live','Customer accounts, safe available inventory by location, pickup orders and customer-owned order history (migration 008).'],['12','Multi-user access','Verify in Supabase','Staff accounts, server transactions, realtime subscription and 10-second refresh fallback. Test two real browsers.']];
  return `<section class="panel guide-intro"><p class="eyebrow">TEAM IMPLEMENTATION</p><h2>A working foundation, with a clear path forward.</h2><p>This starter is not the finished assignment. Before the live demo, complete and verify all twelve capabilities. Every teammate should be able to explain how a sale, a build, and a purchase affect the rest of the system.</p></section><section class="panel"><div class="panel-heading"><h2>Assignment checklist</h2></div><div class="table-wrap"><table><thead><tr><th>#</th><th>CAPABILITY</th><th>STATUS</th><th>DETAILS</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${r[0]}</td><td><strong>${r[1]}</strong></td><td><span class="badge ${r[2]==='To build'?'warning':''}">${r[2]}</span></td><td>${r[3]}</td></tr>`).join('')}</tbody></table></div></section>
    <section class="panel"><div class="panel-heading"><h2>Tools & architecture</h2></div><div class="formula-grid"><div><strong>Code & hosting</strong><p>JavaScript, Vite, GitHub and GitHub Pages. AI coding assistance: OpenAI Codex in ChatGPT.</p></div><div><strong>Shared data & identity</strong><p>Supabase PostgreSQL, Supabase Auth, row-level security and transactional database functions.</p></div><div><strong>Checks</strong><p>Node’s test runner and PGlite (PostgreSQL) check seeded data, transactions, valuation and access rules. Real Supabase and physical barcode checks are still required.</p></div></div></section>`;
}
function rerenderInput(id, value) {
  const position=document.getElementById(id)?.selectionStart;
  render(); const el=document.getElementById(id); el.focus();
  if(position!==null) el.setSelectionRange(position,position);
}
function addToCart(id,delta=1) {
  if(S.pending) return;
  const line=S.cart.find(x=>x.product_id===id), next=(line?.quantity||0)+delta;
  if(next>stockAt(id).quantity) { notify('Not enough stock at this location.',true); return; }
  if(next<=0) S.cart=S.cart.filter(x=>x.product_id!==id);
  else if(line) line.quantity=next; else S.cart.push({product_id:id,quantity:next});
  S.discount=Math.min(S.discount,cartTotals(S.cart,S.products,0,0).subtotal); render();
}
function inventoryDialog(kind,id) {
  const p=product(id), s=stockAt(id);
  modal.innerHTML=`<div class="dialog-heading"><div><p class="eyebrow">${kind==='adjust'?'STOCK ADJUSTMENT':'LOCATION TRANSFER'}</p><h2>${e(p.name)}</h2></div>${button('×','close','icon-button','aria-label="Close dialog"')}</div><p>${e(locationName(S.location))} · ${s.quantity} on hand</p><form id="inventory-form" data-kind="${kind}" data-product="${e(id)}">
    ${kind==='adjust'?'<label>Quantity change (use a negative number to remove)<input name="quantity" type="number" min="-10000" max="10000" step="1" required></label><label>Reason<select name="reason"><option value="CYCLE_COUNT">Cycle count correction</option><option value="DAMAGE">Damage / quality failure</option></select></label>':`<label>Destination<select name="to">${options(S.locations.filter(l=>l.id!==S.location),'')}</select></label><label>Quantity to move<input name="quantity" type="number" min="1" max="${s.quantity}" step="1" required></label>`}
    <label>Explanation<textarea name="note" rows="3" minlength="3" maxlength="500" required placeholder="Explain what happened…"></textarea></label><button class="primary wide">${kind==='adjust'?'Save adjustment':'Transfer stock'}</button><p class="hint">The movement is recorded for your audit trail. If the network result is unclear, check activity before submitting again.</p></form>`;
  modal.showModal(); modal.querySelector('input')?.focus();
}
async function completeSale() {
  if(!S.pending) {
    if(!S.cart.length) return;
    if(!Number.isFinite(S.discount)||S.discount<0) throw new Error('Enter a valid discount.');
    S.pending={id:crypto.randomUUID(),items:S.cart.map(x=>({...x})),location:S.location,customer:S.customer||null,discount:S.discount};
    localStorage.setItem(pendingKey(),JSON.stringify(S.pending));
  }
  const p=S.pending;
  S.busy=true; render();
  try {
    const {data,error}=await S.client.rpc('checkout',{p_request_id:p.id,p_location:p.location,p_customer:p.customer,p_items:p.items,p_discount:p.discount});
    if(error) {
      // PostgreSQL validation failures mean the transaction was rolled back.
      if(error.code && /^(P0001|22...|23...)$/.test(error.code)) { S.pending=null; localStorage.removeItem(pendingKey()); }
      throw error;
    }
    S.pending=null; localStorage.removeItem(pendingKey()); S.cart=[];S.discount=0;S.customer='';
    notify('Sale completed. Inventory and financials updated.');
    await load(); await showReceipt(data);
  } finally { S.busy=false; render(); }
}
async function showReceipt(id) {
  const {data:s,error}=await S.client.from('sales').select('*,sale_lines(*,products(name,sku))').eq('id',id).single();
  if(error) throw error;
  const content=`<div class="receipt"><p class="eyebrow">CAMPUS SUPPLY CO.</p><h2>Thanks for stopping by.</h2><p>${e(locationName(s.location_id))}<br>${formatTime(s.created_at)}<br><span class="mono">Receipt ${e(s.id)}</span></p><hr>${s.sale_lines.map(l=>`<div class="receipt-line"><div><strong>${e(l.products.name)}</strong><small>${l.quantity} × ${money(l.unit_price)}</small></div><span>${money(l.quantity*Number(l.unit_price))}</span></div>`).join('')}<hr><div class="totals"><div><span>Subtotal</span><span>${money(s.subtotal)}</span></div><div><span>Discount</span><span>−${money(s.discount)}</span></div><div><span>Tax</span><span>${money(s.tax)}</span></div><div class="grand-total"><span>Total</span><span>${money(s.total)}</span></div></div><p class="hint center">Class project receipt · simulated transaction</p></div>`;
  modal.innerHTML=`${content}<div class="dialog-actions">${button('Close','close','secondary')}${button('Print receipt','print-receipt','primary')}</div>`;
  modal.dataset.receipt=content; if(!modal.open)modal.showModal();
}
function printContent(html) {
  const area=document.querySelector('#print-area'); area.innerHTML=html; window.print();
}
function showLabels() {
  modal.innerHTML=`<div class="dialog-heading"><div><p class="eyebrow">PHYSICAL BARCODE SUPPORT</p><h2>Print your item labels</h2></div>${button('×','close','icon-button','aria-label="Close dialog"')}</div><p>Code 128 labels for all ${S.products.length} items. Print at 100% scale and test your USB scanner before the demo.</p><div class="barcode-labels">${S.products.map(p=>`<div class="barcode-label"><strong>${e(p.name)}</strong><svg data-barcode="${e(p.barcode)}"></svg><small>${e(p.sku)} · ${money(p.price)}</small></div>`).join('')}</div><div class="dialog-actions">${button('Print all labels','print-labels','primary')}</div>`;
  for(const svg of modal.querySelectorAll('[data-barcode]')) JsBarcode(svg,svg.dataset.barcode,{format:'CODE128',width:2,height:45,fontSize:13,margin:12});
  modal.showModal();
}
async function handleAction(target) {
  const [action,id,arg]=target.dataset.act.split(':');
  if(S.busy&&action!=='close')return;
  if(action==='customer-auth'){S.loginRole='customer';S.customerSignup=false;loginScreen();}
  else if(action==='customer-signup-toggle'){S.customerSignup=!S.customerSignup;S.loginRole='customer';loginScreen();}
  else if(action==='auth-staff'){S.loginRole='staff';S.customerSignup=false;loginScreen();}
  else if(action==='customer-nav'){S.customerNav=id;renderCustomerPortal();}
  else if(action==='customer-add'){const available=(S.customerCatalog.find(p=>p.id===id)?.locations||[]).find(l=>l.id===S.customerLocation)?.available||0;if(!available)throw new Error('Choose a pickup location with available stock first.');S.customerPending=null;S.customerCart[id]=(S.customerCart[id]||0)+1;renderCustomerPortal();}
  else if(action==='customer-qty'){const quantity=(S.customerCart[id]||0)+Number(arg);if(quantity>0)S.customerCart[id]=quantity;else delete S.customerCart[id];S.customerPending=null;renderCustomerPortal();}
  else if(action==='nav'){S.nav=id;if(['purchasing','mrp','reports'].includes(id))await supplierPlanning.refresh();if(id==='orders')await salesOrders.refresh();render();}
  else if(action.startsWith('so-'))await salesOrders.action(action,id);
  else if(action==='refresh')await refresh(true);
  else if(action==='logout'){ await S.client.auth.signOut(); S.cart=[];S.pending=null; }
  else if(action==='disconnect'){if(S.client)await S.client.auth.signOut();localStorage.removeItem('campus-connection');location.reload();}
  else if(action==='add')addToCart(id);
  else if(action==='qty')addToCart(id,Number(arg));
  else if(action==='adjust'||action==='transfer')inventoryDialog(action,id);
  else if(action==='close')modal.close();
  else if(action==='labels')showLabels();
  else if(action==='receipt')await showReceipt(id);
  else if(action.startsWith('sp-')||['new-po','po','receive-po','close-po'].includes(action))await supplierPlanning.action(action,id);
  else if(action==='print-receipt')printContent(modal.dataset.receipt);
  else if(action==='print-labels')printContent(`<div class="barcode-labels">${modal.querySelector('.barcode-labels').innerHTML}</div>`);
}
document.addEventListener('click',event=>{
  const target=event.target.closest('[data-act]');
  if(target){ event.preventDefault();handleAction(target).catch(showError); }
});
document.addEventListener('input',event=>{
  if(event.target.closest('#sales-order-form'))salesOrders.estimate(event.target.closest('form'));
  if(event.target.id==='inventory-search'){S.query=event.target.value;rerenderInput('inventory-search');}
  if(event.target.id==='pos-search'){S.posQuery=event.target.value;rerenderInput('pos-search');}
});
document.addEventListener('change',event=>{
  supplierPlanning.change(event.target);
  if(event.target.id==='location'){S.location=event.target.value;render();}
  if(event.target.id==='customer-pickup-location'){S.customerLocation=event.target.value;S.customerPending=null;renderCustomerPortal();}
  if(event.target.id==='customer-required-date')S.customerPending=null;
  if(event.target.id==='customer')S.customer=event.target.value;
  if(event.target.id==='discount'){S.discount=Number(event.target.value);render();}
});
document.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&event.target.id==='receive-scan'){
    event.preventDefault();try{supplierPlanning.scan(event.target);}catch(error){showError(error);}
  }
  if(event.key==='Enter'&&['pos-search','inventory-search'].includes(event.target.id)){
    event.preventDefault(); const code=event.target.value.trim().toLowerCase();
    const p=S.products.find(p=>p.barcode.toLowerCase()===code||p.sku.toLowerCase()===code);
    if(!p){notify('Barcode or SKU not found.',true);return;}
    if(event.target.id==='pos-search'){S.posQuery='';addToCart(p.id);document.querySelector('#pos-search')?.focus();}
    else inventoryDialog('adjust',p.id);
  }
});
document.addEventListener('submit',async event=>{
  event.preventDefault(); const form=event.target, data=new FormData(form),submit=form.querySelector('button:not([type="button"])');
  if(S.busy)return;
  if(submit)submit.disabled=true;
  try {
    if(form.id==='connection-form'){
      const config=validateConnection(String(data.get('url')).trim(),String(data.get('key')).trim());
      localStorage.setItem('campus-connection',JSON.stringify(config));await connect(config);
    } else if(form.id==='login-form'){
      const {data:result,error}=await S.client.auth.signInWithPassword({email:String(data.get('email')).trim(),password:String(data.get('password'))});
      if(error)throw error;await startSession(result.session);
    } else if(form.id==='customer-login-form'){
      const {data:result,error}=await S.client.auth.signInWithPassword({email:String(data.get('email')).trim(),password:String(data.get('password'))});
      if(error)throw error;await startSession(result.session);
    } else if(form.id==='customer-signup-form'){
      const {data:result,error}=await S.client.auth.signUp({email:String(data.get('email')).trim(),password:String(data.get('password'))});
      if(error)throw error;
      if(result.session)await startSession(result.session);else notify('Check your email to confirm the account, then sign in to continue.');
    } else if(form.id==='customer-order-form'){
      const items=Object.entries(S.customerCart).filter(([,quantity])=>quantity>0).map(([product_id,quantity])=>({product_id,quantity}));
      if(!items.length)throw new Error('Add at least one item to your order.');
      if(!S.customerPending)S.customerPending={p_id:crypto.randomUUID(),p_location:data.get('location'),p_required_date:data.get('required_date'),p_items:items};
      S.busy=true;
      const {error}=await S.client.rpc('create_customer_order',S.customerPending);if(error)throw error;
      S.customerPending=null;S.customerCart={};S.customerNav='orders';await loadCustomerPortal();renderCustomerPortal();notify('Pickup order placed. Staff will confirm fulfillment.');
    } else if(form.id==='sales-order-form')await salesOrders.submit(form);
    else if(form.id==='sale-form')await completeSale();
    else if(form.id==='inventory-form'){
      S.busy=true;
      const qty=Number(data.get('quantity')), note=String(data.get('note')).trim();
      if(!Number.isInteger(qty)||qty===0)throw new Error('Enter a nonzero whole-number quantity.');
      const {error}=await S.client.rpc(form.dataset.kind==='adjust'?'adjust_stock':'transfer_stock',form.dataset.kind==='adjust'?
        {p_product:form.dataset.product,p_location:S.location,p_delta:qty,p_reason:data.get('reason'),p_note:note}:
        {p_product:form.dataset.product,p_from:S.location,p_to:data.get('to'),p_quantity:qty,p_note:note});
      if(error)throw error;modal.close();await load();render();notify('Inventory updated and movement recorded.');
    } else if(['po-form','receive-form'].includes(form.id)||form.id.startsWith('sp-')){
      await supplierPlanning.submit(form);
    } else if(form.id==='report-form'){
      if(data.get('to')<data.get('from'))throw new Error('End date must be on or after start date.');
      S.from=data.get('from');S.to=data.get('to');await load();render();
    }
  } catch(error){showError(error);} finally{S.busy=false;if(submit)submit.disabled=false;}
});

async function boot() {
  try {
    const env=import.meta.env;
    const config=env.VITE_SUPABASE_URL&&env.VITE_SUPABASE_PUBLISHABLE_KEY?
      validateConnection(env.VITE_SUPABASE_URL,env.VITE_SUPABASE_PUBLISHABLE_KEY):JSON.parse(localStorage.getItem('campus-connection')||'null');
    if(config)await connect(validateConnection(config.url,config.key));else connectionScreen();
  }catch(error){connectionScreen();showError(error);}
}
boot();
