import { escapeHtml as e, money, utcDay } from './domain.js';

export function customerPortalModule({ S, button, notify, render }) {
  let catalog={products:[],locations:[]},orders=[],error='',pending=null;
  const key=()=>`campus-pending-customer-order:${S.session.user.id}`;
  const remember=value=>{pending=value;if(value)localStorage.setItem(key(),JSON.stringify(value));else localStorage.removeItem(key());};
  const locName=id=>catalog.locations.find(x=>x.id===id)?.name||'Pickup location';

  async function load() {
    pending=JSON.parse(localStorage.getItem(key())||'null');
    const [catalogResult,ordersResult]=await Promise.all([
      S.client.rpc('customer_catalog'),
      S.client.from('sales_orders').select('*,sales_order_lines(*)').order('created_at',{ascending:false}).limit(50),
    ]);
    if(catalogResult.error)throw catalogResult.error;
    if(ordersResult.error)throw ordersResult.error;
    catalog=catalogResult.data||{products:[],locations:[]};
    orders=ordersResult.data||[];
    error='';
  }

  function view() {
    const user=S.session.user;
    const productRows=catalog.products.map(p=>{
      const counts=p.locations.map(l=>`<span>${e(l.name)}: <strong>${Number(l.available).toLocaleString('en-US')}</strong></span>`).join('');
      return `<tr><td><strong>${e(p.name)}</strong><small>${e(p.sku)} · ${e(p.category)}</small></td><td>${money(p.price)}</td><td><div class="customer-availability">${counts}</div></td><td><input name="qty-${e(p.id)}" aria-label="Quantity for ${e(p.name)}" type="number" min="0" max="10000" step="1" value="0"></td></tr>`;
    }).join('');
    return `<div class="app-shell customer-shell"><main class="main"><header class="topbar"><span>CAMPUS SUPPLY CO. <span class="slash">/</span> CUSTOMER</span><div class="sync">${e(user.email||'')} ${button('Sign out','logout','text-button')}</div></header>
      <div class="page"><div class="page-heading"><div><p class="eyebrow">CAMPUS SUPPLY CO.</p><h1>Shop campus supplies</h1><p>See what is available at each pickup location and send an order request.</p></div></div>
      ${pending?`<div class="pending-note">Your order is waiting for confirmation. Tap “Retry / check order” before starting another. ${button('Retry / check order','cp-retry','secondary')}</div>`:''}
      ${error?`<div class="pending-note">We couldn’t load the page. ${e(error)}</div>`:''}
      <section class="panel"><div class="panel-heading"><div><h2>Items and pickup locations</h2><p>Availability can change before staff prepares your pickup.</p></div></div>
      <form id="customer-order-form"><label>Pickup location<select name="location" required>${catalog.locations.map((l,i)=>`<option value="${e(l.id)}" ${i===0?'selected':''}>${e(l.name)}</option>`).join('')}</select></label>
      <label>Pickup date<input name="required" type="date" min="${utcDay()}" value="${utcDay()}" required></label>
      <div class="table-wrap"><table><thead><tr><th>ITEM</th><th>PRICE</th><th>AVAILABLE BY LOCATION</th><th>QTY</th></tr></thead><tbody>${productRows||'<tr><td colspan="4" class="empty">No items are available right now.</td></tr>'}</tbody></table></div>
      <p id="customer-order-estimate" class="hint" aria-live="polite">Choose items to see an estimated total.</p>
      <button class="primary" ${pending||!catalog.products.length?'disabled':''}>Send pickup order</button>
      <p class="hint">This sends an order request. It does not reserve stock or take payment. Staff will confirm the order before pickup.</p></form></section>
      <section class="panel"><div class="panel-heading"><div><h2>My orders</h2><p>Only you can see these orders.</p></div><button class="secondary" data-act="cp-refresh">Refresh</button></div>
      <div class="table-wrap"><table><thead><tr><th>ORDER</th><th>DATE</th><th>PICKUP LOCATION</th><th>STATUS</th><th>TOTAL</th></tr></thead><tbody>${orders.map(o=>`<tr><td class="mono">${e(o.id.slice(0,8).toUpperCase())}<small>${o.sales_order_lines.map(l=>`${e(l.product_name)} × ${l.quantity}`).join(', ')}</small></td><td>${e(o.required_date)}</td><td>${e(locName(o.location_id))}</td><td><span class="badge">${e(o.status)}</span></td><td>${money(o.total)}</td></tr>`).join('')||'<tr><td colspan="5" class="empty">You have no orders yet.</td></tr>'}</tbody></table></div></section>
      </div><footer>Campus Supply Co. · Pickup orders are confirmed by staff</footer></main></div>`;
  }

  function estimate(form) {
    const data=new FormData(form),location=data.get('location');
    const chosen=catalog.products.filter(p=>Number(data.get(`qty-${p.id}`))>0);
    const total=chosen.reduce((sum,p)=>sum+Number(p.price)*Number(data.get(`qty-${p.id}`)),0);
    const rate=Number(catalog.tax_rate||0);
    const target=form.querySelector('#customer-order-estimate');
    if(target)target.textContent=chosen.length?`Estimated total with tax: ${money(total+Math.round(total*rate*100)/100)}. Stock will be checked again when staff prepares your order.`:'Choose items to see an estimated total.';
    for(const p of catalog.products)form.elements[`qty-${p.id}`].setCustomValidity('');
    for(const p of chosen){
      const available=Number(p.locations.find(l=>l.id===location)?.available||0);
      const input=form.elements[`qty-${p.id}`];
      input.setCustomValidity(Number(input.value)>available?`Only ${available} available at this location.`:'');
    }
  }

  async function sendPending() {
    if(!pending)return;
    const {error:err}=await S.client.rpc('create_customer_pickup_order',pending);
    if(err){if(err.code&&/^(P0001|22...|23...)$/.test(err.code))remember(null);throw err;}
    await load();remember(null);render();notify('Pickup order sent. Staff will confirm availability.');
  }

  async function submit(form) {
    if(pending)throw new Error('Retry the saved order before starting another.');
    const data=new FormData(form),location=data.get('location');
    const items=catalog.products.map(p=>({product_id:p.id,quantity:Number(data.get(`qty-${p.id}`)||0)})).filter(x=>x.quantity>0);
    if(!items.length)throw new Error('Choose at least one item.');
    for(const item of items){
      if(!Number.isInteger(item.quantity)||item.quantity>10000)throw new Error('Enter a whole-number quantity from 1 to 10,000.');
      const p=catalog.products.find(x=>x.id===item.product_id),available=Number(p.locations.find(l=>l.id===location)?.available||0);
      if(item.quantity>available)throw new Error(`${p.name}: only ${available} available at this pickup location.`);
    }
    remember({p_id:crypto.randomUUID(),p_location:location,p_required_date:data.get('required'),p_items:items});
    await sendPending();
  }

  async function action(name) {
    if(name==='cp-retry')await sendPending();
    else if(name==='cp-refresh'){await load();render();}
  }
  return {load,view,estimate,submit,action};
}
