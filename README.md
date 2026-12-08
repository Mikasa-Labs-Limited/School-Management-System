# Mikasa School Management System

A Docker-ready school operations starter for staff, built by Mikasa Labs. It includes a responsive dashboard, student directory, daily attendance register, fee invoices, and partial-payment tracking.

## Run with Docker

1. Copy `.env.example` to `.env`.
2. Set unique values for `POSTGRES_PASSWORD`, `JWT_SECRET` (at least 32 characters), `ADMIN_EMAIL`, and `ADMIN_PASSWORD` (at least 12 characters). The values in Compose are development defaults only.
3. Start the services from this folder:

   ```powershell
   docker compose up --build -d
   ```

4. Open [http://localhost:8081](http://localhost:8081) and sign in with the admin credentials from `.env`.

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
- **Student directory:** search and add student profiles, class assignment, and guardian contacts; duplicate admission numbers are rejected.
- **Attendance:** date-based register with present, absent, and late statuses. Saving changes only marked students, and updates are transactional.
- **Fees & billing:** create invoices, record partial or full payments, and prevent overpayments.
- **Staff sign-in and API roles:** administrator, principal, teacher, and finance permissions are enforced by the API. Passwords are hashed; API sessions expire after eight hours.

Currency defaults to KES and can be changed with `VITE_CURRENCY`. This starter does not yet include parent/student portals, admissions workflows, timetable, gradebook/report cards, messaging, automated absence notifications, or payment-provider integrations. Those require school-specific rules and should be added before treating this as a complete production SMS.

## Before production

This is a starter, not a compliance-certified student information system. Configure unique production secrets, HTTPS, restrictive network access, database backups and restore testing, retention/access policies, and local privacy-law review. Do not enter real student data into a development deployment. The initial administrator is created from environment variables only when the database has no matching admin email; rotate credentials and provision staff accounts through an audited workflow before use.
