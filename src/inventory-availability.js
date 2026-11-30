import { escapeHtml as e } from './domain.js';

// These figures come from the server's existing orders, stock and PO records.
export function inventoryAvailability({ S, button, locationName }) {
  function cell(productId) {
    if(S.availabilityError)return '<small>Apply migration 009 for availability</small>';
    const row=S.availability?.rows?.find(r=>r.product_id===productId&&r.location_id===S.location);
    if(!row)return '<small>Availability unavailable</small>';
    return `<strong>${Number(row.backordered)} backordered</strong><small>${Number(row.committed)} on open orders · ${Number(row.lead_days)} day lead</small><small>${row.available_date?e(row.available_date)+' UTC':'Date unconfirmed'} · ${e(row.basis)}</small>${Number(row.overdue_incoming)>0?`<span class="badge warning">${Number(row.overdue_incoming)} incoming overdue</span>`:''}`;
  }
  function view() {
    if(S.availabilityError)return `<section class="panel"><h2>Backorders and availability need setup</h2><p>Ask the coordinator to apply migration 009 after 008, then Refresh. Existing adjustments and transfers still work.</p><p>${e(S.availabilityError)}</p></section>`;
    const rows=(S.availability?.backorders||[]).filter(r=>r.location_id===S.location);
    return `<section class="panel"><div class="panel-heading"><div><h2>Backorders at ${e(locationName(S.location))}</h2><p>Confirmed sales order quantities beyond physical stock, allocated by required date then order creation. No stock is reserved.</p></div>${button('Open sales orders','nav:orders','secondary')}</div>
      <p class="hint">Availability dates cover outstanding demand (or one unit if none). Scheduled supply uses assigned open POs or issued builds. Supplier lead-time estimates assume a new order today; they are not confirmed deliveries. Overdue supply is excluded until rescheduled. Kits need scheduled production. Changes to stock, order status, receipts and supplier lead time update these figures on Refresh.</p>
      <div class="table-wrap"><table><thead><tr><th>ORDER</th><th>ITEM</th><th>REQUIRED (UTC)</th><th>ORDERED</th><th>BACKORDERED</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${button(e(r.order_id.slice(0,8)),`so-open:${r.order_id}`,'small-button')}</td><td>${e(S.products.find(p=>p.id===r.product_id)?.name)}</td><td>${e(r.required_date)}</td><td>${Number(r.ordered)}</td><td><span class="badge warning">${Number(r.shortage)}</span></td></tr>`).join('')||'<tr><td colspan="5" class="empty">No backordered quantities at this location.</td></tr>'}</tbody></table></div></section>`;
  }
  return { cell, view };
}
