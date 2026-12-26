export interface RecipeMacros {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
}

export interface RecipePortionComponent {
  item: string;
  amount: string;
}

/** What one serving looks like, so the per-serving macros match what's on the plate. */
export interface RecipePortion {
  size: string;
  components?: RecipePortionComponent[];
}

export interface RecipeInspiredBy {
  name: string;
  source: string;
  url?: string;
}

export interface Recipe {
  title: string;
  description: string;
  inspiredBy?: RecipeInspiredBy;
  prepTime: string;
  cookTime: string;
  servings: number;
  portion?: RecipePortion;
  difficulty: string;
  dateAdded?: string;
  tags: string[];
  ingredients: string[];
  instructions: string[];
  notes?: string;
  macros: RecipeMacros;
}

export type RecipeSource = 'repo' | 'local';

/** A recipe kept in this browser's local shelf (IndexedDB), keyed by its slug like a filename. */
export interface LocalShelfEntry {
  slug: string;
  recipe: Recipe;
  /** Pinned shelf recipes sort to the top of the list. */
  pinned: boolean;
  addedAt: string;
  updatedAt: string;
}

/** A recipe as the page shows it: bundled from data/recipes/ or from the local shelf. */
export interface ShelfRecipe extends Recipe {
  slug: string;
  source: RecipeSource;
  pinned?: boolean;
  /** A local recipe whose slug matches a bundled one, and so replaces it in the list. */
  overridesRepo?: boolean;
}
