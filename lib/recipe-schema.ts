// Pure recipe schema helpers with no Node imports, so the browser can use them too
// (the local shelf validates pasted and dropped JSON with the same rules as data/recipes/).

import type { Recipe } from '../app/types';

export function generateRecipeSlug(title: string): string {
  return title.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number';

function describe(value: unknown): string {
  if (value === undefined) return 'missing';
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  const type = typeof value;
  return type === 'object' ? 'an object' : `a ${type}`;
}

function checkStringList(errors: string[], field: string, value: unknown, requireItems: boolean) {
  if (!Array.isArray(value)) {
    errors.push(`"${field}" must be a list of strings (it is ${describe(value)})`);
    return;
  }
  if (requireItems && value.length === 0) {
    errors.push(`"${field}" needs at least one entry`);
  }
  const badIndex = value.findIndex((entry) => !isString(entry));
  if (badIndex !== -1) {
    errors.push(`"${field}" entry ${badIndex + 1} must be a string (it is ${describe(value[badIndex])})`);
  }
}

/**
 * Returns a list of human-readable problems with a recipe object.
 * An empty list means the recipe is valid. Mirrors the schema in data/recipes/README.md.
 */
export function validateRecipe(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return [`a recipe must be a JSON object (it is ${describe(value)})`];
  }

  const recipe = value as Record<string, unknown>;
  const errors: string[] = [];

  for (const field of ['title', 'description', 'prepTime', 'cookTime', 'difficulty'] as const) {
    if (!isString(recipe[field])) {
      errors.push(`"${field}" must be a string (it is ${describe(recipe[field])})`);
    }
  }

  if (!isNumber(recipe.servings)) {
    errors.push(`"servings" must be a number (it is ${describe(recipe.servings)})`);
  }

  if (recipe.portion !== undefined) {
    const portion = recipe.portion as { size?: unknown; components?: unknown } | null;
    if (!portion || typeof portion !== 'object' || Array.isArray(portion)) {
      errors.push(`"portion" must be an object with a "size" string (it is ${describe(recipe.portion)})`);
    } else {
      if (!isString(portion.size)) {
        errors.push(`"portion.size" must be a string (it is ${describe(portion.size)})`);
      }
      if (portion.components !== undefined) {
        const components = portion.components;
        const componentsOk = Array.isArray(components) && components.every((component) =>
          typeof component === 'object' &&
          component !== null &&
          isString((component as { item?: unknown }).item) &&
          isString((component as { amount?: unknown }).amount));
        if (!componentsOk) {
          errors.push('"portion.components" must be a list of { "item": string, "amount": string }');
        }
      }
    }
  }

  if (recipe.dateAdded !== undefined && !isString(recipe.dateAdded)) {
    errors.push(`"dateAdded" must be a string like "2026-12-25" (it is ${describe(recipe.dateAdded)})`);
  }

  checkStringList(errors, 'tags', recipe.tags, false);
  checkStringList(errors, 'ingredients', recipe.ingredients, true);
  checkStringList(errors, 'instructions', recipe.instructions, true);

  if (recipe.notes !== undefined && !isString(recipe.notes)) {
    errors.push(`"notes" must be a string (it is ${describe(recipe.notes)})`);
  }

  if (recipe.inspiredBy !== undefined) {
    const inspiredBy = recipe.inspiredBy as { name?: unknown; source?: unknown; url?: unknown } | null;
    const ok = typeof inspiredBy === 'object' &&
      inspiredBy !== null &&
      isString(inspiredBy.name) &&
      isString(inspiredBy.source) &&
      (inspiredBy.url === undefined || isString(inspiredBy.url));
    if (!ok) {
      errors.push('"inspiredBy" must be { "name": string, "source": string, "url"?: string }');
    }
  }

  const macros = recipe.macros as Record<string, unknown> | undefined | null;
  if (!macros || typeof macros !== 'object') {
    errors.push(`"macros" must be an object with calories, protein, carbs and fat numbers (it is ${describe(recipe.macros)})`);
  } else {
    for (const field of ['calories', 'protein', 'carbs', 'fat'] as const) {
      if (!isNumber(macros[field])) {
        errors.push(`"macros.${field}" must be a number (it is ${describe(macros[field])})`);
      }
    }
  }

  return errors;
}

export function isValidRecipe(value: unknown): value is Recipe {
  return validateRecipe(value).length === 0;
}
