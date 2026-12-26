import fs from 'fs';
import path from 'path';

import type { Recipe } from '../app/types';
import { validateRecipe } from './recipe-schema';

// The schema helpers live in recipe-schema.ts (no Node imports) so the browser's
// local shelf can validate with the same rules. Re-exported here for existing callers.
export { generateRecipeSlug, isValidRecipe, validateRecipe } from './recipe-schema';

export function loadRecipesFromDirectory(recipesDir: string): Recipe[] {
  if (!fs.existsSync(recipesDir)) {
    return [];
  }

  const files = fs.readdirSync(recipesDir).filter((file) => file.endsWith('.json') && file !== 'index.json');

  return files.map((file) => {
    const filePath = path.join(recipesDir, file);
    const fileContent = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(fileContent) as unknown;

    const errors = validateRecipe(parsed);
    if (errors.length > 0) {
      throw new Error(`Invalid recipe schema in ${file}: ${errors.join('; ')}`);
    }

    return parsed as Recipe;
  });
}
