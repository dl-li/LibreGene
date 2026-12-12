import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const WebviewWindow = vi.fn(function (label, options) {
    this.label = label;
    this.options = options;
  });
  WebviewWindow.getByLabel = vi.fn();
  return { WebviewWindow };
});

vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: mocks.WebviewWindow }));

describe('openMapWindow', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    mocks.WebviewWindow.mockClear();
    mocks.WebviewWindow.getByLabel.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates one reusable map window route', async () => {
    mocks.WebviewWindow.getByLabel.mockResolvedValue(null);
    const { openMapWindow } = await import('../openMapWindow');

    await openMapWindow();

    expect(mocks.WebviewWindow.getByLabel).toHaveBeenCalledWith('map');
    expect(mocks.WebviewWindow).toHaveBeenCalledWith(
      'map',
      expect.objectContaining({ url: 'index.html?map=1', center: true }),
    );
  });

  it('shows and focuses the existing map window', async () => {
    const existing = { show: vi.fn().mockResolvedValue(), setFocus: vi.fn().mockResolvedValue() };
    mocks.WebviewWindow.getByLabel.mockResolvedValue(existing);
    const { openMapWindow } = await import('../openMapWindow');

    expect(await openMapWindow()).toBe(existing);

    expect(existing.show).toHaveBeenCalledOnce();
    expect(existing.setFocus).toHaveBeenCalledOnce();
    expect(mocks.WebviewWindow).not.toHaveBeenCalled();
  });
});
