// Guards the local shelf's saved formats across app updates.
//
// People keep shelf recipes in their browser (IndexedDB) and in backup files they exported.
// Neither lives in this repo, so a change here can't fix data that's already out there.
// These tests fail when a change would stop old data from loading. If one fails because you
// changed a format on purpose, keep reading the old format (add a migration for IndexedDB, or
// keep parsing the old bundle version), add a fixture for the new version, and only then
// update the pinned values below.

import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

import type { LocalShelfEntry } from '../app/types';
import {
  SHELF_BUNDLE_FORMAT,
  SHELF_BUNDLE_VERSION,
  buildShelfBundle,
  mergeShelfRecipes,
  parseShelfInput,
  planShelfImport,
} from '../lib/local-shelf';
import { SHELF_DB_NAME, SHELF_DB_VERSION, SHELF_KEY_PATH, SHELF_STORE } from '../lib/local-shelf-db';
import { generateRecipeSlug, validateRecipe } from '../lib/recipe-schema';

const fixturesDir = path.join(process.cwd(), 'test', 'fixtures');
const readFixture = (name: string) => fs.readFileSync(path.join(fixturesDir, name), 'utf8');

describe('pinned storage settings', () => {
  it('keeps the IndexedDB location of saved shelves unchanged', () => {
    // Changing these without a migration makes every existing shelf look empty.
    expect({ SHELF_DB_NAME, SHELF_DB_VERSION, SHELF_STORE, SHELF_KEY_PATH }).toEqual({
      SHELF_DB_NAME: 'mealstorm-grimoire',
      SHELF_DB_VERSION: 1,
      SHELF_STORE: 'shelf',
      SHELF_KEY_PATH: 'slug',
    });
  });

  it('keeps the backup file format identifier unchanged', () => {
    expect({ SHELF_BUNDLE_FORMAT, SHELF_BUNDLE_VERSION }).toEqual({
      SHELF_BUNDLE_FORMAT: 'mealstorm-grimoire-shelf',
      SHELF_BUNDLE_VERSION: 1,
    });
  });

  it('keeps slugs, the shelf key, stable for existing titles', () => {
    expect(generateRecipeSlug('Herb Roasted Turkey Breast')).toBe('herb-roasted-turkey-breast');
    expect(generateRecipeSlug("Mom's Stuffing (Gluten-Free!)")).toBe('mom-s-stuffing-gluten-free');
  });
});

describe('every saved backup version still restores', () => {
  const backups = fs.readdirSync(fixturesDir).filter((file) => /^local-shelf-backup-v\d+\.json$/.test(file));

  it('has at least the v1 backup fixture', () => {
    expect(backups).toContain('local-shelf-backup-v1.json');
  });

  for (const file of backups) {
    it(`restores ${file} with all recipes and pins`, () => {
      const raw = JSON.parse(readFixture(file)) as { pinned: string[]; recipes: unknown[] };
      const result = parseShelfInput(readFixture(file));

      expect(result.rejected).toEqual([]);
      expect(result.accepted).toHaveLength(raw.recipes.length);
      expect(result.accepted.filter((r) => r.pinned).map((r) => r.slug).sort()).toEqual([...raw.pinned].sort());
    });
  }
});

describe('v1 backup round trip', () => {
  it('exports what it restores, so a backup of a restored shelf is the same backup', () => {
    const original = JSON.parse(readFixture('local-shelf-backup-v1.json'));
    const plan = planShelfImport([], parseShelfInput(readFixture('local-shelf-backup-v1.json')).accepted, new Date('2026-12-26T06:00:00.000Z'));
    const reexported = buildShelfBundle(plan.entries, new Date(original.exportedAt));

    expect(reexported.format).toBe(original.format);
    expect(reexported.version).toBe(original.version);
    expect(reexported.pinned).toEqual(original.pinned);
    expect(reexported.recipes).toEqual(original.recipes);
  });

  it('keeps optional recipe fields (portion, inspiredBy, notes) through the round trip', () => {
    const accepted = parseShelfInput(readFixture('local-shelf-backup-v1.json')).accepted;
    const turkey = accepted.find((r) => r.slug === 'herb-roasted-turkey-breast')!.recipe;
    expect(turkey.portion?.components).toHaveLength(1);
    expect(turkey.inspiredBy?.url).toBe('https://example.com/turkey');
    expect(turkey.notes).toBe('Rest it before slicing.');
  });
});

describe('v1 entry as stored in IndexedDB', () => {
  const entry = JSON.parse(readFixture('local-shelf-entry-v1.json')) as LocalShelfEntry;

  it('still has a valid recipe and a slug that matches its title', () => {
    expect(validateRecipe(entry.recipe)).toEqual([]);
    expect(entry.slug).toBe(generateRecipeSlug(entry.recipe.title));
  });

  it('still shows in the list as a pinned local recipe', () => {
    const merged = mergeShelfRecipes([], [entry]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ slug: 'cranberry-sauce', source: 'local', pinned: true });
  });

  it('keeps its pin and added date when the same recipe is imported again', () => {
    const plan = planShelfImport([entry], parseShelfInput(JSON.stringify(entry.recipe)).accepted, new Date('2026-12-27T00:00:00.000Z'));
    expect(plan.entries[0]).toMatchObject({ pinned: true, addedAt: entry.addedAt });
  });
});
