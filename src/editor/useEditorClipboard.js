import { useCallback, useEffect } from 'react';
import { featureSelRange } from '../editorConstants';
import { matchedSeqOf, reverseComplement } from './seqUtils';
import { buildAmplimer, findSelectedPrimer, getSelectedPrimerPair } from './primerSelection';
import { enzymeFragmentRanges } from './selectionStrand';
import {
  collectAnnotations,
  parseMetaFromPasteEvent,
  readClipboardMeta,
  writeAnnotatedClipboard,
  writePlainClipboard,
} from '../clipboardAnnotations';

function rangeSegments(start, end, totalLen) {
  return start <= end
    ? [{ start, end }]
    : [
        { start, end: totalLen - 1 },
        { start: 0, end },
      ];
}

function sliceSegments(seq, segments) {
  return segments.map((segment) => seq.substring(segment.start, segment.end + 1)).join('');
}

function positionSegments(positions) {
  const segments = [];
  for (const position of positions) {
    const last = segments[segments.length - 1];
    if (last && position === last.end + 1) last.end = position;
    else segments.push({ start: position, end: position });
  }
  return segments;
}

export default function useEditorClipboard({
  moleculeType = 'dna',
  cleanSeq,
  features,
  primers,
  translationSel,
  cdsFeatureDataRef,
  hasSelection,
  selStart,
  selEnd,
  selectionSegments,
  selectionStrand,
  hasTranslationSelection,
  selectionMode,
  translationBaseRange,
  selWraps,
  cursorIndex,
  onEditRequest,
  hidden,
  selectedPrimerIds,
  selectedPrimerSiteKeys,
  enrichedPrimers,
  topology,
  enzymes,
  isEnzymeSelection,
  selectedEnzymeIds,
}) {
  const writeClipboard = useCallback((text) => {
    if (text) writePlainClipboard(text).catch(() => {});
  }, []);

  const copySelection = useCallback(
    (mode = null, target = null) => {
      if (mode === 'translation') {
        const feature = target?.feature;
        const cds = feature
          ? cdsFeatureDataRef.current[feature.id]
          : translationSel
            ? cdsFeatureDataRef.current[translationSel.featureId]
            : null;
        if (!cds) return;
        const startCodon = feature ? 0 : translationSel.startCodon;
        const endCodon = feature ? cds.trans.length - 1 : translationSel.endCodon;
        const start = Math.min(startCodon, endCodon);
        const end = Math.max(startCodon, endCodon);
        const aa = cds.trans
          .slice(start, end + 1)
          .map((t) => t.aa)
          .join('');
        writeClipboard(aa);
        return;
      }

      const copyMode = mode || (selectionStrand === '-' ? 'antisense' : 'sense');
      const primer =
        target?.primer ||
        (selectionMode === 'primer' && selectedPrimerIds.length === 1
          ? findSelectedPrimer(enrichedPrimers, selectedPrimerIds[0], selectedPrimerSiteKeys[0])
          : null);
      if (primer) {
        const matched = matchedSeqOf(primer, cleanSeq);
        const sequence =
          primer.primerSeq || (primer.isFwd === false ? reverseComplement(matched) : matched);
        writeClipboard(copyMode === 'antisense' ? reverseComplement(sequence) : sequence);
        return;
      }

      let start;
      let end;
      let segments;
      if (target?.feature) {
        [start, end] = featureSelRange(target.feature);
        segments = target.feature.segments;
      } else if (target && target.selStart !== null && target.selEnd !== null) {
        start = target.selStart;
        end = target.selEnd;
        segments = target.selectionSegments;
      } else if (hasTranslationSelection && translationSel) {
        const cds = cdsFeatureDataRef.current[translationSel.featureId];
        if (!cds) return;
        const first = Math.min(translationSel.startCodon, translationSel.endCodon);
        const last = Math.max(translationSel.startCodon, translationSel.endCodon);
        let positions;
        if (cds.codingBases?.length) {
          positions = cds.codingBases.slice(first * 3, last * 3 + 3);
          const feature = features.find((item) => item.id === translationSel.featureId);
          if (feature?.strand === '-') positions.reverse();
        } else {
          const posSet = new Set();
          for (let i = first; i <= last; i++) {
            const codon = cds.trans[i];
            if (codon) for (const base of codon.bases) posSet.add(base);
          }
          positions = [...posSet].sort((a, b) => a - b);
        }
        if (!positions.length) return;
        start = positions[0];
        end = positions[positions.length - 1];
        segments = positionSegments(positions);
      } else {
        if (!hasSelection) return;
        start = selStart;
        end = selEnd;
        segments = selectionSegments;
      }

      if (!target && isEnzymeSelection) {
        const fragment = enzymeFragmentRanges(enzymes, selectedEnzymeIds);
        const range = copyMode === 'antisense' ? fragment?.antisense : fragment?.sense;
        if (range) {
          start = range.start;
          end = range.end;
          segments = null;
        }
      }

      if (start === undefined || start === null || end === undefined || end === null) return;
      const ranges = segments?.length ? segments : rangeSegments(start, end, cleanSeq.length);
      const sense = sliceSegments(cleanSeq, ranges);
      if (!sense) return;
      let text = copyMode === 'antisense' ? reverseComplement(sense) : sense;
      if (copyMode === 'antisense' && moleculeType === 'rna') {
        text = text.replace(/T/g, 'U').replace(/t/g, 'u');
      }
      if (copyMode === 'sense') {
        const meta = collectAnnotations({ features, primers }, start, end, cleanSeq.length, ranges);
        writeAnnotatedClipboard(text, meta);
      } else {
        writeClipboard(text);
      }
    },
    [
      moleculeType,
      hasSelection,
      cleanSeq,
      selStart,
      selEnd,
      selectionSegments,
      selectionStrand,
      hasTranslationSelection,
      translationSel,
      cdsFeatureDataRef,
      features,
      primers,
      writeClipboard,
      selectionMode,
      selectedPrimerIds,
      selectedPrimerSiteKeys,
      enrichedPrimers,
      enzymes,
      isEnzymeSelection,
      selectedEnzymeIds,
    ],
  );

  const copyAmplimer = useCallback(() => {
    const pair = getSelectedPrimerPair(enrichedPrimers, selectedPrimerIds, selectedPrimerSiteKeys);
    if (!pair) return;
    const amplimer = buildAmplimer(pair.fwdPrimer, pair.revPrimer, cleanSeq, topology);
    if (amplimer) writeClipboard(amplimer.sequence);
  }, [
    selectedPrimerIds,
    selectedPrimerSiteKeys,
    enrichedPrimers,
    cleanSeq,
    writeClipboard,
    topology,
  ]);

  const requestPaste = useCallback(
    (clipboardText, clipboardMeta = null) => {
      if (!clipboardText || !onEditRequest || selWraps) return;
      if (hasTranslationSelection) {
        const range = translationBaseRange();
        if (!range) return;
        const [minPos, maxPos] = range;
        onEditRequest({
          type: 'replace',
          cursorIndex: minPos,
          selStart: minPos,
          selEnd: maxPos,
          selectedText: cleanSeq.substring(minPos, maxPos + 1),
          clipboardText,
          clipboardMeta,
        });
        return;
      }
      if (hasSelection) {
        onEditRequest({
          type: 'replace',
          cursorIndex: selStart,
          selStart,
          selEnd,
          selectedText: cleanSeq.substring(selStart, selEnd + 1),
          clipboardText,
          clipboardMeta,
        });
      } else if (cursorIndex !== null) {
        onEditRequest({ type: 'insert', cursorIndex, clipboardText, clipboardMeta });
      }
    },
    [
      onEditRequest,
      hasSelection,
      hasTranslationSelection,
      translationBaseRange,
      selWraps,
      cursorIndex,
      selStart,
      selEnd,
      cleanSeq,
    ],
  );

  const pasteFromClipboard = useCallback(() => {
    navigator.clipboard
      .readText()
      .then((t) => {
        if (!t) return;
        requestPaste(t, readClipboardMeta(t));
      })
      .catch(() => {});
  }, [requestPaste]);

  const convertSelectionCase = useCallback(
    (toUpper) => {
      if (hasTranslationSelection) {
        const range = translationBaseRange();
        if (!range || !onEditRequest) return;
        const [minPos, maxPos] = range;
        const selectedText = cleanSeq.substring(minPos, maxPos + 1);
        onEditRequest({
          type: 'replace',
          cursorIndex: minPos,
          selStart: minPos,
          selEnd: maxPos,
          selectedText,
          clipboardText: toUpper ? selectedText.toUpperCase() : selectedText.toLowerCase(),
        });
        return;
      }
      if (!hasSelection || selWraps || selectionMode !== 'text' || !onEditRequest) return;
      const selectedText = cleanSeq.substring(selStart, selEnd + 1);
      onEditRequest({
        type: 'replace',
        cursorIndex: selStart,
        selStart,
        selEnd,
        selectedText,
        clipboardText: toUpper ? selectedText.toUpperCase() : selectedText.toLowerCase(),
      });
    },
    [
      hasSelection,
      selWraps,
      selectionMode,
      hasTranslationSelection,
      translationBaseRange,
      onEditRequest,
      cleanSeq,
      selStart,
      selEnd,
    ],
  );

  useEffect(() => {
    if (!onEditRequest || hidden) return undefined;
    const onPaste = (e) => {
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
      const clipboardText = e.clipboardData?.getData('text') || '';
      if (!clipboardText) return;
      const meta = parseMetaFromPasteEvent(e) || readClipboardMeta(clipboardText);
      e.preventDefault();
      requestPaste(clipboardText, meta);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [onEditRequest, requestPaste, hidden]);

  return {
    copySelection,
    copyAmplimer,
    writeClipboard,
    pasteFromClipboard,
    toUppercase: useCallback(() => convertSelectionCase(true), [convertSelectionCase]),
    toLowercase: useCallback(() => convertSelectionCase(false), [convertSelectionCase]),
  };
}
