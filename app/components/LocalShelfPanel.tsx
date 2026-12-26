'use client';

import { useRef, useState } from 'react';
import type { LocalShelfEntry } from '../types';
import type { RejectedRecipe } from '../../lib/local-shelf';
import type { PersistState } from '../../lib/local-shelf-db';

export interface ShelfImportResult {
  added: string[];
  updated: string[];
  overrides: string[];
  rejected: RejectedRecipe[];
  error?: string;
}

interface LocalShelfPanelProps {
  supported: boolean;
  entries: LocalShelfEntry[];
  repoSlugs: Set<string>;
  persistState: PersistState | null;
  lastResult: ShelfImportResult | null;
  onImport: (inputs: { text: string; name?: string }[]) => Promise<boolean>;
  onTogglePin: (slug: string) => void;
  onRemove: (slug: string) => void;
  onView: (slug: string) => void;
  onDownload: (slug: string) => void;
  onExport: () => void;
  onClose: () => void;
}

const buttonClass = 'px-3 py-1.5 rounded-lg text-sm font-medium border transition-colors bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100 border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-600 disabled:opacity-50 disabled:cursor-not-allowed';

export default function LocalShelfPanel({
  supported,
  entries,
  repoSlugs,
  persistState,
  lastResult,
  onImport,
  onTogglePin,
  onRemove,
  onView,
  onDownload,
  onExport,
  onClose,
}: LocalShelfPanelProps) {
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const sortedEntries = [...entries].sort((a, b) =>
    Number(b.pinned) - Number(a.pinned) || a.recipe.title.localeCompare(b.recipe.title));

  const runImport = async (inputs: { text: string; name?: string }[]) => {
    setBusy(true);
    try {
      return await onImport(inputs);
    } finally {
      setBusy(false);
    }
  };

  const handlePasteAdd = async () => {
    if (!pasted.trim()) return;
    const ok = await runImport([{ text: pasted }]);
    if (ok) setPasted('');
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const inputs = await Promise.all(Array.from(files).map(async (file) => ({ text: await file.text(), name: file.name })));
    await runImport(inputs);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-gray-800 rounded-lg max-w-3xl w-full max-h-[90vh] overflow-y-auto p-6"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Local shelf"
      >
        <div className="flex justify-between items-start mb-4">
          <div>
            <h2 className="text-2xl font-bold text-gray-900 dark:text-white">📥 Local shelf</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Recipes here live only in this browser, not in the repo. They show up alongside the bundled recipes with a Local badge.
              A shelf recipe with the same title as a bundled one replaces it.
            </p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-2xl" aria-label="Close local shelf">
            ×
          </button>
        </div>

        {!supported ? (
          <p className="p-4 rounded-lg bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200">
            This browser doesn&apos;t allow local storage for this site (private browsing can block it), so the shelf is off here.
          </p>
        ) : (
          <>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-4">
              {persistState === 'persistent' && '🔒 Storage is persistent: the browser won\u2019t clear the shelf on its own.'}
              {persistState === 'best-effort' && '⚠️ The browser may clear site storage when space runs low. Export a backup now and then, or install the app to the home screen.'}
              {persistState === 'unsupported' && '⚠️ This browser can\u2019t promise to keep site storage. Export a backup now and then.'}
            </p>

            <div className="mb-4">
              <label htmlFor="shelf-paste" className="block text-sm font-semibold text-gray-900 dark:text-white mb-1">
                Paste recipe JSON
              </label>
              <textarea
                id="shelf-paste"
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                rows={6}
                placeholder='One recipe, a list of recipes, or a shelf backup. Same shape as data/recipes/*.json: { "title": "...", ... }'
                className="w-full px-3 py-2 font-mono text-xs border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-900 text-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
              <div className="flex flex-wrap gap-2 mt-2">
                <button
                  onClick={handlePasteAdd}
                  disabled={busy || !pasted.trim()}
                  className="px-3 py-1.5 rounded-lg text-sm font-medium bg-blue-500 text-white hover:bg-blue-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Add to shelf
                </button>
                <button onClick={() => fileInputRef.current?.click()} disabled={busy} className={buttonClass}>
                  Add or restore from .json files
                </button>
                <button onClick={onExport} disabled={entries.length === 0} className={buttonClass}>
                  Export backup ({entries.length})
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleFiles(e.target.files)}
                />
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-2">You can also drop .json files anywhere on the page.</p>
            </div>

            {lastResult && <ImportResult result={lastResult} />}

            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mt-6 mb-2">
              On this shelf ({entries.length})
            </h3>
            {sortedEntries.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-gray-400">Nothing yet. Paste or drop a recipe JSON to start.</p>
            ) : (
              <ul className="divide-y divide-gray-200 dark:divide-gray-700">
                {sortedEntries.map((entry) => (
                  <li key={entry.slug} className="py-2 flex items-center gap-2">
                    <button
                      onClick={() => onTogglePin(entry.slug)}
                      className={`text-lg leading-none ${entry.pinned ? 'text-amber-500' : 'text-gray-300 dark:text-gray-600 hover:text-amber-400'}`}
                      title={entry.pinned ? 'Unpin from the top of the list' : 'Pin to the top of the list'}
                      aria-pressed={entry.pinned}
                    >
                      ★
                    </button>
                    <button
                      onClick={() => onView(entry.slug)}
                      className="flex-1 min-w-0 text-left text-sm text-gray-900 dark:text-white hover:underline truncate"
                    >
                      {entry.recipe.title}
                    </button>
                    {repoSlugs.has(entry.slug) && (
                      <span className="shrink-0 px-2 py-0.5 rounded-full text-xs bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200">
                        replaces bundled
                      </span>
                    )}
                    <button onClick={() => onDownload(entry.slug)} className="shrink-0 text-xs text-blue-600 dark:text-blue-400 hover:underline" title="Download as a data/recipes file">
                      Download
                    </button>
                    <button onClick={() => onRemove(entry.slug)} className="shrink-0 text-xs text-red-600 dark:text-red-400 hover:underline">
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ImportResult({ result }: { result: ShelfImportResult }) {
  return (
    <div className="space-y-2 text-sm" aria-live="polite">
      {result.error && (
        <p className="p-3 rounded-lg bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200">{result.error}</p>
      )}
      {(result.added.length > 0 || result.updated.length > 0) && (
        <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 text-emerald-800 dark:text-emerald-200">
          {result.added.length > 0 && <p>Added: {result.added.join(', ')}</p>}
          {result.updated.length > 0 && <p>Updated: {result.updated.join(', ')}</p>}
          {result.overrides.length > 0 && (
            <p className="mt-1">Replacing the bundled version of: {result.overrides.join(', ')}</p>
          )}
        </div>
      )}
      {result.rejected.length > 0 && (
        <div className="p-3 rounded-lg bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-200">
          <p className="font-semibold mb-1">Not added, because the JSON doesn&apos;t match the recipe format:</p>
          <ul className="space-y-1">
            {result.rejected.map((item, index) => (
              <li key={index}>
                <span className="font-medium">{item.label}</span>
                <ul className="list-disc ml-5">
                  {item.errors.map((error, errorIndex) => <li key={errorIndex}>{error}</li>)}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
