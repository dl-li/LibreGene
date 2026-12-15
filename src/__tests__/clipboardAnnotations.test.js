import { describe, it, expect, vi } from 'vitest';
import {
  collectAnnotations,
  filterClipboardMeta,
  parseMetaFromPasteEvent,
  writePlainClipboard,
} from '../clipboardAnnotations';

function fakePasteEvent(payload) {
  return {
    clipboardData: {
      getData: (type) =>
        type === 'application/x-libregene-annotations' ? JSON.stringify(payload) : '',
    },
  };
}

function validMeta() {
  return collectAnnotations(
    {
      features: [
        {
          name: 'gene',
          ftype: 'CDS',
          strand: '+',
          segments: [{ start: 10, end: 29 }],
        },
      ],
      primers: [
        {
          name: 'p1',
          type: 'fwd',
          primerSeq: 'ACGTACGTAC',
          bindingSites: [{ templateStart: 5, templateEnd: 15 }],
        },
      ],
    },
    0,
    99,
  );
}

describe('collectAnnotations', () => {
  it('excludes virtual ORFs but keeps overlapping document features', () => {
    const meta = collectAnnotations(
      {
        features: [
          {
            name: 'gene',
            ftype: 'CDS',
            strand: '+',
            segments: [{ start: 10, end: 29 }],
          },
          {
            name: 'ORF #1',
            ftype: 'CDS',
            strand: '+',
            orf: true,
            qualifiers: [['orf', 'true']],
            segments: [{ start: 10, end: 29 }],
          },
        ],
        primers: [],
      },
      0,
      99,
    );

    expect(meta.features).toHaveLength(1);
    expect(meta.features[0].name).toBe('gene');
  });

  it('returns null when only virtual ORFs overlap the copied range', () => {
    const meta = collectAnnotations(
      {
        features: [
          {
            name: 'ORF #1',
            ftype: 'CDS',
            orf: true,
            segments: [{ start: 10, end: 29 }],
          },
        ],
        primers: [],
      },
      0,
      99,
    );

    expect(meta).toBeNull();
  });

  it('maps annotations onto concatenated copied segments without gap offsets', () => {
    const meta = collectAnnotations(
      {
        features: [
          {
            name: 'gene',
            ftype: 'CDS',
            strand: '+',
            segments: [{ start: 0, end: 20 }],
          },
        ],
        primers: [],
      },
      2,
      12,
      30,
      [
        { start: 2, end: 4 },
        { start: 10, end: 12 },
      ],
    );

    expect(meta.length).toBe(6);
    expect(meta.features[0].segments).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 5 },
    ]);
  });
});

describe('filterClipboardMeta', () => {
  it('keeps both annotation types by default', () => {
    const meta = validMeta();
    expect(filterClipboardMeta(meta)).toEqual(meta);
  });

  it('can paste features without primers', () => {
    const meta = validMeta();
    const filtered = filterClipboardMeta(meta, { includePrimers: false });
    expect(filtered.features).toEqual(meta.features);
    expect(filtered.primers).toEqual([]);
  });

  it('can paste primers without features', () => {
    const meta = validMeta();
    const filtered = filterClipboardMeta(meta, { includeFeatures: false });
    expect(filtered.features).toEqual([]);
    expect(filtered.primers).toEqual(meta.primers);
  });

  it('returns no annotations when both types are excluded', () => {
    expect(
      filterClipboardMeta(validMeta(), { includeFeatures: false, includePrimers: false }),
    ).toBeNull();
  });
});

describe('parseMetaFromPasteEvent (forged-flavor hardening)', () => {
  it('accepts the shape collectAnnotations produces', () => {
    const meta = validMeta();
    expect(meta).not.toBeNull();
    const parsed = parseMetaFromPasteEvent(fakePasteEvent(meta));
    expect(parsed).not.toBeNull();
    expect(parsed.features).toHaveLength(1);
    expect(parsed.features[0].segments).toEqual([{ start: 10, end: 29 }]);
    expect(parsed.primers).toHaveLength(1);
  });

  it('rejects missing/wrong app marker and version', () => {
    expect(parseMetaFromPasteEvent(fakePasteEvent({ app: 'other', version: 1 }))).toBeNull();
    expect(parseMetaFromPasteEvent(fakePasteEvent({ app: 'libregene', version: 2 }))).toBeNull();
    expect(parseMetaFromPasteEvent(fakePasteEvent(null))).toBeNull();
  });

  it('rejects non-integer or absurd length', () => {
    const base = validMeta();
    expect(parseMetaFromPasteEvent(fakePasteEvent({ ...base, length: '100' }))).toBeNull();
    expect(parseMetaFromPasteEvent(fakePasteEvent({ ...base, length: 0 }))).toBeNull();
    expect(parseMetaFromPasteEvent(fakePasteEvent({ ...base, length: 1e12 }))).toBeNull();
  });

  it('rejects payload with no arrays', () => {
    expect(
      parseMetaFromPasteEvent(fakePasteEvent({ app: 'libregene', version: 1, length: 100 })),
    ).toBeNull();
  });

  it('drops features whose segments fall outside [0, length)', () => {
    const base = validMeta();
    base.features[0].segments = [{ start: -5, end: 10 }];
    const outOfRange = parseMetaFromPasteEvent(fakePasteEvent(base));
    expect(outOfRange?.features ?? []).toHaveLength(0);
    base.features[0].segments = [{ start: 90, end: 150 }];
    expect(parseMetaFromPasteEvent(fakePasteEvent(base))?.features ?? []).toHaveLength(0);
    base.features[0].segments = [{ start: 20, end: 10 }];
    expect(parseMetaFromPasteEvent(fakePasteEvent(base))?.features ?? []).toHaveLength(0);
  });

  it('drops features with non-integer segment coordinates', () => {
    const base = validMeta();
    base.features[0].segments = [{ start: 1.5, end: 10 }];
    expect(parseMetaFromPasteEvent(fakePasteEvent(base))?.features ?? []).toHaveLength(0);
  });

  it('drops features with empty or oversized segment lists', () => {
    const base = validMeta();
    base.features[0].segments = [];
    expect(parseMetaFromPasteEvent(fakePasteEvent(base))?.features ?? []).toHaveLength(0);
    base.features[0].segments = Array.from({ length: 100 }, (_, i) => ({ start: i, end: i }));
    expect(parseMetaFromPasteEvent(fakePasteEvent(base))?.features ?? []).toHaveLength(0);
  });

  it('caps feature and primer counts', () => {
    const spam = Array.from({ length: 500 }, (_, i) => ({
      name: `f${i}`,
      segments: [{ start: 0, end: 9 }],
    }));
    const base = validMeta();
    base.features = spam;
    expect(parseMetaFromPasteEvent(fakePasteEvent(base))).toBeNull();
  });

  it('sanitizes primer sequences to IUPAC and drops bad ones', () => {
    const base = validMeta();
    base.primers = [
      { name: 'ok', type: 'rev', primerSeq: 'ACGTRYSW' },
      { name: 'bad', type: 'fwd', primerSeq: 'ACGT1234!' },
    ];
    const parsed = parseMetaFromPasteEvent(fakePasteEvent(base));
    expect(parsed.primers).toHaveLength(1);
    expect(parsed.primers[0].name).toBe('ok');
  });

  it('drops malformed feature entries but keeps valid siblings', () => {
    const base = validMeta();
    base.features = [
      ...base.features,
      { name: 42, segments: [{ start: 0, end: 5 }] },
      { name: 'ok2', segments: [{ start: 0, end: 5 }] },
    ];
    const parsed = parseMetaFromPasteEvent(fakePasteEvent(base));
    expect(parsed.features.map((f) => f.name)).toEqual(['gene', 'ok2']);
  });

  it('returns null on invalid JSON', () => {
    const e = {
      clipboardData: { getData: () => '{not json' },
    };
    expect(parseMetaFromPasteEvent(e)).toBeNull();
  });

  it('returns null when flavor absent', () => {
    const e = { clipboardData: { getData: () => '' } };
    expect(parseMetaFromPasteEvent(e)).toBeNull();
  });

  it('preserves valid GenBank qualifiers and filters malformed entries', () => {
    const base = validMeta();
    base.features[0].qualifiers = [
      ['gene', 'example'],
      ['product', 'Example protein'],
      ['bad-key', 'discarded'],
      ['too_short'],
    ];
    const parsed = parseMetaFromPasteEvent(fakePasteEvent(base));
    expect(parsed.features[0].qualifiers).toEqual([
      ['gene', 'example'],
      ['product', 'Example protein'],
    ]);
  });

  it('clears stale annotation metadata on plain-text copies', async () => {
    const values = new Map();
    vi.stubGlobal('localStorage', {
      setItem: (key, value) => values.set(key, value),
      getItem: (key) => values.get(key) ?? null,
      removeItem: (key) => values.delete(key),
    });
    try {
      localStorage.setItem(
        'clipboardAnnotations',
        JSON.stringify({ text: 'ACGT', meta: validMeta() }),
      );
      await writePlainClipboard('TTTT');
      expect(localStorage.getItem('clipboardAnnotations')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
