# Inventory, returns and exchanges (capabilities 2 and 5)

Implemented in migration **009_inventory_returns_exchanges.sql** and the interface. Automated database and DOM checks run locally; the shared Supabase project is never changed by these tests. Live acceptance checks remain required before the class demo.

## Coordinator: database update

After reviewing/merging the feature, apply **only `supabase/009_inventory_returns_exchanges.sql` once, after 008** in an existing project with 001–008 already applied. Do not reset, reseed, or rerun the original schema. Coordinate the 009 filename with the production owner and any other pending migration; if renumbering is needed, update documentation/tests together. Stop on a SQL error and retain the message before running any other migration.

009 adds return headers/lines and a movement link; it extends the allowed movement reasons and replaces `financial_report` and `sales_summary` to include returns. It adds `inventory_availability`, `returnable_receipt` and `process_customer_return` RPCs. It does not change stock, historical sales or existing order statuses during installation. Existing purchasing, POS, orders and customer policies are preserved. New tables are staff-readable and deny direct client writes. New RPCs check staff enrollment; customers and anonymous users cannot access them.

Deploy the reviewed generated `docs/` with the source. The new interface shows setup guidance if 009 is absent while old adjustments, transfers and POS remain available. Do not mark the live feature verified until SQL and the deployed app are both checked.

## Inventory and backorders

Select the working location in **Inventory** to see physical quantities, costs, barcode, price and ordering threshold. Transfers and reason-coded cycle-count/damage adjustments retain their existing workflows. Scan an exact SKU/barcode and press Enter to open its adjustment. Purchase receiving still uses the existing PO workflow; do not add stock through a count correction to simulate a PO receipt.

The new **Backorders / availability** column shows:

- Open-order demand and the part beyond the location's physical stock.
- The date enough supply is available to cover all that outstanding demand (or at least one unit when no demand exists).
- Whether the date is on-hand stock, scheduled supply, or an estimate if a new supplier order were placed today.
- Overdue incoming units, which cannot promise a future date until rescheduled.

Backorders are computed from `Order Placed` sales order lines at that location. Stock is allocated for this display in required-date, order-created-time, then order-ID order. Allocation prevents two orders from both claiming the same units. It is planning information, **not a reservation**: POS, transfers and adjustments may still use physical stock; fulfillment always rechecks it. Fulfilled, Closed and Cancelled orders do not add demand. The backorder list links to each original order, including orders outside the first order-list page.

Scheduled incoming supply counts remaining PO units (quantity minus received minus cancelled), only for `Order Sent` POs assigned to this location. Revised delivery dates take precedence. Draft, closed, unassigned, overdue and wrong-location supply cannot promise availability. Receipts move incoming supply to physical stock without counting it twice.

If scheduled supply is insufficient, a purchased item's estimate is today (UTC) plus the linked supplier's current quoted lead time. This assumes a new order for the shortage and does **not** place it or promise delivery. Kits need actual scheduled production; they never get a fictitious supplier delivery date. Production may supply dates by implementing the existing `mrp_firm_build_supply` contract from migration 006. There is no duplicate production scheduler in this feature.

## Return a sale

1. Open **Returns & exchanges**. Choose a recent receipt or paste a full original receipt ID. You can also use **Return / exchange** from any POS or fulfilled-order receipt.
2. Choose the physical location receiving the returned items.
3. Enter quantities for the original lines being returned; leave others at zero. Sold, already returned and remaining quantities are shown.
4. Choose a reason and enter an explanation for each selected line.
5. Select **Restock** for saleable items. Select **Write off** for unsaleable items. **Quality failure always requires Write off**.
6. Review the estimate and process. The saved return document shows refund, tax, reversed cost, loss and simulated settlement. Print it if needed. Return history keeps the original receipt link and full IDs.

Good returns add saleable stock at the **original sale's unit cost**, recomputing the destination's weighted average cost. A failed-quality return records an intake movement and equal immediate write-off, leaves saleable stock unchanged and records its original cost as unsaleable return expense. The reason/explanation remain in history. There is no quarantine stock that can accidentally be sold.

The original receipt is never edited. Refunds allocate its actual net revenue after discount and its stored tax across receipt lines in deterministic line-ID order. Cumulative cent rounding ensures repeated partial refunds sum to the original line and receipt totals. Changes to today's prices or tax settings cannot change a refund. The database serializes returns on the original receipt and rejects cumulative returns beyond the sold quantity, including across staff accounts. A previously returned replacement sale can itself be returned using its own receipt, subject to the same limits.

## Exchange items

In the same return form, enable **Include replacement items**, enter replacement quantities and an optional replacement discount. Current catalog prices and current tax apply to the replacement sale. The return and new sale occur in one database transaction. A stock shortage or validation failure rejects both, with no partial refund or stock change. Good returned stock can supply a same-item exchange; written-off stock cannot.

The replacement sale reuses POS checkout and links to the original receipt's customer. It deducts stock and records its own revenue and current weighted costs. The return document links both receipts and calculates:

`settlement = replacement total including tax − original net refund − original tax refund`

Positive means collect the difference; negative means refund the difference; zero is an even exchange. All settlement is simulated, consistent with the existing class POS. No card processor, bank transfer or actual refund is connected.

## Uncertain network results

The browser saves the exact return/exchange request and UUID per staff login before sending it. If the response is lost, **Retry / confirm return** sends that identical request. The server returns the existing record without repeating either side. Another staff account or changed payload cannot reuse its ID. Opening the returns page after a reload restores the pending request. Do not clear browser storage or recreate an uncertain return in another browser; confirm its result first.

Definite SQL validation failures roll back the whole transaction and clear the pending request so a corrected return can be entered. Unknown/network errors keep it. These protections apply to the new return/exchange workflow. Existing stock adjustment/transfer requests retain their original behavior: check movement history before repeating an uncertain submission.

## Reports and accounting

Returns affect the **date processed (UTC)**, even if the sale happened months earlier:

- Net sales subtract original net refunds; tax refunds are excluded from revenue.
- COGS reverses the original returned cost.
- Unsaleable return expense records the cost of written-off returns. This prevents reversing cost from falsely making damaged goods profitable.
- The replacement is an ordinary new sale with its own COGS.
- Daily/weekly revenue and top-item net units/revenue include returns. Return-only days can be negative; red trend bars indicate negative net sales.
- Inventory value uses current stock at weighted average cost. Turnover uses net period COGS divided by average opening/closing movement-ledger value; it is not annualized and can be negative for a period containing returns of older sales.

The return header stores the financial totals, and lines store original cost, allocated refunds and the names/SKUs as recorded at return time. Legacy POS receipts do not contain original product-name snapshots, so lookup uses current names/SKUs; financial refund facts still come from the original sale.

Reorder/EOQ remains the purchasing owner's **gross historical demand** model; refunds do not erase original demand history. Good restocks already change on-hand inventory used by reorder/MRP. Coordinate a separate purchasing change if the team wants a net-demand forecasting policy. Production accounting is still owned by the production feature.

## Local verification

Run `npm test` from the checkout. It rebuilds `docs/` and runs the existing suite plus database and DOM checks for this feature. New tests cover discounted partial/full/free refunds, cent exhaustion, original cost and tax, weighted restocking, quality loss, exchanges in both settlement directions, atomic shortage rollback, same-item exchanges, duplicate/changed retries, remaining-quantity limits, permissions, later-period refunds, ledger reconciliation, prioritized/location-specific backorders, PO timing/receipt/cancellation, and stock changes from transfers/adjustments/returns. DOM tests cover receipt lookup, reason validation, exchange estimates, persisted uncertain requests and missing-migration guidance.

## Team live acceptance checklist

Use a dedicated test Supabase project, with the coordinator applying reviewed SQL. These steps change its business records.

1. Sell multiple items with a discount. Note the receipt, stock, P&L and inventory value. Return one good unit to another location; verify stock, weighted cost, original allocated refund and reports.
2. Return another unit as a quality failure with an explanation. Verify no saleable stock increase, intake/write-off movements and matching unsaleable expense.
3. Exchange an item for a more expensive item, then a cheaper one. Verify the replacement receipt, customer link, net collection/refund, stock and P&L. Try an unavailable replacement: neither side should save.
4. Return all remaining units in several partial requests. Check total net/tax refunds equal the original receipt and reject one more unit. Reprice the item/change current tax in the test project before a return to prove historical amounts are preserved.
5. Refresh/reload after an uncertain response and use the saved retry. Check one return, one replacement sale and one set of movements. Test competing staff sessions returning the last eligible unit; only one should succeed.
6. Place two orders that together exceed one location's stock. Verify displayed shortages sum to demand minus physical stock. Cancel/fulfill an order, transfer/adjust stock, return good stock and receive a PO; refresh and verify shortages change.
7. Check scheduled supply dates against multiple partial POs, revised dates, wrong locations and overdue supply. Change supplier lead time and confirm fallback estimates change. A kit without issued build supply must say production schedule needed.
8. Sign in as a customer and as unenrolled staff. Verify return data and staff RPCs are inaccessible. Use two real staff browsers to check Realtime/polling/manual refresh.
9. Test the real desktop/mobile browsers, keyboard navigation, printed receipts and barcode labels with the physical scanner. Local test doubles cannot establish these live behaviors.
