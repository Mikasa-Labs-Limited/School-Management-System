# School Management System

By Mikasa Labs Limited.

A Docker-ready school operations starter for staff, built by Mikasa Labs. It includes a responsive dashboard, student directory, daily attendance register, fee invoices, and partial-payment tracking.

## Run with Docker

1. In PowerShell, prepare a local `.env` without starting Docker or the app:

   ```powershell
   .\setup.ps1
   ```

   The script preserves an existing `.env`. For a new setup, it generates unique database, JWT, and admin passwords. Open `.env` and save `ADMIN_PASSWORD` somewhere secure before continuing. You can also copy `.env.example` to `.env` manually, but replace every sample password and secret first.

2. Once Docker Desktop has finished starting, launch the services from this folder:

   ```powershell
   docker compose up --build -d
   ```

3. Open [http://localhost:8081](http://localhost:8081) and sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env`.

The database is retained in a Docker volume named by `DATABASE_VOLUME_NAME` (defaults to `mikasa-school-postgres`). To stop the app while preserving data, run `docker compose down`. Back up the database volume before deploying or upgrading; do not remove the volume to troubleshoot a running school installation.

## Local development

Install Node.js 22 or later, start PostgreSQL, copy `.env.example` to `.env`, then run:

```powershell
npm install
npm run dev
```

The Vite app is at [http://localhost:5173](http://localhost:5173); the API runs on port 3001.

## Current modules

- **Dashboard:** student totals, today's attendance, and outstanding fee balance.
- **Student register:** admissions, class placement, parent/guardian name, phone and email.
- **Daily attendance:** date-based present/absent/late registers. Marked attendance can be queued offline and synced when connectivity returns; absent marks create in-app alerts and queue SMS.
- **Fees:** invoices, partial payments, balances, overpayment prevention and student credit balances.
- **Parent portal:** admin-provisioned parent accounts can only see linked children’s balances, recent attendance, CBC results, announcements and M-Pesa receipts.
- **School modules workspace:** configurable, permission-scoped registers for admissions, staff, classes, subjects, timetable, exams/CBC, homework, lesson planning, transport, boarding, library, communications, accounting, procurement, bursaries, payroll, sick bay, gate passes, discipline, counseling, catering, assets, clearance, alumni, activities, certificates and compliance exports.
- **Workflow controls:** timetable records reject overlapping class/teacher/room bookings; assessments validate score ranges; sensitive medical and counseling titles/details are encrypted with AES-256-GCM.
- **Roles & audit:** administrator, principal, teacher, finance and parent permissions are enforced by the API. Admins can provision accounts and link parent accounts to students. Audit history is append-only in PostgreSQL.
- **Reports:** role-protected CSV exports for student, fees, attendance, CBC, staff, inventory and NEMIS/KEMIS-style student data.
- **M-Pesa reconciliation:** a secured Daraja confirmation callback matches the bill reference to an admission number, splits payments across due invoices and records excess as student credit.
- **SMS queue:** absence alerts and queued SMS can use a configured HTTPS gateway; delivery and failure states are visible to admins/principals.

The workspace provides validated, persisted registers for the listed school operations; some items in the original enterprise scope still need school/provider-specific implementations before production use. In particular, live bus GPS/route optimization, biometric meal verification, file uploads/evidence storage, payroll statutory calculation, multi-campus tenant isolation, off-site backup scheduling/restore automation, and full M-Pesa checkout initiation are not implemented by these generic registers. CSV exports are not regulator-certified templates. Do not treat module presence as certification or as proof of a third-party integration being active.

### Integration configuration

`DATA_ENCRYPTION_KEY` must be a unique 32-byte key encoded as 64 hexadecimal characters. `setup.ps1` generates it for a new installation. Back it up separately and securely; losing or rotating it without re-encrypting stored medical/counseling records makes those records unreadable.

For M-Pesa C2B confirmation, configure `MPESA_CALLBACK_TOKEN` with a random value of at least 32 characters and optionally `MPESA_SHORTCODE`, then register:

```text
https://your-school-host/api/integrations/mpesa/confirmation/<MPESA_CALLBACK_TOKEN>
```

The callback expects Daraja `TransID`, `TransAmount`, `BillRefNumber` (the student admission number), and optionally `BusinessShortCode`. Test with Safaricom sandbox credentials before enabling production callbacks.

For SMS, set `SMS_GATEWAY_URL` (HTTPS), `SMS_GATEWAY_TOKEN`, and optionally `SMS_SENDER_ID`. The configured gateway must accept `POST` JSON `{ "to": "...", "from": "...", "message": "..." }` with `Authorization: Bearer <token>` and return a successful HTTP status. Without gateway configuration, messages remain queued rather than being reported as delivered.

Currency defaults to KES and can be changed with `VITE_CURRENCY`.

## Before production

This is a starter, not a compliance-certified student information system. Configure unique production secrets, HTTPS, restrictive network access, database backups and restore testing, retention/access policies, and local privacy-law review. Do not enter real student data into a development deployment. The initial administrator is created from environment variables only when the database has no matching admin email; rotate credentials and provision staff accounts through an audited workflow before use.
