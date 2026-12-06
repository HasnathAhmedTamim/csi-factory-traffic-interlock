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
- PostgreSQL 14+ (developed on 18)

## Setup

```bash
npm install

# Backend configuration: copy, then edit DATABASE_URL with your local credentials
cp backend/.env.example backend/.env

# Frontend configuration (optional; defaults to http://localhost:4000)
cp frontend/.env.example frontend/.env.local
```

Create the database named in `DATABASE_URL` (for example `createdb -U postgres csi_traffic`), then generate the Prisma client:

```bash
npm run prisma:generate -w backend
```

`.env` files are git-ignored; never commit real credentials.

## Running locally

```bash
npm run dev:backend    # API on http://localhost:4000  (health: GET /api/health)
npm run dev:frontend   # Operator console on http://localhost:3000
```

## Checks

```bash
npm test            # backend unit + API tests (Vitest + Supertest)
npm run typecheck   # backend + frontend
npm run lint        # backend + frontend
npm run build       # production builds of both apps
```
