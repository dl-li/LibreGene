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

function cssColorToRgb(color) {
  if (!color) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  return [red, green, blue];
}

function syncWindowsTitleBarColors() {
  return import('@tauri-apps/api/core').then(({ invoke }) => {
    const styles = window.getComputedStyle(document.documentElement);
    const background = cssColorToRgb(styles.getPropertyValue('--background'));
    const foreground = cssColorToRgb(styles.getPropertyValue('--foreground'));
    if (!background || !foreground) return undefined;
    return invoke('set_native_title_bar_colors', { background, foreground });
  });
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
    const syncs = [
      import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
        // null keeps NSApp.appearance unset on macOS so the webview's
        // prefers-color-scheme keeps tracking the OS in system mode.
        getCurrentWindow().setTheme(selected === 'system' ? null : resolved),
      ),
    ];
    if (/Win/i.test(typeof navigator !== 'undefined' ? navigator.platform : '')) {
      syncs.push(syncWindowsTitleBarColors());
    }
    Promise.all(syncs).catch((error) => console.warn('Failed to sync native window theme:', error));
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
