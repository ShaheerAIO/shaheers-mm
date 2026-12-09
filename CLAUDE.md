# ShaheersMM (Menu Manager)

## Overview
A restaurant POS menu-management platform. Operators build menus (menus → categories → items), configure modifiers/options, set per-channel visibility and day/time availability, manage kitchen stations, and import/export everything via Excel. The deliverable is a Vite + React web app (`delightful-menu-craft/`) deployed to Vercel. Cloud storage and auth run on Supabase.

## Tech Stack
- **Web app**: TypeScript, React 18, Vite 5 (`@vitejs/plugin-react-swc`), React Router 6.
- **UI**: shadcn-ui (Radix primitives), Tailwind CSS 3, `lucide-react`, `next-themes` (defaults to dark), `sonner` toasts.
- **State**: Zustand (with `persist` to localStorage) — no Redux/Context for data.
- **Data/server**: Supabase (`@supabase/supabase-js`) for Postgres + Auth + Edge Functions; `@tanstack/react-query` is wired up but most data flows through Zustand.
- **Excel**: `xlsx` (SheetJS) for import/export.
- **Forms/validation**: `react-hook-form` + `zod`.
- **Deploy**: Vercel (root `vercel.json` builds the web app); a `Dockerfile`/`docker-compose.yml` exist for local dev only.

## Architecture
Two cooperating pieces:

1. **`delightful-menu-craft/` — the web app.** Single-page React app. All menu data lives in one Zustand store (`src/store/menuStore.ts`) persisted to `localStorage`, then synced to Supabase as one JSON-blob row per "workspace" (a menu build). `src/lib/workspaceSync.ts` handles autosave (~1.5s debounce), optimistic-concurrency version checks, and a tab-level edit lock (heartbeat + abandonment recovery) so only one editor mutates a workspace at a time. Auth (`src/contexts/AuthContext.tsx`) gates routes; roles are `admin` vs `member`.

2. **`delightful-menu-craft/supabase/` — backend.** `schema.sql` defines `workspaces`, `profiles` (roles), and `audit_log` with RLS + triggers. Edge Functions (Deno): user management (`set-role`, `remove-user`) and `get-signed-upload-url` (S3 presign for menu/category/item images). `create-user`, `set-password`, `invite-user` and `ai-enhance` are retired/deleted.

### Data model
Types live in `delightful-menu-craft/src/types/menu.ts` and mirror a multi-sheet Excel workbook: `Menu` → `Category` (nestable via `parentCategoryId`) → `Item`; `Modifier`/`ModifierOption` linked to items via `ItemModifier` join; `Station` (numeric id); `Tag`/`Allergen` via join tables. Visibility channels and grouping are centralized in `src/lib/visibility.ts` (`VISIBILITY_CHANNELS`); per-group day/time schedules are stored as `daySchedulesByGroup`.

## Key Files & Entry Points
- `delightful-menu-craft/src/main.tsx` — React entry.
- `delightful-menu-craft/src/App.tsx` — routing + providers; routes `/login`, `/workspaces`, `/team` (admin-only), `/` (builder, requires auth + loaded workspace).
- `delightful-menu-craft/src/pages/Index.tsx` — main builder shell (left icon nav / main content / right detail panel).
- `delightful-menu-craft/src/store/menuStore.ts` — single Zustand store (UI + data state), localStorage key `menu-manager-storage`, versioned migrations.
- `delightful-menu-craft/src/lib/workspaceSync.ts` — cloud sync, autosave, edit-lock logic.
- `delightful-menu-craft/src/lib/backend/` — the only code that talks to a server. `types.ts` is the `Backend` contract; `supabaseBackend.ts` implements it. Add server calls here, never by importing `@/lib/supabase` elsewhere.
- `delightful-menu-craft/aws/` — the in-progress move to AWS: Postgres schema, Supabase data migration, tests (`cd aws/db && npm test`) and the cutover runbook in `aws/README.md`.
- `delightful-menu-craft/src/lib/visibility.ts` — channel definitions (single source of truth).
- `delightful-menu-craft/src/lib/excelParser.ts` / `excelExporter.ts` — Excel import/export.
- `delightful-menu-craft/src/types/menu.ts` — all entity types.
- `delightful-menu-craft/supabase/schema.sql` + `supabase/README.md` — DB schema and full backend setup guide.
- `vercel.json` (root) — production build config; `delightful-menu-craft/CLAUDE.md` — deeper app-internals notes.

## Build / Run / Test
All web-app commands run from `delightful-menu-craft/` (scripts in its `package.json`):
```bash
cd delightful-menu-craft
npm install          # or: npm i
npm run dev          # Vite dev server on http://127.0.0.1:3000
npm run build        # production build (also serves as the type-check — clean output = no TS errors)
npm run build:dev    # development-mode build
npm run lint         # ESLint
npm run preview      # preview the production build
```
`npm test` runs the edit-lock suite (`src/lib/__tests__/editLock.test.ts`: real `workspaceSync` in simulated tabs against `aws/db/schema.sql` in PGlite, with fake timers). `npm run build` does not type-check (Vite strips types); run `npx tsc -p tsconfig.app.json --noEmit` for that.

Docker (local dev only; runs the dev server on port 8080):
```bash
cd delightful-menu-craft && docker compose up
```

Production build (Vercel, from repo root, per `vercel.json`):
`cd delightful-menu-craft && npm install && npm run build` → output `delightful-menu-craft/dist`.

Supabase Edge Functions (deploy from `delightful-menu-craft/`, requires Supabase CLI):
```bash
supabase functions deploy set-role
supabase functions deploy remove-user
supabase functions deploy get-signed-upload-url
```

## Conventions & Gotchas
- **Env vars** (`delightful-menu-craft/.env.local`, template in `.env.example`): only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. The anon key is safe to ship (RLS enforces access). **Never** put the `service_role` key or AWS credentials in client code — the S3 credentials live server-side as Supabase function secrets.
- **Single store**: both UI state (active tab, selected/editing IDs) and data state are in one Zustand store. It has a version counter with explicit migrations — bump the version and add a migration when a schema change needs backfilling.
- **Workspace = one JSON row**: each menu build is a single row in the `workspaces` table; the client autosaves ~1.5s after edits with an optimistic-concurrency version check. A tab-level lock (heartbeat ~8s, abandonment after 90s) prevents concurrent edits.
- **Path alias**: `@/` → `delightful-menu-craft/src/` (see `vite.config.ts` and `tsconfig`).
- **Visibility channels** are defined only in `src/lib/visibility.ts` — edit there when adding/renaming a channel; UI labels and parse helpers derive from it.
- **Auth is Microsoft 365 SSO** (Entra ID, single-tenant); there is no password login. Any `@aioapp.com` account is auto-provisioned as `member` on first sign-in; a before-user-created auth hook rejects every other domain. Roles (`admin`/`member`) live in `profiles`, are set from the in-app **Team** screen via the `set-role` function, and are not client-writable. Offboarding is done in Entra ID, not in the app.
- **Dev URL is `127.0.0.1:3000`** (not `localhost`).
- `lovable-tagger` runs only in dev mode (the project was scaffolded with Lovable).
- The web app's own `delightful-menu-craft/CLAUDE.md` has more detailed internals (store layout, dropdown/scheduling UI patterns); consult it before changing those areas.
- Sample data workbooks (`business-*-menu-data*.xlsx`) live in `delightful-menu-craft/` for testing Excel import.
