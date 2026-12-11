# Database initialization and backend regression checks

The default TypeORM migration track now uses `CurrentSchema1797033600000`, a static snapshot of the current entity schema. Historical migrations remain in source for reference and reviewed upgrades, but are not included in the default migration list.

## New empty database

1. Configure `.env` to point to a newly created empty database.
2. Set `DB_SYNC=false`.
3. Run `npm run migration:run` from the backend folder.
4. Build and start the backend. Categories are seeded before the HTTP server listens.

The baseline refuses databases containing application tables. It does not drop or replace tables. Rerunning `migration:run` after a successful initialization has no pending baseline migration. `npm run seed:categories` can also be run explicitly; `seed:run` is its alias. Seeding adds missing standard slugs transactionally and retains existing IDs, administrator edits, and disabled categories. It creates no administrator or demo accounts.

The frontend's existing local setup still uses its documented disposable-development `DB_SYNC=true` configuration. Do not run the baseline over an already synchronized database. No migration was applied to the existing local demonstration database during this review.

## Existing or historical database

Do not replay the original initial migration against existing tables, fake the new baseline as applied, or enable synchronization as a production upgrade strategy. Take and verify a backup, compare the actual schema, and prepare a data-preserving upgrade on a restored copy.

`UpgradeOrderStates1796947200000` is a separately retained, forward-only order-state conversion for the historical schema. It is **not** in the fresh-database migration track and is **not a complete upgrade of the historical database**. It preserves separate delivery progress and maps old acceptance according to recorded paid-payment evidence. It refuses unknown order states and delivery-stage orders without paid evidence. The full historical-to-current upgrade still requires reconciliation of account fields, notifications, bank-account naming, and other differences; some legacy users have no email field, so that data cannot be safely invented. The reviewed migration must be registered explicitly only after the complete upgrade plan is validated. Downgrade is intentionally blocked because newer payment states cannot be faithfully represented by the legacy schema.

## Repeatable integration tests

Start local PostgreSQL, install backend dependencies, and configure the local `.env`. Run:

```
npm run test:integration
```

The PostgreSQL account needs permission to create disposable databases. The suite accepts only localhost/loopback hosts, generates a unique `mahaseel_test_<uuid>` database, initializes it through the current migration with synchronization disabled, and removes that generated database afterward. It never truncates the application database. Connections are closed before cleanup; a terminated test process can leave an identifiable test database requiring manual review and cleanup.

`npm test -- --runInBand` discovers these tests but skips database-dependent cases unless `MAHASEEL_TEST_DB=true` is set. Use the explicit integration command for an actual verification result.

Coverage:
- Two acceptances forced to read the same pending order: one succeeds and stock/payment initiation occur once.
- Competing orders sharing limited stock: no negative stock or acceptance deadlock.
- Wrong merchant denied without inventory changes.
- Stale cached pending status cannot overwrite an accepted order through cancellation or rejection.
- Complete category hierarchy on an empty database.
- Concurrent category seeds repair a missing category and preserve administrator edits.
- Current migrations initialize a schema matching all loaded entities without synchronization; baseline refuses existing tables.
- Legacy order-state conversion preserves paid delivery progress and unpaid acceptance.
- Ambiguous legacy delivery without payment evidence is refused without data changes.

On 11 December 2026, all nine cases passed against local PostgreSQL. Replaying the deterministic duplicate-accept test on the original service reproduced the defect: both acceptances succeeded. The corrected service was restored and tested again. These checks do not establish a fresh machine dependency installation, production payment integration, real email delivery, auction/notification authentication, or broad browser compatibility.
## Socket regression checks

The same command now also runs the real Socket.IO checks described in [socket authentication and privacy](SOCKET-SECURITY.md). The current total is 19 passing integration cases; the nine database cases above remain included.
