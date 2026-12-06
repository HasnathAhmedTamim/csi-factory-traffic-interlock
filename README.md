# CSI Smart Tech — Factory Floor Traffic & Bay Interlock System

Modular-monolith traffic interlock system: an Express + Prisma (PostgreSQL) backend that enforces signal safety
invariants, and a Next.js operator console that drives it through real API calls and SSE updates.

Built for the CSI Smart Tech technical assessment.

## Repository layout

```text
backend/    Express + TypeScript API, Prisma schema, Vitest/Supertest tests
frontend/   Next.js (App Router) + Tailwind CSS + shadcn/ui operator console
```

npm workspaces manage both apps from the repository root.

## Prerequisites

- Node.js 20.9+ (developed on 22.x) and npm 10+
- PostgreSQL 14+ (developed against Neon PostgreSQL 18)

## Setup

```bash
npm install

# Backend configuration: copy, then set DATABASE_URL and DIRECT_URL
cp backend/.env.example backend/.env

# Frontend configuration (optional; defaults to http://localhost:4000)
cp frontend/.env.example frontend/.env.local
```

- `DATABASE_URL`: connection used by the running API (a pooled Neon URL is fine).
- `DIRECT_URL`: non-pooled connection used by Prisma Migrate and the integration tests.
  Without a pooler, set it to the same value as `DATABASE_URL`.

Apply the migrations and seed the initial deployment (Junction A; the seed is idempotent):

```bash
npm run prisma:generate -w backend
npm run prisma:deploy -w backend
npm run db:seed -w backend
```

`.env` files are git-ignored; never commit real credentials.

## Running locally

```bash
npm run dev:backend    # API on http://localhost:4000  (health: GET /api/health)
npm run dev:frontend   # Operator console on http://localhost:3000
```

## Checks

```bash
npm test            # backend unit + integration tests (Vitest + Supertest)
npm run typecheck   # backend + frontend
npm run lint        # backend + frontend
npm run build       # production builds of both apps
```

Integration tests run against an isolated `test` schema on `DIRECT_URL` (created by `prisma migrate deploy`
on first run) and empty its tables between tests; they never touch the `public` schema.
Run only one group with `npm run test:unit -w backend` or `npm run test:integration -w backend`.
