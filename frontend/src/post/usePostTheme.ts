import { useCallback, useState } from 'react';
import { STORAGE_KEYS } from '../shared/storage-keys';

export type PostTheme = 'light' | 'dark';

export function readInitialTheme(): PostTheme {
  try {
    return localStorage.getItem(STORAGE_KEYS.POST_THEME) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function applyInitialPostTheme() {
  document.documentElement.dataset.theme = readInitialTheme();
}

export function usePostTheme() {
  const [theme, setTheme] = useState<PostTheme>(readInitialTheme);

  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next: PostTheme = current === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(STORAGE_KEYS.POST_THEME, next);
      } catch {}
      const root = document.documentElement;
      root.dataset.themeSwitching = '';
      root.dataset.theme = next;
      void root.offsetHeight;
      delete root.dataset.themeSwitching;
      return next;
    });
  }, []);

  return { theme, toggleTheme };
}
