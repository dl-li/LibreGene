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

const plugin = {
  id: 'codonTable',
  name: 'Codon Table',
  window: {
    label: 'codon-table',
    title: 'LibreGene Codon Table',
    width: 1160,
    height: 800,
  },
};

describe('openPluginWindow', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    mocks.WebviewWindow.mockClear();
    mocks.WebviewWindow.getByLabel.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates the declared plugin window and route', async () => {
    mocks.WebviewWindow.getByLabel.mockResolvedValue(null);
    const { openPluginWindow } = await import('../openPluginWindow');

    await openPluginWindow(plugin);

    expect(mocks.WebviewWindow.getByLabel).toHaveBeenCalledWith('plugin-codon-table');
    expect(mocks.WebviewWindow).toHaveBeenCalledWith(
      'plugin-codon-table',
      expect.objectContaining({
        url: 'index.html?pluginWindow=codonTable',
        title: 'LibreGene Codon Table',
        width: 1160,
        height: 800,
        center: true,
      }),
    );
  });

  it('opens RNA folding in its independent plugin window', async () => {
    mocks.WebviewWindow.getByLabel.mockResolvedValue(null);
    const [{ openPluginWindow }, { default: rnaFoldPlugin }] = await Promise.all([
      import('../openPluginWindow'),
      import('../plugins/builtin/rnaFold'),
    ]);

    await openPluginWindow(rnaFoldPlugin);

    expect(rnaFoldPlugin.dialogLoader).toBeUndefined();
    expect(mocks.WebviewWindow.getByLabel).toHaveBeenCalledWith('plugin-rna-fold');
    expect(mocks.WebviewWindow).toHaveBeenCalledWith(
      'plugin-rna-fold',
      expect.objectContaining({
        url: 'index.html?pluginWindow=rnaFold',
        title: 'LibreGene RNA Secondary Structure',
        center: true,
      }),
    );
  });

  it('shows and focuses the existing plugin window', async () => {
    const existing = { show: vi.fn().mockResolvedValue(), setFocus: vi.fn().mockResolvedValue() };
    mocks.WebviewWindow.getByLabel.mockResolvedValue(existing);
    const { openPluginWindow } = await import('../openPluginWindow');

    expect(await openPluginWindow(plugin)).toBe(existing);

    expect(existing.show).toHaveBeenCalledOnce();
    expect(existing.setFocus).toHaveBeenCalledOnce();
    expect(mocks.WebviewWindow).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent open requests', async () => {
    let resolveLookup;
    mocks.WebviewWindow.getByLabel.mockImplementation(
      () => new Promise((resolve) => (resolveLookup = resolve)),
    );
    const { openPluginWindow } = await import('../openPluginWindow');

    const first = openPluginWindow(plugin);
    await vi.waitFor(() => expect(mocks.WebviewWindow.getByLabel).toHaveBeenCalledOnce());
    const second = openPluginWindow(plugin);
    resolveLookup(null);
    await Promise.all([first, second]);

    expect(mocks.WebviewWindow.getByLabel).toHaveBeenCalledOnce();
    expect(mocks.WebviewWindow).toHaveBeenCalledOnce();
  });
});
