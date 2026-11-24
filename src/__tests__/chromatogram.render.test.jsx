// SSR regression tests for the chromatogram bands (rendered by the real
// SequenceEditor component). Trace rendering ported from GenePad
// (https://github.com/GenePad), provided by the GenePad team /
// https://github.com/Masterchiefm.
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToString } from 'react-dom/server';
import SequenceEditor from '../SequenceEditor';
import { cw } from '../editorConstants';

// Synthetic chromatogram: peak every 12 samples, four channels with
// distinguishable sine patterns and a spike at each base's peak.
// Peak deltas are deliberately non-uniform (like real Sanger files) so
// interpolated sample indices land on fractions — indexing with them must
// not produce NaN path coordinates.
function makeChrom(nBases) {
  const samples = nBases * 12 + 20;
  const peaks = Array.from({ length: nBases }, (_, i) => Math.round(i * 12 + 6 + (i % 3)));
  const wave = (phase) =>
    Array.from({ length: samples }, (_, i) => Math.round(120 + 100 * Math.sin(i / 5 + phase)));
  const chrom = {
    traceA: wave(0),
    traceC: wave(1.5),
    traceG: wave(3),
    traceT: wave(4.5),
    peakLocations: peaks,
  };
  for (let b = 0; b < nBases; b++) {
    const ch = ['traceA', 'traceC', 'traceG', 'traceT'][b % 4];
    chrom[ch][peaks[b]] = 1500 + (b % 7) * 50;
  }
  return chrom;
}

// Extract x-extent of every `M/L` coordinate pair in an SVG path d string.
function pathXExtent(d) {
  const nums = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  let minX = Infinity;
  let maxX = -Infinity;
  for (let i = 0; i + 1 < nums.length; i += 2) {
    minX = Math.min(minX, nums[i]);
    maxX = Math.max(maxX, nums[i]);
  }
  return { minX, maxX };
}

// All G-channel path data, either attribute order.
function extractChannelPaths(html) {
  return [
    ...[...html.matchAll(/<path[^>]*stroke="var\(--editor-secondary\)"[^>]*d="([^"]+)"/g)].map(
      (m) => m[1],
    ),
    ...[...html.matchAll(/<path[^>]*d="([^"]+)"[^>]*stroke="var\(--editor-secondary\)"/g)].map(
      (m) => m[1],
    ),
  ];
}

function renderEditor(props) {
  return renderToString(
    React.createElement(SequenceEditor, {
      sequence: '',
      features: [],
      enzymes: [],
      primers: [],
      ...props,
    }),
  );
}

describe('SequenceEditor chromatogram bands (SSR)', () => {
  const seq = 'ACGT'.repeat(75); // 300 bases, 5 rows at cpl=60
  const chrom = makeChrom(300);

  it('renders a full-width main band for every row', () => {
    const html = renderEditor({ sequence: seq, chromatogram: chrom });
    const all = extractChannelPaths(html);
    expect(all.length).toBeGreaterThanOrEqual(5);
    for (const d of all) {
      // A NaN coordinate makes the whole path invalid — the browser stops
      // drawing at the first one (the "only a dot renders" bug).
      expect(d).not.toContain('NaN');
      const { minX, maxX } = pathXExtent(d);
      // startX=220, cw=12 → full 60-col row spans 226..934
      expect(minX).toBeLessThanOrEqual(230);
      expect(maxX).toBeGreaterThanOrEqual(925);
    }
  });

  it('renders full-width alignment bands across the aligned span', () => {
    const aln = {
      id: 'aln-1',
      name: 'read1',
      length: 300,
      strand: '+',
      identity: 1,
      seq,
      segments: [{ start: 70, end: 369, chars: seq }],
      insertions: [],
    };
    const html = renderEditor({
      sequence: 'ACGT'.repeat(100), // 400-base template
      alignmentTracks: [aln],
      alignmentChromatograms: { 'aln-1': chrom },
    });
    const paths = extractChannelPaths(html);
    // 300 aligned columns → rows 1..6 of the 400-base template, ≥ 5 band rows
    expect(paths.length).toBeGreaterThanOrEqual(5);
    for (const d of paths) {
      expect(d).not.toContain('NaN');
    }
    const widest = paths
      .map(pathXExtent)
      .reduce((a, b) => (b.maxX - b.minX > a.maxX - a.minX ? b : a));
    expect(widest.maxX - widest.minX).toBeGreaterThanOrEqual(650);
  });

  it('expands every insertion, flank junk included, into slot columns', () => {
    // 1bp insertion at column 10 and 5bp at column 100 are internal; the 21bp
    // head and 14bp tail beyond the aligned range are junk — every insertion
    // now expands into slot characters, so no dot markers remain and the
    // trace passes through all of them.
    const template = 'ACGT'.repeat(100); // 400 bases
    const aligned = template.substring(0, 300);
    const chars =
      aligned.substring(0, 10) +
      '-' +
      aligned.substring(11, 100) +
      '-----' +
      aligned.substring(100);
    const aln = {
      id: 'aln-2',
      name: 'read-ins',
      length: 321,
      strand: '+',
      identity: 1,
      seq:
        aligned.substring(0, 10) +
        'A' +
        aligned.substring(11, 100) +
        'CCCCC' +
        aligned.substring(100),
      segments: [{ start: 0, end: 299, chars }],
      insertions: [
        { pos: 0, bases: 'GGGGGGGGGGGGGGGGGGGGG' },
        { pos: 10, bases: 'A' },
        { pos: 100, bases: 'CCCCC' },
        { pos: 300, bases: 'TTCCAAATTCAGAT' },
      ],
    };
    const html = renderEditor({
      sequence: template,
      alignmentTracks: [aln],
      alignmentChromatograms: { 'aln-2': chrom },
    });
    // Inserted bases render as plain-grey mono tspan characters in their slot
    // cells (tspan, not nested <text> — text cannot nest in SVG and browsers
    // drop the inner element entirely).
    const insChars = [
      ...[...html.matchAll(/<tspan[^>]*class="ins-base"[^>]*>([^<]+)/g)].map((m) => m[1]),
    ];
    expect(insChars.join('')).toContain('CCCCC');
    expect(insChars).toContain('A');
    expect(insChars.join('')).toContain('GGGGGGGGGGGGGGGGGGGGG');
    expect(insChars.join('')).toContain('TTCCAAATTCAGAT');
    // No dot placeholders anywhere in the rendered output.
    expect(html).not.toContain('·');
    // The template row mirrors every insertion run with '-' placeholders
    // (21 + 1 + 5 + 14 = 41). Every base still has its cell.
    const dashes = [...html.matchAll(/class="ins-dash"/g)].length;
    expect(dashes).toBe(41);
    // Trace bands still render and stay NaN-free through the slots.
    const paths = extractChannelPaths(html);
    expect(paths.length).toBeGreaterThanOrEqual(4);
    for (const d of paths) {
      expect(d).not.toContain('NaN');
    }
  });

  it('keeps small insertions unmerged and mirrors their template-row dashes', () => {
    // Small insertions a few bases apart keep their own cells — a read's
    // bases must stay in read order for its trace — and the template row
    // shows a '-' placeholder in every slot cell.
    const template = 'ACGT'.repeat(100); // 400 bases
    const positions = [100, 102, 104, 106, 108];
    const aln = {
      id: 'aln-4',
      name: 'read-frag',
      length: 300,
      strand: '+',
      identity: 1,
      seq: template.substring(0, 200),
      segments: [{ start: 0, end: 199, chars: template.substring(0, 200) }],
      insertions: positions.map((pos) => ({ pos, bases: 'GG' })),
    };
    const html = renderEditor({ sequence: template, alignmentTracks: [aln] });
    expect([...html.matchAll(/class="ins-dash"/g)].length).toBe(10);
    // Adjacent cells of one insertion render as a single run tspan, so the
    // five 2-base insertions produce five 'GG' runs, not ten single tspans.
    const bases = [...html.matchAll(/<tspan[^>]*class="ins-base"[^>]*>([^<]+)/g)].map((m) => m[1]);
    expect(bases).toEqual(['GG', 'GG', 'GG', 'GG', 'GG']);
    // Each insertion keeps its own pink plate at its own anchor — the plates
    // stay spread across the row rather than gathered into one block.
    const plates = [...html.matchAll(/<rect[^>]*var\(--alignment-highlight\)[^>]*>/g)].map((m) =>
      Number(m[0].match(/ x="(-?\d+(?:\.\d+)?)"/)[1]),
    );
    expect(plates.length).toBe(5);
    expect(plates).toEqual([...plates].sort((a, b) => a - b));
    expect(plates[plates.length - 1] - plates[0]).toBeGreaterThan(plates.length * cw);
  });

  it('keeps per-row trace x monotonic for a circular read wrapping the origin', () => {
    // Read starts mid-row (col 250) and wraps the origin: the row holding the
    // read's start column receives its right part from the read's beginning
    // (segment 1) and its left part from the read's tail (segment 2). Plain
    // read order would jump back across the row and draw a long diagonal.
    const template = 'ACGT'.repeat(75); // 300 bases
    const aln = {
      id: 'aln-wrap',
      name: 'read-wrap',
      length: 300,
      strand: '+',
      identity: 1,
      seq: template.substring(250) + template.substring(0, 250),
      segments: [
        { start: 250, end: 299, chars: template.substring(250) },
        { start: 0, end: 249, chars: template.substring(0, 250) },
      ],
      insertions: [],
    };
    const html = renderEditor({
      sequence: template,
      alignmentTracks: [aln],
      alignmentChromatograms: { 'aln-wrap': chrom },
    });
    const paths = extractChannelPaths(html);
    expect(paths.length).toBeGreaterThanOrEqual(5);
    for (const d of paths) {
      expect(d).not.toContain('NaN');
      // x must never decrease within a subpath ('+' strand draws left→right);
      // a new subpath ('M') may legitimately restart further left.
      for (const sub of d.split(/(?=M )/)) {
        const nums = sub.match(/-?\d+(?:\.\d+)?/g).map(Number);
        for (let i = 2; i + 1 < nums.length; i += 2) {
          expect(nums[i]).toBeGreaterThanOrEqual(nums[i - 2] - 0.05);
        }
      }
    }
  });

  it('wraps a wide insertion block without overflowing the SVG width', () => {
    // 100bp of leading junk: far wider than one 60-column row, so the block
    // must span rows instead of extending the row past the viewport.
    const template = 'ACGT'.repeat(100); // 400 bases
    const aln = {
      id: 'aln-3',
      name: 'read-junk',
      length: 300,
      strand: '+',
      identity: 1,
      seq: 'G'.repeat(100) + template.substring(0, 200),
      segments: [{ start: 0, end: 199, chars: template.substring(0, 200) }],
      insertions: [{ pos: 0, bases: 'G'.repeat(100) }],
    };
    const html = renderEditor({ sequence: template, alignmentTracks: [aln] });
    // Every junk base still has its own slot cell: the template row mirrors
    // them with one '-' dash each (100), and all x positions stay within the
    // SVG width (startX + baseCpl*cw + startX = 220 + 60*12 + 220 = 1160).
    expect([...html.matchAll(/class="ins-dash"/g)].length).toBe(100);
    const xs = [...html.matchAll(/ x="(-?\d+(?:\.\d+)?)"/g)].map((m) => Number(m[1]));
    expect(Math.max(...xs)).toBeLessThanOrEqual(1160);
    // Every junk base renders exactly once (adjacent cells merge into runs).
    const insChars = [...html.matchAll(/<tspan[^>]*class="ins-base"[^>]*>([^<]+)/g)].map(
      (m) => m[1],
    );
    expect(insChars.join('')).toBe('G'.repeat(100));
    expect(html).not.toContain('·');
  });
});
