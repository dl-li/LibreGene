import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FeatureNoteField, featureNoteForSave } from '../dialogs/FeatureInfoDialog';
import { I18nProvider } from '../i18n';

describe('feature notes', () => {
  it('preserves non-empty note text exactly', () => {
    expect(featureNoteForSave(true, '\n  keep this note\n')).toBe('\n  keep this note\n');
  });

  it.each(['', '   ', '\n\t \r\n'])('treats whitespace-only text as no note', (value) => {
    expect(featureNoteForSave(true, value)).toBeNull();
  });

  it('does not add a note while the field is not shown', () => {
    expect(featureNoteForSave(false, 'not yet added')).toBeNull();
  });

  it('uses an add button instead of a checkbox when no note is shown', () => {
    const html = renderToString(
      <I18nProvider>
        <FeatureNoteField id="feature-note" enabled={false} value="" />
      </I18nProvider>,
    );
    expect(html).toContain('+ Add Note');
    expect(html).toContain('type="button"');
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('<textarea');
  });

  it('shows the textarea without an add control for an existing note', () => {
    const html = renderToString(
      <I18nProvider>
        <FeatureNoteField id="feature-note" enabled value="existing note" />
      </I18nProvider>,
    );
    expect(html).toContain('<textarea');
    expect(html).toContain('existing note');
    expect(html).not.toContain('+ Add Note');
  });
});
