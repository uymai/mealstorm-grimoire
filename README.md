# Mealstorm Grimoire

A collection of recipes to help me keep my stuff together — an installable, offline-capable recipe browser built with Next.js.

Migrated from the recipes feature of [uymai/home](https://github.com/uymai/home).

## Features

- Search and tag-filter across all recipes
- "Recipe of the Moment" spotlight
- Full-screen recipe detail view with a pinned "cook mode" queue
- Screen Wake Lock while a recipe is open, so the screen doesn't sleep mid-cook
- Copy recipe as Markdown or copy a shareable link (`/?recipe=<slug>`)
- Installable PWA with offline support (service worker caches the app shell and recipe data)
- Local shelf: keep recipe JSON in this browser (IndexedDB) instead of the repo. Paste it, pick files, or drop `.json` files on the page; shelf recipes show with a Local badge, can be pinned to the top, and can be exported and restored as one backup file

## Commands

```bash
npm install         # Install dependencies
npm run dev          # Start dev server (Turbopack)
npm run build        # Run tests then build for production
npm run start         # Start production server
npm run test          # Run Vitest tests (also runs before build)
npm run test:watch    # Watch mode tests
npm run lint           # ESLint
```

## Architecture

- `app/page.tsx` — the recipe browser (search, filtering, detail modal, cook-mode queue)
- `app/api/recipes/route.ts` — API route serving all recipes as JSON
- `lib/recipes.ts` — recipe loader (Node); re-exports the schema helpers
- `lib/recipe-schema.ts` — schema validator with readable errors, shared by the loader and the browser
- `lib/local-shelf.ts`, `lib/local-shelf-db.ts` — local shelf parsing/merging/export, and its IndexedDB storage
- `app/components/LocalShelfPanel.tsx` — the local shelf panel
- `data/recipes/*.json` — recipe data, one file per recipe (source of truth)
- `public/manifest.json`, `public/sw.js` — PWA manifest and service worker
- `test/` — Vitest tests for the recipe loader/validator
- `skills/recipe-dev/` — Claude Code skill documenting the recipe contribution workflow

## Adding a recipe

See `data/recipes/README.md` for the JSON schema and tag vocabulary, or use the `recipe-dev` Claude Code skill.

To try a recipe without committing it, add it to the local shelf instead (same JSON shape). The shelf lives only in that browser, so use **Export backup** now and then. A shelf recipe's **Download JSON** button saves it with a `data/recipes/` style file name, ready to commit later.
