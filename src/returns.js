import { money, escapeHtml as e, cartTotals } from './domain.js';

// Cumulative cent allocation matches the server: repeated partial refunds sum
// exactly to the allocated original net and original tax, including discounts.
export function refundForQuantity(line, quantity) {
  const part=amount=>{
    const cents=Math.round(Number(amount)*100),old=Number(line.returned);
    return (Math.round(cents*(old+quantity)/line.quantity)-Math.round(cents*old/line.quantity))/100;
  };
  return { net:part(line.net_amount), tax:part(line.tax_amount) };
}

export function returnsModule({ S, modal, button, options, locationName, load, render, notify }) {
  let records=[],error='',pending=null,receipt=null,page=0,more=false;
  const key=()=>`campus-pending-return:${S.session.user.id}`;
  function remember(value){pending=value;if(value)localStorage.setItem(key(),JSON.stringify(value));else localStorage.removeItem(key());}
  function restore(){pending=JSON.parse(localStorage.getItem(key())||'null');}
  async function refresh(){
    restore();
    const r=await S.client.from('customer_returns').select('*,customer_return_lines(*)').order('created_at',{ascending:false}).order('id').range(page*100,page*100+100);
    error=r.error?.message||'';if(!r.error){records=r.data.slice(0,100);more=r.data.length>100;}
  }
  function view(){
    return `${pending?`<div class="pending-note">A return or exchange is awaiting confirmation. Retry this saved request before creating another. ${button('Retry / confirm return','rt-retry','secondary')}</div>`:''}
      <section class="panel"><div class="panel-heading"><div><h2>Returns & exchanges</h2><p>Find the original receipt, select items, and record what happens to the returned stock.</p></div></div>
      <p class="hint">Good items return to saleable stock at their original cost. Failed-quality items are received and immediately written off with a reason. Refunds use original discounts and tax. Exchanges include a replacement sale in the same transaction. All payments/refunds are class simulations; no money is transferred.</p>
      ${error?`<div class="pending-note">Returns setup is unavailable. Ask the coordinator to apply <strong>supabase/009_inventory_returns_exchanges.sql</strong> after 008, then Refresh. ${e(error)}</div>`:''}
      <form id="return-lookup-form" class="date-filter"><label>Full original receipt ID<input name="receipt" required placeholder="Paste the full receipt ID" aria-label="Original receipt ID" ${pending?'disabled':''}></label><button class="primary" ${pending?'disabled':''}>Find receipt</button></form>
      <p class="hint">You can also open any receipt from Overview, Checkout or a fulfilled sales order and choose Return / exchange.</p>
      <h3>Recent receipts</h3><div class="row-actions">${S.sales.map(s=>button(`${e(s.id.slice(0,8))} · ${money(s.total)}`,`rt-receipt:${s.id}`,'small-button',pending?'disabled':'')).join('')||'<p>No recent sales.</p>'}</div></section>
      <section class="panel"><div class="panel-heading"><h2>Return history</h2><span>Page ${page+1} · up to 100</span></div><div class="table-wrap"><table><thead><tr><th>RETURN</th><th>DATE</th><th>ORIGINAL RECEIPT</th><th>REFUND WITH TAX</th><th>SETTLEMENT</th><th></th></tr></thead><tbody>${records.map(r=>`<tr><td class="mono">${e(r.id.slice(0,8))}${r.exchange_sale_id?'<small>Exchange</small>':''}</td><td>${e(new Date(r.created_at).toLocaleString())}</td><td>${button(e(r.sale_id.slice(0,8)),`receipt:${r.sale_id}`,'small-button')}</td><td>${money(Number(r.net_refund)+Number(r.tax_refund))}</td><td>${settlementText(r.settlement)}</td><td>${button('Details',`rt-view:${r.id}`,'small-button')}</td></tr>`).join('')||'<tr><td colspan="6" class="empty">No returns on this page.</td></tr>'}</tbody></table></div><div class="dialog-actions">${button('Previous','rt-prev','secondary',page?'':'disabled')}${button('Next','rt-next','secondary',more?'':'disabled')}</div></section>`;
  }
  const settlementText=value=>Number(value)>0?`Collect ${money(value)}`:Number(value)<0?`Refund ${money(-Number(value))}`:'Even exchange · $0.00';
  async function openReceipt(id){
    restore();if(pending)throw new Error('Confirm the saved return first.');
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))throw new Error('Enter the full receipt UUID, copied from the receipt.');
    const {data,error:err}=await S.client.rpc('returnable_receipt',{p_sale:id});
    if(err)throw new Error(`${['PGRST202','42883'].includes(err.code)?'Apply migration 009 before looking up returns. ':''}${err.message}`);
    receipt=data;S.nav='returns';await refresh();render();
    modal.innerHTML=`<div class="dialog-heading"><div><p class="eyebrow">RETURN / EXCHANGE</p><h2>Choose items from the original receipt</h2></div>${button('×','close','icon-button','aria-label="Close dialog"')}</div><p class="mono">Receipt ${e(data.id)}</p>
      <form id="customer-return-form"><label>Return and replacement location<select name="location" required>${options(S.locations,data.location_id)}</select></label>
      <p class="hint">Use quantity 0 to keep a line. Each selected line needs a reason and explanation. Quality failures must be written off. Refunds are allocated from the original receipt; final amounts are confirmed by the database.</p>
      <div class="table-wrap"><table class="return-items"><thead><tr><th>ORIGINAL ITEM</th><th>RETURN QTY</th><th>REASON</th><th>STOCK DISPOSITION</th><th>EXPLANATION</th></tr></thead><tbody>${data.lines.map(l=>`<tr><td data-label="Original item"><strong>${e(l.name)}</strong><small>${e(l.sku)} · ${l.quantity} sold / ${l.returned} returned / ${l.remaining} remaining</small><small>Original net ${money(l.net_amount)} + tax ${money(l.tax_amount)}</small></td><td data-label="Return quantity"><input name="return-${l.id}" type="number" min="0" max="${l.remaining}" step="1" value="0" aria-label="Return quantity for ${e(l.name)}" ${l.remaining?'':'disabled'}></td><td data-label="Reason"><select name="reason-${l.id}" aria-label="Return reason for ${e(l.name)}"><option value="UNWANTED">Unwanted</option><option value="WRONG_ITEM">Wrong item</option><option value="QUALITY_FAILURE">Quality failure</option><option value="OTHER">Other</option></select></td><td data-label="Stock disposition"><select name="disposition-${l.id}" aria-label="Disposition for ${e(l.name)}"><option value="RESTOCK">Restock · saleable</option><option value="WRITE_OFF">Write off · unsaleable</option></select></td><td data-label="Explanation"><input name="note-${l.id}" maxlength="500" placeholder="Explain this return" aria-label="Explanation for ${e(l.name)}"></td></tr>`).join('')}</tbody></table></div>
      <label class="return-exchange-toggle"><input name="exchange" type="checkbox"> Include replacement items (exchange)</label>
      <fieldset id="replacement-fields" hidden disabled><legend>Replacement sale</legend><p class="hint">Current prices and tax apply. Good returned stock can be used. Insufficient stock rejects the whole exchange.</p><div class="table-wrap"><table class="replacement-items"><thead><tr><th>REPLACEMENT ITEM</th><th>CURRENT PRICE</th><th>QUANTITY</th></tr></thead><tbody>${S.products.map(p=>`<tr><td data-label="Replacement item">${e(p.name)}<small>${e(p.sku)}</small></td><td data-label="Current price">${money(p.price)}</td><td data-label="Replacement quantity"><input name="replace-${p.id}" type="number" min="0" max="10000" step="1" value="0" aria-label="Replacement quantity for ${e(p.name)}"></td></tr>`).join('')}</tbody></table></div><label>Replacement discount ($)<input name="discount" type="number" min="0" step="0.01" value="0"></label></fieldset>
      <p id="return-estimate" class="pending-note" aria-live="polite">Choose return quantities to see the refund estimate.</p><button class="primary wide">Process return / exchange</button><p class="hint">Simulated settlement only. Both parts of an exchange succeed together or neither is saved.</p></form>`;
    if(!modal.open)modal.showModal();
  }
  function estimate(form){
    const enabled=form.elements.exchange.checked,fields=form.querySelector('#replacement-fields');fields.hidden=!enabled;fields.disabled=!enabled;
    const d=new FormData(form);let net=0,tax=0;
    for(const l of receipt.lines){const q=Number(d.get(`return-${l.id}`)||0);if(Number.isInteger(q)&&q>=0&&q<=l.remaining){const f=refundForQuantity(l,q);net+=f.net;tax+=f.tax;}}
    const replacements=enabled?S.products.map(p=>({product_id:p.id,quantity:Number(d.get(`replace-${p.id}`)||0)})).filter(l=>l.quantity>0):[];
    const t=cartTotals(replacements,S.products,enabled?Number(d.get('discount')||0):0,S.settings.tax_rate);
    form.querySelector('#return-estimate').textContent=`Estimate: refund net ${money(net)} + original tax ${money(tax)}. Replacement total ${money(t.total)}. ${settlementText(Math.round((t.total-net-tax)*100)/100)}. Database confirms on save.`;
  }
  async function submit(form){
    if(form.id==='return-lookup-form'){await openReceipt(String(new FormData(form).get('receipt')).trim());return;}
    restore();if(pending)throw new Error('Confirm the saved return first.');
    const d=new FormData(form),lines=[];
    for(const l of receipt.lines){
      const quantity=Number(d.get(`return-${l.id}`)||0);
      if(!Number.isInteger(quantity)||quantity<0||quantity>l.remaining)throw new Error(`Choose 0–${l.remaining} whole units for ${l.name}.`);
      if(!quantity)continue;
      const reason=d.get(`reason-${l.id}`),disposition=d.get(`disposition-${l.id}`),note=String(d.get(`note-${l.id}`)||'').trim();
      if(note.length<3)throw new Error('Explain each selected return in at least three characters.');
      if(reason==='QUALITY_FAILURE'&&disposition!=='WRITE_OFF')throw new Error('Choose Write off for a quality failure.');
      lines.push({sale_line_id:l.id,quantity,reason,disposition,note});
    }
    if(!lines.length)throw new Error('Select at least one item to return.');
    const replacements=d.has('exchange')?S.products.map(p=>({product_id:p.id,quantity:Number(d.get(`replace-${p.id}`)||0)})):[];
    if(replacements.some(l=>!Number.isInteger(l.quantity)||l.quantity<0||l.quantity>10000))throw new Error('Replacement quantities must be whole numbers from 0 to 10000.');
    const selected=replacements.filter(l=>l.quantity>0),discount=selected.length?Number(d.get('discount')||0):0;
    if(d.has('exchange')&&!selected.length)throw new Error('Choose at least one replacement item for an exchange.');
    if(!Number.isFinite(discount)||discount<0||discount>cartTotals(selected,S.products,0,0).subtotal)throw new Error('Enter a replacement discount between zero and the subtotal.');
    remember({p_id:crypto.randomUUID(),p_sale:receipt.id,p_location:d.get('location'),p_lines:lines,p_replacements:selected,p_discount:discount});
    modal.close();render();await sendPending();
  }
  async function sendPending(){
    restore();if(!pending)return;S.busy=true;
    try{
      const {data:id,error:err}=await S.client.rpc('process_customer_return',pending);
      if(err){if(err.code&&/^(P0001|22...|23...)$/.test(err.code))remember(null);throw err;}
      remember(null);page=0;await load();await refresh();await details(id);notify('Return / exchange recorded. Inventory and financial reports updated. Settlement is simulated.');
    }finally{S.busy=false;render();}
  }
  async function details(id){
    // Fetch directly so a retry still finds a record beyond the current page.
    const {data:r,error:err}=await S.client.from('customer_returns').select('*,customer_return_lines(*)').eq('id',id).single();if(err)throw err;
    const document=`<div class="receipt"><p class="eyebrow">CAMPUS SUPPLY CO. · ${r.exchange_sale_id?'EXCHANGE':'RETURN'}</p><h2>${settlementText(r.settlement)}</h2><p class="mono">Return ${e(r.id)}<br>Original receipt ${e(r.sale_id)}</p><p>${e(new Date(r.created_at).toLocaleString())} · ${e(locationName(r.location_id))}</p>${r.customer_return_lines.map(l=>`<div class="receipt-line"><div><strong>${e(l.product_name)} · ${Number(l.quantity)} units</strong><small>${e(l.reason)} · ${e(l.disposition)}<br>${e(l.note)}</small></div><strong>${money(Number(l.net_refund)+Number(l.tax_refund))}</strong></div>`).join('')}<hr><div class="totals"><div><span>Net revenue refunded</span><span>${money(r.net_refund)}</span></div><div><span>Original tax refunded</span><span>${money(r.tax_refund)}</span></div><div><span>Original cost reversed</span><span>${money(r.cost_reversed)}</span></div><div><span>Unsaleable return expense</span><span>${money(r.quality_loss)}</span></div><div class="grand-total"><span>Settlement</span><span>${settlementText(r.settlement)}</span></div></div>${r.exchange_sale_id?`<p class="mono">Replacement receipt ${e(r.exchange_sale_id)}</p>`:''}<p class="hint">Class simulation · no money transferred. Original receipts remain unchanged; this document records the adjustment.</p></div>`;
    modal.innerHTML=`${document}<div class="dialog-actions">${button('Original receipt',`receipt:${r.sale_id}`,'secondary')}${r.exchange_sale_id?button('Replacement receipt',`receipt:${r.exchange_sale_id}`,'secondary'):''}${button('Print return','print-receipt','secondary')}${button('Done','close','primary')}</div>`;modal.dataset.receipt=document;if(!modal.open)modal.showModal();
  }
  async function action(name,id){
    if(name==='rt-receipt')await openReceipt(id);
    else if(name==='rt-retry')await sendPending();
    else if(name==='rt-view')await details(id);
    else if(name==='rt-next'||name==='rt-prev'){page+=name==='rt-next'?1:-1;await refresh();render();}
  }
  function reset(){records=[];error='';pending=null;receipt=null;page=0;more=false;}
  return {refresh,view,submit,estimate,action,reset};
}
