import { isTauri } from './tauriApi';

const opening = new Map();

export async function openPluginWindow(plugin) {
  const config = plugin?.window;
  if (!isTauri || !config || !plugin.id) return null;
  const label = `plugin-${config.label || plugin.id}`;
  if (opening.has(label)) return opening.get(label);
  const promise = (async () => {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      await existing.show();
      await existing.setFocus();
      return existing;
    }
    return new WebviewWindow(label, {
      url: `index.html?pluginWindow=${encodeURIComponent(plugin.id)}`,
      title: config.title || `LibreGene ${plugin.name || plugin.id}`,
      width: config.width || 960,
      height: config.height || 720,
      minWidth: config.minWidth || 640,
      minHeight: config.minHeight || 480,
      center: config.center !== false,
    });
  })();
  opening.set(label, promise);
  try {
    return await promise;
  } finally {
    opening.delete(label);
  }
}
