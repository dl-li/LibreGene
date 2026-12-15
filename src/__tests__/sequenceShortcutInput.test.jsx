import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SequenceShortcutInput, {
  isShortcutBadgeHighlighted,
  shortenSequenceForDisplay,
} from '../components/SequenceShortcutInput';
import { parseSequenceShortcuts } from '../sequenceShortcuts';

describe('SequenceShortcutInput', () => {
  it('renders every replacement option and the usage examples', () => {
    const value = '[hhhhhh]';
    const shortcuts = {
      ...parseSequenceShortcuts(value, [{ name: 'HHHHHH', site: 'GGGCCC' }], () => 0),
      enabled: true,
    };
    const html = renderToString(
      <SequenceShortcutInput
        value={value}
        onChange={() => {}}
        shortcuts={shortcuts}
        inputClassName="bg-background text-xs"
      />,
    );

    const overlayClass = html.match(/<div aria-hidden="true" class="([^"]+)"/)?.[1];
    expect(overlayClass).toContain('bg-transparent');
    expect(overlayClass).not.toContain('bg-background');
    expect(overlayClass).toContain('text-transparent');
    expect(html.match(/aria-label="HHHHHH → /g)).toHaveLength(2);
    expect(html).toContain('HHHHHH → GGGCCC');
    expect(html).toContain(`HHHHHH → ${'CAC'.repeat(6)}`);
    expect(html).toContain('Sequence shortcut input');
    expect(html).toContain('data-slot="tooltip-trigger"');
  });

  it('shows canonical enzyme casing and uppercase amino-acid badges', () => {
    const value = '[spei]';
    const shortcuts = {
      ...parseSequenceShortcuts(value, [{ name: 'SpeI', site: 'ACTAGT' }], () => 0),
      enabled: true,
    };
    const html = renderToString(
      <SequenceShortcutInput value={value} onChange={() => {}} shortcuts={shortcuts} />,
    );
    expect(html).toContain('SpeI → ACTAGT');
    expect(html).toContain('SPEI → ');
  });

  it('renders reverse-complement badges for curly-brace shortcuts', () => {
    const value = '{bsai}';
    const shortcuts = {
      ...parseSequenceShortcuts(value, [{ name: 'BsaI', site: 'GGTCTC' }], () => 0),
      enabled: true,
    };
    const html = renderToString(
      <SequenceShortcutInput value={value} onChange={() => {}} shortcuts={shortcuts} />,
    );

    expect(html).toContain('BsaI → GAGACC');
    expect(html).toContain('<span class="underline decoration-foreground');
    expect(html).toContain('">{<span');
    expect(html).toContain('}</span>');
  });

  it('underlines the whole shortcut group including its brackets', () => {
    const value = '[5N, EcoRI] [HHHHHH]';
    const shortcuts = {
      ...parseSequenceShortcuts(value, [{ name: 'EcoRI', site: 'GAATTC' }], () => 0),
      enabled: true,
    };
    const html = renderToString(
      <SequenceShortcutInput value={value} onChange={() => {}} shortcuts={shortcuts} />,
    );
    expect(html.match(/decoration-foreground/g)).toHaveLength(2);
    expect(html.match(/<span class="[^"]*decoration-foreground[^"]*">\[/g)).toHaveLength(2);
    expect(html).toContain(']</span>');
  });

  it('does not underline a shortcut group with unresolved tokens', () => {
    const value = '[5N, XYZ]';
    const shortcuts = {
      ...parseSequenceShortcuts(value, [], () => 0),
      enabled: true,
    };
    const html = renderToString(
      <SequenceShortcutInput value={value} onChange={() => {}} shortcuts={shortcuts} />,
    );
    expect(html).not.toContain('decoration-foreground');
  });

  it('condenses long replacements without changing the full replacement label', () => {
    expect(shortenSequenceForDisplay('AAAACCCCGGGG')).toBe('AAAACCCCGGGG');
    expect(shortenSequenceForDisplay('AAAACCCCGGGGTTTT')).toBe('AAAACC…GGTTTT');

    const value = '[GSGESGGSGESGGSG]';
    const shortcuts = {
      ...parseSequenceShortcuts(value, [], () => 0),
      enabled: true,
    };
    const option = shortcuts.tokens[0].options[0];
    const replacement = shortenSequenceForDisplay(option.replacement);
    const html = renderToString(
      <SequenceShortcutInput
        value={value}
        onChange={() => {}}
        shortcuts={shortcuts}
        showHint={false}
      />,
    );
    const badgeText = html
      .match(/<span class="min-w-0 truncate">(.*?)<\/span>/)?.[1]
      .replaceAll('<!-- -->', '');
    const buttonClass = html.match(/<button[^>]*class="([^"]+)"/)?.[1];

    expect(option.replacement).toHaveLength(45);
    expect(replacement).toBe(`${option.replacement.slice(0, 6)}…${option.replacement.slice(-6)}`);
    expect(badgeText).toBe(`GSGESGGSGESGGSG → ${replacement}`);
    expect(badgeText).not.toContain(option.replacement);
    expect(html).toContain(`aria-label="GSGESGGSGESGGSG → ${option.replacement}"`);
    expect(buttonClass).toContain('min-w-0');
    expect(buttonClass).toContain('max-w-full');
    expect(buttonClass).toContain('overflow-hidden');
  });

  it('highlights every badge of a shortcut unless a single badge is hovered', () => {
    expect(isShortcutBadgeHighlighted(null, '0:0', 'enzyme')).toBe(false);
    expect(isShortcutBadgeHighlighted({ tokenId: '0:0', kind: null }, '0:0', 'enzyme')).toBe(true);
    expect(isShortcutBadgeHighlighted({ tokenId: '0:0', kind: null }, '0:0', 'random')).toBe(true);
    expect(isShortcutBadgeHighlighted({ tokenId: '0:0', kind: 'enzyme' }, '0:0', 'enzyme')).toBe(
      true,
    );
    expect(isShortcutBadgeHighlighted({ tokenId: '0:0', kind: 'enzyme' }, '0:0', 'random')).toBe(
      false,
    );
    expect(isShortcutBadgeHighlighted({ tokenId: '0:1', kind: 'enzyme' }, '0:0', 'enzyme')).toBe(
      false,
    );
  });
});
