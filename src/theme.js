import { useEffect, useState } from 'react';

export const COLOR_THEME_VALUES = new Set(['system', 'light', 'dark']);
export const COLOR_THEME_STORAGE_KEY = 'colorTheme';
const THEME_EVENT = 'libregene-theme-change';

export function readColorTheme() {
  try {
    const value = localStorage.getItem(COLOR_THEME_STORAGE_KEY);
    return COLOR_THEME_VALUES.has(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

export function systemPrefersDark() {
  return (
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches
  );
}

export function resolveColorTheme(theme) {
  return theme === 'dark' || (theme === 'system' && systemPrefersDark()) ? 'dark' : 'light';
}

export function isDarkMode() {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('dark');
}

export function applyColorTheme(theme) {
  const selected = COLOR_THEME_VALUES.has(theme) ? theme : 'system';
  const resolved = resolveColorTheme(selected);
  const dark = resolved === 'dark';
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  window.dispatchEvent(
    new window.CustomEvent(THEME_EVENT, { detail: { theme: selected, resolved } }),
  );
  if ('__TAURI_INTERNALS__' in window) {
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) =>
        // null keeps NSApp.appearance unset on macOS so the webview's
        // prefers-color-scheme keeps tracking the OS in system mode.
        getCurrentWindow().setTheme(selected === 'system' ? null : resolved),
      )
      .catch((error) => console.warn('Failed to sync native window theme:', error));
  }
  return resolved;
}

export function useDarkMode() {
  const [dark, setDark] = useState(isDarkMode);
  useEffect(() => {
    const update = () => setDark(isDarkMode());
    update();
    window.addEventListener(THEME_EVENT, update);
    return () => window.removeEventListener(THEME_EVENT, update);
  }, []);
  return dark;
}
