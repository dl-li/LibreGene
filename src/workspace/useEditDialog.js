import { useState, useCallback } from 'react';
import { addPrimers, updateSequence } from '../tauriApi';
import { adjustAlignmentsForEdit } from '../alignmentEdit';
import { adjustEnzymesForEdit, adjustPrimersForEdit } from '../derivedEdit';
import { adjustTextColorsForEdit } from '../editor/textColors';
import { EMPTY_ARRAY } from './constants';
import { applyProjectMutation } from './projectMutation';
import { convertThymineToUracil } from '../sequenceShortcuts';

// Pasted annotations supersede pre-existing features fully covered by the
// replaced span (adjustAnnotations keeps them on equal-length replaces by
// design — point mutations must not drop annotations), otherwise the paste
// duplicates them: a reverse-complemented CDS next to the original.
export function dropCoveredFeatures(features, editStart, editEnd) {
  return features.filter((f) => {
    const segs = f.segments && f.segments.length ? f.segments : [{ start: f.start, end: f.end }];
    return !segs.every((s) => s.start >= editStart && s.end <= editEnd);
  });
}

export function buildPrimerImports(primerAnnotations, existingEntries) {
  const allNames = new Set(existingEntries.map((entry) => entry.name));
  return primerAnnotations.map((ap, i) => {
    let name = ap.name;
    if (allNames.has(name)) {
      let n = 2;
      while (allNames.has(`${name} (${n})`)) n++;
      name = `${name} (${n})`;
    }
    allNames.add(name);
    return {
      id: `primer_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 8)}`,
      name,
      type: ap.type,
      primerSeq: ap.primerSeq,
    };
  });
}

export function buildPostEditSelection({ mode, cursorIndex, selStart, newLen, version }) {
  const postCursor =
    mode === 'insert' ? cursorIndex + newLen : mode === 'delete' ? selStart : selStart + newLen;
  const postSelStart = mode === 'insert' ? cursorIndex : mode === 'delete' ? null : selStart;
  const postSelEnd =
    mode === 'insert' ? cursorIndex + newLen - 1 : mode === 'delete' ? null : selStart + newLen - 1;
  return {
    version,
    cursorIndex: postCursor,
    selStart: postSelStart,
    selEnd: postSelEnd,
    selectionMode: postSelStart === null ? 'none' : 'text',
    selectedPrimerIds: [],
    isEnzymeSelection: false,
    selectedEnzymeIds: [],
    translationSel: null,
  };
}

export function restoreEditSnapshot(snapshot, setters) {
  setters.setSequence(snapshot.sequence);
  setters.setFeatures(snapshot.features || EMPTY_ARRAY);
  setters.setTextColorsTop(snapshot.textColorsTop || EMPTY_ARRAY);
  setters.setTextColorsBottom(snapshot.textColorsBottom || EMPTY_ARRAY);
  setters.setAlignments(snapshot.alignments || EMPTY_ARRAY);
  if (snapshot.enzymes) setters.setEnzymes?.(snapshot.enzymes);
  if (snapshot.primers) setters.setPrimers?.(snapshot.primers);
  setters.setIsDirty(snapshot.isDirty);
  if (snapshot.selection) {
    setters.setRestoreState({
      ...snapshot.selection,
      version: ++setters.undoVersionRef.current,
    });
  }
}

export default function useEditDialog({
  agentLockedRef,
  operationGenRef,
  projectIdRef,
  latestRevisionRef,
  setRestoreState,
  undoVersionRef,
  sequence,
  features,
  enzymes,
  primers,
  alignments,
  textColorsTop,
  textColorsBottom,
  isDirty,
  setSequence,
  setFeatures,
  setEnzymes,
  setPrimers,
  setAlignments,
  setTextColorsTop,
  setTextColorsBottom,
  setIsDirty,
  onProjectsSync,
  onEnzymesStale,
  onError,
  isDna,
}) {
  const [editDialog, setEditDialog] = useState({
    open: false,
    mode: 'insert',
    cursorIndex: null,
    selStart: null,
    selEnd: null,
    selectedText: '',
    initialText: '',
    clipboardMeta: null,
    previousSelection: null,
  });

  /**
   * 调整特征/注释放置位置以适配编辑后的序列。
   * 编辑会删除 [editStart, editEnd] 区间（oldLen 个碱基），
   * 然后插入 newLen 个碱基。
   * 编辑区之外的特征位置保持与原序列的相对偏移不变。
   * 等长替换（delta === 0）不改变任何坐标，特征原样保留。
   */
  const adjustAnnotations = useCallback((anns, editStart, editEnd, oldLen, newLen) => {
    const delta = newLen - oldLen;
    if (delta === 0) return anns; // no-op / equal-length replace keeps all coordinates

    return anns
      .map((ann) => {
        const adjustSegments = (segments) => {
          if (!segments || !segments.length) return segments;
          return segments
            .map((seg) => {
              let { start: s, end: e } = seg;
              if (e < editStart) return seg;
              if (s > editEnd) return { ...seg, start: s + delta, end: e + delta };
              // spans
              const ns = s < editStart ? s : editStart + newLen;
              const ne = e > editEnd ? e + delta : editStart + newLen - 1;
              if (ns > ne) return null;
              return { ...seg, start: ns, end: ne };
            })
            .filter(Boolean);
        };

        if (ann.segments && ann.segments.length) {
          // Derive start/end from adjusted segments so wrap-origin features
          // (start > end, segments in join order) shift correctly.
          const newSegments = adjustSegments(ann.segments);
          if (!newSegments.length) return null;
          return {
            ...ann,
            start: newSegments[0].start,
            end: newSegments[newSegments.length - 1].end,
            segments: newSegments,
          };
        }

        let newStart, newEnd;
        if (ann.end < editStart) {
          // entirely before – unchanged
          return ann;
        }
        if (ann.start > editEnd) {
          // entirely after – shift
          newStart = ann.start + delta;
          newEnd = ann.end + delta;
        } else {
          // spans the edit
          newStart = ann.start < editStart ? ann.start : editStart + newLen;
          newEnd = ann.end > editEnd ? ann.end + delta : editStart + newLen - 1;
        }

        if (newStart > newEnd) return null;

        return { ...ann, start: newStart, end: newEnd };
      })
      .filter(Boolean);
  }, []);

  // --- Edit dialog confirmed (insert/delete/replace) ---
  const handleEditConfirm = useCallback(
    async (result, edit = editDialog) => {
      if (agentLockedRef.current) return;
      const gen = ++operationGenRef.current;
      const { mode, cursorIndex, selStart, selEnd, previousSelection } = edit;
      let newSeq;
      const currentSeq = sequence || '';
      let editStart, editEnd, oldLen, newLen;

      // Compute the new sequence and save edit parameters for feature adjustment
      if (mode === 'insert') {
        const cleaned = (result.sequence || '').replace(/\s/g, '');
        if (!cleaned) {
          setEditDialog((prev) => ({ ...prev, open: false }));
          return;
        }
        editStart = cursorIndex;
        editEnd = cursorIndex - 1; // no deletion range
        oldLen = 0;
        newLen = cleaned.length;
        newSeq = currentSeq.slice(0, cursorIndex) + cleaned + currentSeq.slice(cursorIndex);
      } else if (mode === 'delete') {
        if (selStart === null || selEnd === null) {
          setEditDialog((prev) => ({ ...prev, open: false }));
          return;
        }
        editStart = selStart;
        editEnd = selEnd;
        oldLen = selEnd - selStart + 1;
        newLen = 0;
        newSeq = currentSeq.slice(0, selStart) + currentSeq.slice(selEnd + 1);
      } else if (mode === 'replace') {
        const cleaned = (result.sequence || '').replace(/\s/g, '');
        if (selStart === null || selEnd === null) {
          setEditDialog((prev) => ({ ...prev, open: false }));
          return;
        }
        editStart = selStart;
        editEnd = selEnd;
        oldLen = selEnd - selStart + 1;
        newLen = cleaned.length;
        newSeq = currentSeq.slice(0, selStart) + cleaned + currentSeq.slice(selEnd + 1);
      } else {
        return;
      }

      // Close dialog
      setEditDialog((prev) => ({ ...prev, open: false }));

      // Compute adjusted features BEFORE backend call (for history and optimistic update)
      let adjustedFeatures = adjustAnnotations(
        features || EMPTY_ARRAY,
        editStart,
        editEnd,
        oldLen,
        newLen,
      );

      // Merge annotation features from clipboard
      const annotations = result.annotations;
      // Only the equal-length case needs this: length-changing replaces
      // already dropped covered features in adjustAnnotations, and checking
      // their shifted coordinates against the old span would misfire on
      // clipped boundary features.
      if (
        annotations &&
        annotations.features &&
        annotations.features.length > 0 &&
        newLen === oldLen
      ) {
        adjustedFeatures = dropCoveredFeatures(adjustedFeatures, editStart, editEnd);
      }
      let mergedFeatures = adjustedFeatures;
      if (annotations && annotations.features && annotations.features.length > 0) {
        const insertAnchor = mode === 'insert' ? cursorIndex : selStart;
        // Clamp the offset segments to the pasted span — mirrors the Rust
        // transfer_features_for_insert clamping, so a forged clipboard meta
        // can't push coordinates outside the insertion window.
        const newLen = (result.sequence || '').replace(/\s/g, '').length;
        const existingNames = new Set(adjustedFeatures.map((f) => f.name));
        const newFeats = [];
        annotations.features.forEach((af, i) => {
          const segsIn = Array.isArray(af.segments) ? af.segments : [];
          const segs = [];
          for (const s of segsIn) {
            const cs = Math.max(0, Math.min(s.start ?? 0, newLen - 1));
            const ce = Math.max(0, Math.min(s.end ?? 0, newLen - 1));
            if (cs <= ce) segs.push({ start: insertAnchor + cs, end: insertAnchor + ce });
          }
          if (segs.length === 0) return;
          let name = af.name;
          if (existingNames.has(name)) {
            let n = 2;
            while (existingNames.has(`${name} (${n})`)) n++;
            name = `${name} (${n})`;
          }
          existingNames.add(name);
          newFeats.push({
            id: `feature_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 8)}`,
            name,
            ftype: af.ftype,
            color: af.color,
            strand: af.strand,
            notes: af.notes,
            qualifiers: af.qualifiers,
            start: segs[0].start,
            end: segs[segs.length - 1].end,
            segments: segs,
          });
        });
        mergedFeatures = [...adjustedFeatures, ...newFeats];
      }

      const adjustedTextColorsTop = adjustTextColorsForEdit(
        textColorsTop || EMPTY_ARRAY,
        editStart,
        editEnd,
        oldLen,
        newLen,
      );
      const adjustedTextColorsBottom = adjustTextColorsForEdit(
        textColorsBottom || EMPTY_ARRAY,
        editStart,
        editEnd,
        oldLen,
        newLen,
      );
      // Optimistic UI update
      setSequence(newSeq);
      setFeatures(mergedFeatures);
      setTextColorsTop(adjustedTextColorsTop);
      setTextColorsBottom(adjustedTextColorsBottom);
      // Alignment models are anchored to template columns, so they have to be
      // carried over with the edit too — otherwise the lanes (and the
      // chromatogram riding on them) are drawn from the old model against the
      // new sequence until the backend's recomputed models land.
      setAlignments((prev) => adjustAlignmentsForEdit(prev, editStart, editEnd, oldLen, newLen));
      setEnzymes((prev) => adjustEnzymesForEdit(prev, editStart, editEnd, oldLen, newLen));
      setPrimers((prev) => adjustPrimersForEdit(prev, editStart, editEnd, oldLen, newLen));
      setIsDirty(true);
      setRestoreState(
        buildPostEditSelection({
          mode,
          cursorIndex,
          selStart,
          newLen,
          version: ++undoVersionRef.current,
        }),
      );

      const rollback = () => {
        if (operationGenRef.current !== gen) return;
        restoreEditSnapshot(
          {
            sequence: currentSeq,
            features,
            enzymes,
            primers,
            textColorsTop,
            textColorsBottom,
            alignments,
            isDirty,
            selection: previousSelection || {
              cursorIndex,
              selStart,
              selEnd,
              selectionMode: selStart === null ? 'none' : 'text',
              selectedPrimerIds: [],
              isEnzymeSelection: false,
              selectedEnzymeIds: [],
              translationSel: null,
            },
          },
          {
            setSequence,
            setFeatures,
            setTextColorsTop,
            setTextColorsBottom,
            setAlignments,
            setEnzymes,
            setPrimers,
            setIsDirty,
            setRestoreState,
            undoVersionRef,
          },
        );
      };

      // Send to backend for recomputation (enzymes, primer binding sites)
      try {
        const data = await updateSequence(
          projectIdRef.current,
          newSeq,
          mergedFeatures,
          null,
          adjustedTextColorsTop,
          adjustedTextColorsBottom,
        );
        if (operationGenRef.current !== gen) return;
        if (data && !data.error) {
          applyProjectMutation(
            data,
            {
              latestRevisionRef,
              setSequence,
              setFeatures,
              setEnzymes,
              setPrimers,
              setAlignments,
              setTextColorsTop,
              setTextColorsBottom,
              setIsDirty,
              onProjectsSync,
              onEnzymesStale,
            },
            { defaultDirty: true },
          );

          // Import primers from clipboard annotations (DNA only)
          if (annotations && annotations.primers && annotations.primers.length > 0 && isDna) {
            const primerImports = buildPrimerImports(annotations.primers, [
              ...(data.primers || []),
              ...(data.features || mergedFeatures),
            ]);
            try {
              const pData = await addPrimers(projectIdRef.current, primerImports);
              if (operationGenRef.current !== gen) return;
              if (pData && pData.primers) {
                applyProjectMutation(
                  pData,
                  { latestRevisionRef, setPrimers, setIsDirty, onProjectsSync },
                  { defaultDirty: true },
                );
              }
            } catch (pe) {
              onError('Import primers failed', pe);
            }
          }
        } else {
          onError('Sequence update failed', data?.error || 'Unknown error');
          rollback();
        }
      } catch (e) {
        onError('Sequence update failed', e);
        rollback();
      }
    },
    [
      sequence,
      editDialog,
      adjustAnnotations,
      features,
      enzymes,
      primers,
      alignments,
      textColorsTop,
      textColorsBottom,
      isDirty,
      onProjectsSync,
      onError,
      isDna,
      agentLockedRef,
      operationGenRef,
      projectIdRef,
      latestRevisionRef,
      setAlignments,
      setEnzymes,
      setFeatures,
      setIsDirty,
      setPrimers,
      onEnzymesStale,
      setRestoreState,
      setSequence,
      setTextColorsBottom,
      setTextColorsTop,
      undoVersionRef,
    ],
  );

  const handleConvertTToU = useCallback(() => {
    if (!sequence || !/[Tt]/.test(sequence)) return;
    return handleEditConfirm(
      { type: 'replace', sequence: convertThymineToUracil(sequence) },
      {
        mode: 'replace',
        cursorIndex: 0,
        selStart: 0,
        selEnd: sequence.length - 1,
        previousSelection: null,
      },
    );
  }, [sequence, handleEditConfirm]);

  return { editDialog, setEditDialog, handleEditConfirm, handleConvertTToU };
}
