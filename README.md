# SentinelGrid CAP

Multi-hazard early warning platform built with Vue 3, TypeScript, Node.js/Express, PostgreSQL/PostGIS, MapLibre GL JS and OASIS CAP v1.2.

## Engineering execution

This repository follows the eight-phase execution plan in the project blueprint. Work is delivered through phase-specific feature branches and must pass its verification gate before merging.

### Current milestone

- [x] Phase 1 — Local environment and PostGIS database foundation
- [x] Phase 2 — Authentication, RBAC and security hardening
- [x] Phase 3 — PostGIS spatial alert API and CAP v1.2 serializer
- [ ] Phase 4 — Automated live hazard-feed ingestion
- [ ] Phase 5 — Vue frontend and MapLibre viewer
- [ ] Phase 6 — Operator polygon drawing and location risk checker
- [ ] Phase 7 — Automated testing and CI
- [ ] Phase 8 — Final audit and handover

## Safety and data integrity

Seed data is explicitly marked as exercise/test data and must never be presented as an official warning. Live alerts must retain source attribution, timestamps and provenance. The platform supports competent authorities; it does not itself confer official warning authority.

## Development

See the phase-specific documentation and backend/.env.example. Native PostgreSQL/PostGIS is required. Docker is intentionally not part of the local setup.
