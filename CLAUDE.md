# CLAUDE.md

## Project Overview

Mealstorm Grimoire — a standalone recipe browser PWA built with Next.js 15, React 19, TypeScript, and Tailwind CSS v4. Migrated from the `/recipes` feature of the `uymai/home` personal homepage repo.

## Commands

```bash
npm run dev        # Start dev server (Turbopack)
npm run build      # Run tests then build
npm run test       # Run Vitest tests (also runs before build)
npm run test:watch # Watch mode tests
npm run lint       # ESLint
```

## Architecture

- `app/page.tsx` — the recipe browser: search, tag filtering, "Recipe of the Moment", card grid, detail modal, pin-for-cooking queue, Screen Wake Lock.
- `app/types.ts` — `Recipe`, `RecipeMacros`, `RecipePortion`, `RecipeInspiredBy` interfaces. `portion` describes one serving (and each component's amount for bowls/plates) so the per-serving macros match what's served.
- `app/api/recipes/route.ts` — API route serving all recipes as JSON (no filtering/business logic — that belongs in the client).
- `app/components/` — `Header`, `Footer`, `ServiceWorkerRegister`, `LocalShelfPanel`.
- `lib/recipes.ts` — recipe loader (`loadRecipesFromDirectory`, Node only). Re-exports the schema helpers.
- `lib/recipe-schema.ts` — `validateRecipe` (readable error list), `isValidRecipe`, `generateRecipeSlug`. No Node imports, so the browser uses it too; keep schema changes here.
- `lib/local-shelf.ts` — pure local-shelf logic: parse pasted/dropped JSON (one recipe, a list, or a shelf backup bundle), plan imports, merge shelf recipes with bundled ones (same slug replaces the bundled recipe), pinned-first ordering, export bundle. Tested in `test/local-shelf.test.ts`.
- `lib/local-shelf-db.ts` — IndexedDB storage for the shelf (db `mealstorm-grimoire`, store `shelf`, keyed by slug) and `navigator.storage.persist()`.
- `test/local-shelf-format.test.ts` + `test/fixtures/local-shelf-*` — pin the shelf's saved formats (IndexedDB name/version/store/key, backup bundle format, slugs). People's shelves and backups live outside the repo, so if you change a format, keep reading the old one (migration in `onupgradeneeded`, or parse the old bundle version), add a new `local-shelf-backup-vN.json` fixture, and never delete old fixtures.
- `app/components/LocalShelfPanel.tsx` — the local shelf panel (paste, files, export, list with pin/remove/download). Drag-and-drop is wired in `app/page.tsx`.
- `data/recipes/*.json` — recipe data, source of truth. See `data/recipes/README.md` for schema and tags.
- `public/manifest.json`, `public/sw.js` — PWA manifest and hand-rolled service worker (stale-while-revalidate for `/api/recipes`, network-first for navigations, cache-first for static assets/icons).
- `test/` — Vitest tests for the recipe loader/validator.
- `skills/recipe-dev/` — Claude Code skill for the recipe contribution workflow; use it when adding recipes or changing the schema.

## Testing

Tests use Vitest. Run `npm test` before committing. The `prebuild` script runs tests automatically.

## PWA notes

The service worker (`public/sw.js`) is registered client-side via `app/components/ServiceWorkerRegister.tsx`. It precaches the app shell (`/`, manifest, icons) on install and keeps `/api/recipes` fresh with a stale-while-revalidate strategy, so the recipe list remains browsable offline after a first visit. Bump `CACHE_VERSION` in `sw.js` when the cached asset set changes, so old caches get cleaned up on activate.
