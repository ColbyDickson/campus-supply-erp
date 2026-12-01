# Campus Supply Co. ERP

A team class project for a fictional campus supplies retailer that also assembles kits. The connected ERP is in active development; remaining capabilities are tracked in the Project guide.

The app connects staff login, inventory at three locations, adjustments, transfers, barcode checkout/receiving, sales orders, returns, production, supplier management, purchasing, MRP, and financial reports to a shared Supabase PostgreSQL database. Future work is tracked in [PROJECT_PLAN.md](PROJECT_PLAN.md) and inside the app's Project guide.

## Set it up without installing anything

One project owner does steps 1–4; each teammate does step 5.

### 1. Add this pull request to the repository

Open the starter pull request, click **Merge pull request**, then **Confirm merge**. The files will appear on the repository's `main` branch.

### 2. Create and seed the database

In your new Supabase project, open **SQL Editor → New query**.

1. In GitHub, open [supabase/001_schema.sql](supabase/001_schema.sql), click **Raw**, and copy its full contents. Paste into SQL Editor and click **Run**. Run this file once, in a fresh project. It creates tables, permissions, and transaction functions; it does not drop existing data.
2. Open a new SQL query. Copy and run [supabase/002_seed.sql](supabase/002_seed.sql). This adds 25 barcoded products, 5 kit BOMs, 3 locations, 6 suppliers, 10 fictional customers, and at least 6 months of sales history. The seed file can be run again safely without duplicating its data.
3. Check Supabase **Table Editor → products**. You should see 25 rows.

Keep the SQL files in the repository. Later changes will be added as new migrations rather than rerunning the initial schema.

### 3. Create your six staff accounts

In Supabase **Authentication → Users → Add user → Create new user**, create an account for each teammate. Use their own email and a private password; enable **Auto Confirm User** if shown so class setup does not depend on email delivery. Share each password privately with its owner.

Copy the user's UID. In SQL Editor, run the following with the actual UID and teammate name:

```sql
insert into public.team_members(user_id, display_name)
values ('PASTE-THE-USER-UID-HERE'::uuid, 'Colby')
on conflict(user_id) do update set display_name=excluded.display_name;
```

Repeat for all six teammates. [supabase/003_enroll_team.sql](supabase/003_enroll_team.sql) also explains this step. Merely creating an Auth user does **not** grant staff access; enrollment is required. Customer accounts must not be enrolled here.

### 4. Turn on GitHub Pages

In this GitHub repository, open **Settings → Pages**:

1. Set Source to **Deploy from a branch**.
2. Select branch **main** and folder **/docs**.
3. Click **Save** and wait for GitHub to show the deployed link. The first deployment can take a few minutes.

The `docs/` folder already contains the compiled app, so no workflow or local Node installation is needed for first-time hosting. GitHub hosts the interface; Supabase stores all business data. Enabling Pages is a manual project-owner step; creating the starter PR does not activate it.

### 5. Connect each browser and sign in

Open the GitHub Pages link. The first screen asks for:

- **Supabase Project URL**, found in the project's Connect dialog / Project Settings → Data API.
- **Publishable key** (`sb_publishable_…`), found in Project Settings → API Keys. A legacy **anon** key is also supported.

These are public client settings. Save them on the connection screen, then sign in with your own enrolled staff account. Every teammate must use the same project URL and public key. Never enter a secret key (`sb_secret_…`), a `service_role` key, or the database password. The app rejects privileged keys on its connection screen. Passwords belong only in the sign-in form.

Connection settings are stored in that browser, while business records are shared in Supabase. A different browser needs its own connection setup. Optional environment-based configuration is shown in [.env.example](.env.example); it is unnecessary for the steps above.

## Try the connected workflow

1. In Inventory, select **Storefront** and note a product's stock.
2. Open Checkout. Scan the printed barcode with a USB scanner, or type its barcode (for example `CS00001`) and press Enter. Add another item, set a discount, and complete the sale.
3. Inspect the stored receipt and print it if needed.
4. Return to Inventory: quantities should have fallen by the sold amounts.
5. In Reports, include today's **UTC date**: net sales and costs should include the sale. Tax is excluded from revenue.
6. Open a second enrolled login on another computer, repeat a sale on the first computer, and check that inventory updates on the second. Realtime is enabled where supported; the fallback checks every 10 seconds while the page is idle. The Refresh button checks immediately.

Use **Inventory → Print barcode labels** to print Code 128 labels. A USB scanner must send Enter after each scan. Scan-to-adjust works by scanning into Inventory search and pressing Enter. Test printed labels with the scanner you will bring to class; typing a barcode is useful during development but does not prove physical scanning works.

### Phone camera scanning

This update uses the existing product barcodes. **No Supabase SQL or new accounts are required.** Merge the reviewed pull request including its rebuilt `docs/` folder, wait for the GitHub Pages deployment to finish, and refresh the website on the phone.

1. Open the published HTTPS website in **Safari on iPhone** or **Chrome on Android**. Use the browser directly if an embedded chat/email browser does not offer camera access. Connect to the team's existing Supabase project if prompted, then sign in with an enrolled staff account.
2. On a computer, open **Inventory → Print barcode labels**. Print a label, or leave it visible on that computer's screen for the phone to scan. Use Campus Supply's Code 128 labels; unrelated product packaging will not match unless its barcode is already in the catalog.
3. On the phone, choose the working location, then **Checkout → Scan barcode**. Allow camera access. Hold the entire label horizontally in good lighting; move the phone back slightly if the image is blurry. The rear camera is preferred, and a Camera selector appears when multiple cameras are available.
4. A successful scan adds **one unit** and closes the scanner. Tap Scan barcode again for another unit or product. Unknown items and quantities above available stock show an error. Scanning does not complete a sale: review the cart and tap **Complete sale** when ready. The cart belongs to this phone browser; completed sales and inventory changes are shared through Supabase.
5. In **Inventory → Scan barcode**, a successful scan filters to that item at the selected location. It does not change stock or submit an adjustment. Use Adjust or Transfer explicitly if needed.

If permission is denied, allow Camera in the browser's site settings and tap **Try camera again**. **Enter barcode or SKU → Use code** remains available when a camera is unavailable. Camera images are decoded on the device and are not uploaded. Closing the scanner, signing out, navigating away, or putting the page in the background releases the camera. Existing USB/keyboard entry and PO receiving remain available.

Automated checks cover generated Code 128 images, the compiled scan-to-cart flow with simulated video frames, permission/manual fallback, camera selection and cleanup races. **Test actual camera focusing, permissions, layout and repeated scans on the team's iPhone/Android phones before the demo.** The software decoder supports browsers without the native BarcodeDetector API; device behavior still requires those live checks.

## What is implemented

**Budget planner wow feature:** open **Purchasing → Budget planner** to allocate a materials budget to complete confirmed customer orders, see trade-offs and timing risks, and review grouped PO drafts. It uses existing records and requires **no new SQL**. See [BUDGET_PLANNER_GUIDE.md](BUDGET_PLANNER_GUIDE.md) for installation, formulas and live testing steps.

- Staff authentication and explicit enrollment; row-level security on all business tables.
- On-hand inventory by item and location; transfers with weighted average costing; cycle-count and damage adjustments with explanations.
- Transactional multi-line checkout, repeated-scan aggregation, database-controlled prices, stored tax rate, discounts, revenue, product costs, and receipts. Negative stock is rejected. A checkout retried with the same request ID records only one sale.
- Code 128 labels, phone-camera scan-to-add in Checkout and lookup in Inventory, plus keyboard/USB scan-to-add, scan-to-adjust, and scan-to-receive against an open PO.
- Production orders for BOM kits: component issue by location, work-in-progress valuation, finished goods at rolled-up component cost, start/finish timestamps, quality reason codes for scrap/rework, all-scrap expense, and date-range yield, scrap, unit-cost and cycle-time metrics (migration 010).
- Daily and weekly sales, recent receipts, top products, low-stock order suggestions with order-by dates, inventory by location, supplier performance, modeled P&L, and period inventory turnover, all calculated from records.
- Customer sign-up/login, safe item and location availability, pickup-order requests, and customer-only order history (migration 008).
- Realistic starting records and historical demand with weekday, item-popularity, and seasonal differences.
- Supplier editing, PO drafting and dispatch recording, receipt bills/payments, computed supplier scorecards, lead-time reorder rules, EOQ, manual review and four-week MRP (migrations 006/007).
- In-app tool documentation and an honest assignment checklist.

## What remains before the final demo

The budget purchasing planner is implemented as the team's wow feature; live acceptance checks remain. Inventory backorders/availability and returns/exchanges are implemented in migration 009; production and issued-build MRP integration are implemented in migration 010. See [BUDGET_PLANNER_GUIDE.md](BUDGET_PLANNER_GUIDE.md) for planner checks, [INVENTORY_RETURNS_GUIDE.md](INVENTORY_RETURNS_GUIDE.md) for inventory/returns setup and [PURCHASING_MRP_GUIDE.md](PURCHASING_MRP_GUIDE.md) for procurement and production/MRP details. Five single-level kit BOMs are supplied.

Purchasing records receipt bills and payments separately; bill payment is not another P&L expense. Migration 009 links returns to the original revenue, tax and COGS; migration 010 adds WIP inventory valuation and all-scrap production expense. Rent, payroll and a full general ledger remain outside this implementation. Inventory turnover is COGS for the selected period divided by the average of opening and closing inventory value; it is **not annualized**. The tax rate is fictional for class and editable by the project owner in `settings`.

See [PROJECT_PLAN.md](PROJECT_PLAN.md) for ownership and build order and [VERIFICATION.md](VERIFICATION.md) for checks to run before demonstrating.

## Editing the code later

Install a current Node.js LTS release (22.12+ or 24), then clone this repository:

```sh
npm ci
npm run dev
```

Vite prints the local development URL. In another terminal:

```sh
npm test
```

`npm test` builds the app into `docs/` and runs PostgreSQL tests through PGlite, helper tests, and DOM interaction tests using a fake Supabase transport. It needs no production credentials. Tests never touch the team's live database. Test doubles do not prove the deployed API, browser layout, Realtime, or printed barcode hardware works.

After source changes, run `npm test` (or `npm run build` for a build only) and commit the regenerated `docs/` folder together with the source. Never edit generated files inside `docs/` by hand. Merge the reviewed pull request; GitHub Pages then publishes that folder. Don't put notes in `docs/` because rebuilding replaces it.

## How the pieces fit

```mermaid
flowchart LR
  Staff[Staff browsers] --> Web[GitHub Pages interface]
  Web --> Auth[Supabase Auth]
  Web --> RPC[Transactional database functions]
  RPC --> Stock[Stock and movement history]
  RPC --> Sales[Sales and receipt lines]
  Stock --> Reports[Computed financial reports]
  Sales --> Reports
```

Sales snapshot prices and unit costs so later cost changes do not rewrite past profit. Transfers remove value at the source cost and recalculate the destination average. The movement ledger records opening balances, generated historical replenishments, sales, transfers, and adjustments, enabling quantity and value reconciliation. All financial date filtering uses UTC; individual transaction timestamps are displayed in the viewer's local timezone.

AI coding assistance: **OpenAI Codex in ChatGPT**. Frontend: **JavaScript + Vite**. Shared database, identity, and change notifications: **Supabase PostgreSQL, Auth, Realtime**. Barcodes: **JsBarcode** labels and **ZXing** camera decoding. Testing: **Node test runner, PGlite, Happy DOM**. Code collaboration and interface hosting: **GitHub and GitHub Pages**. Your team remains responsible for verifying results and understanding the ERP concepts.

## Purchasing, suppliers and MRP update (006/007)

**Existing project with 001–005 already applied:** after merging this update, run only [006_supplier_planning_mrp.sql](supabase/006_supplier_planning_mrp.sql), then [007_supplier_history.sql](supabase/007_supplier_history.sql), each in a new Supabase SQL Editor query. Do not rerun prior schema/seed files. 006 extends the schema; 007 links existing generated historical replenishments to supplier history without receiving that inventory again. 007 has an import marker to prevent duplicate imports. No live database was changed while preparing the code.

For a completely new project, finish the initial schema, seed and staff enrollment above, then apply 004, 005, 006 and 007 in that order. If a query errors, retain the exact message and stop before running another migration.

Purchasing now has **Purchase orders**, **Suppliers & payments**, and **Reorder & EOQ** sections, plus a separate **MRP** navigation item. Save a PO draft, prepare an email in your own email client or print/share the document, then record dispatch. Record partial receipts into its planned location. Receipt bills have due dates and support partial payment recording. Supplier ratings come from all stored sent PO/receipt/payment history, including labelled generated examples. Reorder and EOQ use six months plus today's sales, editable costs, safety stocks and review intervals. The MRP plan uses confirmed sales orders, kit BOMs, available stock and timely incoming POs by location/date.

Read [PURCHASING_MRP_GUIDE.md](PURCHASING_MRP_GUIDE.md) for exact formulas, new UI steps, email/payment limitations, production integration, historical import invariants and acceptance checks. Its workflow supersedes the original 004 UI, which immediately marked POs sent as a simulation. Existing legacy POs and transactions are preserved. Unassigned legacy incoming supply must be assigned a delivery location before MRP can use it.

## POS and sales orders (capabilities 1 and 4)

POS already supports multi-line checkout, barcode entry, discounts, taxes, receipts, inventory reduction and stored revenue/COGS. This update fixes a half-cent tax preview rounding case ($2 at 7.25% now previews $0.15 tax, matching the database), preserves that flow and adds a **Sales orders** tab for staff. It is implemented in code and automated tests; live verification is still required. Both checkout and fulfillment are class simulations: no card or payment service is connected.

After review/merge, the project coordinator must run **only `supabase/005_sales_orders.sql` once, after `004_purchasing.sql`** in the existing project. Do not reset/reseed or rerun earlier migrations. No shared Supabase changes were performed by this update. If 005 is missing, Sales orders shows setup guidance while POS and existing modules remain usable. Coordinate the `005` filename before merging if another teammate has added a migration.

1. Open **Sales orders → New sales order**. Choose a customer, pickup location and required date (today in UTC or later), then enter quantities and a discount if needed. The customer records from the existing shared database are reused.
2. Place the order and view/print the saved quote. It stores server-controlled prices, names/SKUs, tax rate and discount so later catalog/tax changes do not alter this order. Placement records confirmed demand; **it does not reserve physical stock, collect payment, reduce stock or record revenue**.
3. When handing over the complete order, click **Fulfill order** once. The database checks/locks every item's stock at that location and records one sale/receipt, one set of stock deductions, and current weighted inventory costs. A shortage rejects the entire transaction; receive/transfer stock and retry. Prebuilt kits consume finished stock, matching existing POS, rather than also consuming components.
4. Use **View receipt**, then **Close order**. Closing changes the workflow only. **Cancel order** is allowed only before fulfillment and has no financial effect. Fulfilled orders cannot be cancelled; returns/exchanges use their stored receipt through the Returns & exchanges module (009).
5. If an order creation response is lost, the saved request remains in that browser for that user; use **Retry / confirm order**. Repeating fulfillment/closing/cancellation also cannot record another sale. Do not clear browser storage or switch browsers to recreate an uncertain order: inspect the list first. The latest orders are paginated, 100 per page. The normal 10-second idle refresh/manual Refresh checks other users' changes; open dialogs defer refresh.

## Customer portal and manager reports (capabilities 10 and 11)

The customer portal is a separate sign-in path on the same site. A customer can create an account, see item prices and available quantities by pickup location, request an order, and see only their own orders. Customers do not receive staff access and cannot see supplier details, inventory costs, or financial reports. Orders are requests: stock is checked when the order is placed and again when staff fulfills it, but stock is not reserved and payment is not collected.

After review/merge, the project coordinator should apply `supabase/008_customer_portal.sql` once, after migrations 001–007. It creates the customer-to-login link and restricted database functions. It does not reset or seed existing data. Do not rerun earlier schema or sample-data files. On a completely new project, finish the initial setup and apply migrations in order before 008. Customer sign-up requires a verified email; the first verified sign-in creates or links that email to a customer record.

After migration 009 is applied, the coordinator should apply `supabase/010_production.sql` once. It adds production work orders, material issues, WIP-aware financial reporting, quality history, and issued-build supply for MRP. It does not reset or seed existing data. Then apply `supabase/011_financial_reporting_expenses.sql`, or reapply it if it was already installed before 010, so the production migration's replacement `financial_report` continues to include operating expenses. For a new project, apply migrations 004–010 in order after initial setup, then 011. Do not rerun migrations already applied except for the documented repeat-safe reapplication of 011 after production.

The Reports page includes daily or weekly sales, top-selling items, current inventory by location, items with suggested purchase quantities and order-by dates, and supplier scorecards comparing actual and quoted lead time alongside on-time and fill rates. Production reports include stored build history, yield, scrap, component cost and cycle time.

### Interface for other feature owners

- Staff-only `sales_orders` headers contain `customer_id`, `location_id`, `required_date`, `status`, `created_at`, `created_by`, quote totals, lifecycle timestamps and nullable unique `sale_id`. `sales_order_lines` contains `sales_order_id`, `product_id`, confirmed integer `quantity`, and quote snapshots. Relationships use the existing product/customer/location tables.
- **MRP:** read lines whose header is `Order Placed`, grouped by `location_id` and `required_date`. Quantity is confirmed outstanding demand; there is no separate reservation quantity to subtract. Exclude Fulfilled, Closed and Cancelled. Query the database with appropriate date filters and pagination, not the UI's current 100-row page. Migration 006 now implements BOM/stock/PO netting from that interface. See PURCHASING_MRP_GUIDE.md for the issued-build supply adapter the production owner must connect.
- **Returns/finance:** `sales_orders.sale_id` links fulfillment to the ordinary `sales`, `sale_lines` and `movements` used by POS and existing reports. Revenue excludes tax and subtracts discount; COGS uses costs at fulfillment. Placement/cancellation/closing do not alter P&L. No duplicate order finance ledger exists.
- **Customer portal:** migration 008 maps verified Auth identities to customer records. Its catalog function returns only customer-safe item, price, location, and available-quantity fields. Customers can read only their own sales orders and lines. They cannot use staff RPCs or read supplier, cost, or finance records. Do not enroll customers as staff.
- Writes go through staff RPCs `create_sales_order(p_id,p_customer,p_location,p_required_date,p_items,p_discount)` and `transition_sales_order(p_order,p_status)`; direct browser table writes are denied. Existing POS checkout is unchanged. Do not check out an order a second time at POS: use **Fulfill order**.

Most new UI logic is isolated in `src/sales-orders.js`; `src/app.js` has only module wiring, navigation, refresh and login-state cleanup. Coordinate edits to that shared file. See VERIFICATION for automated evidence and required live checks.

## Inventory, returns and exchanges (capabilities 2 and 5)

After migrations 001–008, the coordinator applies **only `supabase/009_inventory_returns_exchanges.sql` once**. Coordinate its filename with other pending team migrations. Do not reset/reseed or rerun the original schema. No shared database was changed to implement or test this feature.

Inventory now shows backorders computed from open sales orders at each location, scheduled incoming supply dates, and clearly labeled supplier lead-time estimates. Returns & exchanges uses original receipt lines, limits cumulative refunds, restocks good items at original cost, writes off failed-quality items with reasons, and records a linked replacement sale atomically. P&L, turnover and sales trends include returns on the date processed. Payments/refunds remain simulated.

Read [INVENTORY_RETURNS_GUIDE.md](INVENTORY_RETURNS_GUIDE.md) for simple usage steps, migration details, team interfaces, accounting rules and the live acceptance checklist. Automated tests use local PostgreSQL and fake network transport; live Supabase, simultaneous sessions and physical hardware still need team verification.

## Production orders (capability 6)

After review/merge, apply [supabase/010_production.sql](supabase/010_production.sql) after `009_inventory_returns_exchanges.sql`. Then apply [supabase/011_financial_reporting_expenses.sql](supabase/011_financial_reporting_expenses.sql), or reapply it if it was already installed, so the production migration’s replacement `financial_report` continues to include operating expenses. In Production, create a BOM build, issue components from a selected location, and complete it with good, scrap and rework quantities. The server locks component stock, snapshots actual component costs, receives only good finished units, records timestamps and quality reasons, and updates MRP as an issued build. Component value remains in WIP inventory during the build. Material cost is allocated to good output; an all-scrap build records a production loss. The report computes yield, scrap rate, material cost and elapsed time from stored orders. Labor and partial production are not modeled. Verify migration 010 against a separate test project before applying it to the shared database.

## Operating expenses (011)

Read [EXPENSES_HANDOFF.md](EXPENSES_HANDOFF.md) before installation. Main's **009_inventory_returns_exchanges.sql** must be applied first. Then apply **011_financial_reporting_expenses.sql** and open Financial reports → Operating expenses to record or void overhead. The supplied attachment named 009_financial_reporting_expenses.sql is superseded: its report omitted the current returns accounting. 010 is reserved for the separate production feature; if 010 is applied after 011, reapply the repeat-safe 011 report extension afterward. It preserves expense data.

Reports now show overhead separately from inventory adjustments, unsaleable-return expense and production scrap. Voiding keeps an audit trail and removes the expense from its incurred period. Supplier payments remain in Purchasing and are not another P&L expense. New tests cover the actual SQL, return-aware totals, optional production WIP/scrap fields, staff permissions, identical request retries and compiled UI record/void flows. Actual shared-project and multi-user verification remains required.
