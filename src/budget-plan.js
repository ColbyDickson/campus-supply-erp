// A read-only scenario: choose complete orders by due date, never spend beyond
// integer-cent budget, and allocate every stock/receipt/build unit at most once.
export function budgetCents(value) {
  if (!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(String(value).trim())) throw new Error('Enter a budget from $0 to $1,000,000 with at most two decimal places.');
  const cents = Math.round(Number(value) * 100);
  if (cents > 100000000) throw new Error('The maximum planning budget is $1,000,000.');
  return cents;
}
export const shiftDay = (date, days) => {
  const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
};
const later = (...dates) => dates.filter(Boolean).sort().at(-1);
const key = (product, location) => `${product}:${location}`;
const number = value => Number(value || 0);

export function buildBudgetPlan(snapshot, { budget = '150.00', includeLate = false } = {}) {
  const limit = budgetCents(budget), today = snapshot.asOf, through = shiftDay(today, 27);
  const products = new Map(snapshot.products.map(p => [p.id, p]));
  const suppliers = new Map(snapshot.suppliers.map(s => [s.id, s]));
  const bom = new Map();
  for (const line of snapshot.bom) { const rows = bom.get(line.parent_id) || []; rows.push(line); bom.set(line.parent_id, rows); }
  let inventory = new Map();
  const addSupply = (product, location, quantity, date, source) => {
    if (!location || quantity <= 0 || !date || date < today || date > through) return;
    const id = key(product, location), lots = inventory.get(id) || [];
    lots.push({ quantity, date, source }); lots.sort((a, b) => a.date.localeCompare(b.date)); inventory.set(id, lots);
  };
  for (const row of snapshot.stock) addSupply(row.product_id, row.location_id, number(row.quantity), today, 'stock');
  for (const row of snapshot.builds) if (row.status === 'In Progress') addSupply(row.product_id, row.location_id, number(row.quantity_started) - number(row.quantity_good), row.due_date, 'build');
  let excludedIncoming = 0;
  for (const po of snapshot.purchases) if (po.status === 'Order Sent') {
    for (const row of po.purchase_lines || []) {
      const quantity = Math.max(0, number(row.quantity) - number(row.received) - number(row.cancelled_quantity));
      const date = po.planning_date || po.expected_date;
      if (!po.delivery_location_id || !date || date < today) excludedIncoming += quantity;
      addSupply(row.product_id, po.delivery_location_id, quantity, date, 'purchase');
    }
  }
  const orders = snapshot.orders.filter(o => o.status === 'Order Placed' && o.required_date <= through)
    .sort((a, b) => a.required_date.localeCompare(b.required_date) || (a.created_at || '').localeCompare(b.created_at || '') || a.id.localeCompare(b.id));
  const results = [], basket = new Map();
  let spent = 0;
  for (const order of orders) {
    const trial = new Map([...inventory].map(([id, lots]) => [id, lots.map(lot => ({ ...lot }))]));
    const issues = [], needs = [], builds = [], purchases = [], allocations = [];
    let cost = 0, ready = today;
    function take(productId, quantity, due) {
      const row = { product_id: productId, need_date: due, required: quantity, stock: 0, incoming: 0, buy: 0 };
      let missing = quantity, available = today;
      for (const lot of trial.get(key(productId, order.location_id)) || []) {
        if (lot.date > later(today, due) || missing <= 0) continue;
        const used = Math.min(missing, lot.quantity); lot.quantity -= used; missing -= used;
        row[lot.source === 'stock' ? 'stock' : 'incoming'] += used;
        if (used) available = later(available, lot.date);
      }
      return { missing, available, row };
    }
    for (const line of order.sales_order_lines || []) {
      const p = products.get(line.product_id), quantity = number(line.quantity);
      if (!p || !Number.isSafeInteger(quantity) || quantity <= 0) { issues.push('An order item or quantity is unavailable.'); continue; }
      if (!p.is_kit) { needs.push({ product_id: p.id, quantity, due: order.required_date, build: null }); continue; }
      const used = take(p.id, quantity, order.required_date); allocations.push(used.row); ready = later(ready, used.available);
      if (!used.missing) continue;
      const children = bom.get(p.id) || [];
      if (!children.length || children.some(c => !products.has(c.component_id) || products.get(c.component_id).is_kit || !Number.isSafeInteger(number(c.quantity)) || number(c.quantity) <= 0)) {
        issues.push(`${p.name} needs a valid single-level bill of materials.`); continue;
      }
      const build = { product_id: p.id, quantity: used.missing, lead_days: number(p.lead_days), material_ready: today };
      builds.push(build);
      for (const child of children) needs.push({ product_id: child.component_id, quantity: used.missing * number(child.quantity), due: shiftDay(order.required_date, -build.lead_days), build });
    }
    if (!(order.sales_order_lines || []).length) issues.push('This order has no item lines.');
    needs.sort((a, b) => a.due.localeCompare(b.due) || a.product_id.localeCompare(b.product_id));
    for (const need of needs) {
      const p = products.get(need.product_id), used = take(p.id, need.quantity, need.due);
      allocations.push(used.row);
      let available = used.available;
      if (used.missing) {
        const supplier = suppliers.get(p.supplier_id);
        const unitCents = Math.round(number(p.standard_cost) * 100);
        if (!supplier) issues.push(`${p.name} needs an assigned supplier.`);
        if (!Number.isSafeInteger(unitCents) || unitCents <= 0) issues.push(`${p.name} needs a positive estimated unit cost.`);
        if (supplier && unitCents > 0) {
          // Use the slower of the item policy and supplier quote, never promise
          // an arrival faster than the PO's supplier-based expected date.
          const lead = Math.max(number(p.lead_days), number(supplier.quoted_lead_days));
          const arrival = shiftDay(today, lead), amount = used.missing * unitCents;
          if (!Number.isSafeInteger(amount)) { issues.push(`${p.name} has quantities or costs too large to plan safely.`); continue; }
          cost += amount; used.row.buy = used.missing;
          purchases.push({ product_id: p.id, supplier_id: supplier.id, location_id: order.location_id, quantity: used.missing, unit_cents: unitCents, amount_cents: amount, need_date: need.due, order_by: shiftDay(need.due, -lead), arrival_date: arrival });
          available = later(available, arrival);
        }
      }
      if (need.build) need.build.material_ready = later(need.build.material_ready, available);
      else ready = later(ready, available);
    }
    for (const build of builds) { build.ready_date = shiftDay(build.material_ready, build.lead_days); ready = later(ready, build.ready_date); }
    const late = ready > order.required_date;
    let status, explanation;
    if (issues.length) { status = 'blocked'; explanation = [...new Set(issues)].join(' '); }
    else if (cost > 0 && late && !includeLate) { status = 'timing'; explanation = `Estimated ready ${ready}, after the customer's date. Enable late-order purchasing to include it.`; }
    else if (cost > limit - spent) { status = 'budget'; explanation = `Needs $${(cost / 100).toFixed(2)}; $${((limit - spent) / 100).toFixed(2)} remains at this priority.`; }
    else {
      status = cost ? 'funded' : 'covered';
      explanation = cost ? 'The complete material purchase fits the remaining budget.' : builds.length ? 'Existing supplies cover the materials; production still needs to be completed.' : 'Existing stock or timely incoming supply covers this order.';
      inventory = trial; spent += cost;
      for (const purchase of purchases) {
        const id = `${purchase.supplier_id}:${purchase.location_id}:${purchase.product_id}`;
        const row = basket.get(id);
        if (row) { row.quantity += purchase.quantity; row.amount_cents += purchase.amount_cents; row.need_date = row.need_date < purchase.need_date ? row.need_date : purchase.need_date; row.order_by = row.order_by < purchase.order_by ? row.order_by : purchase.order_by; row.order_ids.push(order.id); }
        else basket.set(id, { ...purchase, order_ids: [order.id] });
      }
    }
    results.push({ ...order, plan_status: status, explanation, late, ready_date: ready, cost_cents: cost, purchases, builds, allocations });
  }
  const groups = new Map();
  for (const line of basket.values()) {
    const id = `${line.supplier_id}:${line.location_id}`;
    if (!groups.has(id)) groups.set(id, { supplier_id: line.supplier_id, location_id: line.location_id, lines: [], amount_cents: 0 });
    const group = groups.get(id); group.lines.push(line); group.amount_cents += line.amount_cents;
  }
  for (const group of groups.values()) {
    group.existing_drafts = snapshot.purchases.filter(po => po.status === 'Draft' && po.supplier_id === group.supplier_id && po.delivery_location_id === group.location_id && (po.purchase_lines || []).some(l => number(l.quantity) > 0 && group.lines.some(line => line.product_id === l.product_id))).map(po => po.id);
    group.lines.sort((a, b) => a.order_by.localeCompare(b.order_by) || a.product_id.localeCompare(b.product_id));
  }
  return { asOf: today, through, budget_cents: limit, spent_cents: spent, remaining_cents: limit - spent, includeLate, orders: results, groups: [...groups.values()], excluded_incoming: excludedIncoming };
}
