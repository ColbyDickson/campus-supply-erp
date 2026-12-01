# Budget purchasing planner

## Incorporate the update

1. Merge the reviewed budget-planner pull request into `main`, including the rebuilt `docs/` files.
2. Wait for GitHub Pages deployment to succeed, then refresh the published website.
3. Sign in as staff and open **Purchasing → Budget planner**.

**No new Supabase SQL, API keys, accounts, packages or database reset are needed.** The planner reads the existing sales orders (005/008), purchasing (006), inventory/BOM and production (010) tables using the staff account's existing permissions. The existing PO draft/save/dispatch workflow is reused. Do not rerun migrations or seed files for this update.

## Use the planner

Enter a **new purchasing budget** and select **Build plan**. The scope is confirmed, unfulfilled orders due during the next four weeks, plus overdue open orders. Dates use UTC.

The cards show the applied budget, recommended material purchases, remaining budget, and customer orders supported by the scenario. Each order shows its result, estimated new material cost and forecast ready date. **Explain** shows the exact quantities allocated from stock and incoming supply, remaining purchases, build quantities and reasons for exclusion. **View order** opens the actual saved customer order.

The purchasing basket groups items by supplier and delivery location, with quantity, estimated unit cost, total, order-by date and the supported order IDs. Supplier ratings come from the existing computed scorecards.

**Review PO draft** reloads the current catalog and planning records. If the basket changed, review the refreshed recommendation and click again. Otherwise the normal PO form opens with all of that supplier/location's recommended lines prefilled. Review the amounts before **Save PO draft**. Saving a draft does not receive stock, send email, fulfill customer orders, or record a supplier payment. Send/share the PO and record dispatch through the existing workflow when appropriate.

If a draft already includes a suggested item for that supplier/location, the planner offers **Review existing drafts**. Drafts are not firm incoming supply and must not be duplicated merely because another plan was calculated. Sent, timely POs reduce the remaining shortage. Receiving them moves that supply into stock without counting it twice.

## Quick live test

Use test customer orders your team can identify and cancel afterward. Planning and opening an unsaved PO form do not change business records.

1. Open **Inventory** at a chosen location. Pick a purchased item such as the Blue ballpoint pen. Note its current on-hand quantity and any incoming supply. Create a **Sales order** at that same location for more than on-hand plus timely incoming supply, with a required date about two weeks ahead (allow at least its supplier lead time). Leave it **Order Placed**. Other existing orders can also affect allocation.
2. Open **Purchasing → Budget planner**. Enter **0**, then **Build plan**. An order requiring new purchases should show **Over budget**. Orders covered entirely by existing supplies can still show **No new purchasing**. Suggested purchases and budget left must both be $0.
3. Increase the budget and rebuild. Start with **150**; use Explain if earlier-priority orders need more money. Once enough budget is available, the test order should show **Funded**, with a basket matching its uncovered quantities. Suggested purchases must never exceed the applied budget, and purchases plus budget left must equal the budget.
4. Select **Explain**. Check required units, stock used, timely incoming used and new purchases. Confirm the estimated total equals purchase quantities multiplied by the displayed estimated unit costs. Check that the order-by dates account for lead time.
5. Select **Review PO draft**. Verify the supplier, location, quantities and prices. **Close the form without saving** for a read-only test. Confirm no PO was created and inventory, revenue and profit did not change from planning.
6. To test the full handoff intentionally, save one clearly identified test draft. It should appear in Purchase orders with **Draft** status. It must not increase inventory or count as incoming supply yet. The planner should point you to that existing draft instead of encouraging another identical purchase.

Exact totals depend on your shared records. A $150 budget is an input, not a hardcoded recommendation or spending transaction. Changing the input should change the funded order set or basket when a meaningful budget boundary is crossed; if everything fits already, increasing it further should leave the basket unchanged.

## Additional checks for the demo

- **Whole orders:** create two competing orders and use a budget that funds one. Verify an unaffordable order receives no partial basket. A later, smaller order may fit after it is skipped.
- **Kit production:** order more kits than finished stock and timely issued builds can cover. Explain should show the missing kit builds, BOM component quantities, component purchases and build lead time. Finished stock is used first, so its components are not consumed or purchased twice.
- **Incoming POs:** a sent PO counts only for the correct item/location and only if due by the material need date. Late, overdue and unassigned quantities do not silently cover an urgent need. Partial receipts subtract from remaining incoming and add to physical stock once.
- **Timing risk:** make a shortage order due sooner than purchase/build lead times allow. With late purchasing unchecked, it should be **Timing risk** and use none of the new budget. Enable **Allow purchases for orders forecast late** and rebuild: it may become funded, but its late warning must remain. Orders needing no new purchasing can still be shown as supported with a late warning if their customer date cannot be met.
- **Fresh records:** receive stock, fulfill/cancel an order or edit a supplier lead time through the normal interface, then use **Refresh records**. The recommendation should reflect the changes. Close any forms first. Live input changes may require a different budget to demonstrate a different funded set.
- **Multiple suppliers/locations:** basket groups must remain separate. Stock at another location is not silently transferred. Use a real transfer first and refresh to include it at the receiving location.
- **Permissions:** use an enrolled staff account. Customer logins retain their separate portal and do not gain access to the budget planner or internal costs.

## Calculation rules and limits

1. Sort confirmed orders by earliest required date, creation time, then ID. Include overdue orders and orders through today + 27 days.
2. For each candidate, make a temporary allocation from remaining scenario stock and timely incoming supplies at its location. Use available finished kits first; explode only missing kit quantities through the single-level BOM. Issued production output is supply because its components have already left stock. Planned builds are not incoming supply.
3. Calculate all remaining purchased material quantities at the stored product **standard cost**, rounded to cents. Supplier assignment and a positive cost are required for new purchases. Unknown prices are **Unconfirmed**, never a free purchase.
4. For new material arrival, use calendar days and the slower of the item's policy lead time and supplier quoted lead time. Add kit build lead time after its components are available. Compare this forecast with the customer's required date. Timely existing supply is applied before suggesting a purchase; an overdue supply promise is not assumed fulfilled.
5. If the candidate has valid data, satisfies the chosen late-order policy and its entire new material cost fits the remaining budget, keep its allocations. Otherwise keep none of them; later candidates may use the released scenario stock. All calculations use integer cents and never allocate the same supply unit twice.
6. Group funded purchases by supplier and delivery location for review. This is a deterministic due-date heuristic, not a mathematical guarantee of maximum revenue/profit or the best possible order combination.

The budget covers **new material purchasing only**. It excludes prior supplier bills, tax, freight, labor, ordering overhead, holding costs and transfers. Reorder/EOQ recommendations are not added to this basket: they answer a different forecasting question. Customer orders are not hard stock reservations. Build capacity, partial customer shipments, nested BOMs, alternative supplier quotes and shared multi-manager budget approvals are not modeled. A saved/edited PO can differ from the estimate; review its actual total. Only the existing transactional receiving, production and fulfillment functions change stock and finances.

Budget inputs are temporary what-if choices in this browser session. Source reads are a planning snapshot and can change during multi-user work. Records are rechecked before draft preparation; existing database functions remain responsible for validating actual transactions.

## Verification evidence

`npm test` rebuilds `docs/` and runs the existing regression suite plus budget allocation and loader tests. Coverage includes exact-cent limits, earliest-due priority, rollback of skipped orders, whole-kit BOM bundles, shared inventory, partial/cancelled incoming quantities, locations/dates, issued builds, missing setup/prices, late-policy changes, source immutability, supplier/location grouping and pagination beyond 200 orders. The compiled UI checks budget changes, explanations, fresh-price revalidation, multi-item draft prefill, explicit draft saving and duplicate-draft guidance with fake transport.

No live Supabase data was modified while implementing this feature. Automated checks use local data and simulated transport; the team must test actual shared records and desktop/phone layout after deployment. No real-browser preview was available in the managed session.
