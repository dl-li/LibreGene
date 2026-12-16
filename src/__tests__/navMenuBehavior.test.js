import { describe, expect, it, vi } from 'vitest';
import { keepMenuOpen } from '../EditorNavMenu';

describe('navigation menu behavior', () => {
  it('prevents the default select action so view toggles stay open', () => {
    const event = { preventDefault: vi.fn() };

    keepMenuOpen(event);

    expect(event.preventDefault).toHaveBeenCalledOnce();
  });
});
