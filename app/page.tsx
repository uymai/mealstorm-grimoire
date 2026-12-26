'use client';

import { useState, useEffect, useMemo, Suspense, useRef, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import Header from './components/Header';
import Footer from './components/Footer';
import LocalShelfPanel, { type ShelfImportResult } from './components/LocalShelfPanel';
import type { LocalShelfEntry, Recipe, ShelfRecipe } from './types';
import { generateRecipeSlug } from '../lib/recipe-schema';
import {
  buildShelfBundle,
  mergeShelfRecipes,
  parseShelfInput,
  pinnedFirst,
  planShelfImport,
  recipeFilename,
  shelfBundleFilename,
} from '../lib/local-shelf';
import {
  deleteShelfEntry,
  getPersistState,
  getShelfEntries,
  isShelfSupported,
  putShelfEntries,
  requestPersistentStorage,
  type PersistState,
} from '../lib/local-shelf-db';

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type WakeLockSentinelLike = {
  addEventListener?: (type: 'release', listener: () => void) => void;
  onrelease?: (() => void) | null;
  release?: () => Promise<void>;
};

type NavigatorWithWakeLock = Navigator & {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
};

function RecipesContent() {
  const searchParams = useSearchParams();
  const [repoRecipes, setRepoRecipes] = useState<(Recipe & { slug?: string })[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTag, setSelectedTag] = useState('');
  const [sortOrder, setSortOrder] = useState<'default' | 'newest' | 'oldest' | 'title'>('default');
  const [showLimit, setShowLimit] = useState<'all' | '10' | '20' | '50'>('all');
  const [localOnly, setLocalOnly] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [selectedRecipe, setSelectedRecipe] = useState<ShelfRecipe | null>(null);

  // Local shelf: recipes kept in this browser's IndexedDB, merged with the bundled ones
  const [shelfEntries, setShelfEntries] = useState<LocalShelfEntry[]>([]);
  const [shelfSupported, setShelfSupported] = useState(true);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [shelfResult, setShelfResult] = useState<ShelfImportResult | null>(null);
  const [persistState, setPersistState] = useState<PersistState | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const dragDepth = useRef(0);

  const recipes = useMemo(() => mergeShelfRecipes(repoRecipes, shelfEntries), [repoRecipes, shelfEntries]);
  const repoSlugs = useMemo(
    () => new Set(repoRecipes.map((recipe) => recipe.slug ?? generateRecipeSlug(recipe.title))),
    [repoRecipes],
  );
  const shelfBySlug = useMemo(() => new Map(shelfEntries.map((entry) => [entry.slug, entry])), [shelfEntries]);

  // Pinned recipes for cook mode
  const [pinnedRecipes, setPinnedRecipes] = useState<ShelfRecipe[]>([]);
  const touchStartX = useRef<number>(0);
  const [animPhase, setAnimPhase] = useState<'idle' | 'exit' | 'enter'>('idle');
  const [animDir, setAnimDir] = useState<'left' | 'right'>('left');

  // Screen Wake Lock state
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  // wakeLockActive reflects the actual acquired state; stayOnEnabled is the user's intent
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [stayOnEnabled, setStayOnEnabled] = useState(false);
  const [wakeLockSupported, setWakeLockSupported] = useState(false);

  const requestWakeLock = useCallback(async () => {
    if (!wakeLockSupported || wakeLockRef.current) return;
    try {
      // Wake Lock can only be acquired while the document is visible
      if (document.visibilityState !== 'visible') return;
      const sentinel = await (navigator as NavigatorWithWakeLock).wakeLock?.request('screen');
      if (!sentinel) {
        return;
      }
      wakeLockRef.current = sentinel;
      setWakeLockActive(true);
      // When released (by system or manual), update state
      const onRelease = () => {
        wakeLockRef.current = null;
        setWakeLockActive(false);
        // Do NOT change stayOnEnabled here; if user wanted it, we'll re-acquire on visibility
      };
      // Support both listener styles across browsers
      sentinel.addEventListener?.('release', onRelease);
      sentinel.onrelease = onRelease;
    } catch (err) {
      console.error('Failed to acquire wake lock:', err);
      // Keep state in sync
      wakeLockRef.current = null;
      setWakeLockActive(false);
      // Visible feedback for users if their browser blocks it
      // Avoid blocking alert as it may disrupt user gesture; fall back to subtle console error
    }
  }, [wakeLockSupported]);

  useEffect(() => {
    // Load recipes from the data directory
    const loadRecipes = async () => {
      try {
        const response = await fetch('/api/recipes');
        if (response.ok) {
          const data = await response.json();
          setRepoRecipes(data);
        }
      } catch (error) {
        console.error('Error loading recipes:', error);
      } finally {
        setIsLoading(false);
      }
    };

    const loadShelf = async () => {
      if (!isShelfSupported()) {
        setShelfSupported(false);
        return;
      }
      try {
        setShelfEntries(await getShelfEntries());
        setPersistState(await getPersistState());
      } catch (error) {
        console.error('Error loading local shelf:', error);
        setShelfSupported(false);
      }
    };

    loadRecipes();
    loadShelf();
  }, []);

  const importToShelf = useCallback(async (inputs: { text: string; name?: string }[]) => {
    const parsed = inputs.map(({ text, name }) => parseShelfInput(text, inputs.length > 1 ? name : undefined));
    const accepted = parsed.flatMap((result) => result.accepted);
    const rejected = parsed.flatMap((result) => result.rejected);
    setShelfOpen(true);

    if (accepted.length === 0) {
      setShelfResult({ added: [], updated: [], overrides: [], rejected });
      return false;
    }

    try {
      // Read fresh so a second tab's changes aren't lost
      const existing = await getShelfEntries();
      const plan = planShelfImport(existing, accepted);
      await putShelfEntries(plan.entries);
      setShelfEntries(await getShelfEntries());
      setPersistState(await requestPersistentStorage());
      setShelfResult({
        added: plan.added,
        updated: plan.updated,
        overrides: plan.entries.filter((entry) => repoSlugs.has(entry.slug)).map((entry) => entry.recipe.title),
        rejected,
      });
      return rejected.length === 0;
    } catch (error) {
      console.error('Error saving to local shelf:', error);
      setShelfResult({
        added: [],
        updated: [],
        overrides: [],
        rejected,
        error: `Couldn't save to the local shelf: ${error instanceof Error ? error.message : String(error)}`,
      });
      return false;
    }
  }, [repoSlugs]);

  const toggleShelfPin = useCallback(async (slug: string) => {
    const entry = shelfBySlug.get(slug);
    if (!entry) return;
    try {
      await putShelfEntries([{ ...entry, pinned: !entry.pinned, updatedAt: new Date().toISOString() }]);
      setShelfEntries(await getShelfEntries());
    } catch (error) {
      console.error('Error pinning shelf recipe:', error);
    }
  }, [shelfBySlug]);

  const removeFromShelf = useCallback(async (slug: string) => {
    const entry = shelfBySlug.get(slug);
    if (!entry) return;
    const replacesBundled = repoSlugs.has(slug);
    const message = replacesBundled
      ? `Remove "${entry.recipe.title}" from your local shelf? The bundled version will show again.`
      : `Remove "${entry.recipe.title}" from your local shelf? Export a backup first if you might want it back.`;
    if (!window.confirm(message)) return;
    try {
      await deleteShelfEntry(slug);
      setShelfEntries(await getShelfEntries());
      setPinnedRecipes(prev => prev.filter(r => r.slug !== slug));
      setSelectedRecipe(prev => (prev?.slug === slug ? null : prev));
    } catch (error) {
      console.error('Error removing shelf recipe:', error);
    }
  }, [shelfBySlug, repoSlugs]);

  const exportShelf = useCallback(() => {
    const now = new Date();
    downloadJson(shelfBundleFilename(now), buildShelfBundle(shelfEntries, now));
  }, [shelfEntries]);

  const downloadShelfRecipe = useCallback((slug: string) => {
    const entry = shelfBySlug.get(slug);
    if (entry) downloadJson(recipeFilename(slug), entry.recipe);
  }, [shelfBySlug]);

  const viewShelfRecipe = useCallback((slug: string) => {
    const recipe = recipes.find(r => r.slug === slug);
    if (recipe) {
      setShelfOpen(false);
      setSelectedRecipe(recipe);
    }
  }, [recipes]);

  // Drop .json files anywhere on the page to add them to the local shelf
  useEffect(() => {
    if (!shelfSupported) return;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current += 1;
      setIsDraggingFiles(true);
    };
    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setIsDraggingFiles(false);
    };
    const onDrop = async (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setIsDraggingFiles(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      const jsonFiles = files.filter((file) => file.name.toLowerCase().endsWith('.json') || file.type === 'application/json');
      if (jsonFiles.length === 0) {
        setShelfOpen(true);
        setShelfResult({ added: [], updated: [], overrides: [], rejected: [], error: 'Only .json files can go on the local shelf.' });
        return;
      }
      const inputs = await Promise.all(jsonFiles.map(async (file) => ({ text: await file.text(), name: file.name })));
      await importToShelf(inputs);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [shelfSupported, importToShelf]);

  // Detect Wake Lock API support and set up listeners
  useEffect(() => {
    if (typeof navigator !== 'undefined') {
      try {
        // Some browsers require secure context; feature detect safely
        const supported = Boolean((navigator as NavigatorWithWakeLock).wakeLock?.request);
        setWakeLockSupported(supported);
      } catch {
        setWakeLockSupported(false);
      }
    }

    const onVisibility = () => {
      // Only (re)acquire when user asked to keep screen on and page is visible
      if (document.visibilityState === 'visible' && stayOnEnabled && !wakeLockRef.current) {
        void requestWakeLock();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      // Ensure we release on unmount
      if (wakeLockRef.current) {
        wakeLockRef.current.release?.().catch(() => {}).finally(() => {
          wakeLockRef.current = null;
        });
      }
    };
  }, [requestWakeLock, stayOnEnabled]);

  // Handle URL parameters for direct recipe linking
  useEffect(() => {
    const recipeParam = searchParams.get('recipe');
    if (recipeParam && recipes.length > 0) {
      // Find recipe by the same slug format used for share links
      const recipe = recipes.find(r => r.slug === recipeParam);
      if (recipe) {
        setSelectedRecipe(recipe);
      }
    }
  }, [searchParams, recipes]);

  // Derived pinned-view state
  const currentPinnedIndex = selectedRecipe
    ? pinnedRecipes.findIndex(r => r.title === selectedRecipe.title)
    : -1;
  const isInPinnedView = currentPinnedIndex !== -1 && pinnedRecipes.length > 1;

  const navigatePinned = useCallback((dir: 'prev' | 'next') => {
    if (animPhase !== 'idle') return;
    const idx = pinnedRecipes.findIndex(r => r.title === selectedRecipe!.title);
    const nextIdx = dir === 'next'
      ? (idx + 1) % pinnedRecipes.length
      : (idx - 1 + pinnedRecipes.length) % pinnedRecipes.length;
    const nextRecipe = pinnedRecipes[nextIdx];
    const swipeDir = dir === 'next' ? 'left' : 'right';
    setAnimDir(swipeDir);
    setAnimPhase('exit');
    setTimeout(() => {
      setSelectedRecipe(nextRecipe);
      setAnimPhase('enter');
      setTimeout(() => setAnimPhase('idle'), 220);
    }, 160);
  }, [selectedRecipe, pinnedRecipes, animPhase]);

  // Handle escape key to close modal and arrow keys for pinned navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedRecipe(null);
      }
      if (isInPinnedView) {
        if (e.key === 'ArrowRight') navigatePinned('next');
        if (e.key === 'ArrowLeft') navigatePinned('prev');
      }
    };

    if (selectedRecipe) {
      document.addEventListener('keydown', handleKeyDown);
      return () => document.removeEventListener('keydown', handleKeyDown);
    }
  }, [selectedRecipe, isInPinnedView, navigatePinned]);

  // Escape closes the local shelf panel
  useEffect(() => {
    if (!shelfOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShelfOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [shelfOpen]);

  // Release wake lock when modal closes
  useEffect(() => {
    if (!selectedRecipe && (wakeLockActive || stayOnEnabled)) {
      // When closing the modal, disable the user's intent and release if needed
      setStayOnEnabled(false);
      if (wakeLockRef.current) {
        wakeLockRef.current.release?.().catch(() => {}).finally(() => {
          wakeLockRef.current = null;
          setWakeLockActive(false);
        });
      } else {
        setWakeLockActive(false);
      }
    }
  }, [selectedRecipe, wakeLockActive, stayOnEnabled]);

  const releaseWakeLock = async () => {
    try {
      await wakeLockRef.current?.release?.();
    } catch {}
    finally {
      wakeLockRef.current = null;
      setWakeLockActive(false);
    }
  };

  const toggleWakeLock = async () => {
    if (!wakeLockSupported) {
      return; // Button is disabled when unsupported
    }
    // Toggle user's intent first
    const next = !stayOnEnabled;
    setStayOnEnabled(next);
    if (next) {
      await requestWakeLock();
    } else {
      await releaseWakeLock();
    }
  };

  const togglePin = useCallback((recipe: ShelfRecipe) => {
    setPinnedRecipes(prev => {
      const already = prev.some(r => r.title === recipe.title);
      return already ? prev.filter(r => r.title !== recipe.title) : [...prev, recipe];
    });
  }, []);

  const isPinned = useCallback((recipe: ShelfRecipe) =>
    pinnedRecipes.some(r => r.title === recipe.title), [pinnedRecipes]);

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    const delta = e.changedTouches[0].clientX - touchStartX.current;
    if (isInPinnedView && Math.abs(delta) > 50) {
      navigatePinned(delta < 0 ? 'next' : 'prev');
    }
  };

  const getSwipeStyle = (): React.CSSProperties => {
    if (animPhase === 'exit') {
      return {
        transform: animDir === 'left' ? 'translateX(-48px)' : 'translateX(48px)',
        opacity: 0,
        transition: 'transform 160ms ease, opacity 160ms ease',
      };
    }
    if (animPhase === 'enter') {
      return {
        animation: animDir === 'left'
          ? 'recipe-slide-in-from-right 220ms ease forwards'
          : 'recipe-slide-in-from-left 220ms ease forwards',
      };
    }
    return {};
  };

  // Get all unique tags for filtering
  const allTags = useMemo(() => {
    const tags = new Set<string>();
    recipes.forEach(recipe => {
      recipe.tags.forEach(tag => tags.add(tag));
    });
    return Array.from(tags).sort();
  }, [recipes]);

  // Filter recipes based on search term and selected tag, then sort
  const filteredRecipes = useMemo(() => {
    const normalizedSearchTerm = searchTerm.trim().toLowerCase();

    const filtered = recipes.filter(recipe => {
      if (localOnly && recipe.source !== 'local') return false;
      const matchesSearch = normalizedSearchTerm === '' ||
                           recipe.title.toLowerCase().includes(normalizedSearchTerm) ||
                           recipe.description.toLowerCase().includes(normalizedSearchTerm) ||
                           recipe.tags.some(tag => tag.toLowerCase().includes(normalizedSearchTerm));
      const matchesTag = !selectedTag || recipe.tags.includes(selectedTag);
      return matchesSearch && matchesTag;
    });

    // Pinned shelf recipes stay at the top whatever the sort order
    if (sortOrder === 'title') {
      return pinnedFirst([...filtered].sort((a, b) => a.title.localeCompare(b.title)));
    }

    if (sortOrder === 'newest' || sortOrder === 'oldest') {
      // Recipes without a dateAdded sort to the end regardless of direction.
      return pinnedFirst([...filtered].sort((a, b) => {
        if (!a.dateAdded && !b.dateAdded) return 0;
        if (!a.dateAdded) return 1;
        if (!b.dateAdded) return -1;
        return sortOrder === 'newest'
          ? b.dateAdded.localeCompare(a.dateAdded)
          : a.dateAdded.localeCompare(b.dateAdded);
      }));
    }

    return pinnedFirst(filtered);
  }, [recipes, searchTerm, selectedTag, sortOrder, localOnly]);

  // Apply the "show" limit on top of the sorted/filtered list, e.g. the 10 newest recipes
  const displayedRecipes = useMemo(() => {
    if (showLimit === 'all') return filteredRecipes;
    return filteredRecipes.slice(0, Number(showLimit));
  }, [filteredRecipes, showLimit]);

  // Get random recipe for featured display
  const randomRecipe = useMemo(() => {
    if (filteredRecipes.length === 0) return null;
    const randomIndex = Math.floor(Math.random() * filteredRecipes.length);
    return filteredRecipes[randomIndex];
  }, [filteredRecipes]);

  // Human-readable label for the recipe grid heading, reflecting active sort/limit
  const gridHeading = (() => {
    const sortLabel = sortOrder === 'newest' ? ' · Newest First'
      : sortOrder === 'oldest' ? ' · Oldest First'
      : sortOrder === 'title' ? ' · A–Z'
      : '';
    if (displayedRecipes.length < filteredRecipes.length) {
      return `Showing ${displayedRecipes.length} of ${filteredRecipes.length}${sortLabel}`;
    }
    if (localOnly && filteredRecipes.length === shelfEntries.length) {
      return `Local Shelf (${filteredRecipes.length})${sortLabel}`;
    }
    if (filteredRecipes.length === recipes.length) {
      return `All Recipes (${recipes.length})${sortLabel}`;
    }
    return `Search Results (${filteredRecipes.length} of ${recipes.length})${sortLabel}`;
  })();

  // Generate shareable URL for a recipe (a local shelf recipe only opens in a browser that has it)
  const getRecipeUrl = (recipe: ShelfRecipe) => {
    return `${window.location.origin}/?recipe=${recipe.slug}`;
  };

  const formatRecipeMarkdown = (recipe: Recipe) => {
    const tags = recipe.tags.map((tag) => `\`${tag}\``).join(', ');

    return [
      `# ${recipe.title}`,
      '',
      recipe.description,
      '',
      `- Prep: ${recipe.prepTime}`,
      `- Cook: ${recipe.cookTime}`,
      `- Serves: ${recipe.servings}`,
      `- Difficulty: ${recipe.difficulty}`,
      '',
      '## Macros (per serving)',
      '',
      `- Calories: ${recipe.macros.calories}`,
      `- Protein: ${recipe.macros.protein}g`,
      `- Carbs: ${recipe.macros.carbs}g`,
      `- Fat: ${recipe.macros.fat}g`,
      '',
      ...(recipe.portion
        ? [
            '## Portion (1 serving)',
            '',
            recipe.portion.size,
            ...(recipe.portion.components?.length
              ? ['', ...recipe.portion.components.map((component) => `- ${component.item}: ${component.amount}`)]
              : []),
            '',
          ]
        : []),
      '## Tags',
      '',
      tags,
      '',
      '## Ingredients',
      '',
      ...recipe.ingredients.map((ingredient) => `- ${ingredient}`),
      '',
      '## Instructions',
      '',
      ...recipe.instructions.map((instruction, index) => `${index + 1}. ${instruction}`),
      ...(recipe.notes
        ? [
            '',
            '## Notes',
            '',
            recipe.notes,
          ]
        : []),
      ...(recipe.inspiredBy
        ? [
            '',
            '## Inspired By',
            '',
            recipe.inspiredBy.url
              ? `[${recipe.inspiredBy.name}](${recipe.inspiredBy.url}) via ${recipe.inspiredBy.source}`
              : `${recipe.inspiredBy.name} via ${recipe.inspiredBy.source}`,
          ]
        : []),
    ].join('\n');
  };

  // Copy recipe URL to clipboard
  const copyRecipeUrl = async (recipe: ShelfRecipe) => {
    try {
      const url = getRecipeUrl(recipe);
      await navigator.clipboard.writeText(url);
      // You could add a toast notification here
      alert('Recipe link copied to clipboard!');
    } catch (err) {
      console.error('Failed to copy URL:', err);
    }
  };

  const copyRecipeMarkdown = async (recipe: Recipe) => {
    try {
      await navigator.clipboard.writeText(formatRecipeMarkdown(recipe));
      alert('Recipe copied to clipboard!');
    } catch (err) {
      console.error('Failed to copy recipe:', err);
    }
  };

  if (isLoading) {
    return <RecipesLoadingScreen />;
  }

  return (
    <div className={`min-h-screen p-8 sm:p-12 max-w-6xl mx-auto${pinnedRecipes.length > 0 ? ' pb-24' : ''}`}>
      <Header title="Mealstorm Grimoire" subtitle="Discover delicious recipes from my collection" />

      {/* Search and Filter Controls */}
      <div className="mb-8 space-y-4">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1">
            <input
              type="text"
              placeholder="Search recipes, ingredients, or tags..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
          <div className="sm:w-48">
            <select
              value={selectedTag}
              onChange={(e) => setSelectedTag(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <option value="">All Categories</option>
              {allTags.map(tag => (
                <option key={tag} value={tag}>
                  {tag.charAt(0).toUpperCase() + tag.slice(1).replace('-', ' ')}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:w-44">
            <select
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as typeof sortOrder)}
              className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <option value="default">Sort: Default</option>
              <option value="newest">Sort: Newest First</option>
              <option value="oldest">Sort: Oldest First</option>
              <option value="title">Sort: Title (A–Z)</option>
            </select>
          </div>
          <div className="sm:w-32">
            <select
              value={showLimit}
              onChange={(e) => setShowLimit(e.target.value as typeof showLimit)}
              className="w-full px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <option value="all">Show: All</option>
              <option value="10">Show: 10</option>
              <option value="20">Show: 20</option>
              <option value="50">Show: 50</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 items-center">
          <button
            onClick={() => setShelfOpen(true)}
            className="px-3 py-1 rounded-full text-sm font-medium border border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/30 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/50"
            title="Add recipe JSON kept only in this browser"
          >
            📥 Local shelf{shelfEntries.length > 0 ? ` (${shelfEntries.length})` : ''}
          </button>
          {shelfEntries.length > 0 && (
            <button
              onClick={() => setLocalOnly(prev => !prev)}
              aria-pressed={localOnly}
              className={`px-3 py-1 rounded-full text-sm ${
                localOnly
                  ? 'bg-emerald-600 text-white'
                  : 'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-300 dark:hover:bg-gray-600'
              }`}
            >
              Local only
            </button>
          )}
          <span className="w-px h-5 bg-gray-300 dark:bg-gray-600 mx-1" aria-hidden="true"></span>
          <button
            onClick={() => setSelectedTag('')}
            className={`px-3 py-1 rounded-full text-sm ${
              selectedTag === ''
                ? 'bg-blue-500 text-white'
                : 'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-300 dark:hover:bg-gray-600'
            }`}
          >
            All
          </button>
          {allTags.slice(0, 8).map(tag => (
            <button
              key={tag}
              onClick={() => setSelectedTag(tag)}
              className={`px-3 py-1 rounded-full text-sm ${
                selectedTag === tag
                  ? 'bg-blue-500 text-white'
                  : 'bg-gray-200 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-300 dark:hover:bg-gray-600'
              }`}
            >
              {tag.charAt(0).toUpperCase() + tag.slice(1).replace('-', ' ')}
            </button>
          ))}
        </div>
      </div>

      {/* Random Recipe Feature */}
      {randomRecipe && (
        <div className="mb-12">
          <h2 className="text-2xl font-bold mb-6 text-center">Recipe of the Moment</h2>
          <div
            className="bg-gradient-to-r from-blue-50 to-indigo-50 dark:from-blue-950 dark:to-indigo-950 rounded-xl p-8 border border-blue-200 dark:border-blue-800 cursor-pointer hover:shadow-lg transition-all hover:scale-[1.02]"
            onClick={() => setSelectedRecipe(randomRecipe)}
          >
            <div className="text-center mb-6">
              <h3 className="text-3xl font-bold text-blue-900 dark:text-blue-100 mb-2">
                {randomRecipe.title}
              </h3>
              <p className="text-lg text-blue-700 dark:text-blue-300 mb-4">
                {randomRecipe.description}
              </p>
              <div className="flex items-center justify-center text-blue-600 dark:text-blue-400 text-sm font-medium">
                <span>Click to view full recipe</span>
                <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 ml-2" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </div>
              <div className="flex flex-wrap justify-center gap-4 text-sm text-blue-600 dark:text-blue-400">
                <span>⏱️ {randomRecipe.prepTime}</span>
                <span>🔥 {randomRecipe.cookTime}</span>
                <span>👥 {randomRecipe.servings} servings</span>
                <span>📊 {randomRecipe.difficulty}</span>
              </div>
            </div>
            <div className="flex flex-wrap justify-center gap-2 mb-6">
              {randomRecipe.tags.map(tag => (
                <span
                  key={tag}
                  className="px-3 py-1 bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 rounded-full text-sm"
                >
                  {tag.charAt(0).toUpperCase() + tag.slice(1).replace('-', ' ')}
                </span>
              ))}
            </div>
            <div className="grid md:grid-cols-2 gap-8">
              <div>
                <h4 className="font-semibold text-blue-900 dark:text-blue-100 mb-3">Ingredients</h4>
                <ul className="space-y-1 text-blue-800 dark:text-blue-200">
                  {randomRecipe.ingredients.slice(0, 6).map((ingredient, index) => (
                    <li key={index} className="flex items-start">
                      <span className="mr-2">•</span>
                      <span>{ingredient}</span>
                    </li>
                  ))}
                  {randomRecipe.ingredients.length > 6 && (
                    <li className="text-blue-600 dark:text-blue-400 italic">
                      +{randomRecipe.ingredients.length - 6} more ingredients
                    </li>
                  )}
                </ul>
              </div>
              <div>
                <h4 className="font-semibold text-blue-900 dark:text-blue-100 mb-3">Instructions</h4>
                <ol className="space-y-2 text-blue-800 dark:text-blue-200">
                  {randomRecipe.instructions.slice(0, 4).map((instruction, index) => (
                    <li key={index} className="flex">
                      <span className="mr-2 font-semibold">{index + 1}.</span>
                      <span>{instruction}</span>
                    </li>
                  ))}
                  {randomRecipe.instructions.length > 4 && (
                    <li className="text-blue-600 dark:text-blue-400 italic">
                      +{randomRecipe.instructions.length - 4} more steps
                    </li>
                  )}
                </ol>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Recipe Grid */}
      <div className="mb-8">
        <h2 className="text-2xl font-bold mb-6">
          {gridHeading}
        </h2>

        {filteredRecipes.length === 0 ? (
          <div className="text-center py-12">
            <p className="text-gray-600 dark:text-gray-400 text-lg">
              No recipes found matching your search criteria.
            </p>
            <button
              onClick={() => {
                setSearchTerm('');
                setSelectedTag('');
                setLocalOnly(false);
              }}
              className="mt-4 px-4 py-2 bg-blue-500 text-white rounded-lg hover:bg-blue-600 transition-colors"
            >
              Clear Filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {displayedRecipes.map((recipe) => (
              <RecipeCard
                key={`${recipe.source}:${recipe.slug}`}
                recipe={recipe}
                onClick={() => setSelectedRecipe(recipe)}
                onShare={copyRecipeUrl}
                isPinned={isPinned(recipe)}
                onPin={togglePin}
                onShelfPin={toggleShelfPin}
              />
            ))}
          </div>
        )}
      </div>

      <Footer />

      {/* Pinned recipes sticky bar */}
      {pinnedRecipes.length > 0 && (
        <div className="fixed bottom-0 left-0 right-0 bg-white dark:bg-gray-800 border-t border-gray-200 dark:border-gray-700 px-4 py-3 flex items-center justify-between shadow-lg z-40">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-amber-500 shrink-0">📌</span>
            <span className="font-medium text-sm shrink-0">
              {pinnedRecipes.length} pinned
            </span>
            <span className="hidden sm:inline text-gray-500 dark:text-gray-400 text-xs truncate">
              {pinnedRecipes.map(r => r.title).join(' · ')}
            </span>
          </div>
          <div className="flex gap-2 shrink-0 ml-3">
            <button
              onClick={() => setPinnedRecipes([])}
              className="px-3 py-1 text-sm text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 transition-colors"
            >
              Clear
            </button>
            <button
              onClick={() => setSelectedRecipe(pinnedRecipes[0])}
              className="px-4 py-1 bg-amber-500 text-white rounded-lg hover:bg-amber-600 transition-colors text-sm font-medium"
            >
              Start Cooking →
            </button>
          </div>
        </div>
      )}

      {/* Local shelf panel */}
      {shelfOpen && (
        <LocalShelfPanel
          supported={shelfSupported}
          entries={shelfEntries}
          repoSlugs={repoSlugs}
          persistState={persistState}
          lastResult={shelfResult}
          onImport={importToShelf}
          onTogglePin={toggleShelfPin}
          onRemove={removeFromShelf}
          onView={viewShelfRecipe}
          onDownload={downloadShelfRecipe}
          onExport={exportShelf}
          onClose={() => {
            setShelfOpen(false);
            setShelfResult(null);
          }}
        />
      )}

      {/* Drop target shown while dragging files over the page */}
      {isDraggingFiles && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-emerald-600/20 backdrop-blur-sm pointer-events-none">
          <div className="px-8 py-6 rounded-xl border-2 border-dashed border-emerald-500 bg-white dark:bg-gray-800 text-lg font-semibold text-emerald-800 dark:text-emerald-200 shadow-xl">
            📥 Drop recipe JSON to add it to your local shelf
          </div>
        </div>
      )}

      {/* Recipe Modal */}
      {selectedRecipe && (
        <div
          className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50"
          onClick={() => setSelectedRecipe(null)}
        >
          <div
            className="bg-white dark:bg-gray-800 rounded-lg max-w-4xl w-full max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            {/* Pinned navigation strip — outside animated div so it stays stable */}
            {isInPinnedView && (
              <div className="flex items-center gap-3 px-6 pt-5 pb-3 border-b border-gray-200 dark:border-gray-700 text-sm text-gray-500 dark:text-gray-400">
                <button
                  onClick={() => navigatePinned('prev')}
                  disabled={animPhase !== 'idle'}
                  className="px-3 py-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors font-medium disabled:opacity-40"
                >
                  ← Prev
                </button>
                <span className="font-medium">
                  {currentPinnedIndex + 1} / {pinnedRecipes.length}
                </span>
                <button
                  onClick={() => navigatePinned('next')}
                  disabled={animPhase !== 'idle'}
                  className="px-3 py-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors font-medium disabled:opacity-40"
                >
                  Next →
                </button>
                <span className="hidden sm:inline text-xs opacity-60">swipe or ←→ keys</span>
              </div>
            )}
            <div className="p-6 overflow-hidden">
            <div style={getSwipeStyle()}>

              <div className="flex justify-between items-start mb-6">
                <div>
                  <h2 className="text-3xl font-bold text-gray-900 dark:text-white mb-2">
                    {selectedRecipe.title}
                    {selectedRecipe.source === 'local' && (
                      <LocalBadge overridesRepo={selectedRecipe.overridesRepo} className="ml-3 align-middle" />
                    )}
                  </h2>
                  <p className="text-lg text-gray-600 dark:text-gray-400 mb-4">
                    {selectedRecipe.description}
                  </p>
                  <div className="flex flex-wrap gap-4 text-sm text-gray-500 dark:text-gray-400">
                    <span>⏱️ Prep: {selectedRecipe.prepTime}</span>
                    <span>🔥 Cook: {selectedRecipe.cookTime}</span>
                    <span>👥 Serves: {selectedRecipe.servings}</span>
                    <span>📊 {selectedRecipe.difficulty}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap justify-end">
                  <button
                    onClick={() => togglePin(selectedRecipe)}
                    className={`px-3 py-1 rounded-lg transition-colors text-sm flex items-center gap-1 border font-medium ${
                      isPinned(selectedRecipe)
                        ? 'bg-amber-500 text-white border-amber-600 hover:bg-amber-600'
                        : 'bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-600'
                    }`}
                    title={isPinned(selectedRecipe) ? 'Remove from cook list' : 'Add to cook list'}
                  >
                    📌 {isPinned(selectedRecipe) ? 'Pinned' : 'Pin'}
                  </button>
                  <button
                    onClick={toggleWakeLock}
                    disabled={!wakeLockSupported}
                    aria-pressed={stayOnEnabled}
                    className={`px-3 py-1 rounded-lg transition-colors text-sm flex items-center gap-2 border font-medium ${stayOnEnabled ? 'bg-green-600 text-white border-green-700 hover:bg-green-700' : 'bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-600'} ${!wakeLockSupported ? 'opacity-50 cursor-not-allowed' : ''}`}
                    title={wakeLockSupported ? (stayOnEnabled ? 'Screen will attempt to stay on. Click to turn off.' : 'Prevent screen from sleeping while viewing this recipe') : 'Not supported on this device/browser'}
                  >
                    <span className={`inline-block w-2.5 h-2.5 rounded-full ${stayOnEnabled ? 'bg-white' : 'bg-gray-400 dark:bg-gray-300'}`} aria-hidden="true"></span>
                    <span className="text-sm tracking-wide">{wakeLockSupported ? (stayOnEnabled ? 'Stay On: ON' : 'Stay On: OFF') : 'Stay On: N/A'}</span>
                  </button>
                  <button
                    onClick={() => copyRecipeUrl(selectedRecipe)}
                    className="px-3 py-1 bg-blue-500 text-white rounded-lg hover:bg-blue-600 transition-colors text-sm flex items-center gap-1"
                    title="Copy recipe link"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.367 2.684 3 3 0 00-5.367-2.684z" />
                    </svg>
                    Copy Link
                  </button>
                  <button
                    onClick={() => copyRecipeMarkdown(selectedRecipe)}
                    className="px-3 py-1 bg-slate-700 text-white rounded-lg hover:bg-slate-800 transition-colors text-sm"
                    title="Copy recipe as Markdown"
                  >
                    Copy Recipe
                  </button>
                  <button
                    onClick={() => setSelectedRecipe(null)}
                    className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-2xl"
                  >
                    ×
                  </button>
                </div>
              </div>

              {selectedRecipe.source === 'local' && (
                <div className="-mt-2 mb-6 flex flex-wrap items-center gap-2 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800">
                  <span className="text-sm font-medium text-emerald-900 dark:text-emerald-100 mr-auto">📥 On your local shelf</span>
                  <button
                    onClick={() => void toggleShelfPin(selectedRecipe.slug)}
                    aria-pressed={Boolean(shelfBySlug.get(selectedRecipe.slug)?.pinned)}
                    className={`px-3 py-1 rounded-lg transition-colors text-sm border font-medium ${
                      shelfBySlug.get(selectedRecipe.slug)?.pinned
                        ? 'bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 border-amber-300 dark:border-amber-700'
                        : 'bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-600'
                    }`}
                    title="Keep this shelf recipe at the top of the list"
                  >
                    ★ {shelfBySlug.get(selectedRecipe.slug)?.pinned ? 'On top' : 'Keep on top'}
                  </button>
                  <button
                    onClick={() => downloadShelfRecipe(selectedRecipe.slug)}
                    className="px-3 py-1 rounded-lg transition-colors text-sm border font-medium bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-600"
                    title="Download as a data/recipes JSON file"
                  >
                    Download JSON
                  </button>
                  <button
                    onClick={() => void removeFromShelf(selectedRecipe.slug)}
                    className="px-3 py-1 rounded-lg transition-colors text-sm border font-medium bg-white dark:bg-gray-700 text-red-600 dark:text-red-400 border-gray-300 dark:border-gray-600 hover:bg-red-50 dark:hover:bg-red-900/20"
                    title="Remove from the local shelf"
                  >
                    Remove
                  </button>
                </div>
              )}

              <div className="mb-6 border-t border-gray-200 pt-4 dark:border-gray-700">
                <h3 className="mb-3 text-lg font-semibold text-gray-900 dark:text-white">
                  Macros (per serving)
                </h3>
                <div className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
                  <p className="text-gray-700 dark:text-gray-300">
                    <span className="font-medium text-gray-900 dark:text-white">Calories:</span> {selectedRecipe.macros.calories}
                  </p>
                  <p className="text-gray-700 dark:text-gray-300">
                    <span className="font-medium text-gray-900 dark:text-white">Protein:</span> {selectedRecipe.macros.protein}g
                  </p>
                  <p className="text-gray-700 dark:text-gray-300">
                    <span className="font-medium text-gray-900 dark:text-white">Carbs:</span> {selectedRecipe.macros.carbs}g
                  </p>
                  <p className="text-gray-700 dark:text-gray-300">
                    <span className="font-medium text-gray-900 dark:text-white">Fat:</span> {selectedRecipe.macros.fat}g
                  </p>
                </div>
                {selectedRecipe.portion && (
                  <div className="mt-4 p-4 bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-lg">
                    <h4 className="font-semibold text-emerald-900 dark:text-emerald-100">
                      Portion (1 serving)
                    </h4>
                    <p className="mt-1 text-emerald-800 dark:text-emerald-200">{selectedRecipe.portion.size}</p>
                    {selectedRecipe.portion.components && selectedRecipe.portion.components.length > 0 && (
                      <ul className="mt-2 space-y-1">
                        {selectedRecipe.portion.components.map((component, index) => (
                          <li key={index} className="text-emerald-800 dark:text-emerald-200">
                            <span className="font-medium text-emerald-900 dark:text-emerald-100">{component.item}:</span>{' '}
                            {component.amount}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-2 mb-6">
                {selectedRecipe.tags.map(tag => (
                  <span
                    key={tag}
                    className="px-3 py-1 bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 rounded-full text-sm"
                  >
                    {tag.charAt(0).toUpperCase() + tag.slice(1).replace('-', ' ')}
                  </span>
                ))}
              </div>

              <div className="grid md:grid-cols-2 gap-8">
                <div>
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white mb-4">Ingredients</h3>
                  <ul className="space-y-2">
                    {selectedRecipe.ingredients.map((ingredient, index) => (
                      <li key={index} className="flex items-start text-gray-700 dark:text-gray-300">
                        <span className="mr-2 text-blue-500">•</span>
                        <span>{ingredient}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h3 className="text-xl font-semibold text-gray-900 dark:text-white mb-4">Instructions</h3>
                  <ol className="space-y-3">
                    {selectedRecipe.instructions.map((instruction, index) => (
                      <li key={index} className="flex text-gray-700 dark:text-gray-300">
                        <span className="mr-3 font-semibold text-blue-500 min-w-[2rem]">{index + 1}.</span>
                        <span>{instruction}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>

              {selectedRecipe.notes && (
                <div className="mt-8 p-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
                  <h4 className="font-semibold text-yellow-800 dark:text-yellow-200 mb-2">Notes</h4>
                  <p className="text-yellow-700 dark:text-yellow-300">{selectedRecipe.notes}</p>
                </div>
              )}

              {selectedRecipe.inspiredBy && (
                <p className="mt-4 text-sm text-gray-400 dark:text-gray-500 italic">
                  Inspired by{' '}
                  {selectedRecipe.inspiredBy.url ? (
                    <a
                      href={selectedRecipe.inspiredBy.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
                    >
                      {selectedRecipe.inspiredBy.name}
                    </a>
                  ) : (
                    selectedRecipe.inspiredBy.name
                  )}
                  {' '}via {selectedRecipe.inspiredBy.source}
                </p>
              )}
            </div>{/* end swipe-animated div */}
            </div>{/* end p-6 overflow-hidden */}
          </div>
        </div>
      )}
    </div>
  );
}

function LocalBadge({ overridesRepo, className = '' }: { overridesRepo?: boolean; className?: string }) {
  return (
    <span
      className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 dark:bg-emerald-900 text-emerald-800 dark:text-emerald-200 ${className}`}
      title={overridesRepo ? 'From your local shelf, replacing the bundled version' : 'From your local shelf (this browser only)'}
    >
      {overridesRepo ? 'Local · replaces bundled' : 'Local'}
    </span>
  );
}

function RecipeCard({ recipe, onClick, onShare, isPinned, onPin, onShelfPin }: {
  recipe: ShelfRecipe;
  onClick: () => void;
  onShare: (recipe: ShelfRecipe) => void;
  isPinned: boolean;
  onPin: (recipe: ShelfRecipe) => void;
  onShelfPin: (slug: string) => void;
}) {
  return (
    <div
      className="bg-white dark:bg-gray-800 rounded-lg shadow-md hover:shadow-lg transition-all cursor-pointer border border-gray-200 dark:border-gray-700 overflow-hidden hover:scale-105"
      onClick={onClick}
    >
      <div className="p-6">
        {recipe.source === 'local' && (
          <div className="flex items-center justify-between mb-2">
            <LocalBadge overridesRepo={recipe.overridesRepo} />
            <button
              onClick={(e) => {
                e.stopPropagation();
                onShelfPin(recipe.slug);
              }}
              aria-pressed={Boolean(recipe.pinned)}
              className={`text-lg leading-none transition-colors ${recipe.pinned ? 'text-amber-500 hover:text-amber-600' : 'text-gray-300 dark:text-gray-600 hover:text-amber-400'}`}
              title={recipe.pinned ? 'Unpin from the top of the list' : 'Pin to the top of the list'}
            >
              ★
            </button>
          </div>
        )}
        <h3 className="text-xl font-bold mb-2 text-gray-900 dark:text-white">
          {recipe.title}
        </h3>
        <p className="text-gray-600 dark:text-gray-400 mb-4 text-sm">
          {recipe.description}
        </p>

        <div className="flex flex-wrap gap-2 mb-4">
          {recipe.tags.slice(0, 3).map(tag => (
            <span
              key={tag}
              className="px-2 py-1 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-full text-xs"
            >
              {tag.charAt(0).toUpperCase() + tag.slice(1).replace('-', ' ')}
            </span>
          ))}
          {recipe.tags.length > 3 && (
            <span className="px-2 py-1 bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 rounded-full text-xs">
              +{recipe.tags.length - 3}
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-4 text-sm text-gray-500 dark:text-gray-400 mb-4">
          <span>⏱️ {recipe.prepTime}</span>
          <span>🔥 {recipe.cookTime}</span>
          <span>👥 {recipe.servings}</span>
          <span>📊 {recipe.difficulty}</span>
        </div>

        <div className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          <p className="mb-2">
            <strong>Ingredients:</strong> {recipe.ingredients.length} items
          </p>
          <p>
            <strong>Instructions:</strong> {recipe.instructions.length} steps
          </p>
        </div>

        <div className="flex items-center justify-between text-blue-600 dark:text-blue-400 text-sm font-medium">
          <span>View Full Recipe</span>
          <div className="flex items-center gap-2">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onPin(recipe);
              }}
              className={`p-1 rounded transition-colors ${isPinned ? 'text-amber-500 hover:text-amber-600' : 'text-gray-400 hover:text-amber-400'}`}
              title={isPinned ? 'Unpin recipe' : 'Pin recipe for cooking'}
            >
              📌
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                onShare(recipe);
              }}
              className="p-1 hover:bg-blue-100 dark:hover:bg-blue-900 rounded"
              title="Share recipe"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.684 13.342C8.886 12.938 9 12.482 9 12c0-.482-.114-.938-.316-1.342m0 2.684a3 3 0 110-2.684m0 2.684l6.632 3.316m-6.632-6l6.632-3.316m0 0a3 3 0 105.367-2.684 3 3 0 00-5.367 2.684zm0 9.316a3 3 0 105.367 2.684 3 3 0 00-5.367-2.684z" />
              </svg>
            </button>
            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}

function RecipesLoadingScreen() {
  return (
    <div className="fixed inset-0 flex flex-col items-center justify-center bg-white dark:bg-gray-950">
      <div className="flex flex-col items-center gap-6">
        <div className="relative">
          {/* Pulsing orange glow ring */}
          <div
            className="absolute inset-0 rounded-full bg-orange-400 opacity-30"
            style={{ animation: 'recipes-pulse 1.8s ease-in-out infinite', transform: 'scale(1.15)' }}
          />
          <img
            src="/icons/icon-192x192.png"
            alt="Mealstorm Grimoire"
            width={120}
            height={120}
            className="relative rounded-full shadow-xl"
            style={{ animation: 'recipes-pop-in 0.5s cubic-bezier(0.34,1.56,0.64,1) both' }}
          />
        </div>
        <div style={{ animation: 'recipes-fade-up 0.5s 0.2s ease both' }}>
          <p className="text-2xl font-bold text-gray-900 dark:text-white tracking-tight">Mealstorm Grimoire</p>
        </div>
        <div className="flex gap-2" style={{ animation: 'recipes-fade-up 0.5s 0.35s ease both' }}>
          {[0, 1, 2].map(i => (
            <div
              key={i}
              className="w-2 h-2 rounded-full bg-orange-400"
              style={{ animation: `recipes-bounce 1.2s ${i * 0.2}s ease-in-out infinite` }}
            />
          ))}
        </div>
      </div>
      <style>{`
        @keyframes recipes-pop-in {
          from { transform: scale(0.6); opacity: 0; }
          to   { transform: scale(1);   opacity: 1; }
        }
        @keyframes recipes-fade-up {
          from { transform: translateY(10px); opacity: 0; }
          to   { transform: translateY(0);    opacity: 1; }
        }
        @keyframes recipes-pulse {
          0%, 100% { transform: scale(1.15); opacity: 0.3; }
          50%       { transform: scale(1.35); opacity: 0.15; }
        }
        @keyframes recipes-bounce {
          0%, 80%, 100% { transform: translateY(0);    opacity: 0.4; }
          40%            { transform: translateY(-8px); opacity: 1; }
        }
      `}</style>
    </div>
  );
}

export default function RecipesPage() {
  return (
    <Suspense fallback={<RecipesLoadingScreen />}>
      <RecipesContent />
    </Suspense>
  );
}
