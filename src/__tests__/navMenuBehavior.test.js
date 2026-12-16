import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import EditorNavMenu, { keepMenuOpen } from '../EditorNavMenu';

const { checkboxItems } = vi.hoisted(() => ({ checkboxItems: [] }));

vi.mock('@/components/ui/dropdown-menu', async () => {
  const { createElement } = await import('react');
  const passthrough = ({ children }) => children;
  const element =
    (type) =>
    ({ children }) =>
      createElement(type, null, children);
  return {
    DropdownMenu: passthrough,
    DropdownMenuTrigger: passthrough,
    DropdownMenuContent: passthrough,
    DropdownMenuItem: element('div'),
    DropdownMenuCheckboxItem: (props) => {
      checkboxItems.push(props);
      return createElement('div', null, props.children);
    },
    DropdownMenuRadioGroup: passthrough,
    DropdownMenuRadioItem: element('div'),
    DropdownMenuSeparator: element('hr'),
    DropdownMenuSub: passthrough,
    DropdownMenuSubTrigger: element('div'),
    DropdownMenuSubContent: passthrough,
    DropdownMenuShortcut: element('span'),
  };
});

describe('navigation menu behavior', () => {
  beforeEach(() => {
    checkboxItems.length = 0;
  });

  it('prevents the default select action so view toggles stay open', () => {
    const event = { preventDefault: vi.fn() };

    keepMenuOpen(event);

    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it('keeps the Align menu open when toggling an individual alignment', () => {
    const onToggleAlignmentVisible = vi.fn();
    renderToString(
      React.createElement(EditorNavMenu, {
        alignments: [{ id: 'alignment-1', name: 'Read 1' }],
        onToggleAlignmentVisible,
        showNavStateNotice: vi.fn(),
      }),
    );
    const alignmentItem = checkboxItems.find((item) => item.onSelect === keepMenuOpen);
    const event = { preventDefault: vi.fn() };

    alignmentItem.onSelect(event);
    alignmentItem.onCheckedChange(false);

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(onToggleAlignmentVisible).toHaveBeenCalledWith('alignment-1');
  });
});
