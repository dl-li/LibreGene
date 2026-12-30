import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SelectionLengthBadge from '../editor/SelectionLengthBadge';

const textSelection = {
  selectionMode: 'text',
  isEnzymeSelection: false,
  selStart: 0,
  selEnd: 9,
  cleanSeq: 'ACGTACGTAA',
  selectedPrimerIds: [],
  enrichedPrimers: [],
};

describe('SelectionLengthBadge', () => {
  it('uses the navigation capsule style and preserves selection colors', () => {
    const html = renderToString(<SelectionLengthBadge {...textSelection} />);
    expect(html).toContain('10 bp · 40% GC');
    expect(html).toContain('rounded-full');
    expect(html).toContain('text-[13px]');
    expect(html).toContain('font-bold');
    expect(html).toContain('selection-presence-notice');
    expect(html).toContain('selection-coverage');
    expect(html).toContain('background-color:var(--editor-selection)');
    expect(html).toContain('background-image:none');
    expect(html).toContain('color:var(--editor-background)');
    expect(html).toContain('outline:1px solid var(--editor-background)');
    expect(html).not.toContain('box-shadow:');
    expect(html).toContain('data-leaving="false"');
    expect(html).toContain('fixed bottom-[4.375rem] left-1/2');
    expect(html).toContain('-translate-x-1/2');
  });

  it('fades out while covered by a navigation notice', () => {
    const html = renderToString(<SelectionLengthBadge {...textSelection} coveredByNavNotice />);
    expect(html).toContain('data-leaving="true"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('z-30');
  });

  it('counts only the selected segments of a segmented feature', () => {
    const html = renderToString(
      <SelectionLengthBadge
        {...textSelection}
        selStart={0}
        selEnd={9}
        selectionSegments={[
          { start: 0, end: 1 },
          { start: 6, end: 7 },
        ]}
      />,
    );
    expect(html).toContain('4 bp · 50% GC');
  });

  it('excludes gaps and the origin span for origin-wrapping segments', () => {
    const html = renderToString(
      <SelectionLengthBadge
        {...textSelection}
        selStart={8}
        selEnd={3}
        selectionSegments={[
          { start: 8, end: 9 },
          { start: 0, end: 0 },
          { start: 2, end: 3 },
        ]}
      />,
    );
    expect(html).toContain('5 bp · 20% GC');
  });

  it('handles a single segment that wraps the origin', () => {
    const html = renderToString(
      <SelectionLengthBadge
        {...textSelection}
        selStart={8}
        selEnd={1}
        selectionSegments={[{ start: 8, end: 1 }]}
      />,
    );
    expect(html).toContain('4 bp · 25% GC');
  });

  it('shows the selected codon bases for translation selections', () => {
    const html = renderToString(
      <SelectionLengthBadge
        {...textSelection}
        selectionMode="translation"
        selStart={null}
        selEnd={null}
        cleanSeq="ACGCCCCTAA"
        translationSel={{ featureId: 'cds', startCodon: 1, endCodon: 0 }}
        cdsFeatureData={{
          cds: {
            trans: [
              { aa: 'M', bases: [0, 1, 2] },
              { aa: '*', bases: [7, 8, 9] },
            ],
          },
        }}
      />,
    );
    expect(html).toContain('6 bp · 33% GC · 0.15 kDa');
    expect(html).toContain('background-color:var(--editor-selection)');
  });

  it.each([
    [true, 'var(--primer-forward)'],
    [false, 'var(--primer-reverse)'],
  ])('keeps the primer color rule for isFwd=%s', (isFwd, color) => {
    const html = renderToString(
      <SelectionLengthBadge
        {...textSelection}
        selectionMode="primer"
        selectedPrimerIds={['p1']}
        enrichedPrimers={[{ id: 'p1', primerSeq: 'ACGT', isFwd }]}
      />,
    );
    expect(html).toContain('4 bp · 50% GC');
    expect(html).toContain(`background-color:${color}`);
  });

  it('shows the selected primer Tm rounded to an integer', () => {
    const html = renderToString(
      <SelectionLengthBadge
        {...textSelection}
        selectionMode="primer"
        selectedPrimerIds={['p1']}
        enrichedPrimers={[
          {
            id: 'p1',
            primerSeq: 'ACGT',
            isFwd: true,
            bindingSites: [{ tmOptions: { annealCore: 52.6 } }],
          },
        ]}
      />,
    );
    expect(html).toContain('4 bp · 50% GC · 53℃');
    expect(html).not.toContain('Tm');
  });

  it('shows forward and reverse primer Tms for a selected primer pair', () => {
    const html = renderToString(
      <SelectionLengthBadge
        {...textSelection}
        selectionMode="amplimer"
        selectedPrimerIds={['fwd', 'rev']}
        cleanSeq="ACGTAAAACCCGGG"
        enrichedPrimers={[
          {
            id: 'fwd',
            primerSeq: 'ACGT',
            isFwd: true,
            matchStart: 0,
            matchEnd: 3,
            bindingSites: [{ tmOptions: { annealCore: 52.4 } }],
          },
          {
            id: 'rev',
            primerSeq: 'CCCG',
            isFwd: false,
            matchStart: 10,
            matchEnd: 13,
            bindingSites: [{ tmOptions: { annealCore: 53.4 } }],
          },
        ]}
      />,
    );
    expect(html).toContain('F 52℃ · R 53℃');
  });

  it('uses Tm values from the exact selected binding sites', () => {
    const html = renderToString(
      <SelectionLengthBadge
        {...textSelection}
        selectionMode="amplimer"
        selectedPrimerIds={['fwd', 'rev']}
        selectedPrimerSiteKeys={['fwd:site-1', 'rev:site-1']}
        cleanSeq="ACGTAAAACCCGGG"
        enrichedPrimers={[
          {
            id: 'fwd',
            renderKey: 'fwd:site-1',
            primerSeq: 'ACGT',
            isFwd: true,
            matchStart: 0,
            matchEnd: 3,
            bindingSite: { tmOptions: { annealCore: 60.4 } },
            bindingSites: [{ tmOptions: { annealCore: 52.4 } }],
          },
          {
            id: 'rev',
            renderKey: 'rev:site-1',
            primerSeq: 'CCCG',
            isFwd: false,
            matchStart: 10,
            matchEnd: 13,
            bindingSite: { tmOptions: { annealCore: 61.4 } },
            bindingSites: [{ tmOptions: { annealCore: 53.4 } }],
          },
        ]}
      />,
    );
    expect(html).toContain('F 60℃ · R 61℃');
    expect(html).not.toContain('F 52℃ · R 53℃');
  });
});
