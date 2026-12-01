import { createClient } from '@supabase/supabase-js';
import JsBarcode from 'jsbarcode';
import { money, escapeHtml as e, utcDay, monthStart, validateConnection, cartTotals } from './domain.js';
import './style.css';
import { salesOrdersModule } from './sales-orders.js';
import { supplierPlanningModule } from './supplier-planning.js';
import { customerPortalModule } from './customer-portal.js';
import { expensesModule } from './expenses.js';
import { returnsModule } from './returns.js';
import { inventoryAvailability } from './inventory-availability.js';
import { productionModule } from './production.js';
import { barcodeScanner, findBarcodeProduct } from './barcode-scanner.js';

const root = document.querySelector('#app');
const modal = document.querySelector('#modal');
const S = {
  client: null, session: null, nav: 'dashboard', products: [], locations: [], stock: [], bom: [], customers: [],
  sales: [], movements: [], suppliers: [], purchases: [], purchaseError: '', settings: {}, cart: [], discount: 0, location: '', query: '', posQuery: '',
  from: monthStart(), to: utcDay(), report: {}, summary: {}, supplierReport: [], replenishment: [], reportPeriod: 'day',
  pending: null, busy: false, refreshing: false, role: '', customerAuthMode: 'login', authContext: 'staff',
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
const returns = returnsModule({ S, modal, button, options, locationName, load, render, notify });
const availability = inventoryAvailability({ S, button, locationName });
const customerPortal = customerPortalModule({ S, button, notify, render: renderCustomer });
const production = productionModule({ S, modal, button, options, locationName, load, render, notify });
const expenses = expensesModule({ S, modal, button, load, render, notify });const pendingKey = () => `campus-pending-sale:${S.session.user.id}`;
const phoneScanner = barcodeScanner();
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
  S.authContext='staff';
  authFrame(`<div class="form-card"><p class="eyebrow">WELCOME TO CAMPUS SUPPLY</p><h2>Good to see you.</h2><p>Sign in with your enrolled teammate account.</p><form id="login-form">
    <label>Email<input name="email" type="email" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <button class="primary wide">Sign in</button></form><p class="hint">First time? Your project owner must create your account and enroll your user ID using the SQL setup guide.</p>${button('Customer? Sign in or create an account','customer-access','text-button')}<br>${button('Change database connection','disconnect','text-button')}</div>`);
}
function customerAccessScreen(mode=S.customerAuthMode) {
  S.customerAuthMode=mode;S.authContext='customer';
  const signup=mode==='signup';
  authFrame(`<div class="form-card"><p class="eyebrow">CUSTOMER PICKUP PORTAL</p><h2>${signup?'Create your account':'Welcome back.'}</h2><p>${signup?'Use your email to see item availability and request campus pickup.':'Sign in to see items, pickup locations, and your orders.'}</p>
    ${signup?`<form id="customer-signup-form"><label>Your name<input name="name" autocomplete="name" minlength="2" maxlength="150" required></label><label>Email<input name="email" type="email" autocomplete="email" required></label><label>Password<input name="password" type="password" autocomplete="new-password" minlength="8" required></label><button class="primary wide">Create customer account</button><p class="hint">If the app asks you to verify your email, check your inbox, then come back here and sign in.</p></form>`:
    `<form id="customer-login-form"><label>Email<input name="email" type="email" autocomplete="username" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button class="primary wide">Sign in</button></form>`}
    ${button(signup?'Already have an account? Sign in':'New customer? Create an account',signup?'customer-login':'customer-signup','text-button')}<br>${button('Back to staff sign in','staff-login','text-button')}</div>`);
}
async function connect(config) {
  S.client = createClient(config.url, config.key);
  S.client.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') { phoneScanner.close();const wasCustomer=S.role==='customer';S.session=null;S.role='';stopSync();salesOrders.reset();supplierPlanning.reset();returns.reset();production.reset();expenses.reset();modal.close();if(wasCustomer)customerAccessScreen('login');else loginScreen(); }    if (event === 'TOKEN_REFRESHED') S.session = session;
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
  phoneScanner.close();
  S.session = session;
  S.nav='dashboard';S.cart=[];S.discount=0;S.customer='';S.pending=null;S.role='';salesOrders.reset(); supplierPlanning.reset(); returns.reset();production.reset();expenses.reset();  root.innerHTML = '<main class="loading"><span class="spinner"></span><p>Opening your workspace…</p></main>';
  try {
    const { data, error } = await S.client.rpc('is_staff');
    if (error) throw new Error(`Database setup is incomplete or unavailable. ${error.message}`);
    if (!data) {
      const { data:isCustomer,error:customerError }=await S.client.rpc('is_customer');
      if(customerError)throw new Error(`Customer portal setup is unavailable. Ask the project owner to apply migration 008. ${customerError.message}`);
      if(!isCustomer){
        const savedName=localStorage.getItem(`campus-customer-name:${session.user.email}`);
        if(savedName){
          const {error:registerError}=await S.client.rpc('register_customer',{p_name:savedName});
          if(registerError)throw registerError;
          localStorage.removeItem(`campus-customer-name:${session.user.email}`);
          return await startSession(session);
        }
        throw new Error('This login is not set up as staff or customer. Ask the project owner for help.');
      }
      S.role='customer';
      await customerPortal.load();renderCustomer();stopSync();
      timer=setInterval(async()=>{const form=document.querySelector('#customer-order-form');if(S.role==='customer'&&!S.refreshing&&!form?.dataset.dirty&&!document.activeElement.closest('#customer-order-form')){S.refreshing=true;try{await customerPortal.load();renderCustomer();}catch{}finally{S.refreshing=false;}}},10000);
      return;
    }
    S.role='staff';
    const stored = localStorage.getItem(pendingKey());
    S.pending = stored ? JSON.parse(stored) : null;
    if (S.pending) { S.cart = S.pending.items; S.discount = S.pending.discount; S.location = S.pending.location; S.nav = 'checkout'; }
    await load(); render(); stopSync();
    channel = S.client.channel('shared-stock').on('postgres_changes', { event: '*', schema: 'public', table: 'stock' }, () => refresh()).on('postgres_changes', { event: '*', schema: 'public', table: 'operating_expenses' }, () => refresh()).subscribe();
    timer = setInterval(() => refresh(), 10000);
  } catch (error) {
    const context=S.authContext;await S.client.auth.signOut();if(context==='customer')customerAccessScreen('login');else loginScreen();showError(error);
  }
}
async function load() {
  const tasks = [
    ['products',S.client.from('products').select('*').order('name')],
    ['locations',S.client.from('locations').select('*').order('name')],
    ['stock',S.client.from('stock').select('*')],
    ['bom',S.client.from('bom').select('*')],
    ['customers',S.client.from('customers').select('*').order('name')],
    ['settings',S.client.from('settings').select('*').single()],
    ['sales',S.client.from('sales').select('*').order('created_at',{ ascending:false }).limit(12)],
    ['movements',S.client.from('movements').select('*').order('created_at',{ ascending:false }).limit(30)],
    ['report',S.client.rpc('financial_report',{ p_from:S.from,p_to:S.to })],
    ['summary',S.client.rpc('sales_summary',{ p_from:S.from,p_to:S.to })],
    ['replenishment',S.client.rpc('replenishment_plan')],
    ['supplierReport',S.client.rpc('supplier_scorecards')],
    ['availability',S.client.rpc('inventory_availability')],
  ];
  const results = await Promise.all(tasks.map(async ([key,task]) => {
    const { data,error }=await task; if(key==='availability')S.availabilityError=error?.message||''; if (error&&!['replenishment','supplierReport','availability'].includes(key)) throw error; return [key,data||[]];
  }));
  for(const [key,data] of results) S[key] = data;
  S.products=S.products.map(p=>({...p,reorder_point:S.replenishment.find(r=>r.id===p.id)?.reorder_point??p.reorder_point}));
  if (!S.location) S.location = S.locations.find(x=>x.name==='Storefront')?.id || S.locations[0]?.id;
  S.updated = new Date();
}
async function refresh(force = false) {
  if (!S.session || S.refreshing || S.busy) return;
  if (!force && (modal.open || phoneScanner.isOpen() || ['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName))) return;
  S.refreshing = true;
  try { if(S.role==='customer'){await customerPortal.load();renderCustomer();return;} await load(); if(['purchasing','mrp'].includes(S.nav))await supplierPlanning.refresh(); if(S.nav==='orders')await salesOrders.refresh(); if(S.nav==='returns')await returns.refresh();if(S.nav==='production')await production.refresh(); if(S.nav==='reports')await expenses.refresh(); render(); } catch(error) { showError(new Error(`Refresh failed. ${error.message}`)); }  finally { S.refreshing=false; }
}
function renderCustomer(){ if(S.role==='customer'&&S.session)root.innerHTML=customerPortal.view(); }
function render() {
  const titles = { dashboard:['Business overview','Your operations, in one place.'],inventory:['Inventory','Know what’s on hand. Keep it moving.'],checkout:['Point of sale','A smooth checkout. Connected to your stock.'],returns:['Returns & exchanges','Refund original receipts. Track quality. Keep stock and reports connected.'],orders:['Sales orders','Record customer demand. Fulfill once. Follow the receipt.'],production:['Production','Build kits from their components. Track quality and cost.'],purchasing:['Purchasing','Suppliers, orders, payments and replenishment.'],mrp:['MRP','Plan materials from confirmed customer demand.'],reports:['Financial reports','Follow the numbers back to the business.'],guide:['Project guide','Build it. Verify it. Explain it.'] };
  root.innerHTML = `<div class="app-shell"><aside class="sidebar"><div class="brand">${icon('inventory')}<span>campus<span class="brand-light">supply.</span></span></div>
    <div class="workspace-tag">CAMPUS SUPPLY CO. <span>ERP</span></div><nav aria-label="Main navigation">${Object.keys(titles).map(key=>button(`${icon(key)}<span>${key==='dashboard'?'Overview':key==='checkout'?'Checkout':key==='guide'?'Project guide':titles[key][0]}</span>`,`nav:${key}`,S.nav===key?'active':'',S.nav===key?'aria-current="page"':'')).join('')}</nav>
    <div class="sidebar-bottom"><span class="avatar">${e(S.session.user.email?.[0]?.toUpperCase() || 'C')}</span><div><strong>Team workspace</strong><small>${e(S.session.user.email)}</small></div>${button('↪','logout','icon-button','aria-label="Sign out"')}</div></aside>
    <main class="main"><header class="topbar"><span>WORKSPACE <span class="slash">/</span> ${e(titles[S.nav][0])}</span><div class="sync"><span class="sync-dot"></span>Checked ${S.updated?.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}) || '—'}${button('↻','refresh','icon-button','aria-label="Refresh data"')}${button('Sign out','logout','text-button mobile-signout')}</div></header>
    <div class="page"><div class="page-heading"><div><p class="eyebrow">CAMPUS SUPPLY CO.</p><h1>${titles[S.nav][0]}</h1><p>${titles[S.nav][1]}</p></div>${['inventory','checkout'].includes(S.nav)?`<label class="location-picker">WORKING LOCATION<select id="location" ${S.pending?'disabled':''}>${options(S.locations,S.location)}</select></label>`:S.nav==='dashboard'?button('＋ New sale','nav:checkout','primary'):''}</div>
    ${S.nav==='dashboard'?dashboard():S.nav==='inventory'?inventory():S.nav==='checkout'?checkoutView():S.nav==='production'?production.view():S.nav==='purchasing'?supplierPlanning.view():S.nav==='mrp'?supplierPlanning.mrpView():S.nav==='orders'?salesOrders.view():S.nav==='returns'?returns.view():S.nav==='reports'?reports():guide()}</div>
    <footer>Campus Supply Co. · Class ERP foundation <span>All report dates use UTC · Sample company, fictional data</span></footer></main></div>`;
}
const metric = (label,value,description,accent='') => `<article class="metric ${accent}"><span>${label}</span><strong>${value}</strong><small>${description}</small></article>`;
function chart() {
  const days=S.summary.daily_sales || [], max=Math.max(1,...days.map(x=>Math.abs(Number(x.revenue))));
  return `<div class="chart" role="img" aria-label="Net sales by day for the selected date range">${days.length?days.map(x=>`<div class="bar-wrap" title="${e(x.day)}: ${money(x.revenue)}"><div class="bar ${Number(x.revenue)<0?'refund-bar':''}" style="height:${Math.max(2,Math.abs(Number(x.revenue))/max*100)}%"></div></div>`).join(''):'<p class="empty">No sales in this range. Complete a checkout to get started.</p>'}</div><div class="chart-labels"><span>${e(S.from)}</span><span>Daily net sales · ${S.summary.receipt_count || 0} receipts · ${S.summary.return_count || 0} returns</span><span>${e(S.to)}</span></div>`;
}
function weeklySales() {
  const weeks=new Map();
  for(const row of S.summary.daily_sales||[]){
    const day=new Date(`${row.day}T00:00:00Z`),offset=(day.getUTCDay()+6)%7;
    day.setUTCDate(day.getUTCDate()-offset);
    const start=day.toISOString().slice(0,10);
    weeks.set(start,(weeks.get(start)||0)+Number(row.revenue));
  }
  return [...weeks.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([week,revenue])=>({day:week,revenue}));
}
function reportTrend() {
  const rows=S.reportPeriod==='week'?weeklySales():(S.summary.daily_sales||[]);
  const max=Math.max(1,...rows.map(x=>Math.abs(Number(x.revenue))));
  return `<div class="chart" role="img" aria-label="${S.reportPeriod==='week'?'Weekly':'Daily'} net sales for the selected date range">${rows.length?rows.map(x=>`<div class="bar-wrap" title="${S.reportPeriod==='week'?'Week of ':''}${e(x.day)}: ${money(x.revenue)}"><div class="bar ${Number(x.revenue)<0?'refund-bar':''}" style="height:${Math.max(2,Math.abs(Number(x.revenue))/max*100)}%"></div></div>`).join(''):'<p class="empty">No sales in this range.</p>'}</div><div class="chart-labels"><span>${e(rows[0]?.day||S.from)}</span><span>${S.reportPeriod==='week'?'Weekly':'Daily'} net sales</span><span>${e(rows.at(-1)?.day||S.to)}</span></div>`;
}
function dashboard() {
  const low = S.products.filter(p=>S.stock.filter(s=>s.product_id===p.id).reduce((n,s)=>n+s.quantity,0)<=p.reorder_point);
  return `<div class="range-note">Reporting period: ${e(S.from)} — ${e(S.to)} ${button('Change dates','nav:reports','text-button')}</div>
    <section class="metrics">${metric('NET SALES',money(S.report.net_sales),'Sales less discounts and returns; excludes tax','highlight')}${metric('GROSS PROFIT',money(S.report.gross_profit),'Net sales minus recorded product costs')}${metric('INVENTORY VALUE',money(S.report.current_inventory),'Current stock at weighted average cost')}${metric('LOW STOCK ITEMS',low.length,'Across all three locations')}</section>
    <div class="dashboard-grid"><section class="panel"><div class="panel-heading"><div><h2>Sales at a glance</h2><p>Actual receipts, grouped by day.</p></div><span class="badge">${e(S.from.slice(0,7))}</span></div>${chart()}</section>
    <section class="panel"><div class="panel-heading"><div><h2>Across your locations</h2><p>Current inventory value</p></div></div><div class="locations-list">${S.locations.map((l,i)=>{const rows=S.stock.filter(s=>s.location_id===l.id);return `<div class="location-card"><span class="location-number">0${i+1}</span><div><strong>${e(l.name)}</strong><small>${rows.reduce((n,s)=>n+s.quantity,0)} units on hand</small></div><strong>${money(rows.reduce((n,s)=>n+s.quantity*Number(s.average_cost),0))}</strong></div>`;}).join('')}</div>${button('Manage inventory →','nav:inventory','text-button')}</section></div>
    <section class="panel"><div class="panel-heading"><div><h2>Recent sales</h2><p>Every checkout connects inventory and financial reporting.</p></div>${button('Open checkout →','nav:checkout','text-button')}</div>${salesTable()}</section>
    <div class="foundation-note"><span>IN PROGRESS</span><p>Production orders are connected to inventory and MRP in migration 010. Returns and inventory availability are implemented in 009. Verify all modules with the shared database before the demo.</p>${button('View project checklist →','nav:guide','text-button')}</div>`;
}
function salesTable() {
  return `<div class="table-wrap"><table><thead><tr><th>RECEIPT</th><th>DATE</th><th>LOCATION</th><th>NET SALES</th><th>TOTAL WITH TAX</th><th></th></tr></thead><tbody>${S.sales.map(s=>`<tr><td><span class="mono">${e(s.id.slice(0,8).toUpperCase())}</span></td><td>${formatTime(s.created_at)}</td><td>${e(locationName(s.location_id))}</td><td>${money(Number(s.subtotal)-Number(s.discount))}</td><td><strong>${money(s.total)}</strong></td><td>${button('Receipt',`receipt:${s.id}`,'small-button')}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No sales yet.</td></tr>'}</tbody></table></div>`;
}
function inventory() {
  const q=S.query.trim().toLowerCase(), items=S.products.filter(p=>`${p.name} ${p.sku} ${p.barcode}`.toLowerCase().includes(q));
  return `<section class="panel"><div class="toolbar"><div class="search"><span>⌕</span><input id="inventory-search" placeholder="Search items, SKU, or scan a barcode…" value="${e(S.query)}" aria-label="Search inventory" autofocus></div><div class="toolbar-actions">${button('Scan barcode','scan:inventory','secondary')}${button('Print barcode labels','labels','secondary')}</div></div>
    <p class="table-caption">${items.length} items · ${e(locationName(S.location))} · Reorder points apply to company-wide stock. Scan then press Enter to adjust an exact match.</p>
    <div class="table-wrap"><table><thead><tr><th>ITEM / SKU</th><th>BARCODE</th><th>ON HAND</th><th>AVG. COST</th><th>PRICE</th><th>REORDER POINT</th><th>BACKORDERS / AVAILABILITY</th><th>ACTIONS</th></tr></thead><tbody>${items.map(p=>{const s=stockAt(p.id),all=S.stock.filter(x=>x.product_id===p.id).reduce((n,x)=>n+x.quantity,0);return `<tr><td><div class="item-name"><span class="item-mark ${p.is_kit?'kit':''}">${p.is_kit?'K':'S'}</span><div><strong>${e(p.name)}</strong><small>${e(p.sku)} · ${e(p.category)}</small></div></div></td><td class="mono">${e(p.barcode)}</td><td><span class="stock-number">${s.quantity}</span>${all<=p.reorder_point?'<span class="badge warning">Low overall</span>':''}</td><td>${money(s.average_cost)}</td><td>${money(p.price)}</td><td>${p.reorder_point}</td><td>${availability.cell(p.id)}</td><td><div class="row-actions">${button('Adjust',`adjust:${p.id}`,'small-button')}${button('Transfer',`transfer:${p.id}`,'small-button')}</div></td></tr>`;}).join('') || '<tr><td colspan="8" class="empty">No matching items.</td></tr>'}</tbody></table></div></section>
    ${availability.view()}
    <section class="panel"><div class="panel-heading"><div><h2>Inventory activity</h2><p>Latest 30 movements · quantities, reasons, and explanations.</p></div></div><div class="table-wrap"><table><thead><tr><th>WHEN</th><th>ITEM</th><th>LOCATION</th><th>CHANGE</th><th>REASON</th><th>NOTE</th></tr></thead><tbody>${S.movements.map(m=>`<tr><td>${formatTime(m.created_at)}</td><td>${e(product(m.product_id)?.name)}</td><td>${e(locationName(m.location_id))}</td><td class="${m.quantity>0?'positive':'negative'}">${m.quantity>0?'+':''}${m.quantity}</td><td><span class="badge">${e(m.reason.replaceAll('_',' '))}</span></td><td>${e(m.note)}</td></tr>`).join('')}</tbody></table></div></section>`;
}
function checkoutView() {
  const q=S.posQuery.toLowerCase(), items=S.products.filter(p=>`${p.name} ${p.sku} ${p.barcode}`.toLowerCase().includes(q));
  const totals=cartTotals(S.cart,S.products,S.discount,S.settings.tax_rate);
  return `${S.pending?'<div class="pending-note">This checkout is awaiting confirmation. Retry the same request to check its result safely; it will not charge inventory twice.</div>':''}<div class="checkout-grid"><section class="panel catalog"><div class="barcode-search"><div class="search"><span>⌕</span><input id="pos-search" placeholder="Scan barcode + Enter, or search products…" value="${e(S.posQuery)}" aria-label="Scan or search products" ${S.pending?'disabled':''} autofocus></div>${button('Scan barcode','scan:checkout','secondary',S.pending?'disabled':'')}</div><p class="hint">Use your phone camera or a USB scanner. Print Code 128 labels from Inventory.</p><div class="product-grid">${items.map(p=>{const s=stockAt(p.id);return `<button class="product-card" data-act="add:${p.id}" ${!s.quantity||S.pending?'disabled':''}><div class="product-card-top"><span class="item-mark ${p.is_kit?'kit':''}">${p.is_kit?'KIT':'SUP'}</span><span>${s.quantity} available</span></div><strong>${e(p.name)}</strong><small>${e(p.sku)}</small><div class="product-price">${money(p.price)}<span>＋</span></div></button>`;}).join('') || '<p class="empty">No matching products.</p>'}</div></section>
    <section class="panel sale-panel"><div class="panel-heading"><div><h2>Current sale</h2><p>${e(locationName(S.location))}</p></div><span class="badge">${S.cart.reduce((n,l)=>n+l.quantity,0)} units</span></div>
    <form id="sale-form"><fieldset ${S.pending?'disabled':''}><label>Customer<select id="customer"><option value="">Walk-in customer</option>${options(S.customers,S.customer)}</select></label><div class="cart-lines">${S.cart.map(l=>{const p=product(l.product_id);return `<div class="cart-line"><div><strong>${e(p.name)}</strong><small>${money(p.price)} each · ${stockAt(p.id).quantity} available</small></div><div class="quantity-control">${button('−',`qty:${p.id}:-1`,'','type="button" aria-label="Reduce quantity"')}<span>${l.quantity}</span>${button('＋',`qty:${p.id}:1`,'','type="button" aria-label="Increase quantity"')}</div><strong>${money(Number(p.price)*l.quantity)}</strong></div>`;}).join('') || '<div class="empty-cart">'+icon('checkout')+'<strong>Ready when you are.</strong><p>Scan a barcode or choose an item to start a sale.</p></div>'}</div><label>Discount amount ($)<input id="discount" type="number" min="0" max="${totals.subtotal}" step="0.01" value="${S.discount}"></label></fieldset>
    <div class="totals"><div><span>Subtotal</span><span>${money(totals.subtotal)}</span></div><div><span>Discount</span><span>−${money(S.discount)}</span></div><div><span>Tax (${(Number(S.settings.tax_rate)*100).toFixed(2)}%)</span><span>${money(totals.tax)}</span></div><div class="grand-total"><span>Total</span><span>${money(totals.total)}</span></div></div>
    <button class="primary wide" ${S.cart.length&&!S.busy?'':'disabled'}>${S.pending?'Retry / confirm checkout':'Complete sale'}</button><p class="hint center">Class simulation · no card payment processing.<br>The database calculates the final receipt.</p></form></section></div>`;
}
function reports() {
  const low=(S.replenishment||[]).filter(x=>Number(x.suggested_quantity)>0||Number(x.on_hand)<=Number(x.reorder_point)).sort((a,b)=>String(a.order_by||'').localeCompare(String(b.order_by||'')));
  const locationRows=S.locations.map(location=>{
    const rows=S.stock.filter(row=>row.location_id===location.id);
    return {name:location.name,units:rows.reduce((n,row)=>n+Number(row.quantity),0),value:rows.reduce((n,row)=>n+Number(row.quantity)*Number(row.average_cost),0),items:rows.filter(row=>Number(row.quantity)>0).length};
  });
  return `<form id="report-form" class="date-filter"><label>From (UTC)<input name="from" type="date" value="${e(S.from)}" required></label><label>Through (UTC)<input name="to" type="date" value="${e(S.to)}" required></label><button class="primary">Apply dates</button></form>
    <section class="metrics">${metric('NET SALES',money(S.report.net_sales),'Excludes sales tax','highlight')}${metric('GROSS PROFIT',money(S.report.gross_profit),'Revenue less cost of goods sold')}${metric('INVENTORY TURNOVER',S.report.turnover===null?'—':`${Number(S.report.turnover).toFixed(3)}×`,'Selected period; not annualized')}${metric('CURRENT INVENTORY',money(S.report.current_inventory),'Current value, independent of report dates')}</section>
    <section class="panel"><div class="panel-heading"><div><h2>Sales by day or week</h2><p>Net sales after returns, with tax left out. Red bars indicate negative net sales.</p></div><div class="planning-tabs">${button('By day','report-period:day',S.reportPeriod==='day'?'primary':'secondary')}${button('By week','report-period:week',S.reportPeriod==='week'?'primary':'secondary')}</div></div>${reportTrend()}</section>
    <div class="dashboard-grid"><section class="panel"><div class="panel-heading"><div><h2>Profit & loss</h2><p>${e(S.from)} — ${e(S.to)} · USD</p></div></div><div class="pnl">${[['Net sales',S.report.net_sales],['Cost of goods sold',-Number(S.report.cogs)],['Gross profit',S.report.gross_profit],['Inventory adjustment expense',-Number(S.report.inventory_adjustment_expense)],['Unsaleable return expense',-Number(S.report.return_writeoff_expense||0)],['Production scrap expense',-Number(S.report.production_scrap_expense||0)],['Operating expenses',-Number(S.report.operating_expenses||0)],['Modeled operating profit',S.report.operating_profit]].map(([label,value],i)=>`<div class="${i===2||i===7?'pnl-total':''}"><span>${label}</span><strong>${money(value)}</strong></div>`).join('')}</div><p class="hint">Sales and costs include returns on the date processed. Unsaleable returns reverse the original cost and record an equal write-off expense. Recorded overhead reduces operating profit. Issued production WIP and scrap are included when the production update is installed. Supplier payments are not another P&L expense.</p></section>    <section class="panel"><div class="panel-heading"><div><h2>What’s selling</h2><p>Net units and revenue after discounts and returns · excludes tax</p></div></div><div class="top-items">${(S.summary.top_items||[]).map((p,i)=>`<div><span class="rank">${i+1}</span><div><strong>${e(p.name)}</strong><small>${p.units} units</small></div><strong>${money(p.sales)}</strong></div>`).join('') || '<p class="empty">No sales in this range.</p>'}</div></section></div>
    <div class="dashboard-grid"><section class="panel"><div class="panel-heading"><div><h2>Inventory by location</h2><p>Current quantity and value at average cost.</p></div></div><div class="table-wrap"><table><thead><tr><th>LOCATION</th><th>ITEMS IN STOCK</th><th>UNITS</th><th>INVENTORY VALUE</th></tr></thead><tbody>${locationRows.map(row=>`<tr><td><strong>${e(row.name)}</strong></td><td>${row.items}</td><td>${row.units.toLocaleString('en-US')}</td><td>${money(row.value)}</td></tr>`).join('')}</tbody></table></div></section>
    <section class="panel"><div class="panel-heading"><div><h2>Items to review for ordering</h2><p>Suggested quantity and latest order-by date.</p></div>${button('Open purchasing →','nav:purchasing','text-button')}</div><div class="table-wrap"><table><thead><tr><th>ITEM</th><th>ON HAND</th><th>SUGGESTED ORDER</th><th>ORDER BY</th></tr></thead><tbody>${low.slice(0,8).map(row=>`<tr><td><strong>${e(row.name)}</strong><small>${e(row.sku)}</small></td><td>${Number(row.on_hand).toLocaleString('en-US')}</td><td>${Number(row.suggested_quantity).toLocaleString('en-US')}</td><td>${e(row.order_by||'Review')}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No items currently need an order review.</td></tr>'}</tbody></table></div><p class="hint">These are suggestions. A manager reviews them before placing an order.</p></section></div>
    <section class="panel"><div class="panel-heading"><div><h2>Supplier performance</h2><p>Actual delivery compared with the quoted lead time, plus on-time and fill rate.</p></div>${button('Open supplier scorecards →','nav:purchasing','text-button')}</div><div class="table-wrap"><table><thead><tr><th>SUPPLIER</th><th>RATING</th><th>ON TIME</th><th>ACTUAL / QUOTED LEAD</th><th>FILL RATE</th></tr></thead><tbody>${(S.supplierReport||[]).map(row=>`<tr><td><strong>${e(row.name)}</strong></td><td><span class="badge ${['Watch','Replace'].includes(row.rating)?'warning':''}">${e(row.rating)}</span></td><td>${row.on_time_rate==null?'—':`${(Number(row.on_time_rate)*100).toFixed(1)}%`}</td><td>${row.actual_days==null?'—':`${Number(row.actual_days).toFixed(1)} / ${Number(row.quoted_days).toFixed(1)} days`}</td><td>${row.fill_rate==null?'—':`${(Number(row.fill_rate)*100).toFixed(1)}%`}</td></tr>`).join('')||'<tr><td colspan="5" class="empty">Supplier scorecards are not available yet. Your project owner may need to apply the purchasing setup.</td></tr>'}</tbody></table></div></section>
    ${expenses.view()}<section class="panel"><div class="panel-heading"><div><h2>How the calculations connect</h2><p>These results are computed from the records in the database.</p></div></div><div class="formula-grid"><div><strong>Net sales</strong><p>Stored sale subtotals − discounts − original net refunds. Tax and tax refunds are excluded.</p></div><div><strong>Inventory value</strong><p>On-hand stock at weighted average cost plus material cost in in-progress builds.</p></div><div><strong>Inventory turnover</strong><p>Period COGS ÷ average of opening and closing inventory values, reconstructed from movement history.</p><small>Opening ${money(S.report.opening_inventory)} · Closing ${money(S.report.closing_inventory)}</small></div></div></section>`;
}
function guide() {
  const rows=[['1','Point of sale','Foundation ready','Multi-line sales, tax, discounts, stored receipts, stock reduction and COGS.'],['2','Inventory','Built · verify database & live','Three locations, transfers, cycle-count/damage adjustments, computed backorders and scheduled or supplier-lead availability estimates. Confirm database update 009. Estimates do not reserve stock.'],['3','Barcodes','Working · hardware check','Code 128 labels, phone-camera scan-to-add in Checkout and lookup in Inventory, plus USB/keyboard scan-to-add, scan-to-adjust, and scan-to-receive. Test printed labels and camera permissions on your actual phone before the demo.'],['4','Sales orders','Implemented · verify live','Customer orders, required dates, fixed quotes, atomic fulfillment, receipts, closing and cancellation (migration 005). Orders do not reserve stock.'],['5','Returns & exchanges','Built · verify database & live','Original-receipt partial refunds, original discounts/tax/costs, saleable restocking, quality write-offs with reasons, linked replacement sales and safe retries. Confirm database update 009. Payments/refunds are simulated.'],['6','Production','Implemented · migration 010','Issue BOM components, complete good/scrap/rework quantities, roll up component cost, and report yield, scrap, cost, and cycle time over a date range. Apply migration 010 after 009, then apply or reapply 011 so production reporting keeps operating expenses.'],['7','Purchasing & suppliers','Implemented · verify live','Supplier editing, drafts, email preparation and recorded dispatch, PO/receipt/payment history, computed scorecards, EOQ and periodic manual review (006/007). Sending occurs in your email app.'],['8','MRP','Implemented · verify live','Four-week, location-specific demand netting, finished-kit stock allocation, BOM explosion, timely open POs, buy/build quantities and lead-time dates. Issued production orders count as firm build supply (010).'],['9','Financial reporting','Implemented · verify live','P&L includes returns, production WIP/scrap, and recorded operating expenses (009/010/011). Apply 011 after 010, or reapply 011 if it was installed first.'],['10','Manager reporting','Implemented · verify live','Daily/weekly sales, top items, low-stock order suggestions and dates, inventory by location, supplier performance, and production reports.'],['11','Customer portal','Implemented in code · migration 008','Customer sign-in, location availability, pickup-order requests, and customer-only order history. Verify email sign-up and permissions in the shared Supabase project.'],['12','Multi-user access','Verify in Supabase','Staff accounts, server transactions, realtime subscription and 10-second refresh fallback. Test two real browsers.'],['+','Budget purchasing planner','Implemented · verify live','Purchasing → Budget planner allocates a materials budget to complete confirmed orders by due date, nets stock and timely incoming supply, explodes missing kits, shows costs and timing risks, and prepares grouped PO drafts. Explanations use stored records. No new SQL is needed. Planning does not spend, reserve stock or submit orders.']];
  return `<section class="panel guide-intro"><p class="eyebrow">TEAM IMPLEMENTATION</p><h2>A working foundation, with a clear path forward.</h2><p>This starter is not the finished assignment. Before the live demo, complete and verify all twelve capabilities. Every teammate should be able to explain how a sale, a build, and a purchase affect the rest of the system.</p></section><section class="panel"><div class="panel-heading"><h2>Assignment checklist</h2></div><div class="table-wrap"><table><thead><tr><th>#</th><th>CAPABILITY</th><th>STATUS</th><th>DETAILS</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${r[0]}</td><td><strong>${r[1]}</strong></td><td><span class="badge ${r[2]==='To build'?'warning':''}">${r[2]}</span></td><td>${r[3]}</td></tr>`).join('')}</tbody></table></div></section>
    <section class="panel"><div class="panel-heading"><div><h2>Inventory and returns: team verification</h2><p>Capabilities 2 and 5 are built. Local checks passed; confirm the shared database and live workflow before the class demo.</p></div></div><div class="formula-grid"><div><strong>1. Confirm database setup</strong><p>Apply 009 returns after 008, then 010 production and 011 expenses. If 011 ran before 010, reapply 011 afterward. Do not reset or reseed the shared project.</p></div><div><strong>2. Verify inventory</strong><p>Switch locations, transfer an item, and record a reason-coded adjustment. Place orders beyond available stock and confirm backorders. Receive a PO and refresh: stock and shortages should change. Supplier estimates assume an order today; kit dates need scheduled production.</p></div><div><strong>3. Verify returns and exchanges</strong><p>Sell items with a discount. Return a good unit, write off a quality-failed unit with a reason, then exchange an item. Compare inventory and financial reports. Try returning too many units or exchanging for unavailable stock: both must fail without partial changes.</p></div></div><p class="hint">Automated checks cover inventory, returns, expense accounting, permissions and UI workflows; previous desktop and phone checks used test data. Live Supabase, simultaneous staff sessions, printed receipts and physical barcode scanning still need team checks. An uncertain return must use Retry / confirm return. Payments and refunds are class simulations.</p></section>    <section class="panel"><div class="panel-heading"><h2>Tools & architecture</h2></div><div class="formula-grid"><div><strong>Code & hosting</strong><p>JavaScript, Vite, GitHub and GitHub Pages. AI coding assistance: OpenAI Codex in ChatGPT.</p></div><div><strong>Shared data & identity</strong><p>Supabase PostgreSQL, Supabase Auth, row-level security and transactional database functions.</p></div><div><strong>Checks</strong><p>Node’s test runner and PGlite (PostgreSQL) check seeded data, transactions, valuation and access rules. Real Supabase and physical barcode checks are still required.</p></div></div></section>`;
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
function scanWithPhone(context) {
  if (!S.session || S.role!=='staff' || S.nav!==context || !['checkout','inventory'].includes(context)) return;
  if (context==='checkout' && S.pending) throw new Error('Confirm the pending checkout before adding items.');
  phoneScanner.open({context,onScan:code=>{
    if (!S.session || S.role!=='staff' || S.nav!==context || S.busy) throw new Error('Close the scanner and try again from Checkout or Inventory.');
    const p=findBarcodeProduct(S.products,code);
    if (!p) throw new Error('Barcode or SKU not found. Use a Campus Supply item label or enter its SKU.');
    if (context==='checkout') {
      if (S.pending) throw new Error('Confirm the pending checkout before adding items.');
      if ((S.cart.find(line=>line.product_id===p.id)?.quantity||0)+1>stockAt(p.id).quantity) throw new Error('Not enough stock at this location. Choose another item or location.');
      S.posQuery='';addToCart(p.id);notify(`${p.name} added to the sale · 1 unit.`);
    } else {
      S.query=p.barcode||p.sku;render();notify(`Found ${p.name} at ${locationName(S.location)}.`);
    }
  }});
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
  modal.innerHTML=`${content}<div class="dialog-actions">${button('Close','close','secondary')}${button('Return / exchange',`rt-receipt:${s.id}`,'secondary')}${button('Print receipt','print-receipt','primary')}</div>`;
  modal.dataset.receipt=content; if(!modal.open)modal.showModal();
}
function printContent(html) {
  const area=document.querySelector('#print-area'); area.innerHTML=html; window.print();
}
function showLabels() {
  modal.innerHTML=`<div class="dialog-heading"><div><p class="eyebrow">PHYSICAL BARCODE SUPPORT</p><h2>Print your item labels</h2></div>${button('×','close','icon-button','aria-label="Close dialog"')}</div><p>Code 128 labels for all ${S.products.length} items. Print at 100% scale. Use Scan barcode in Checkout or Inventory on your phone, or test a USB scanner before the demo.</p><div class="barcode-labels">${S.products.map(p=>`<div class="barcode-label"><strong>${e(p.name)}</strong><svg data-barcode="${e(p.barcode)}"></svg><small>${e(p.sku)} · ${money(p.price)}</small></div>`).join('')}</div><div class="dialog-actions">${button('Print all labels','print-labels','primary')}</div>`;
  for(const svg of modal.querySelectorAll('[data-barcode]')) JsBarcode(svg,svg.dataset.barcode,{format:'CODE128',width:2,height:45,fontSize:13,margin:12});
  modal.showModal();
}
async function handleAction(target) {
  const [action,id,arg]=target.dataset.act.split(':');
  if(S.busy&&action!=='close')return;
  if(action==='nav'){phoneScanner.close();S.nav=id;if(['purchasing','mrp'].includes(id))await supplierPlanning.refresh();if(id==='orders')await salesOrders.refresh();if(id==='returns')await returns.refresh();if(id==='production')await production.refresh();if(id==='reports')await expenses.refresh();render();}  else if(action==='report-period'){S.reportPeriod=id;render();}
  else if(action==='customer-access')customerAccessScreen('login');
  else if(action==='customer-login')customerAccessScreen('login');
  else if(action==='customer-signup')customerAccessScreen('signup');
  else if(action==='staff-login')loginScreen();
  else if(action.startsWith('ex-'))await expenses.action(action,id);
  else if(action.startsWith('cp-'))await customerPortal.action(action);
  else if(action.startsWith('rt-'))await returns.action(action,id);
  else if(action.startsWith('so-'))await salesOrders.action(action,id);
  else if(action.startsWith('prod-'))await production.action(action,id);
  else if(action==='refresh')await refresh(true);
  else if(action==='logout'){ await S.client.auth.signOut(); S.cart=[];S.pending=null; }
  else if(action==='disconnect'){if(S.client)await S.client.auth.signOut();localStorage.removeItem('campus-connection');location.reload();}
  else if(action==='add')addToCart(id);
  else if(action==='scan')scanWithPhone(id);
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
  if(event.target.closest('#customer-return-form'))returns.estimate(event.target.closest('form'));
  if(event.target.closest('#sales-order-form'))salesOrders.estimate(event.target.closest('form'));
  if(event.target.closest('#customer-order-form')){const form=event.target.closest('form');form.dataset.dirty='true';customerPortal.estimate(form);}
  if(event.target.id==='inventory-search'){S.query=event.target.value;rerenderInput('inventory-search');}
  if(event.target.id==='pos-search'){S.posQuery=event.target.value;rerenderInput('pos-search');}
});
document.addEventListener('change',event=>{
  supplierPlanning.change(event.target);
  production.change(event.target);
  if(event.target.closest('#customer-return-form'))returns.estimate(event.target.closest('form'));
  if(event.target.closest('#customer-order-form'))customerPortal.estimate(event.target.closest('form'));
  if(event.target.id==='location'){S.location=event.target.value;render();}
  if(event.target.id==='customer')S.customer=event.target.value;
  if(event.target.id==='discount'){S.discount=Number(event.target.value);render();}
});
document.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&event.target.id==='receive-scan'){
    event.preventDefault();try{supplierPlanning.scan(event.target);}catch(error){showError(error);}
  }
  if(event.key==='Enter'&&['pos-search','inventory-search'].includes(event.target.id)){
    event.preventDefault(); const code=event.target.value.trim().toLowerCase();
    const p=findBarcodeProduct(S.products,code);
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
      const name=String(data.get('name')).trim(),email=String(data.get('email')).trim().toLowerCase();
      localStorage.setItem(`campus-customer-name:${email}`,name);
      const {data:result,error}=await S.client.auth.signUp({email,password:String(data.get('password')),options:{data:{full_name:name}}});
      if(error){localStorage.removeItem(`campus-customer-name:${email}`);throw error;}
      if(result.session){
        const {error:registrationError}=await S.client.rpc('register_customer',{p_name:name});
        if(registrationError)throw registrationError;
        localStorage.removeItem(`campus-customer-name:${email}`);await startSession(result.session);
      }else{
        notify('Account created. Check your email to verify it, then sign in here.');customerAccessScreen('login');
      }
    } else if(form.id==='customer-order-form')await customerPortal.submit(form);
    else if(['customer-return-form','return-lookup-form'].includes(form.id))await returns.submit(form);
    else if(form.id==='sales-order-form')await salesOrders.submit(form);
    else if(form.id.startsWith('production-'))await production.submit(form);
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
    } else if(['expense-form','expense-void-form'].includes(form.id)){
      await expenses.submit(form);
    } else if(form.id==='report-form'){
      if(data.get('to')<data.get('from'))throw new Error('End date must be on or after start date.');
      S.from=data.get('from');S.to=data.get('to');await load();await expenses.refresh();render();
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

