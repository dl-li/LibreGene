import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyColorTheme,
  COLOR_THEME_STORAGE_KEY,
  readColorTheme,
  resolveColorTheme,
} from '../theme';
import { ensureReadableColor } from '../editor/colors';

const { setThemeMock } = vi.hoisted(() => ({ setThemeMock: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ setTheme: setThemeMock }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  setThemeMock.mockClear();
});

describe('color theme', () => {
  it('defaults to system and rejects unknown stored values', () => {
    const getItem = vi.fn(() => 'invalid');
    vi.stubGlobal('localStorage', { getItem });
    expect(readColorTheme()).toBe('system');
    expect(getItem).toHaveBeenCalledWith(COLOR_THEME_STORAGE_KEY);
  });

  it('resolves the system light and dark preferences', () => {
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: true })),
    });
    expect(resolveColorTheme('system')).toBe('dark');
    expect(resolveColorTheme('light')).toBe('light');
    expect(resolveColorTheme('dark')).toBe('dark');
  });

  it('applies the root class, color scheme and change notification', () => {
    const toggle = vi.fn();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('document', {
      documentElement: {
        classList: { toggle },
        dataset: {},
        style: {},
      },
    });
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: false })),
      dispatchEvent,
      CustomEvent: class {
        constructor(type, options) {
          this.type = type;
          this.detail = options.detail;
        }
      },
    });
    expect(applyColorTheme('dark')).toBe('dark');
    expect(toggle).toHaveBeenCalledWith('dark', true);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(dispatchEvent).toHaveBeenCalledOnce();
    expect(dispatchEvent.mock.calls[0][0].detail).toEqual({ theme: 'dark', resolved: 'dark' });
  });

  it('syncs the native window theme, passing null in system mode', async () => {
    vi.stubGlobal('document', {
      documentElement: {
        classList: { toggle: vi.fn() },
        dataset: {},
        style: {},
      },
    });
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {},
      matchMedia: vi.fn(() => ({ matches: false })),
      dispatchEvent: vi.fn(),
      CustomEvent: class {
        constructor(type, options) {
          this.type = type;
          this.detail = options.detail;
        }
      },
    });
    applyColorTheme('system');
    await vi.waitFor(() => expect(setThemeMock).toHaveBeenCalledWith(null));
    applyColorTheme('dark');
    await vi.waitFor(() => expect(setThemeMock).toHaveBeenCalledWith('dark'));
    applyColorTheme('light');
    await vi.waitFor(() => expect(setThemeMock).toHaveBeenCalledWith('light'));
  });

  it('lightens dark feature colors for a dark canvas without changing light-mode colors', () => {
    expect(ensureReadableColor('#166534', '#fdfbf7')).toBe('#166534');
    const darkModeColor = ensureReadableColor('#166534', '#24231f');
    expect(darkModeColor).not.toBe('#166534');
    expect(darkModeColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(ensureReadableColor('#d6b98c', '#24231f')).toBe('#d6b98c');
  });
});
