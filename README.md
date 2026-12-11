# Mahaseel backend | باك محاصيل

NestJS 11 / TypeScript API with PostgreSQL, Redis/BullMQ, Socket.IO auctions, local image uploads and email verification/recovery. This repository is the backend; the Next.js frontend is a separate repository: [mahaseel-frontend](https://github.com/abed33mohsen/mahaseel-frontend).

## Quick setup with the frontend

Place this repository beside mahaseel-frontend (GitHub ZIP suffixes -main/-master are supported). Install Node.js 22 LTS and start Docker Desktop. In the frontend folder run npm run setup, then npm run start:local. On Windows, use Setup-Mahaseel.cmd then Start-Mahaseel.cmd. Stop the application servers with npm run stop:local or Stop-Mahaseel.cmd; Docker data is kept.

The frontend setup installs dependencies for both projects, builds this backend and the frontend presentation build, and generates matching local secrets without replacing existing non-empty values. A custom backend location can be selected with npm run setup -- --backend "path/to/backend". After startup, run npm run demo:seed from the frontend (or Demo-Mahaseel.cmd) to create local demo accounts, an approved farm and six illustrated products. Credentials are random and saved only in frontend downloads/demo-accounts.txt. Rerunning preserves existing accounts, stock, orders and auction deadlines. The seed is restricted to the local development database with simulated payments. Manual setup is documented below.

## Local demonstration

Requirements: Node.js 22 LTS, npm, PostgreSQL 16, Redis 7 and an SMTP server. The frontend repository includes compose.local.yaml for PostgreSQL, Redis and Mailpit; start those services there first.

1. Run npm ci (npm.cmd ci on Windows).
2. Copy .env.example to .env and configure the database password and three distinct random JWT/admin secrets. ADMIN_SECRET must match the frontend server's value. Never commit .env.
3. Local services: PostgreSQL 127.0.0.1:5432, Redis 127.0.0.1:16379, SMTP 127.0.0.1:1025. Default frontend: http://localhost:3001.
4. Build with npm run build, then run npm run start:prod. Alternatively npm run dev starts watch mode.
5. API: http://localhost:3000/api/v1. Development Swagger: http://localhost:3000/docs. Mailpit: http://localhost:8025.

DB_SYNC=true is intended only for an empty, disposable local development database. Categories are seeded at application startup. Existing products, accounts and uploaded photos are private runtime data and are not shipped in Git.

Register and verify your own buyer through the frontend. Merchant promotion and farm approval require an administrator. There is no shared admin password. The legacy admin.seed.ts does not create a usable email/password login; do not treat it as account setup. A trusted database operator must provision the first administrator (for example promote an already registered, verified local account to role admin), then sign in again.

## Verification and scope

The local project was tested through registration, activation, password reset, fixed-price orders, simulated payment, delivery confirmation, auctions/expiry/live updates, admin moderation and financial report/database comparisons. Backend compilation passed. These results do not establish a production deployment or a clean-machine installation test.

PAYMENT_MODE=demo works only in development and does not charge real money. Mailpit captures mail locally. External email and Stripe require separate credentials and validation. Google sign-in is intentionally unavailable until its callback and token-exchange flow are completed; adding credentials alone does not enable it. General complaints/report submission is not implemented.

Never publish environment files, database dumps, uploads, private account fixtures or old file copies. Before publishing, inspect Git's candidate files. Preserve original authorship and licensing information; this preparation does not grant a new license.

## Database and regression verification

See [database initialization and integration tests](docs/DATABASE-AND-TESTS.md) for the current empty-database migration track, historical upgrade limitations, and npm run test:integration. Existing DB_SYNC databases must not replay the baseline.

See [Socket.IO authentication and privacy](docs/SOCKET-SECURITY.md) for connection policy, room authorization, session revocation, and live-update tests.

See [Google sign-in status](docs/GOOGLE-SIGN-IN.md) for the disabled routes, legacy-link behavior, and requirements before re-enabling.

## Clean download check

The public ZIP pair was installed and built with fresh settings and isolated Docker volumes on the existing Windows machine. The downloaded backend passed 22 tests and the frontend passed 44, with completed purchase and two-buyer live-auction workflows. Production dependency audit findings remain unresolved. See the frontend's [clean installation report](https://github.com/abed33mohsen/mahaseel-frontend/blob/main/docs/CLEAN-INSTALL-VERIFICATION.md) for the environment, scope, audit counts, and remaining delivery work.
