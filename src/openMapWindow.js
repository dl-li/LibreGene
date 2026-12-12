import { isTauri } from './tauriApi';

export const MAP_WINDOW_LABEL = 'map';

let opening = null;

export async function openMapWindow() {
  if (!isTauri) return null;
  if (opening) return opening;
  opening = (async () => {
    const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
    const existing = await WebviewWindow.getByLabel(MAP_WINDOW_LABEL);
    if (existing) {
      await existing.show();
      await existing.setFocus();
      return existing;
    }
    return new WebviewWindow(MAP_WINDOW_LABEL, {
      url: 'index.html?map=1',
      title: 'LibreGene Map',
      width: 900,
      height: 700,
      minWidth: 640,
      minHeight: 480,
      center: true,
    });
  })();
  try {
    return await opening;
  } finally {
    opening = null;
  }
}
