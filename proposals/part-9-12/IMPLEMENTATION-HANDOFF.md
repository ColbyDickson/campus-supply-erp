# Campus Supply ERP — operating expense SQL proposal

This proposal adds database support for recorded operating expenses in the financial report.

## Important: coordinate migration order first

This repository has parallel branches with other migration 009 files, including shared workspace/Realtime and returns work. Do **not** apply this proposal as “migration 009” until the project owner has chosen the merge order and assigned the next migration number. Recheck the current main branch before applying.

## What this SQL adds

- Staff-readable `operating_expenses` records with category, date, amount, description, and reference.
- A staff-only `record_operating_expense(...)` RPC with request-ID retry protection.
- A staff-only `void_operating_expense(...)` RPC that keeps corrections auditable.
- Two fields in `financial_report`: `operating_expenses` and updated `operating_profit`.
- RLS policy and read-only checks for permissions and Realtime setup.

Existing report response fields and existing business rows are preserved.

## Apply after migration order is resolved

1. Use a test Supabase project first. Confirm its schema includes `public.sales`, `public.stock`, `public.movements`, `public.is_staff()`, and `public.financial_report(date,date)`.
2. Make sure the shared project has a current backup.
3. In Supabase, open **SQL Editor → New query** and run the complete proposal SQL once.
4. Inspect the verification query results. Confirm the expense table has a staff-only SELECT policy, and compare the enrolled staff count against the expected teammates.
5. Do not rerun after success. If it fails, save the exact error; the transaction should roll back.

## Limits

The current app has no expense-entry form and does not display the new expense line. A frontend change must call `record_operating_expense` from an authenticated staff session and show `operating_expenses` in the P&L.

Returns and production need their own operational workflows and financial events before their revenue, COGS, WIP, and scrap effects can be included in reports. The SQL proposal does not implement those modules.

Part 12 still requires live acceptance testing with two enrolled staff accounts in separate browsers. SQL cannot prove that Realtime delivery, fallback refresh, or concurrent stock transactions work in the actual Supabase project.

Do not use a service-role or secret key in the website. Do not enroll customer accounts as staff.
