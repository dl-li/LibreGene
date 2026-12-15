const STORAGE_KEY = 'clipboardAnnotations';

export function collectAnnotations(
  { features, primers },
  start,
  end,
  totalLen = 0,
  segments = null,
) {
  const collectedFeatures = [];
  const collectedPrimers = [];

  let offset = 0;
  const pieces = segments?.length
    ? segments.map((segment) => {
        const piece = [segment.start, segment.end, offset];
        offset += segment.end - segment.start + 1;
        return piece;
      })
    : start <= end
      ? [[start, end, 0]]
      : [
          [start, totalLen - 1, 0],
          [0, end, totalLen - start],
        ];
  const outLen = segments?.length
    ? offset
    : start <= end
      ? end - start + 1
      : totalLen - start + end + 1;

  if (features) {
    for (const f of features) {
      if (f.orf) continue;
      const segs =
        f.segments && f.segments.length > 0 ? f.segments : [{ start: f.start, end: f.end }];
      let hasOverlap = false;
      const clippedSegments = [];
      for (const [ps, pe, off] of pieces) {
        for (const seg of segs) {
          const s = Math.max(seg.start, ps);
          const e = Math.min(seg.end, pe);
          if (s <= e) {
            hasOverlap = true;
            clippedSegments.push({ start: s - ps + off, end: e - ps + off });
          }
        }
      }
      if (hasOverlap) {
        const feat = {
          name: f.name,
          ftype: f.ftype,
          color: f.color,
          strand: f.strand,
          notes: f.notes,
          qualifiers: f.qualifiers,
          segments: clippedSegments,
        };
        collectedFeatures.push(feat);
      }
    }
  }

  if (primers) {
    for (const p of primers) {
      const bs = p.bindingSites?.[0];
      if (!bs) continue;
      const matchStart = bs.templateStart ?? bs.matchStart;
      const matchEnd = bs.templateEnd != null ? bs.templateEnd - 1 : bs.matchEnd;
      if (matchStart == null || matchEnd == null) continue;
      if (pieces.some(([ps, pe]) => matchStart <= pe && matchEnd >= ps)) {
        collectedPrimers.push({ name: p.name, type: p.type, primerSeq: p.primerSeq });
      }
    }
  }

  if (collectedFeatures.length === 0 && collectedPrimers.length === 0) return null;

  return {
    app: 'libregene',
    version: 1,
    length: outLen,
    features: collectedFeatures,
    primers: collectedPrimers,
  };
}

/**
 * Transform clipboard annotation meta for a reverse-complemented paste:
 * mirror segment offsets within the copied span, flip strands, and reverse
 * segment order so the join reads 5'→3' on the new orientation. Primers are
 * re-seeded by name+seq and re-bound by the backend, so they pass through.
 */
export function revCompClipboardMeta(meta) {
  if (!meta) return null;
  const L = meta.length;
  const features = (meta.features || []).map((f) => ({
    ...f,
    strand: f.strand === '+' ? '-' : f.strand === '-' ? '+' : f.strand,
    segments: [...f.segments]
      .reverse()
      .map((s) => ({ start: L - 1 - s.end, end: L - 1 - s.start })),
  }));
  return { ...meta, features };
}

export function filterClipboardMeta(meta, { includeFeatures = true, includePrimers = true } = {}) {
  if (!meta) return null;
  const features = includeFeatures ? meta.features || [] : [];
  const primers = includePrimers ? meta.primers || [] : [];
  if (features.length === 0 && primers.length === 0) return null;
  return { ...meta, features, primers };
}

let clipboardWriteGeneration = 0;

export async function writePlainClipboard(text) {
  clipboardWriteGeneration += 1;
  localStorage.removeItem(STORAGE_KEY);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // ignore
  }
}

export async function writeAnnotatedClipboard(text, meta) {
  const generation = ++clipboardWriteGeneration;
  localStorage.removeItem(STORAGE_KEY);
  if (meta) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'web application/x-libregene-annotations': new Blob([JSON.stringify(meta)], {
            type: 'application/json',
          }),
        }),
      ]);
      if (generation === clipboardWriteGeneration) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ text, meta }));
      }
      return;
    } catch {
      if (generation !== clipboardWriteGeneration) return;
    }
  }
  if (generation !== clipboardWriteGeneration) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // ignore
  }
  if (generation !== clipboardWriteGeneration) return;
  if (meta) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ text, meta }));
  } else {
    localStorage.removeItem(STORAGE_KEY);
  }
}

export function readClipboardMeta(pastedText) {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const { text, meta } = JSON.parse(raw);
    if (!meta || !text) return null;
    if (text.replace(/\s/g, '') === pastedText.replace(/\s/g, '')) return meta;
  } catch {
    // ignore
  }
  return null;
}

/**
 * True when `text` is equivalent (whitespace/case-insensitive) to the sequence
 * the given clipboard meta was collected from. Uses the localStorage record
 * when the meta is the one stored there; otherwise falls back to
 * `fallbackText` (the text that accompanied the meta, e.g. from the same
 * paste event).
 */
export function metaMatchesText(meta, text, fallbackText) {
  if (!meta) return false;
  const norm = (s) => (s || '').replace(/\s/g, '').toUpperCase();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const { text: storedText, meta: storedMeta } = JSON.parse(raw);
      if (storedMeta && storedText && JSON.stringify(storedMeta) === JSON.stringify(meta)) {
        return norm(storedText) === norm(text);
      }
    }
  } catch {
    // ignore
  }
  if (fallbackText != null) {
    return norm(fallbackText) === norm(text) && norm(text).length === meta.length;
  }
  return norm(text).length === meta.length;
}

const MAX_PASTE_FEATURES = 200;
const MAX_PASTE_PRIMERS = 100;

function isInteger(n) {
  return Number.isInteger(n);
}

/// Strict shape/range validation for pasted annotation metadata.
///
/// The paste-event flavor (`application/x-libregene-annotations`) can be
/// forged by any local process via the OS clipboard API — the `app` marker
/// is just a string. Everything downstream (merge into the project,
/// update_sequence) trusts this structure, so reject anything that isn't
/// exactly the shape `collectAnnotations` produces: version 1, integer
/// length, bounded arrays, integer segment pairs within [0, length).
/// Anything else parses as "no annotations" and the paste proceeds as
/// plain sequence text.
function sanitizePastedMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  if (meta.app !== 'libregene') return null;
  if (meta.version !== 1) return null;
  if (!isInteger(meta.length) || meta.length < 1 || meta.length > 100_000_000) return null;

  const rawFeatures = Array.isArray(meta.features) ? meta.features : null;
  const rawPrimers = Array.isArray(meta.primers) ? meta.primers : null;
  if (!rawFeatures && !rawPrimers) return null;
  if (rawFeatures && rawFeatures.length > MAX_PASTE_FEATURES) return null;
  if (rawPrimers && rawPrimers.length > MAX_PASTE_PRIMERS) return null;

  const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : null);
  const sanitizeQualifiers = (value) => {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const entry of value.slice(0, 64)) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [key, val] = entry;
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) continue;
      const text = str(val, 4000);
      if (text !== null) out.push([key, text]);
    }
    return out;
  };

  const features = [];
  if (rawFeatures) {
    for (const f of rawFeatures) {
      if (!f || typeof f !== 'object') continue;
      const name = str(f.name, 200);
      if (!name) continue;
      const segs = Array.isArray(f.segments) ? f.segments : [];
      if (segs.length === 0 || segs.length > 64) continue;
      const segments = [];
      let ok = true;
      for (const seg of segs) {
        if (
          !seg ||
          !isInteger(seg.start) ||
          !isInteger(seg.end) ||
          seg.start < 0 ||
          seg.end < seg.start ||
          seg.end >= meta.length
        ) {
          ok = false;
          break;
        }
        segments.push({ start: seg.start, end: seg.end });
      }
      if (!ok) continue;
      features.push({
        name,
        ftype: str(f.ftype, 64) ?? 'misc_feature',
        color: /^#[0-9a-fA-F]{3,8}$/.test(String(f.color)) ? f.color : null,
        strand: ['+', '-', '.'].includes(f.strand) ? f.strand : '.',
        notes: str(f.notes, 4000) ?? '',
        qualifiers: sanitizeQualifiers(f.qualifiers),
        segments,
      });
    }
  }

  const primers = [];
  if (rawPrimers) {
    for (const p of rawPrimers) {
      if (!p || typeof p !== 'object') continue;
      const name = str(p.name, 200);
      if (!name) continue;
      const seq = str(p.primerSeq, 500);
      if (!seq || !/^[ACGTRYKMSWBDHVNacgtrykmswbdhvn]+$/.test(seq)) continue;
      primers.push({
        name,
        type: p.type === 'rev' ? 'rev' : 'fwd',
        primerSeq: seq,
      });
    }
  }

  if (features.length === 0 && primers.length === 0) return null;
  return { app: 'libregene', version: 1, length: meta.length, features, primers };
}

export function parseMetaFromPasteEvent(e) {
  try {
    const raw = e.clipboardData?.getData('application/x-libregene-annotations');
    if (!raw) return null;
    const meta = JSON.parse(raw);
    return sanitizePastedMeta(meta);
  } catch {
    // ignore
  }
  return null;
}
