// Pure helpers for the local recipe shelf: parsing pasted or dropped JSON, merging
// shelf recipes with the bundled ones, and building the export bundle.
// No browser or Node APIs here, so it's all unit-tested in test/local-shelf.test.ts.

import type { LocalShelfEntry, Recipe, ShelfRecipe } from '../app/types';
import { generateRecipeSlug, validateRecipe } from './recipe-schema';

export const SHELF_BUNDLE_FORMAT = 'mealstorm-grimoire-shelf';
export const SHELF_BUNDLE_VERSION = 1;

export interface ShelfBundle {
  format: typeof SHELF_BUNDLE_FORMAT;
  version: number;
  exportedAt: string;
  /** Slugs of pinned recipes. */
  pinned: string[];
  recipes: Recipe[];
}

export interface AcceptedRecipe {
  slug: string;
  recipe: Recipe;
  /** Set when the input was a shelf bundle, which records pins. */
  pinned?: boolean;
}

export interface RejectedRecipe {
  label: string;
  errors: string[];
}

export interface ParsedShelfInput {
  accepted: AcceptedRecipe[];
  rejected: RejectedRecipe[];
}

function labelFor(item: unknown, index: number, total: number): string {
  const title = item && typeof item === 'object' ? (item as { title?: unknown }).title : undefined;
  if (typeof title === 'string' && title.trim()) {
    return total > 1 ? `Recipe ${index + 1} ("${title}")` : `"${title}"`;
  }
  return total > 1 ? `Recipe ${index + 1}` : 'The recipe';
}

function isBundle(value: unknown): value is Partial<ShelfBundle> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) &&
    (value as { format?: unknown }).format === SHELF_BUNDLE_FORMAT;
}

/**
 * Parses text that holds one recipe object, an array of recipes, or a shelf export bundle.
 * Every recipe is checked against the same schema as data/recipes/.
 */
export function parseShelfInput(text: string, sourceName?: string): ParsedShelfInput {
  const prefix = sourceName ? `${sourceName}: ` : '';
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { accepted: [], rejected: [{ label: `${prefix}Not valid JSON`, errors: [message] }] };
  }

  let items: unknown[];
  let bundlePins: Set<string> | null = null;

  if (isBundle(parsed)) {
    if (!Array.isArray(parsed.recipes)) {
      return { accepted: [], rejected: [{ label: `${prefix}Shelf backup`, errors: ['"recipes" must be a list'] }] };
    }
    items = parsed.recipes;
    bundlePins = new Set(Array.isArray(parsed.pinned) ? parsed.pinned.filter((slug): slug is string => typeof slug === 'string') : []);
  } else if (Array.isArray(parsed)) {
    items = parsed;
  } else {
    items = [parsed];
  }

  if (items.length === 0) {
    return { accepted: [], rejected: [{ label: `${prefix}Nothing to add`, errors: ['the JSON holds no recipes'] }] };
  }

  const bySlug = new Map<string, AcceptedRecipe>();
  const rejected: RejectedRecipe[] = [];

  items.forEach((item, index) => {
    const label = `${prefix}${labelFor(item, index, items.length)}`;
    const errors = validateRecipe(item);
    if (errors.length > 0) {
      rejected.push({ label, errors });
      return;
    }
    const recipe = item as Recipe;
    const slug = generateRecipeSlug(recipe.title);
    if (!slug) {
      rejected.push({ label, errors: ['"title" needs at least one letter or number'] });
      return;
    }
    // A later recipe with the same title replaces an earlier one in the same input.
    bySlug.delete(slug);
    bySlug.set(slug, {
      slug,
      recipe,
      ...(bundlePins ? { pinned: bundlePins.has(slug) } : {}),
    });
  });

  return { accepted: Array.from(bySlug.values()), rejected };
}

export interface ShelfImportPlan {
  entries: LocalShelfEntry[];
  added: string[];
  updated: string[];
}

/** Works out the shelf entries to write for accepted recipes, keeping existing pins and added dates. */
export function planShelfImport(existing: LocalShelfEntry[], accepted: AcceptedRecipe[], now: Date = new Date()): ShelfImportPlan {
  const existingBySlug = new Map(existing.map((entry) => [entry.slug, entry]));
  const stamp = now.toISOString();
  const added: string[] = [];
  const updated: string[] = [];

  const entries = accepted.map(({ slug, recipe, pinned }) => {
    const previous = existingBySlug.get(slug);
    (previous ? updated : added).push(recipe.title);
    return {
      slug,
      recipe,
      pinned: pinned ?? previous?.pinned ?? false,
      addedAt: previous?.addedAt ?? stamp,
      updatedAt: stamp,
    };
  });

  return { entries, added, updated };
}

/**
 * Merges bundled recipes with shelf recipes into one list. A shelf recipe with the same slug
 * as a bundled one takes its place; other shelf recipes follow, newest added first.
 */
export function mergeShelfRecipes(repo: (Recipe & { slug?: string })[], shelf: LocalShelfEntry[]): ShelfRecipe[] {
  const shelfBySlug = new Map(shelf.map((entry) => [entry.slug, entry]));
  const used = new Set<string>();

  const merged: ShelfRecipe[] = repo.map((recipe) => {
    const slug = recipe.slug ?? generateRecipeSlug(recipe.title);
    const local = shelfBySlug.get(slug);
    if (local) {
      used.add(slug);
      return { ...local.recipe, slug, source: 'local', pinned: local.pinned, overridesRepo: true };
    }
    return { ...recipe, slug, source: 'repo' };
  });

  const localOnly = shelf
    .filter((entry) => !used.has(entry.slug))
    .sort((a, b) => b.addedAt.localeCompare(a.addedAt))
    .map((entry): ShelfRecipe => ({ ...entry.recipe, slug: entry.slug, source: 'local', pinned: entry.pinned }));

  return [...merged, ...localOnly];
}

/** Moves pinned recipes to the front, keeping the order within each group. */
export function pinnedFirst<T extends { pinned?: boolean }>(recipes: T[]): T[] {
  return [...recipes.filter((recipe) => recipe.pinned), ...recipes.filter((recipe) => !recipe.pinned)];
}

export function buildShelfBundle(entries: LocalShelfEntry[], now: Date = new Date()): ShelfBundle {
  const sorted = [...entries].sort((a, b) => a.addedAt.localeCompare(b.addedAt));
  return {
    format: SHELF_BUNDLE_FORMAT,
    version: SHELF_BUNDLE_VERSION,
    exportedAt: now.toISOString(),
    pinned: sorted.filter((entry) => entry.pinned).map((entry) => entry.slug),
    recipes: sorted.map((entry) => entry.recipe),
  };
}

export function shelfBundleFilename(now: Date = new Date()): string {
  return `grimoire-local-shelf-${now.toISOString().slice(0, 10)}.json`;
}

/** File name in the data/recipes/ convention (lowercase, dot-separated), for committing a recipe later. */
export function recipeFilename(slug: string): string {
  return `${slug.replace(/-/g, '.')}.json`;
}
