# Team implementation plan

Deadline: December 2, 11:30 p.m., as stated in the uploaded assignment. The demo is live, lasts ten minutes including questions, has no slides or prepared scenarios, and uses scenarios selected by the instructor. All twelve capabilities are required even though only some will be demonstrated. Each teammate presents at least one feature and should understand the whole workflow.

## Six feature owners

| Person | Owns | Cross-checks |
| --- | --- | --- |
| 1 | Repository coordination, staff roles, customer portal, pickup orders | Person 3's sales flow |
| 2 | Products, locations, barcode scanning, transfers, adjustments, backorders | Person 5's inventory consumption |
| 3 | POS, sales orders, returns and exchanges | Person 6's financial changes |
| 4 | Supplier maintenance, POs, receipts, reorder rules, EOQ, payments, scorecards | Person 2's receiving quantities |
| 5 | BOMs, production, scrap/rework, production reports, MRP | Person 4's purchasing suggestions |
| 6 | Finance, manager reports, purchasing planner wow feature, testing coordination | Person 1's permissions |

Replace person numbers with actual names. Owners review and explain their features; they do not work in six disconnected apps or databases. Each change should be reviewed on a feature branch and pull request before merging. Keep a single shared schema and append numbered SQL migrations.

## Schedule and acceptance criteria

| Target | Deliverable | Evidence |
| --- | --- | --- |
| Nov 9–15 | Merge and connect this foundation; six logins; finish purchasing/receiving | Sale changes stock and reports; second browser sees it; a PO receipt increases stock at its actual cost |
| Nov 16–22 | Sales orders, returns/exchanges, production and MRP | Complete, cancel and return orders; issue and complete a build; show BOM net requirements and order-by dates changing with demand |
| Nov 23–29 | Supplier scorecards, EOQ/reorder settings, customer portal, wow feature | Metrics respond to PO/sales history edits; restricted customer can order pickup without accessing staff tables |
| Nov 30–Dec 1 | Verify every capability and practice explaining connections | All acceptance checks pass; actual printed labels scan; six teammates can handle unexpected instructor requests |
| Dec 2 | Final verification and submission | Working deployed app and required course upload before 11:30 p.m. |

## Remaining modules and design decisions

1. **Purchasing (implemented in 004/006/007; verify live):** supplier editing, draft/print/email preparation, explicit recorded dispatch, original lead/terms snapshots, revised delivery ETAs, partial receipt costs, bill due dates, partial payment recording and computed supplier scorecards. Generated history links existing replenishment movements without duplicate stock. Actual sending occurs in the user's email app; payment recording does not transfer money. See PURCHASING_MRP_GUIDE.md.
2. **Sales orders (implemented in migration 005; live verification pending):** Lifecycle: Order Placed → Fulfilled → Closed, or Order Placed → Cancelled. Store customer, pickup location, required UTC date, confirmed lines and quoted prices/discount/tax. Orders record demand without hard reservations: POS, transfers and adjustments may use the same physical stock. All-or-nothing fulfillment rechecks and locks stock, creates one linked sale at quoted prices and current weighted costs, and updates the existing movement ledger and reports. Closing and cancellation never create another financial event. Partial fulfillment and post-fulfillment cancellation are not supported; use the receipt-linked returns module (009) for completed sales. See README for the MRP/customer interface.
3. **Returns/exchanges (implemented in 009; verify live):** original-receipt line limits, cumulative original net/tax/cost allocations, saleable returns at original cost, explicit failed-quality write-offs with reasons, linked atomic replacement sales and simulated net settlement. P&L, turnover and daily/weekly/item reports include dated return events. Retry requests persist per staff login and cannot record another return/sale. See INVENTORY_RETURNS_GUIDE.md.
   **Inventory (capability 2; 009):** existing quantities/transfers/adjustments plus prioritized backorders computed from open orders at each location. Availability uses sufficient assigned scheduled PO/issued-build supply or an explicit supplier-lead estimate if ordered today. Kits without issued supply show no promised date. These calculations do not reserve stock or duplicate MRP demand.
4. **Production (implemented in 010; verify live):** create work orders for BOM kits, issue and consume components at current average cost, receive good output at rolled-up component cost, and record scrap/rework with a reason and note. The full material cost is allocated across good finished units; all-scrap builds have no finished receipt and record a production scrap expense. Issued material value remains in WIP inventory until completion. Started/finished timestamps, yield, scrap rate, material cost and cycle time are reported from stored orders. Build is all-or-nothing by planned quantity; labor is not modeled. Selling a prebuilt kit consumes finished stock and does not consume its BOM twice.
5. **MRP (implemented in 006/010; verify live):** chronological four-week planning from confirmed orders, finished-stock allocation before BOM explosion, component/build lead times, location-specific stock and timely PO netting, buy/make quantities, late warnings and PO draft preparation. Migration 010 connects issued, not-yet-completed builds as firm finished-item supply; components are already deducted when a build is issued. See PURCHASING_MRP_GUIDE.md.
6. **Reorder/EOQ (implemented in 006; verify live):** trailing six-month plus today's sales, kit-implied component usage counted once, current unit holding costs, editable ordering/holding settings, safety stock, review intervals, lead-time reorder points, target/EOQ suggestions and auditable manual decisions. Live Inventory thresholds prefer the calculated values.
7. **Supplier scorecard (implemented in 006/007; verify live):** on-time delivery including overdue incomplete orders, weighted actual/quoted lead, eligible fill rate, owed/overdue amounts and per-receipt due dates. Keep/Watch/Replace thresholds and generated-history labels are visible.
8. **Customer portal (implemented in code; verify migration 008 live):** customer sign-up/login, customer-owned Auth identity mapping and separate RLS policies. Customers see safe availability/location information and their own pickup orders; they cannot see other customers, supplier costs, staff membership, or internal finance. Orders are requests, not stock reservations or payments.
9. **Wow feature (implemented; verify live):** the Budget planner in Purchasing funds complete confirmed orders with a user-entered materials budget. It nets location stock, timely open POs and issued builds, explodes missing kits, explains skipped orders and late forecasts, shows supplier ratings and grouped estimated cash needs, and prepares reviewed multi-item PO drafts. Uses existing tables/RLS; no new migration. See BUDGET_PLANNER_GUIDE.md for formulas and live checks.
10. **Manager reports (implemented in code; verify live):** daily/weekly sales, top items, current inventory by location, suggested quantities and order-by dates, supplier actual versus quoted lead time, on-time delivery and fill rate, return-aware financial reports, and production yield, scrap, material cost and cycle time.

## Always check the connected effect

A feature is complete when its database transaction, UI, permissions, report effect and failure handling all work. Do not mark a capability complete merely because its page exists. Do not use static dashboard metrics or fixed supplier ratings. Keep atomic writes on the server, snapshot financial facts, and test failed/duplicate/retried operations.

Use the assignment's full text as the authoritative checklist. This plan summarizes it; it does not replace any requirement.

## Capability 2 and 5 publication handoff

Inventory backorders/availability and receipt-linked returns/exchanges are built and included in the website publication. The in-app Project guide now includes coordinator setup and a simple live verification checklist. Confirm migration 009 after 008 and 010 after 009 before claiming connected functionality is live; shared Supabase execution, simultaneous users and physical barcode/printing acceptance remain team responsibilities. See INVENTORY_RETURNS_GUIDE.md and PURCHASING_MRP_GUIDE.md for the complete handoffs.

Inventory backorders/availability and receipt-linked returns/exchanges are built and included in the website publication. The in-app Project guide now includes coordinator setup and a simple live verification checklist. Local validation passed 62 automated tests plus Chromium desktop/phone checks with test data. Confirm migration 009 after 008 before claiming connected functionality is live; shared Supabase execution, simultaneous users and physical barcode/printing acceptance remain team responsibilities. See INVENTORY_RETURNS_GUIDE.md for the complete handoff.

## Financial expense handoff update

011 adds overhead entry/voiding to Reports while preserving 009 returns and optional 010 production financial effects. See EXPENSES_HANDOFF.md. The original attached expense migration also numbered 009 is superseded. Coordinate installation as 009 returns → 010 production when ready → 011 expenses; 011 may be installed after 009 and safely reapplied after a later 010. Keep all report keys and regenerate docs/ when combining team changes. Live shared-project tests remain required.