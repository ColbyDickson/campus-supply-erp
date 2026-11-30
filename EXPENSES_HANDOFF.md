# Operating expenses and compatible financial reporting

This update adapts the supplied `009_financial_reporting_expenses.sql` into **011_financial_reporting_expenses.sql** and adds the missing Reports expense-entry and correction interface.

The original attachment must not replace the current report: main already has **009_inventory_returns_exchanges.sql**, whose report subtracts refunds, reverses original product costs and records unsaleable-return write-offs. The uploaded report omitted those effects. The production teammate's separate PR reserves **010_production.sql**, which adds work in progress and scrap accounting. This update uses 011, preserves 009's return fields, and includes the 010 production financial fields when its table exists.

## Install in the shared project

The owner has confirmed 001–008 are applied and 009 returns is not yet applied. No live database changes were made while preparing this update.

1. Merge the reviewed expense pull request into main.
2. In Supabase SQL Editor, run **[009_inventory_returns_exchanges.sql](supabase/009_inventory_returns_exchanges.sql)** once, in a new query. This is the returns/inventory file already on main, not the uploaded expense attachment with the same prefix. Preserve existing records and earlier migrations.
3. In another query, run **[011_financial_reporting_expenses.sql](supabase/011_financial_reporting_expenses.sql)**.
4. The last verification result should show `authenticated_expense_rpc_granted = true`. Other result sets show the expense SELECT policy, enrolled staff count and Realtime publication membership. SQL Editor may show result tables instead of “No rows returned.” If the publication exists, stock, sales, movements and operating_expenses should be listed. Membership plus RPC grants alone do not prove live client behavior.
5. Wait for GitHub Pages to publish main /docs, then hard-refresh the site. Open Financial reports and scroll to Operating expenses.

If uncertain what has already been applied, this read-only query checks the two tables:

```sql
select to_regclass('public.customer_returns') as returns_setup,
       to_regclass('public.operating_expenses') as expense_setup;
```

Null means absent. Do not rerun 009 if returns_setup is present. If any migration errors, retain the exact error before trying another file. Do not reset/reseed or rerun 001–008.

### Coordination with production

010 production is a separate review/merge and is not required to start recording overhead. When that teammate's update is ready, the preferred sequence is 009 returns → 010 production → 011 expenses. If 011 is applied before 010, **reapply 011 after 010**, because 010 replaces `financial_report`. 011 is deliberately reapplicable: it preserves expense records and replaces functions/policies without reseeding or duplicating expenses. It can also adopt the same expense table if the old attached expense script was already applied; it restores return-aware report math.

When merging another Reports or sync update, preserve the expense module, P&L expense lines and operating_expenses change subscription, then rebuild docs/ and run npm test. Do not discard these features while resolving generated-file conflicts. This PR does not merge or execute another teammate's production feature.

## Use the website

- Sign in as enrolled staff. Open Financial reports and choose a UTC date range.
- Scroll to Operating expenses. Record expense accepts incurred date, category, description, positive amount to cents and an optional reference. Categories: Rent, Payroll, Utilities, Marketing, Bank fees and Other. Future incurred dates are rejected.
- The P&L shows a separate Operating expenses line. Modeled operating profit = net sales − net COGS − inventory adjustment expense − return write-off expense − production scrap expense (if installed) − active recorded operating expenses.
- Returns remain recognized on the processing date with original net revenue/tax and original cost reversal. Inventory value/turnover remain based on inventory events and include issued production WIP when 010 is installed.
- A supplier inventory receipt is capitalized in inventory; supplier bill payments are tracked in Purchasing. Do not enter those payments again as operating expenses, which would count their cost twice.
- Record expense is business recordkeeping; the app does not pay a bill or transfer money. No bank or payroll processing integration is added.
- Void / correct requires a reason and keeps the original record, actor and date. Voided records remain visible but are excluded from all affected reports, including the original incurred period. Record a corrected amount separately under a new ID. This is the documented class correction policy, not an immutable general ledger with reversing journals.
- List pages show 20 rows, including voided rows. The active expense total in the P&L comes from all matching database records, not the current UI page.
- If a response is lost, use Retry / confirm expense. The same pending payload is saved in that browser for that staff user. Do not recreate an uncertain entry in another browser. Different values under an already-used ID are rejected.

Only enrolled staff can record/void or read expenses and financial reports. Customer accounts remain excluded and must never be enrolled in team_members. Normal website users cannot update/delete expense rows directly. SQL Editor runs as owner and should not be used to simulate a staff expense entry or prove staff/customer isolation.

## Live acceptance test

1. Note today's net sales, gross profit, modeled operating profit and current inventory value.
2. Record a **$10 Utilities** expense dated today, description `Class expense test`. Net sales, COGS, gross profit, stock and inventory value must remain unchanged. Operating expenses rises $10 and modeled operating profit falls $10.
3. Void that expense with a reason such as `Test complete`. The row remains marked Voided. Operating profit returns to its prior amount, with other activity unchanged.
4. Try an earlier expense date and change the report range. It should appear only when that incurred date is included. Confirm another staff account sees the change through Realtime or the 10-second idle refresh/manual Refresh.
5. Test a discounted sale, a restockable return and a quality-failure return. Refund/cost reversal and quality write-off must still appear. Check these alongside overhead; no return effect should disappear after installing 011.
6. After production is applied, reapply 011 and verify issued WIP, finished output, scrap and overhead together using the production owner's workflows.
7. Sign in as a customer: no financial or expense interface should be available. Backend RPCs must reject nonstaff callers even when invoked outside the UI.

Automated tests execute the actual SQL in PGlite with Auth fixtures and exercise the compiled UI with a fake Supabase transport, including a lost response, identical retry and voiding. Production financial compatibility uses the field contract in the separate 010 update; full production workflow acceptance remains that feature's responsibility. Real Supabase/PostgREST, browser rendering, actual Realtime and simultaneous-session checks remain live verification. No shared Supabase query was executed by this coding session.
