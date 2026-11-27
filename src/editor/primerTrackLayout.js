import { cw, getX, primerLabelW } from '../editorConstants';
import { buildSegmentRowIndex } from './rowIndex';

const primerKey = (p) => p.renderKey || p.id;
const matchSegments = (p) => p.matchSegs || [{ start: p.matchStart, end: p.matchEnd }];
const overlaps = (a, b) => !(a.end < b.start || a.start > b.end);

export function primerRowIntervals(p, isFwd, row, rowCounts, sp, colVis) {
  const segs = matchSegments(p).flatMap((m) => sp(m.start, m.end));
  const tailSeg = isFwd ? segs[0] : segs[segs.length - 1];
  const arrowSeg = isFwd ? segs[segs.length - 1] : segs[0];
  const misLen = p.mismatchStr?.length || 0;
  const tail3Len = p.threePrimeTail?.length || 0;
  const nameW = primerLabelW(p.name);
  const intervals = [];

  for (const seg of segs) {
    if (seg.row !== row) continue;
    const x1 = getX(colVis(seg.colStart, row));
    const x2 = getX(colVis(seg.colEnd, row)) + cw;
    let start = x1;
    let end = x2;
    let labelAnchor = isFwd ? x1 : x2;

    if (seg === arrowSeg) {
      if (isFwd) {
        end = Math.max(end, x2 + cw + tail3Len * cw);
      } else {
        start = Math.min(start, x1 - cw - tail3Len * cw);
      }
    }

    if (seg === tailSeg && misLen > 0) {
      const max = isFwd ? tailSeg.colStart + 5 : rowCounts[tailSeg.row] - 1 - tailSeg.colEnd + 5;
      const drawMisLen = Math.min(misLen, max);
      const dotsLen = misLen > max ? 3 : 0;
      if (isFwd) {
        start = Math.min(start, x1 - (drawMisLen + dotsLen) * cw);
        labelAnchor -= drawMisLen * cw;
      } else {
        end = Math.max(end, x2 + (drawMisLen + dotsLen) * cw);
        labelAnchor += drawMisLen * cw;
      }
    }

    const labelStart = isFwd ? labelAnchor : labelAnchor - nameW;
    const labelEnd = isFwd ? labelAnchor + nameW : labelAnchor;
    intervals.push({
      start: Math.min(start, labelStart - 3),
      end: Math.max(end, labelEnd + 3),
    });
  }
  return intervals;
}

export function assignPrimerTracks({ enrichedPrimers, numRows, rowOf, rowCounts, sp, colVis }) {
  const pTracks = {};
  for (const isFwd of [true, false]) {
    const ofType = (enrichedPrimers || []).filter(
      (p) => p.isFwd === isFwd && p.matchStart !== undefined && p.matchEnd !== undefined,
    );
    if (!ofType.length) continue;
    const matchLen = (p) => matchSegments(p).reduce((sum, m) => sum + m.end - m.start + 1, 0);
    const sorted = [...ofType].sort((a, b) => {
      const la = matchLen(a) + (a.mismatchStr?.length || 0);
      const lb = matchLen(b) + (b.mismatchStr?.length || 0);
      return lb - la || a.matchStart - b.matchStart;
    });
    const primersByRow = buildSegmentRowIndex(sorted, rowOf, matchSegments);

    for (let row = 0; row < numRows; row++) {
      const rowTracks = [];
      for (const p of primersByRow[row] || []) {
        const intervals = primerRowIntervals(p, isFwd, row, rowCounts, sp, colVis);
        if (!intervals.length) continue;
        let track = 0;
        while (
          track < rowTracks.length &&
          intervals.some((interval) => rowTracks[track].some((o) => overlaps(interval, o)))
        ) {
          track++;
        }
        if (track === rowTracks.length) rowTracks.push([]);
        rowTracks[track].push(...intervals);
        (pTracks[primerKey(p)] || (pTracks[primerKey(p)] = {}))[row] = track;
      }
    }
  }
  return pTracks;
}

export function shareReversePrimerFeatureOffsets(offsets, enrichedPrimers, rowOf) {
  const maxByRow = {};
  for (const rows of Object.values(offsets)) {
    for (const [row, offset] of Object.entries(rows)) {
      maxByRow[row] = Math.max(maxByRow[row] || 0, offset);
    }
  }
  const rowsByPrimer = {};
  for (const p of enrichedPrimers || []) {
    if (p.isFwd || p.matchStart === undefined || p.matchEnd === undefined) continue;
    const rows = new Set();
    for (const m of matchSegments(p)) {
      for (let row = rowOf(m.start); row <= rowOf(m.end); row++) rows.add(row);
    }
    rowsByPrimer[primerKey(p)] = rows;
  }
  return Object.fromEntries(
    Object.entries(offsets).map(([key, rows]) => {
      const allRows = new Set([...Object.keys(rows), ...(rowsByPrimer[key] || [])]);
      return [key, Object.fromEntries([...allRows].map((row) => [row, maxByRow[row] || 0]))];
    }),
  );
}
