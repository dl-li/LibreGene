import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import useEditorClipboard from '../editor/useEditorClipboard';

let clipboard;
let writeText;

function ClipboardHarness(props) {
  clipboard = useEditorClipboard(props);
  return null;
}

function renderClipboard(overrides = {}) {
  renderToString(
    <ClipboardHarness
      cleanSeq="AAACCCGGGTTT"
      features={[]}
      primers={[]}
      translationSel={{ featureId: 'cds', startCodon: 0, endCodon: 1 }}
      cdsFeatureDataRef={{
        current: {
          cds: {
            trans: [
              { aa: 'M', bases: [8, 7, 6] },
              { aa: 'K', bases: [5, 4, 3] },
            ],
          },
        },
      }}
      hasSelection={false}
      selStart={null}
      selEnd={null}
      hasTranslationSelection
      selectionMode="translation"
      translationBaseRange={() => [3, 8]}
      selWraps={false}
      cursorIndex={null}
      hidden
      selectedPrimerIds={[]}
      selectedPrimerSiteKeys={[]}
      enrichedPrimers={[]}
      topology="linear"
      {...overrides}
    />,
  );
  return clipboard;
}

describe('useEditorClipboard', () => {
  beforeEach(() => {
    writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('copies plus-strand DNA by default for a reverse-strand CDS translation selection', () => {
    renderClipboard().copySelection();

    expect(writeText).toHaveBeenCalledWith('CCCGGG');
  });

  it('keeps explicit translation copy available', () => {
    renderClipboard().copySelection('translation');

    expect(writeText).toHaveBeenCalledWith('MK');
  });
});
