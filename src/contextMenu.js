// 全局自定义右键菜单：任意组件调用 showContextMenu，由 ContextMenuHost 统一渲染。
// items: [{ icon?, label, onSelect, onHover?, onHoverEnd?, disabled?, children?: 同构的一级子菜单 } | { type: 'separator' }]
// Host 会在每个菜单末尾自动追加 Refresh 项（开发调试用）。
export const CONTEXT_MENU_EVENT = 'app-context-menu';

export function showContextMenu(x, y, items, onClose) {
  window.dispatchEvent(
    new window.CustomEvent(CONTEXT_MENU_EVENT, { detail: { x, y, items, onClose } }),
  );
}
