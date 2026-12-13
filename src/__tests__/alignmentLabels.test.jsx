import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import AlignmentLayers, {
  AlignmentHideButton,
  prioritizeHoveredAlignment,
} from '../editor/layers/AlignmentLayers';

const geometry = {
  alignmentTracks: [
    {
      id: 'read-a',
      name: 'Read A',
      segments: [{ start: 0, end: 4, chars: 'AAAAA' }],
    },
  ],
  visibleRows: { start: 0, end: 0 },
  rowBuf: 0,
  numRows: 1,
  sp: (start, end) => [
    { row: 0, colStart: start, colEnd: end, strOffset: 0, len: end - start + 1 },
  ],
  getSeqY: () => 100,
  lp: { featBaseOffset: 20, featTrackHeight: 18 },
  rowStarts: [0],
  visCpl: 5,
  streamOf: (position) => position,
  colVis: (column) => column,
  colRuns: (start, end) => [[start, end - start + 1]],
  colFromVis: (column) => column,
  insReserve: new Map(),
  alignLaneInfo: { perRow: [new Map([[0, 0]])], trackH: 10, mainChromH: 0 },
  sequence: 'AAAAA',
  cleanSeq: 'AAAAA',
  alignmentTraceAvailable: new Set(['read-a']),
  expandedChromAlnId: null,
  onToggleAlignmentChrom: vi.fn(),
  onHideAlignment: vi.fn(),
  continuous: false,
  visibleCols: null,
  labelViewport: null,
  scrollY: 0,
  viewportH: 500,
  verticalOffset: 0,
};

describe('alignment label interaction', () => {
  it('expands the row-derived label hit area', () => {
    const html = renderToString(<AlignmentLayers {...geometry} />);
    expect(html).toMatch(
      /<rect x="[^"]+" y="[^"]+" width="[^"]+" height="28" fill="transparent" pointer-events="all"/,
    );
  });

  it('keeps the hovered alignment above overlapping labels', () => {
    const tracks = [{ id: 'read-a' }, { id: 'read-b' }, { id: 'read-c' }];
    const ordered = prioritizeHoveredAlignment(tracks, { alignmentId: 'read-b', row: 0 });
    expect(ordered.map(({ al }) => al.id)).toEqual(['read-a', 'read-c', 'read-b']);
    expect(tracks.map((al) => al.id)).toEqual(['read-a', 'read-b', 'read-c']);
  });

  it('makes the whole hide-button target clickable', () => {
    const onHide = vi.fn();
    const button = AlignmentHideButton({ x: 50, y: 80, expanded: false, onHide });
    const html = renderToString(button);
    expect(html).toContain('x="51"');
    expect(html).toContain('y="64"');
    expect(html).toContain('width="30"');
    expect(html).toContain('height="28"');

    const event = { stopPropagation: vi.fn() };
    button.props.onMouseDown(event);
    button.props.onClick(event);
    expect(onHide).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledTimes(2);
  });
});
