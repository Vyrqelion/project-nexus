import type { ItemType } from '@nexus/core-schema';
import { create } from 'zustand';

export type VaultSegment = 'contexts' | 'library';
export type LibraryFilter = 'all' | ItemType | 'archived';

interface UiStoreState {
  recentSearches: string[];
  vaultSegment: VaultSegment;
  libraryFilter: LibraryFilter;
  commandInitialPrefix: string;
  addRecentSearch: (query: string) => void;
  setVaultSegment: (segment: VaultSegment) => void;
  setLibraryFilter: (filter: LibraryFilter) => void;
  setCommandInitialPrefix: (prefix: string) => void;
}

export const useUiStore = create<UiStoreState>((set) => ({
  recentSearches: [],
  vaultSegment: 'contexts',
  libraryFilter: 'all',
  commandInitialPrefix: '',

  addRecentSearch: (rawQuery: string) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) return;
    set((state) => {
      const deduped = state.recentSearches.filter(
        (q) => q.toLowerCase() !== trimmed.toLowerCase(),
      );
      return { recentSearches: [trimmed, ...deduped].slice(0, 6) };
    });
  },

  setVaultSegment: (vaultSegment) => set({ vaultSegment }),
  setLibraryFilter: (libraryFilter) => set({ libraryFilter }),
  setCommandInitialPrefix: (commandInitialPrefix) => set({ commandInitialPrefix }),
}));
