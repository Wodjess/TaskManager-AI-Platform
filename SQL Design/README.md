# Everything Package — Design Docs + Table Docs + Runbook + Source SQL

This zip contains **everything** a reader needs to understand how the database works, based strictly on the provided SQL script.

## Folder map

### `/source/`
- `schema.sql` — the exact SQL script (source of truth)

### `/design-sections/`
- One `.md` per “design doc section” (transaction/extensions/types/groups/migrations/indexes/dependencies/etc.)

### `/tables/`
- One `.md` per table (17 tables) + overview + flows

### `/runbook/`
- Operational runbook: invariants, delete behaviors, flows, integrity queries, troubleshooting, migration notes

## Recommended reading order (new reader)
1) `runbook/00-START-HERE.md`
2) `runbook/01-DOMAIN-MODEL.md`
3) `runbook/02-INVARIANTS-AND-CONSTRAINTS.md`
4) `runbook/03-DELETE-BEHAVIOR.md`
5) `runbook/04-FLOWS-END-TO-END.md`
6) `runbook/05-INTEGRITY-QUERIES.md`
7) `runbook/06-TROUBLESHOOTING.md`
8) `runbook/07-MIGRATIONS-NOTES.md`
9) Any specific table in `/tables/*.md` as needed
