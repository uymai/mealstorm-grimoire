import { describe, expect, it } from 'vitest';

import type { LocalShelfEntry, Recipe } from '../app/types';
import {
  SHELF_BUNDLE_FORMAT,
  buildShelfBundle,
  mergeShelfRecipes,
  parseShelfInput,
  pinnedFirst,
  planShelfImport,
  recipeFilename,
  shelfBundleFilename,
} from '../lib/local-shelf';
import { validateRecipe } from '../lib/recipe-schema';

const recipe = (title: string, extra: Partial<Recipe> = {}): Recipe => ({
  title,
  description: `${title} description`,
  prepTime: '10 minutes',
  cookTime: '20 minutes',
  servings: 4,
  difficulty: 'Easy',
  tags: ['dinner'],
  ingredients: ['1 thing'],
  instructions: ['Do the thing'],
  macros: { calories: 100, protein: 5, carbs: 10, fat: 2 },
  ...extra,
});

const entry = (title: string, extra: Partial<LocalShelfEntry> = {}): LocalShelfEntry => ({
  slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
  recipe: recipe(title),
  pinned: false,
  addedAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
  ...extra,
});

describe('validateRecipe', () => {
  it('returns no errors for a valid recipe', () => {
    expect(validateRecipe(recipe('Roast Turkey'))).toEqual([]);
  });

  it('names each missing or wrong field', () => {
    const errors = validateRecipe({ title: 'Gravy', servings: '4', ingredients: [], instructions: ['Stir'] });
    expect(errors).toContain('"description" must be a string (it is missing)');
    expect(errors).toContain('"servings" must be a number (it is a string)');
    expect(errors).toContain('"ingredients" needs at least one entry');
    expect(errors.some((error) => error.startsWith('"macros"'))).toBe(true);
  });

  it('explains when ingredients are objects instead of strings', () => {
    const errors = validateRecipe(recipe('Chutney', { ingredients: [{ item: 'apples' }] as unknown as string[] }));
    expect(errors).toEqual(['"ingredients" entry 1 must be a string (it is an object)']);
  });

  it('rejects null macros without throwing', () => {
    expect(validateRecipe({ ...recipe('Stuffing'), macros: null })).toHaveLength(1);
  });
});

describe('parseShelfInput', () => {
  it('accepts a single recipe object', () => {
    const result = parseShelfInput(JSON.stringify(recipe('Roast Turkey')));
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0].slug).toBe('roast-turkey');
    expect(result.accepted[0].pinned).toBeUndefined();
  });

  it('accepts an array of recipes and reports the bad ones', () => {
    const result = parseShelfInput(JSON.stringify([recipe('Gravy'), { title: 'Broken' }, recipe('Cranberry Sauce')]));
    expect(result.accepted.map((r) => r.slug)).toEqual(['gravy', 'cranberry-sauce']);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].label).toBe('Recipe 2 ("Broken")');
  });

  it('reports invalid JSON with the source name', () => {
    const result = parseShelfInput('{ not json', 'turkey.json');
    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].label).toBe('turkey.json: Not valid JSON');
  });

  it('keeps the last of two recipes with the same title', () => {
    const result = parseShelfInput(JSON.stringify([recipe('Gravy', { servings: 2 }), recipe('Gravy', { servings: 8 })]));
    expect(result.accepted).toHaveLength(1);
    expect(result.accepted[0].recipe.servings).toBe(8);
  });

  it('rejects a title with no letters or numbers', () => {
    const result = parseShelfInput(JSON.stringify(recipe('!!!')));
    expect(result.accepted).toEqual([]);
    expect(result.rejected[0].errors[0]).toMatch(/letter or number/);
  });

  it('restores pins from a shelf bundle', () => {
    const bundle = buildShelfBundle([entry('Gravy', { pinned: true }), entry('Stuffing')]);
    const result = parseShelfInput(JSON.stringify(bundle));
    expect(result.accepted.map((r) => [r.slug, r.pinned])).toEqual([['gravy', true], ['stuffing', false]]);
  });

  it('reports an empty list', () => {
    expect(parseShelfInput('[]').rejected[0].label).toBe('Nothing to add');
  });
});

describe('planShelfImport', () => {
  const now = new Date('2026-12-26T12:00:00.000Z');

  it('adds new recipes unpinned', () => {
    const plan = planShelfImport([], parseShelfInput(JSON.stringify(recipe('Gravy'))).accepted, now);
    expect(plan.added).toEqual(['Gravy']);
    expect(plan.entries[0]).toMatchObject({ slug: 'gravy', pinned: false, addedAt: now.toISOString() });
  });

  it('updates an existing recipe and keeps its pin and added date', () => {
    const existing = [entry('Gravy', { pinned: true })];
    const plan = planShelfImport(existing, parseShelfInput(JSON.stringify(recipe('Gravy', { servings: 6 }))).accepted, now);
    expect(plan.updated).toEqual(['Gravy']);
    expect(plan.entries[0]).toMatchObject({ pinned: true, addedAt: existing[0].addedAt, updatedAt: now.toISOString() });
    expect(plan.entries[0].recipe.servings).toBe(6);
  });

  it('uses the pin recorded in a bundle over the existing one', () => {
    const existing = [entry('Gravy', { pinned: true })];
    const bundle = buildShelfBundle([entry('Gravy', { pinned: false })]);
    const plan = planShelfImport(existing, parseShelfInput(JSON.stringify(bundle)).accepted, now);
    expect(plan.entries[0].pinned).toBe(false);
  });
});

describe('mergeShelfRecipes', () => {
  it('marks bundled recipes as repo and appends shelf recipes newest first', () => {
    const merged = mergeShelfRecipes(
      [{ ...recipe('Bang Bang Tenders'), slug: 'bang-bang-tenders' }],
      [entry('Gravy', { addedAt: '2026-12-20T00:00:00.000Z' }), entry('Stuffing', { addedAt: '2026-12-24T00:00:00.000Z' })],
    );
    expect(merged.map((r) => [r.slug, r.source])).toEqual([
      ['bang-bang-tenders', 'repo'],
      ['stuffing', 'local'],
      ['gravy', 'local'],
    ]);
  });

  it('lets a shelf recipe replace the bundled recipe with the same slug, in place', () => {
    const merged = mergeShelfRecipes(
      [recipe('Apple Chutney'), recipe('Gravy', { servings: 4 })],
      [{ ...entry('Gravy'), recipe: recipe('Gravy', { servings: 10 }) }],
    );
    expect(merged).toHaveLength(2);
    expect(merged[1]).toMatchObject({ slug: 'gravy', source: 'local', overridesRepo: true, servings: 10 });
  });

  it('works out slugs for bundled recipes that lack one', () => {
    expect(mergeShelfRecipes([recipe('Apple Chutney')], [])[0].slug).toBe('apple-chutney');
  });
});

describe('pinnedFirst', () => {
  it('moves pinned recipes to the front and keeps order otherwise', () => {
    const list = [{ id: 1 }, { id: 2, pinned: true }, { id: 3 }, { id: 4, pinned: true }];
    expect(pinnedFirst(list).map((r) => r.id)).toEqual([2, 4, 1, 3]);
  });
});

describe('buildShelfBundle', () => {
  it('records the format, the pins and the plain recipes, oldest first', () => {
    const bundle = buildShelfBundle(
      [entry('Stuffing', { addedAt: '2026-12-24T00:00:00.000Z', pinned: true }), entry('Gravy')],
      new Date('2026-12-26T00:00:00.000Z'),
    );
    expect(bundle.format).toBe(SHELF_BUNDLE_FORMAT);
    expect(bundle.pinned).toEqual(['stuffing']);
    expect(bundle.recipes.map((r) => r.title)).toEqual(['Gravy', 'Stuffing']);
    expect(bundle.recipes[0]).not.toHaveProperty('slug');
  });
});

describe('file names', () => {
  it('names the backup by date', () => {
    expect(shelfBundleFilename(new Date('2026-12-26T05:00:00.000Z'))).toBe('grimoire-local-shelf-2026-12-26.json');
  });

  it('names a single recipe in the data/recipes convention', () => {
    expect(recipeFilename('roast-turkey-breast')).toBe('roast.turkey.breast.json');
  });
});
