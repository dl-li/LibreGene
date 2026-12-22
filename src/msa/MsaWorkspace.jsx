import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  ChevronDown,
  Copy,
  Download,
  FilePlus2,
  LoaderCircle,
  Redo2,
  Rows3,
  Save,
  Sigma,
  Undo2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  alignMsa,
  exportMsaFasta,
  getProjectById,
  isTauri,
  saveFile,
  saveFileDialog,
  updateMsa,
  undoProjectEdit,
  redoProjectEdit,
} from '../tauriApi';
import MsaEditor from './MsaEditor';
import useSessionEditLog from '../workspace/useSessionEditLog';
import { AddSequencesDialog, MsaSequencesDialog, PairwiseStatsDialog } from './MsaDialogs';
import {
  computeAveragePairwiseIdentity,
  detectMsaMoleculeType,
  selectionToFasta,
} from './msaAnalysis';
import { T, useTranslation } from '@/i18n';
import { isMsaSavePath, msaSaveBaseName } from '../saveFormats';
import { applyMsaProjectMutation, snapshotKey, snapshotOf } from './msaProjectState';

function MsaWorkspace({
  projectId,
  projectName,
  initialData,
  hidden,
  agentLocked,
  onDirtyChange,
  registerHandle,
  onProjectsSync,
  onRekey,
  leftViewportInset = 0,
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState(initialData?.msaRows || []);
  const [moleculeType, setMoleculeType] = useState(initialData?.moleculeType || 'dna');
  const [aligned, setAligned] = useState(initialData?.msaAligned || false);
  const [referenceRowId, setReferenceRowId] = useState(initialData?.referenceRowId || null);
  const [loading, setLoading] = useState(!initialData);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dirty, setDirty] = useState(initialData?.dirty ?? projectId.startsWith('untitled-'));
  const [colorMode, setColorMode] = useState('base');
  const [selection, setSelection] = useState(null);
  const [hiddenRowIds, setHiddenRowIds] = useState(() => new Set());
  const [addOpen, setAddOpen] = useState(false);
  const [sequencesOpen, setSequencesOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const projectIdRef = useRef(projectId);
  const latestRevisionRef = useRef(initialData?.revision || 0);
  const dirtyRef = useRef(dirty);
  const baselineRef = useRef(snapshotKey(snapshotOf(initialData || {})));
  const { canUndo, canRedo } = useSessionEditLog(projectId);
  const selectionAnchorRef = useRef(null);
  const currentSnapshotRef = useRef(null);
  currentSnapshotRef.current = { rows, moleculeType, aligned, referenceRowId };

  const updateDirty = useCallback((snapshot) => {
    const next =
      projectIdRef.current.startsWith('untitled-') || snapshotKey(snapshot) !== baselineRef.current;
    dirtyRef.current = next;
    setDirty(next);
  }, []);

  const clearSelection = useCallback(() => {
    setSelection(null);
    selectionAnchorRef.current = null;
  }, []);

  const applyData = useCallback(
    (data) => {
      const next = applyMsaProjectMutation(data, {
        latestRevisionRef,
        setRows,
        setMoleculeType,
        setAligned,
        setReferenceRowId,
      });
      if (next) clearSelection();
      return next;
    },
    [clearSelection],
  );
  const syncProjects = useCallback(
    (data, sourceId) => {
      if (data.projects && projectIdRef.current === sourceId) onProjectsSync(data.projects);
    },
    [onProjectsSync],
  );

  useEffect(() => {
    projectIdRef.current = projectId;
  }, [projectId]);

  useEffect(() => {
    let cancelled = false;
    const sourceId = projectIdRef.current;
    setLoading(true);
    const load = initialData?.msaRows
      ? Promise.resolve(initialData)
      : getProjectById(sourceId, 'all');
    load
      .then((data) => {
        if (cancelled) return;
        if (!data || data.error) {
          setError(data?.error || t('Failed to load MSA'));
          return;
        }
        const snapshot = applyData(data);
        if (!snapshot) return;
        baselineRef.current = snapshotKey(snapshot);
        const nextDirty = data.dirty === true || sourceId.startsWith('untitled-');
        dirtyRef.current = nextDirty;
        setDirty(nextDirty);
      })
      .catch((loadError) => {
        if (!cancelled) setError(loadError?.message || String(loadError));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Save As rekeys this mounted workspace; it must not rehydrate the opening snapshot.
  }, [initialData, applyData, t]);

  useEffect(() => {
    onDirtyChange(projectId, dirty);
  }, [projectId, dirty, onDirtyChange]);

  const commit = useCallback(
    async (snapshot) => {
      if (agentLocked) return { ok: false, error: 'Project is locked by an agent' };
      const sourceId = projectIdRef.current;
      try {
        const data = await updateMsa(
          sourceId,
          snapshot.rows,
          snapshot.moleculeType,
          snapshot.aligned,
          snapshot.referenceRowId,
        );
        if (!data || data.error) return { ok: false, error: data?.error || 'MSA update failed' };
        const next = applyData(data);
        if (!next) return { ok: true };
        updateDirty(next);
        syncProjects(data, sourceId);
        setError('');
        return { ok: true };
      } catch (commitError) {
        return { ok: false, error: commitError?.message || String(commitError) };
      }
    },
    [agentLocked, applyData, syncProjects, updateDirty],
  );

  const runAndReport = useCallback(
    async (operation) => {
      const result = await operation();
      if (!result?.ok) setError(result?.error || t('Operation failed'));
      return result;
    },
    [t],
  );

  const handleAlign = useCallback(async () => {
    if (busy || agentLocked) return;
    setBusy(true);
    setError('');
    const sourceId = projectIdRef.current;
    try {
      const data = await alignMsa(sourceId);
      if (!data || data.error) {
        setError(data?.error || t('Alignment failed'));
        return;
      }
      const next = applyData({
        ...data,
        referenceRowId: referenceRowId || data.referenceRowId || null,
      });
      if (!next) return;
      updateDirty(next);
      syncProjects(data, sourceId);
      setNotice(t('Aligned with MUSCLE 5.3'));
    } catch (alignError) {
      setError(alignError?.message || String(alignError));
    } finally {
      setBusy(false);
    }
  }, [busy, agentLocked, referenceRowId, applyData, syncProjects, updateDirty, t]);

  const restoreHistory = useCallback(
    async (direction) => {
      if (busy || agentLocked) return;
      setBusy(true);
      setError('');
      const sourceId = projectIdRef.current;
      try {
        const command = direction === 'undo' ? undoProjectEdit : redoProjectEdit;
        const data = await command(sourceId);
        if (!data || data.error) {
          setError(data?.error || `${direction} failed`);
          return;
        }
        const next = applyData(data);
        if (!next) return;
        updateDirty(next);
        syncProjects(data, sourceId);
      } catch (historyError) {
        setError(historyError?.message || String(historyError));
      } finally {
        setBusy(false);
      }
    },
    [busy, agentLocked, applyData, syncProjects, updateDirty],
  );
  const handleUndo = useCallback(() => restoreHistory('undo'), [restoreHistory]);
  const handleRedo = useCallback(() => restoreHistory('redo'), [restoreHistory]);

  const finishSave = useCallback(
    (result, sourceId, savedSnapshot) => {
      if (result.rekeyedFrom === sourceId) {
        projectIdRef.current = result.projectId;
        onRekey(sourceId, result.projectId);
      }
      const clean =
        result.dirty === false &&
        result.currentRevision === result.savedRevision &&
        snapshotKey(currentSnapshotRef.current) === snapshotKey(savedSnapshot);
      baselineRef.current = clean ? snapshotKey(savedSnapshot) : baselineRef.current;
      dirtyRef.current = !clean;
      setDirty(!clean);
      return clean;
    },
    [onRekey],
  );

  const handleSaveAs = useCallback(async () => {
    if (!isTauri) return false;
    const rawName = projectIdRef.current.startsWith('untitled-')
      ? projectName || 'alignment'
      : projectIdRef.current.replace(/\\/g, '/').split('/').pop();
    const base = msaSaveBaseName(rawName);
    const path = await saveFileDialog(`${base}.msa.fa`, 'msa.fa');
    if (!path) return false;
    const sourceId = projectIdRef.current;
    const savedSnapshot = currentSnapshotRef.current;
    try {
      const result = await saveFile(sourceId, path);
      if (result && !result.error) {
        setNotice(t('Saved aligned FASTA'));
        return finishSave(result, sourceId, savedSnapshot);
      }
      setError(result?.error || t('Save failed'));
    } catch (saveError) {
      setError(saveError?.message || String(saveError));
    }
    return false;
  }, [finishSave, projectName, t]);

  const handleSave = useCallback(async () => {
    if (!isTauri) return false;
    if (!isMsaSavePath(projectIdRef.current)) return handleSaveAs();
    const sourceId = projectIdRef.current;
    const savedSnapshot = currentSnapshotRef.current;
    try {
      const result = await saveFile(sourceId, sourceId);
      if (result && !result.error) {
        setNotice(t('Saved aligned FASTA'));
        return finishSave(result, sourceId, savedSnapshot);
      }
      setError(result?.error || t('Save failed'));
    } catch (saveError) {
      setError(saveError?.message || String(saveError));
    }
    return false;
  }, [finishSave, handleSaveAs, t]);

  const handleExport = useCallback(async () => {
    const rawName = projectName || 'alignment';
    const base = msaSaveBaseName(rawName);
    const path = await saveFileDialog(`${base}-unaligned.fa`, 'fa');
    if (!path) return;
    try {
      const result = await exportMsaFasta(projectIdRef.current, path, true);
      if (result?.error) setError(result.error);
      else setNotice(t('Exported unaligned FASTA'));
    } catch (exportError) {
      setError(exportError?.message || String(exportError));
    }
  }, [projectName, t]);

  useEffect(() => {
    registerHandle(projectId, {
      save: handleSave,
      saveAs: handleSaveAs,
      isDirty: () => dirtyRef.current,
      getProjectId: () => projectIdRef.current,
      moleculeType,
      projectKind: 'msa',
      alignmentEnabled: false,
    });
    return () => registerHandle(projectId, null);
  }, [projectId, registerHandle, handleSave, handleSaveAs, moleculeType]);

  useEffect(() => {
    if (hidden) return undefined;
    const handler = (event) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === 's') {
        event.preventDefault();
        if (event.shiftKey) handleSaveAs();
        else handleSave();
      } else if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) handleRedo();
        else handleUndo();
      } else if (key === 'y') {
        event.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [hidden, handleSave, handleSaveAs, handleUndo, handleRedo]);

  const visibleRows = useMemo(() => {
    const filtered = rows.filter((row) => !hiddenRowIds.has(row.id));
    if (!referenceRowId) return filtered;
    const reference = filtered.find((row) => row.id === referenceRowId);
    return reference
      ? [reference, ...filtered.filter((row) => row.id !== referenceRowId)]
      : filtered;
  }, [rows, hiddenRowIds, referenceRowId]);

  useEffect(() => {
    if (
      referenceRowId &&
      (hiddenRowIds.has(referenceRowId) || !rows.some((row) => row.id === referenceRowId))
    ) {
      setReferenceRowId(null);
    }
    if (!referenceRowId && colorMode === 'reference') setColorMode('consensus');
  }, [referenceRowId, hiddenRowIds, rows, colorMode]);

  const averageIdentity = useMemo(
    () => computeAveragePairwiseIdentity(visibleRows, aligned, moleculeType),
    [visibleRows, aligned, moleculeType],
  );
  const columnCount = aligned
    ? visibleRows[0]?.alignedSequence.length || 0
    : visibleRows.reduce((max, row) => Math.max(max, row.sequence.length), 0);

  const handleSelection = useCallback(
    (rowIndex, col, dragging) => {
      if (rowIndex == null) {
        clearSelection();
        return;
      }
      if (!dragging || !selectionAnchorRef.current) {
        selectionAnchorRef.current = { row: rowIndex, col };
      }
      const anchor = selectionAnchorRef.current;
      setSelection({ startRow: anchor.row, endRow: rowIndex, startCol: anchor.col, endCol: col });
    },
    [clearSelection],
  );

  const copySelection = useCallback(async () => {
    if (!selection) return;
    const text = selectionToFasta(visibleRows, aligned, selection);
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setNotice(t('Selection copied as FASTA'));
  }, [selection, visibleRows, aligned, t]);

  const openSequences = useCallback(() => setSequencesOpen(true), []);

  return (
    <main
      className={hidden ? 'hidden' : 'flex h-full min-h-0 w-full flex-col bg-background'}
      style={{ paddingLeft: leftViewportInset }}
    >
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-2">
        <Button size="sm" onClick={handleAlign} disabled={busy || agentLocked || !rows.length}>
          {busy ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <AlignLeft className="size-4" />
          )}
          {aligned ? <T>{'Realign'}</T> : <T>{'Align'}</T>}
        </Button>
        <Button size="sm" variant="outline" onClick={() => setAddOpen(true)} disabled={agentLocked}>
          <FilePlus2 className="size-4" /> <T>{'Add'}</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => setSequencesOpen(true)}>
          <Rows3 className="size-4" /> <T>{'Sequences'}</T>
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => setStatsOpen(true)}
          disabled={visibleRows.length < 2}
        >
          <Sigma className="size-4" /> <T>{'Statistics'}</T>
        </Button>
        <div className="mx-1 h-5 w-px bg-border" />
        <Select
          value={moleculeType}
          onValueChange={(value) =>
            runAndReport(() => commit({ ...currentSnapshotRef.current, moleculeType: value }))
          }
        >
          <SelectTrigger className="h-8 w-28 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="dna">
              <T>{'DNA'}</T>
            </SelectItem>
            <SelectItem value="rna">
              <T>{'RNA'}</T>
            </SelectItem>
            <SelectItem value="protein">
              <T>{'Protein'}</T>
            </SelectItem>
          </SelectContent>
        </Select>
        <Select value={colorMode} onValueChange={setColorMode}>
          <SelectTrigger className="h-8 w-32 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="base">
              <T>{'Residue colors'}</T>
            </SelectItem>
            <SelectItem value="black">
              <T>{'Black residues'}</T>
            </SelectItem>
            <SelectItem value="consensus">
              <T>{'vs Consensus'}</T>
            </SelectItem>
            <SelectItem value="reference" disabled={!referenceRowId}>
              <T>{'vs Reference'}</T>
            </SelectItem>
          </SelectContent>
        </Select>
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            title={t('Undo')}
            disabled={!canUndo || busy}
            onClick={handleUndo}
          >
            <Undo2 className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            title={t('Redo')}
            disabled={!canRedo || busy}
            onClick={handleRedo}
          >
            <Redo2 className="size-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            className="size-8"
            title={t('Copy selection as FASTA')}
            disabled={!selection}
            onClick={copySelection}
          >
            <Copy className="size-4" />
          </Button>
          <div className="flex items-center">
            <Button size="sm" variant="outline" className="rounded-r-none" onClick={handleSave}>
              <Save className="size-4" /> <T>{'Save'}</T>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  className="w-8 rounded-l-none border-l-0 px-0"
                  title={t('Save options')}
                >
                  <ChevronDown className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={handleSaveAs}>
                  <T>{'Save As…'}</T>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={handleExport}>
                  <Download /> <T>{'Export Ungapped FASTA'}</T>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      {!aligned && !loading && (
        <div className="border-b border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/45 dark:text-amber-300">
          <T>
            {
              'Sequences are not aligned. Add at least two sequences and choose Align. Saving preserves the ungapped collection.'
            }
          </T>
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between border-b border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-700 dark:border-red-900/70 dark:bg-red-950/45 dark:text-red-300">
          <span>{error}</span>
          <button onClick={() => setError('')} className="ml-3 underline">
            <T>{'Dismiss'}</T>
          </button>
        </div>
      )}
      {notice && (
        <button
          className="border-b border-teal-200 bg-teal-50 px-3 py-1 text-left text-xs text-teal-800 dark:border-teal-900/70 dark:bg-teal-950/45 dark:text-teal-300"
          onClick={() => setNotice('')}
        >
          <T>{notice}</T>
        </button>
      )}

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          <LoaderCircle className="mr-2 size-4 animate-spin" /> <T>{'Loading MSA…'}</T>
        </div>
      ) : (
        <MsaEditor
          rows={visibleRows}
          aligned={aligned}
          moleculeType={moleculeType}
          referenceRowId={referenceRowId}
          colorMode={colorMode}
          selection={selection}
          onSelectionChange={handleSelection}
          onOpenSequences={openSequences}
          hidden={hidden}
        />
      )}

      <div className="flex items-center gap-4 border-t border-border/60 px-3 py-1.5 text-xs text-muted-foreground">
        <span>
          {t('{count} sequences', { count: rows.length })}
          {hiddenRowIds.size ? t(' ({count} hidden)', { count: hiddenRowIds.size }) : ''}
        </span>
        <span>
          {columnCount} <T>{'columns'}</T>
        </span>
        <span>
          <T>{'Average pairwise identity:'}</T>{' '}
          {averageIdentity == null ? '—' : `${(averageIdentity * 100).toFixed(1)}%`}
        </span>
        <span className="ml-auto">
          <T>{'MUSCLE 5.3 · gap-excluded identity'}</T>
        </span>
      </div>

      <AddSequencesDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        onConfirm={(newRows) =>
          runAndReport(() =>
            commit({
              ...currentSnapshotRef.current,
              rows: [...rows, ...newRows],
              moleculeType: detectMsaMoleculeType([...rows, ...newRows]),
              aligned: false,
            }),
          )
        }
      />
      <MsaSequencesDialog
        open={sequencesOpen}
        onOpenChange={setSequencesOpen}
        rows={rows}
        hiddenRowIds={hiddenRowIds}
        referenceRowId={referenceRowId}
        onToggleHidden={(id) => {
          clearSelection();
          setHiddenRowIds((previous) => {
            const next = new Set(previous);
            if (next.has(id)) next.delete(id);
            else if (next.size < rows.length - 1) next.add(id);
            return next;
          });
        }}
        onSetReference={(id) => {
          clearSelection();
          setReferenceRowId(id);
          if (!id && colorMode === 'reference') setColorMode('consensus');
        }}
        onChange={(nextRows) =>
          runAndReport(() =>
            commit({
              ...currentSnapshotRef.current,
              rows: nextRows,
            }),
          )
        }
      />
      <PairwiseStatsDialog
        open={statsOpen}
        onOpenChange={setStatsOpen}
        rows={visibleRows}
        aligned={aligned}
        moleculeType={moleculeType}
      />
    </main>
  );
}

export default memo(MsaWorkspace);
