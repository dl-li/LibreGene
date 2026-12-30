import { memo, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import SequenceEditor from './SequenceEditor';
import {
  getProjectById,
  saveFile,
  saveFileDialog,
  checkPrimersBinding,
  getChromatogram,
  getEnzymes,
  listenProjectUpdates,
  listenAgentMutationFocus,
  emitEditorMapSelection,
  listenMapSelection,
  listenMapWindowReady,
  listenMapFeatureOpen,
  isTauri,
} from './tauriApi';
import { orientChromatogram } from './chromatogram';
import FeatureScrollbar from './components/FeatureScrollbar';
import ContinuousOverview from './components/ContinuousOverview';
import ContinuousVerticalScrollbar from './components/ContinuousVerticalScrollbar';
import ContinuousAlignmentNavigator from './workspace/ContinuousAlignmentNavigator';
import { mapTextColorPalette } from './editor/textColors';
import { allowsNativeVerticalScroll } from './editor/continuousLayout';
import { openMapWindow } from './openMapWindow';
import { openPluginWindow } from './openPluginWindow';
import {
  loadProviderData,
  buildProviderIndex,
  findProviderEntry,
  hasProvider,
} from './enzymeProviders';
import { addMyPrimers, libraryToPrimers } from './myPrimers';
import useProjectData from './workspace/useProjectData';
import useUndoHistory from './workspace/useUndoHistory';
import useEditDialog from './workspace/useEditDialog';
import useProjectMutations from './workspace/useProjectMutations';
import useSessionEditLog from './workspace/useSessionEditLog';
import SessionEditLogDialog from './dialogs/SessionEditLogDialog';
import WorkspaceDialogs from './workspace/WorkspaceDialogs';
import { plugins, pluginAvailable } from './plugins';
import { EMPTY_ARRAY } from './workspace/constants';
import { copyAlignmentVisibility } from './workspace/hiddenAlignments';
import { createProjectSnapshot, projectSnapshotsEqual } from './workspace/projectSnapshot';
import { applyInitialProject, applyProjectMutation } from './workspace/projectMutation';
import WorkspaceError from './components/WorkspaceError';
import { useTranslation } from './i18n';
import { isNativeSavePath, nativeSaveExtension, nativeSaveFileName } from './saveFormats';
import { fileStemOf } from './recentFiles';

const openRnaFoldWindow = () => openPluginWindow(plugins.find((plugin) => plugin.id === 'rnaFold'));

function ProjectWorkspace({
  projectId,
  projectName,
  hidden,
  initialData,
  topology = 'circular',
  backendStatus,
  methylationSystems,
  methylationOverlap,
  primerSeedLength,
  alignmentAlgorithm,
  tmParams,
  primerTmMode,
  onPrimerTmModeChange,
  caseDisplay,
  layoutParams,
  showFeatures,
  onToggleFeatures,
  pluginToggles,
  pluginSettings,
  alwaysExpandFeatures,
  onToggleAlwaysExpandFeatures,
  alwaysExpandPrimers,
  onToggleAlwaysExpandPrimers,
  showPrimers,
  onTogglePrimers,
  featureLabelsBelow,
  onFeatureLabelsBelowChange,
  thickFeatureLines = false,
  onToggleThickFeatureLines,
  showEnzymes,
  onToggleEnzymes,
  enzymeLabelLigatures = false,
  enzymeFilter,
  onEnzymeFilterChange,
  enzymeProvider = 'all',
  onEnzymeProviderChange,
  maxEnzymeSites = 50,
  viewMode = 'wrap',
  onViewModeChange,
  editorFontScale = 1,
  onEditorFontScaleChange,
  showDoubleStrand = false,
  onToggleDoubleStrand,
  showTextColor = true,
  onToggleTextColor,
  highContrastTextColors = false,
  // Width of the collapsed sidebar icon rail overlaying the content's left
  // edge (main window); forwarded to SequenceEditor for label clamping.
  leftViewportInset = 0,
  disabledPlugins,
  onDirtyChange,
  registerHandle,
  onProjectsSync,
  onRekey,
  myPrimers = [],
  onMyPrimersChange,
  myEnzymes = [],
  onMyEnzymesChange,
  autoAddPrimers = false,
  onToggleAutoAddPrimers,
  autoDetectReversePrimerName = true,
  // True while an MCP agent holds this project's edit lock: dirty-producing
  // edits are refused; viewing/scrolling/selection stay live.
  agentLocked = false,
  // Open a SnapGene history snapshot as a new project (App owns project
  // switching; returns {ok} or {ok: false, error}).
  onOpenSnapshot,
  onCreateMsa,
}) {
  const { t } = useTranslation();
  const {
    sequence,
    setSequence,
    features,
    setFeatures,
    enzymes,
    setEnzymes,
    primers,
    setPrimers,
    alignments,
    setAlignments,
    moleculeType,
    setMoleculeType,
    textColorsTop,
    setTextColorsTop,
    textColorsBottom,
    setTextColorsBottom,
    tracePath,
    setTracePath,
    expandedChromAlnId,
    setExpandedChromAlnId,
    topologyLive,
    setTopologyLive,
    isDna,
    isProtein,
    agentLockedRef,
    handleUnlockAgent,
    showAlignments,
    setShowAlignments,
    hiddenAlignIds,
    setHiddenAlignIds,
    alignTextOpen,
    setAlignTextOpen,
    alignmentEnabled,
    primerDesignEnabled,
    mapEnabled,
    backgroundOptions,
    primerOverviewOpen,
    setPrimerOverviewOpen,
    detectFeaturesOpen,
    setDetectFeaturesOpen,
    myPrimersOpen,
    setMyPrimersOpen,
    myEnzymesOpen,
    setMyEnzymesOpen,
    enzymeDbOpen,
    setEnzymeDbOpen,
    digestionOverviewOpen,
    setDigestionOverviewOpen,
    myPrimerBinding,
    setMyPrimerBinding,
    pluginDialogs,
    setPluginDialogs,
    openPrimerEditorRef,
    openFeatureEditorRef,
    background,
    setEditorBackground,
    showOrfs,
    setShowOrfs,
    orfFeatures,
    projectIdRef,
  } = useProjectData({
    projectId,
    initialData,
    topology,
    agentLocked,
    disabledPlugins,
    hidden,
    backendStatus,
    methylationSystems,
    methylationOverlap,
  });
  const [enzymeHoverCuts, setEnzymeHoverCuts] = useState(null);
  const [liveSelection, setLiveSelection] = useState(null);
  const [operationError, setOperationError] = useState('');
  const dismissError = useCallback(() => setOperationError(''), []);
  const reportError = useCallback(
    (context, error) => {
      const detail = error?.message || String(error || t('Unknown error'));
      console.error(context, error);
      setOperationError(`${t(context)} ${detail}`);
    },
    [t],
  );
  useEffect(() => setOperationError(''), [projectId]);
  // Primer id pending delete confirmation (Backspace on selection / context menu)
  const [primerDeleteConfirm, setPrimerDeleteConfirm] = useState(null);
  const requestPrimerDelete = useCallback(
    (id) => {
      if (agentLockedRef.current) return;
      setPrimerDeleteConfirm(id);
    },
    [agentLockedRef],
  );
  const [sessionLogOpen, setSessionLogOpen] = useState(false);
  const {
    entries: sessionLogEntries,
    canUndo: backendCanUndo,
    canRedo: backendCanRedo,
    rollback: rollbackSessionLogEntry,
  } = useSessionEditLog(projectId);
  const alignmentCacheRef = useRef({});
  const sequenceRef = useRef(sequence);
  const currentSnapshotRef = useRef(null);
  currentSnapshotRef.current = createProjectSnapshot({
    sequence,
    features,
    primers,
    textColorsTop,
    textColorsBottom,
  });
  const operationGenRef = useRef(0);
  const latestRevisionRef = useRef(initialData?.revision || 0);
  // A sequence edit leaves the recomputed enzyme list out of its response (it
  // dominates the payload). Refresh it once the edit has painted; the debounce
  // coalesces a burst of edits into one authoritative round trip.
  const enzymeRefreshTimerRef = useRef(null);
  const refreshEnzymes = useCallback(() => {
    if (enzymeRefreshTimerRef.current) clearTimeout(enzymeRefreshTimerRef.current);
    // A newer edit shifts the optimistic list again; applying this response
    // would paint the previous edit's sites under the new sequence.
    const gen = operationGenRef.current;
    enzymeRefreshTimerRef.current = setTimeout(async () => {
      enzymeRefreshTimerRef.current = null;
      const pid = projectIdRef.current;
      try {
        const data = await getEnzymes(pid);
        if (projectIdRef.current !== pid || operationGenRef.current !== gen) return;
        if (!data || data.error || !Array.isArray(data.enzymes)) return;
        if (typeof data.revision === 'number' && data.revision < latestRevisionRef.current) return;
        if (typeof data.revision === 'number') {
          latestRevisionRef.current = Math.max(latestRevisionRef.current, data.revision);
        }
        setEnzymes(data.enzymes);
      } catch {
        // a later edit or reload refreshes again
      }
    }, 120);
  }, [operationGenRef, projectIdRef, latestRevisionRef, setEnzymes]);
  useEffect(() => () => clearTimeout(enzymeRefreshTimerRef.current), []);
  const mainScrollRef = useRef(null);
  // The editor's inner container div (the horizontal scroll host in
  // continuous mode); SequenceEditor merges it with its own containerRef.
  const editorScrollRef = useRef(null);
  // SequenceEditor's jumpToAlignSite, for the continuous-mode navigator
  // rendered below the top horizontal scrollbar.
  const alignNavRef = useRef(null);
  // The navigator stays absolutely positioned below the top scrollbar, but
  // shifts horizontally so it centres on the window (lining up with the
  // titlebar title) rather than on the workspace container.
  const topScrollWrapRef = useRef(null);
  const [alignNavShift, setAlignNavShift] = useState(0);
  useEffect(() => {
    if (hidden || viewMode !== 'continuous') return undefined;
    const el = topScrollWrapRef.current;
    if (!el) return undefined;
    const update = () => {
      const r = el.getBoundingClientRect();
      setAlignNavShift(window.innerWidth / 2 - (r.left + r.width / 2));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [hidden, viewMode]);
  const lastSelectionRef = useRef(null);

  const {
    canUndo,
    canRedo,
    restoreState,
    setRestoreState,
    undoVersionRef,
    isDirty,
    setIsDirty,
    isDirtyRef,
    baselineSnapshotRef,
    handleUndo,
    handleRedo,
  } = useUndoHistory({
    initialData,
    agentLockedRef,
    operationGenRef,
    projectId,
    latestRevisionRef,
    backendCanUndo,
    backendCanRedo,
    onProjectsSync,
    onError: reportError,
    sequence,
    features,
    primers,
    textColorsTop,
    textColorsBottom,
    setSequence,
    setFeatures,
    setEnzymes,
    setPrimers,
    setAlignments,
    setTextColorsTop,
    setTextColorsBottom,
  });

  const { editDialog, setEditDialog, handleEditConfirm, handleConvertTToU } = useEditDialog({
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
    onEnzymesStale: refreshEnzymes,
    onError: reportError,
    isDna,
  });

  useEffect(() => {
    if (!agentLocked) return;
    setEditDialog((prev) => (prev.open ? { ...prev, open: false } : prev));
    setPrimerDeleteConfirm(null);
    setPrimerOverviewOpen(false);
    setDetectFeaturesOpen(false);
    setMyPrimersOpen(false);
    setAlignTextOpen(false);
    setPluginDialogs((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const key of ['alignment', 'codonOptimization']) {
        if (next[key]) {
          next[key] = false;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [
    agentLocked,
    setEditDialog,
    setPrimerOverviewOpen,
    setDetectFeaturesOpen,
    setMyPrimersOpen,
    setAlignTextOpen,
    setPluginDialogs,
  ]);

  // Direct Save only overwrites files that already carry the native LibreGene
  // suffix; everything else (legacy .gbk/.gb/.gpt, .dna/.fasta/.ab1, new
  // projects) is re-exported through Save As, which forces the native suffix.
  const canDirectSave = useMemo(
    () => isNativeSavePath(projectId, moleculeType),
    [projectId, moleculeType],
  );

  useEffect(() => {
    isDirtyRef.current = isDirty;
  }, [isDirty, isDirtyRef]);
  useEffect(() => {
    sequenceRef.current = sequence;
  }, [sequence]);
  useEffect(() => {
    projectIdRef.current = projectId;
  }, [projectId, projectIdRef, reportError]);

  // The project list can arrive before openFile's initialData; either path must hydrate the workspace.
  useEffect(() => {
    const applyData = (data) =>
      applyInitialProject(data, projectIdRef.current, {
        latestRevisionRef,
        baselineSnapshotRef,
        setSequence,
        setFeatures,
        setEnzymes,
        setPrimers,
        setAlignments,
        setHiddenAlignIds,
        setMoleculeType,
        setTopologyLive,
        setTracePath,
        setTextColorsTop,
        setTextColorsBottom,
        setIsDirty,
        onEnzymesStale: refreshEnzymes,
      });
    if (initialData && initialData.sequence) {
      applyData(initialData);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const data = await getProjectById(projectIdRef.current, 'all');
        if (!cancelled) applyData(data);
      } catch {
        // initial load failed; workspace stays on welcome/empty data
      }
    })();
    return () => {
      cancelled = true;
    };
    // projectId prop changes come from Save As rekey (state preserved)
  }, [
    baselineSnapshotRef,
    initialData,
    latestRevisionRef,
    projectIdRef,
    setAlignments,
    setEnzymes,
    setFeatures,
    setHiddenAlignIds,
    setIsDirty,
    setMoleculeType,
    setPrimers,
    setSequence,
    setTextColorsBottom,
    setTextColorsTop,
    setTopologyLive,
    setTracePath,
    refreshEnzymes,
  ]);

  // Listen for external mutations on this project (MCP tools)
  useEffect(() => {
    let listener = null;
    let cancelled = false;
    (async () => {
      let ownLabel = null;
      try {
        if (isTauri) {
          ownLabel = (await import('@tauri-apps/api/window')).getCurrentWindow().label;
        }
      } catch {
        // non-Tauri or window API unavailable; listener just won't filter by label
      }
      if (cancelled) return;
      listener = listenProjectUpdates((msg) => {
        if (cancelled) return;
        // Skip messages from this window (applied by command response)
        if (msg.source && msg.source === ownLabel) return;
        const id = projectIdRef.current;
        let data = null;
        if (msg.activeId === id && msg.data && msg.data.sequence) {
          data = msg.data;
        } else if (msg.projectData && msg.projectData[id] && msg.projectData[id].sequence) {
          data = msg.projectData[id];
        }
        if (!data) return;
        const applied = applyProjectMutation(data, {
          latestRevisionRef,
          setSequence,
          setFeatures,
          setEnzymes,
          setPrimers,
          setAlignments,
          setMoleculeType,
          setTopologyLive,
          setTracePath,
          setTextColorsTop,
          setTextColorsBottom,
          setIsDirty,
        });
        if (!applied) return;
        operationGenRef.current += 1;
        if (data.dirty === false) baselineSnapshotRef.current = createProjectSnapshot(data);
      });
    })();
    return () => {
      cancelled = true;
      if (listener) listener.close();
    };
  }, [
    baselineSnapshotRef,
    projectIdRef,
    latestRevisionRef,
    setAlignments,
    setEnzymes,
    setFeatures,
    setIsDirty,
    setMoleculeType,
    setPrimers,
    setSequence,
    setTextColorsBottom,
    setTextColorsTop,
    setTopologyLive,
    setTracePath,
  ]);

  // MCP mutations emit agent-mutation-focus after the data broadcast; when this
  // project is agent-locked, jump to and select the changed region.
  useEffect(() => {
    const listener = listenAgentMutationFocus((msg) => {
      if (msg.projectId !== projectIdRef.current) return;
      if (!agentLockedRef.current) return;
      if (typeof msg.start !== 'number' || typeof msg.end !== 'number') return;
      // Deferred so the broadcast's new sequence renders before we clamp/scroll.
      requestAnimationFrame(() => {
        const len = (sequenceRef.current || '').length;
        if (!len) return;
        const selStart = Math.max(0, Math.min(msg.start, len - 1));
        const selEnd = Math.max(selStart, Math.min(msg.end, len - 1));
        setRestoreState({
          version: ++undoVersionRef.current,
          cursorIndex: selEnd + 1,
          selStart,
          selEnd,
          selectionMode: 'text',
          selectedPrimerIds: [],
          isEnzymeSelection: false,
          selectedEnzymeIds: [],
          translationSel: null,
          scrollToIndex: selStart,
        });
      });
    });
    return () => listener.close();
  }, [agentLockedRef, projectIdRef, setRestoreState, undoVersionRef]);

  // Report dirty state up to App (sidebar dots + title bar)
  useEffect(() => {
    onDirtyChange(projectId, isDirty);
  }, [projectId, isDirty, onDirtyChange]);

  const editorFeatures = useMemo(
    () => [...(showFeatures ? features : EMPTY_ARRAY), ...orfFeatures],
    [showFeatures, features, orfFeatures],
  );
  const displayFeatures = useMemo(
    () => (showFeatures ? features : EMPTY_ARRAY),
    [showFeatures, features],
  );
  const mapName = useMemo(() => {
    // Unsaved in-memory projects carry the user-entered name in the project
    // list; file-backed projects derive the name from the file stem.
    if (projectName && projectName !== projectId) return projectName;
    return fileStemOf(projectId);
  }, [projectId, projectName]);
  const editorPrimers = useMemo(
    () => (isDna && showPrimers ? primers : EMPTY_ARRAY),
    [isDna, showPrimers, primers],
  );
  const editorLayoutParams = useMemo(() => layoutParams, [layoutParams]);

  const hasProject = sequence !== null && sequence.length > 0;

  const totalNamePairCounts = useMemo(() => {
    const m = new Map();
    for (const e of enzymes || []) {
      const nPairs = (e.cutPairs && e.cutPairs.length) || 1;
      m.set(e.name, (m.get(e.name) || 0) + nPairs);
    }
    return m;
  }, [enzymes]);

  // Chromatogram traces are loaded lazily per source .ab1 path and cached in
  // a ref (raw payloads are big; they must not re-render on every fetch).
  // chromVersion bumps when a new trace lands so the derived maps recompute.
  // Lazy-load scheme adapted from GenePad (https://github.com/GenePad),
  // provided by the GenePad team / https://github.com/Masterchiefm.
  const chromRawRef = useRef(new Map());
  const [chromVersion, setChromVersion] = useState(0);
  const neededTracePaths = useMemo(() => {
    if (hidden) return [];
    const paths = new Set();
    if (tracePath) paths.add(tracePath);
    const expanded = alignments.find((al) => al.id === expandedChromAlnId);
    if (expanded?.tracePath) paths.add(expanded.tracePath);
    return [...paths];
  }, [tracePath, alignments, expandedChromAlnId, hidden]);
  useEffect(() => {
    // StrictMode double-runs effects in dev: the in-flight marker must not
    // gate the result away, and resolved data is written unconditionally
    // (the ref survives effect re-runs, and a state bump after unmount is a
    // harmless no-op), otherwise the trace would never land.
    for (const path of neededTracePaths) {
      if (chromRawRef.current.has(path)) continue;
      chromRawRef.current.set(path, null); // in-flight marker
      getChromatogram(path)
        .then((chrom) => {
          if (!chrom) return;
          chromRawRef.current.set(path, chrom);
          setChromVersion((v) => v + 1);
        })
        .catch((e) => {
          reportError('chromatogram load error:', e);
          chromRawRef.current.delete(path);
        });
    }
  }, [neededTracePaths, reportError]);
  const mainChromatogram = useMemo(() => {
    void chromVersion;
    if (!tracePath) return null;
    return chromRawRef.current.get(tracePath) || null;
  }, [tracePath, chromVersion]);
  const alignmentChromatograms = useMemo(() => {
    void chromVersion;
    // Alignment trace bands are opt-in (visual tidiness): only the track the
    // user expanded via its label carries a chromatogram, one at a time.
    const out = {};
    if (!expandedChromAlnId) return out;
    const al = alignments.find((a) => a.id === expandedChromAlnId);
    if (!al?.tracePath) return out;
    const raw = chromRawRef.current.get(al.tracePath);
    if (raw) out[al.id] = orientChromatogram(raw, al.strand);
    return out;
  }, [alignments, expandedChromAlnId, chromVersion]);
  const alignmentTraceAvailable = useMemo(
    () => new Set(alignments.filter((al) => al.tracePath).map((al) => al.id)),
    [alignments],
  );
  const toggleAlignmentChrom = useCallback(
    (id) => {
      setExpandedChromAlnId((cur) => (cur === id ? null : id));
    },
    [setExpandedChromAlnId],
  );

  const [providerIndex, setProviderIndex] = useState(null);
  useEffect(() => {
    if (hidden || enzymeProvider === 'all' || providerIndex) return;
    let cancelled = false;
    loadProviderData().then((data) => {
      if (!cancelled) setProviderIndex(buildProviderIndex(data));
    });
    return () => {
      cancelled = true;
    };
  }, [enzymeProvider, providerIndex, hidden]);

  const setFilteredEnzymes = useMemo(() => {
    // Enzymes only exist for DNA; rna/protein render sequence + features only.
    if (!isDna) return EMPTY_ARRAY;
    if (!showEnzymes) return EMPTY_ARRAY;
    // Trace view (project opened from .ab1): cut-site markers and labels
    // clutter the chromatogram bands — hide them for the trace's project.
    if (mainChromatogram) return EMPTY_ARRAY;
    const all = enzymes || [];
    let filtered;
    if (enzymeFilter === 'all') filtered = all;
    else if (enzymeFilter === 'myEnzymes') {
      const set = new Set(myEnzymes);
      filtered = all.filter((e) => set.has(e.name));
    } else if (enzymeFilter === 'unique') filtered = all.filter((e) => e.isUnique);
    else if (enzymeFilter === 'unique6')
      filtered = all.filter((e) => e.isUnique && e.recSeq?.length === 6);
    else if (enzymeFilter === 'twice')
      filtered = all.filter((e) => totalNamePairCounts.get(e.name) === 2);
    else if (enzymeFilter === 'unique+twice')
      filtered = all.filter((e) => e.isUnique || totalNamePairCounts.get(e.name) === 2);
    else {
      const cutType = (e) =>
        e.cutType ||
        (e.botCutIndex - e.cutIndex === 0
          ? 'blunt'
          : e.botCutIndex - e.cutIndex > 0
            ? '5overhang'
            : '3overhang');
      if (enzymeFilter === 'blunt') filtered = all.filter((e) => cutType(e) === 'blunt');
      else if (enzymeFilter === 'overhang5')
        filtered = all.filter((e) => cutType(e) === '5overhang');
      else if (enzymeFilter === 'overhang3')
        filtered = all.filter((e) => cutType(e) === '3overhang');
      else if (enzymeFilter === 'iis')
        filtered = all.filter((e) => {
          const pairs = e.cutPairs || [{ topCutIndex: e.cutIndex, botCutIndex: e.botCutIndex }];
          return pairs.some((cp) => {
            const d = [
              cp.topCutIndex - e.recEnd,
              e.recStart - cp.topCutIndex,
              cp.botCutIndex - e.recEnd,
              e.recStart - cp.botCutIndex,
            ];
            return d.some((v) => v >= 2);
          });
        });
      else if (enzymeFilter === 'rec4') filtered = all.filter((e) => e.recSeq?.length === 4);
      else if (enzymeFilter === 'rec5') filtered = all.filter((e) => e.recSeq?.length === 5);
      else if (enzymeFilter === 'rec6') filtered = all.filter((e) => e.recSeq?.length === 6);
      else if (enzymeFilter === 'rec8p') filtered = all.filter((e) => (e.recSeq?.length || 0) >= 8);
      else filtered = all.filter((e) => e.isUnique);
    }
    // Hard cap on cut sites per enzyme, applied to every filter including
    // "All": enzymes denser than maxEnzymeSites are never displayed.
    if (filtered.length) {
      const counts = new Map();
      for (const e of all) counts.set(e.name, (counts.get(e.name) || 0) + 1);
      filtered = filtered.filter((e) => counts.get(e.name) <= maxEnzymeSites);
    }
    return filtered;
  }, [
    enzymes,
    enzymeFilter,
    showEnzymes,
    totalNamePairCounts,
    myEnzymes,
    isDna,
    mainChromatogram,
    maxEnzymeSites,
  ]);

  const displayEnzymes = useMemo(() => {
    if (enzymeProvider === 'all' || !providerIndex) return setFilteredEnzymes;
    return setFilteredEnzymes.filter((e) =>
      hasProvider(findProviderEntry(providerIndex, e.name), enzymeProvider),
    );
  }, [setFilteredEnzymes, enzymeProvider, providerIndex]);

  const displayTextColorsTop = useMemo(
    () => mapTextColorPalette(textColorsTop, highContrastTextColors),
    [textColorsTop, highContrastTextColors],
  );
  const displayTextColorsBottom = useMemo(
    () => mapTextColorPalette(textColorsBottom, highContrastTextColors),
    [textColorsBottom, highContrastTextColors],
  );

  const handleSelectionChange = useCallback((sel) => {
    lastSelectionRef.current = sel;
    setLiveSelection(sel);
  }, []);

  // Map view: clicking/dragging on the map restores the corresponding selection in the editor
  const handleMapSelect = useCallback(
    (selStart, selEnd) => {
      setRestoreState({
        version: ++undoVersionRef.current,
        cursorIndex: selEnd + 1,
        selStart,
        selEnd,
        selectionMode: 'text',
        selectedPrimerIds: [],
        isEnzymeSelection: false,
        selectedEnzymeIds: [],
        translationSel: null,
        scrollToIndex: selStart,
      });
      setLiveSelection({ selStart, selEnd });
    },
    [setRestoreState, undoVersionRef],
  );

  const handleDigestionCutSelect = useCallback(
    (cutIndex, { close = false } = {}) => {
      const len = (sequenceRef.current || '').length;
      if (!len) return;
      const cursorIndex = Math.max(0, Math.min(cutIndex, len));
      setRestoreState({
        version: ++undoVersionRef.current,
        cursorIndex,
        selStart: null,
        selEnd: null,
        selectionMode: 'text',
        selectedPrimerIds: [],
        isEnzymeSelection: false,
        selectedEnzymeIds: [],
        translationSel: null,
        scrollToIndex: Math.min(cursorIndex, len - 1),
      });
      setLiveSelection(null);
      if (close) setDigestionOverviewOpen(false);
    },
    [setRestoreState, undoVersionRef, setDigestionOverviewOpen],
  );

  const handleMapClear = useCallback(() => {
    setRestoreState({
      version: ++undoVersionRef.current,
      cursorIndex: null,
      selStart: null,
      selEnd: null,
      selectionMode: 'none',
      selectedPrimerIds: [],
      isEnzymeSelection: false,
      selectedEnzymeIds: [],
      translationSel: null,
    });
    setLiveSelection(null);
  }, [setRestoreState, undoVersionRef]);

  useEffect(() => {
    if (!hidden) emitEditorMapSelection(projectId, liveSelection);
  }, [hidden, projectId, liveSelection]);

  useEffect(() => {
    if (hidden) return undefined;
    const selectionListener = listenMapSelection((message) => {
      if (message?.projectId !== projectId) return;
      const sel = message.selection;
      if (sel) handleMapSelect(sel.selStart, sel.selEnd);
      else handleMapClear();
    });
    const featureListener = listenMapFeatureOpen((message) => {
      if (message?.projectId !== projectId) return;
      openFeatureEditorRef.current?.(message.feature);
      import('@tauri-apps/api/window')
        .then(async ({ getCurrentWindow }) => {
          const window = getCurrentWindow();
          await window.show();
          await window.setFocus();
        })
        .catch(() => {});
    });
    const readyListener = listenMapWindowReady(() => {
      emitEditorMapSelection(projectId, lastSelectionRef.current ?? null);
    });
    return () => {
      selectionListener.close();
      featureListener.close();
      readyListener.close();
    };
  }, [hidden, projectId, handleMapSelect, handleMapClear, openFeatureEditorRef]);

  // --- Edit request from SequenceEditor: open the confirmation dialog ---
  const handleEditRequest = useCallback(
    (request) => {
      if (agentLockedRef.current) return;
      setEditDialog({
        open: true,
        mode: request.type,
        cursorIndex: request.cursorIndex ?? null,
        selStart: request.selStart ?? null,
        selEnd: request.selEnd ?? null,
        selectedText: request.selectedText ?? '',
        initialText: request.clipboardText ?? '',
        clipboardMeta: request.clipboardMeta ?? null,
        previousSelection: lastSelectionRef.current,
      });
    },
    [agentLockedRef, setEditDialog],
  );

  const {
    handleFeatureFtypeChange,
    handleFeatureColorChange,
    handleSetTextColor,
    handleFeatureNameChange,
    handleFeatureNoteChange,
    handlePrimerChange,
    handleToggleTopology,
    transformProjectSequence,
    handleAddPrimerToMyPrimers,
    handleAddAllPrimersToMyPrimers,
    handleDeleteMyPrimer,
    handleAddMyPrimerToFile,
    handleAddAllBindingPrimers,
    handleMyEnzymesChange,
    handleFeatureAdd,
    handleFeatureStrandChange,
    handleFeatureLocationChange,
    handleDeleteFeature,
    handleDeletePrimer,
    addAlignmentFiles,
    handleAddAlignment,
    handleAddAlignmentText,
    handleToggleAlignments,
    handleToggleAlignmentVisible,
    visibleAlignments,
    handleRemoveAlignment,
  } = useProjectMutations({
    agentLockedRef,
    operationGenRef,
    projectIdRef,
    latestRevisionRef,
    setIsDirty,
    setSequence,
    setFeatures,
    setPrimers,
    setEnzymes,
    setAlignments,
    setTextColorsTop,
    setTextColorsBottom,
    setTopologyLive,
    setMoleculeType,
    setTracePath,
    topologyLive,
    setExpandedChromAlnId,
    setHiddenAlignIds,
    alignments,
    primers,
    myPrimerBinding,
    myPrimers,
    onMyPrimersChange,
    onMyEnzymesChange,
    onProjectsSync,
    onError: reportError,
    onEnzymesStale: refreshEnzymes,
    alignmentAlgorithm,
    alignmentEnabled,
    showAlignments,
    setShowAlignments,
    hiddenAlignIds,
  });

  const handleSequenceTransform = useCallback(
    async (operation, newOrigin) => {
      const transformed = await transformProjectSequence(operation, newOrigin);
      if (transformed) handleMapClear();
      return transformed;
    },
    [transformProjectSequence, handleMapClear],
  );

  const handleTextColorChange = useCallback(
    async (...args) => {
      const changed = await handleSetTextColor(...args);
      if (changed) onToggleTextColor?.(true);
      return changed;
    },
    [handleSetTextColor, onToggleTextColor],
  );

  // Auto-add primers from opened files to My Primers.
  useEffect(() => {
    if (!autoAddPrimers || !primers.length) return;
    const cur = new Set(myPrimers.map((p) => String(p.seq || p.primerSeq || '').toUpperCase()));
    const missing = primers.some((p) => p.primerSeq && !cur.has(String(p.primerSeq).toUpperCase()));
    if (missing) onMyPrimersChange?.(addMyPrimers(primers));
  }, [autoAddPrimers, primers, myPrimers, onMyPrimersChange]);

  // Check binding of My Primers against the current sequence when the dialog opens.
  useEffect(() => {
    if (!isDna || !myPrimersOpen || !sequence || !myPrimers.length) {
      setMyPrimerBinding({ loading: false, results: [] });
      return;
    }
    let cancelled = false;
    setMyPrimerBinding({ loading: true, results: [] });
    checkPrimersBinding(projectIdRef.current, libraryToPrimers(myPrimers))
      .then((data) => {
        if (cancelled) return;
        setMyPrimerBinding({ loading: false, results: (data && data.results) || [] });
      })
      .catch(() => {
        if (!cancelled) setMyPrimerBinding({ loading: false, results: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [myPrimersOpen, myPrimers, sequence, isDna, projectIdRef, setMyPrimerBinding]);

  // --- Edit dialog cancelled ---
  const handleEditCancel = useCallback(() => {
    setEditDialog((prev) => ({ ...prev, open: false }));
  }, [setEditDialog]);

  const finishSave = useCallback(
    (result, sourceId, gen, savedSnapshot) => {
      dismissError();
      if (result.rekeyedFrom === sourceId) {
        copyAlignmentVisibility(sourceId, result.projectId);
        projectIdRef.current = result.projectId;
        onRekey(sourceId, result.projectId);
      }
      const unchanged =
        operationGenRef.current === gen &&
        result.currentRevision === result.savedRevision &&
        projectSnapshotsEqual(currentSnapshotRef.current, savedSnapshot);
      const clean = result.dirty === false && unchanged;
      if (clean) baselineSnapshotRef.current = savedSnapshot;
      const dirty = !clean;
      isDirtyRef.current = dirty;
      setIsDirty(dirty);
      return clean;
    },
    [onRekey, baselineSnapshotRef, isDirtyRef, projectIdRef, setIsDirty, dismissError],
  );

  // --- Save As (defined before Save because Save may reference it) ---
  const handleSaveAs = useCallback(async () => {
    if (!isTauri) return false;

    const defaultExt = nativeSaveExtension(moleculeType);
    const pid = projectIdRef.current || '';
    const rawName =
      pid.startsWith('untitled-') || pid.startsWith('snapshot-') || !pid
        ? projectName || 'sequence'
        : pid.split('/').pop().split('\\').pop();
    const defaultName = nativeSaveFileName(rawName, moleculeType);
    const path = await saveFileDialog(defaultName, defaultExt);
    if (!path) return false;

    const gen = operationGenRef.current;
    const savedSnapshot = currentSnapshotRef.current;
    try {
      const result = await saveFile(pid, path);
      if (result && !result.error) return finishSave(result, pid, gen, savedSnapshot);
      reportError('save as error:', result?.error);
    } catch (e) {
      reportError('save as error:', e);
    }
    return false;
  }, [finishSave, moleculeType, projectName, projectIdRef, reportError]);

  // --- Save ---
  const handleSave = useCallback(async () => {
    if (!isTauri) {
      console.warn('Save is only available in desktop mode');
      return false;
    }

    const filePath = projectIdRef.current;
    if (!isNativeSavePath(filePath, moleculeType)) return handleSaveAs();

    const gen = operationGenRef.current;
    const savedSnapshot = currentSnapshotRef.current;
    try {
      const result = await saveFile(filePath, filePath);
      if (result && !result.error) return finishSave(result, filePath, gen, savedSnapshot);
      reportError('save error:', result?.error);
    } catch (e) {
      reportError('save exception:', e);
    }
    return false;
  }, [finishSave, handleSaveAs, moleculeType, projectIdRef, reportError]);

  // Refetch after a mutation whose command response does not carry updated data.
  const refreshProject = useCallback(async () => {
    try {
      const data = await getProjectById(projectIdRef.current, 'all');
      if (data && !data.error && data.sequence) {
        applyProjectMutation(data, {
          latestRevisionRef,
          setSequence,
          setFeatures,
          setEnzymes,
          setPrimers,
          setAlignments,
          setTextColorsTop,
          setTextColorsBottom,
          setIsDirty,
        });
      }
    } catch (e) {
      reportError('project refresh error:', e);
    }
  }, [
    projectIdRef,
    latestRevisionRef,
    setAlignments,
    setEnzymes,
    setFeatures,
    setIsDirty,
    setPrimers,
    setSequence,
    setTextColorsBottom,
    setTextColorsTop,
    reportError,
  ]);

  const handleSessionLogRollback = useCallback(
    async (entryId) => {
      const result = await rollbackSessionLogEntry(entryId);
      const applied = applyProjectMutation(result.data, {
        latestRevisionRef,
        setSequence,
        setFeatures,
        setEnzymes,
        setPrimers,
        setAlignments,
        setMoleculeType,
        setTopologyLive,
        setTracePath,
        setTextColorsTop,
        setTextColorsBottom,
        setIsDirty,
      });
      if (applied) {
        operationGenRef.current += 1;
        if (result.data.dirty === false)
          baselineSnapshotRef.current = createProjectSnapshot(result.data);
      }
      if (result.projects) onProjectsSync(result.projects);
      return result;
    },
    [
      rollbackSessionLogEntry,
      onProjectsSync,
      latestRevisionRef,
      setSequence,
      setFeatures,
      setEnzymes,
      setPrimers,
      setAlignments,
      setMoleculeType,
      setTopologyLive,
      setTracePath,
      setTextColorsTop,
      setTextColorsBottom,
      setIsDirty,
      operationGenRef,
      baselineSnapshotRef,
    ],
  );

  // Expose imperative handle for App (sidebar buttons, close-with-save flow,
  // drag-drop alignment routing)
  useEffect(() => {
    registerHandle(projectId, {
      save: handleSave,
      saveAs: handleSaveAs,
      isDirty: () => isDirtyRef.current,
      getProjectId: () => projectIdRef.current,
      getSequence: () => sequenceRef.current,
      openPluginDialog: (key) => {
        if (agentLockedRef.current) return;
        setPluginDialogs((prev) => ({ ...prev, [key]: true }));
      },
      openPrimerOverview: () => {
        if (agentLockedRef.current) return;
        setPrimerOverviewOpen(true);
      },
      moleculeType,
      alignmentEnabled,
      addAlignmentFiles,
    });
    return () => registerHandle(projectId, null);
  }, [
    projectId,
    registerHandle,
    handleSave,
    handleSaveAs,
    moleculeType,
    alignmentEnabled,
    addAlignmentFiles,
    isDirtyRef,
    projectIdRef,
    setPluginDialogs,
    setPrimerOverviewOpen,
    agentLockedRef,
  ]);

  // --- Keyboard shortcuts for the visible workspace: Ctrl+Z/Y/S/Shift+S ---
  useEffect(() => {
    if (hidden) return undefined;
    const handleKeyDown = (e) => {
      const isCtrl = e.ctrlKey || e.metaKey;
      if (!isCtrl) return;

      // Ignore when focus is in input/textarea (e.g. edit dialog)
      const tag = e.target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;

      // Ctrl+Z: Undo (no shift)
      if (e.key === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
        return;
      }
      // Ctrl+Shift+Z or Ctrl+Y: Redo
      if ((e.key === 'z' && e.shiftKey) || e.key === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      // Ctrl+S: Save (no shift)
      if (e.key === 's' && !e.shiftKey) {
        e.preventDefault();
        handleSave();
        return;
      }
      // Ctrl+Shift+S: Save As
      if (e.key === 's' && e.shiftKey) {
        e.preventDefault();
        handleSaveAs();
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hidden, handleUndo, handleRedo, handleSave, handleSaveAs]);

  // Registry-driven plugin gate: disabled state, molecule-type flags and
  // dialogVisible all come from the plugin object, not local hardcoding.
  const pluginGate = (id) =>
    pluginAvailable(
      plugins.find((p) => p.id === id),
      {
        moleculeType,
        disabledPlugins,
        projectId,
        isTauri,
      },
    );

  // Hidden workspaces stay mounted (CSS-only) so editor state/scroll/undo survive switching
  return (
    <div className={hidden ? 'hidden' : 'relative flex flex-1 min-h-0 min-w-0'}>
      <WorkspaceError error={operationError} onDismiss={dismissError} />
      {hasProject ? (
        <>
          <main
            ref={mainScrollRef}
            className={`w-full flex-1 ${allowsNativeVerticalScroll(viewMode) ? 'overflow-y-auto' : 'overflow-y-hidden'} overscroll-contain hide-scrollbar transition-[padding] duration-300 ease-out`}
            // Hovered SVG labels are reordered for paint priority; native scroll
            // anchoring can mistake that for a layout change and shift the page.
            style={{ overflowAnchor: 'none' }}
          >
            <SequenceEditor
              sequence={sequence}
              features={editorFeatures}
              enzymes={displayEnzymes}
              allEnzymes={enzymes}
              primers={editorPrimers}
              charsPerLine={60}
              layoutKey={hidden ? undefined : 'visible'}
              hidden={hidden}
              layoutParams={editorLayoutParams}
              onEditRequest={handleEditRequest}
              onConvertTToU={handleConvertTToU}
              restoreState={restoreState}
              onSave={handleSave}
              onSaveAs={handleSaveAs}
              onCreateMsa={onCreateMsa}
              canDirectSave={canDirectSave}
              onFeatureFtypeChange={handleFeatureFtypeChange}
              onFeatureColorChange={handleFeatureColorChange}
              textColorsTop={showTextColor ? displayTextColorsTop : undefined}
              textColorsBottom={showTextColor ? displayTextColorsBottom : undefined}
              onSetTextColor={handleTextColorChange}
              onFeatureLocationChange={handleFeatureLocationChange}
              onFeatureNameChange={handleFeatureNameChange}
              onFeatureNoteChange={handleFeatureNoteChange}
              onFeatureStrandChange={handleFeatureStrandChange}
              onFeatureAdd={handleFeatureAdd}
              onFeatureDelete={handleDeleteFeature}
              onPrimerChange={handlePrimerChange}
              onPrimerDelete={handleDeletePrimer}
              onPrimerDeleteRequest={requestPrimerDelete}
              primerSeedLength={primerSeedLength}
              primerOverviewOpen={primerOverviewOpen}
              projectId={projectId}
              tmParams={tmParams}
              primerTmMode={primerTmMode}
              onPrimerTmModeChange={onPrimerTmModeChange}
              caseDisplay={caseDisplay}
              onSelectionChange={handleSelectionChange}
              scrollContainerRef={mainScrollRef}
              onUndo={handleUndo}
              onRedo={handleRedo}
              canUndo={canUndo}
              canRedo={canRedo}
              showFeatures={showFeatures}
              onToggleFeatures={onToggleFeatures}
              pluginToggles={pluginToggles}
              pluginSettings={pluginSettings}
              disabledPlugins={disabledPlugins}
              alwaysExpandFeatures={alwaysExpandFeatures}
              onToggleAlwaysExpandFeatures={onToggleAlwaysExpandFeatures}
              alwaysExpandPrimers={alwaysExpandPrimers}
              onToggleAlwaysExpandPrimers={onToggleAlwaysExpandPrimers}
              featureLabelsBelow={featureLabelsBelow}
              onFeatureLabelsBelowChange={onFeatureLabelsBelowChange}
              thickFeatureLines={thickFeatureLines}
              onToggleThickFeatureLines={onToggleThickFeatureLines}
              showOrfs={isDna && !disabledPlugins.includes('orf') ? showOrfs : undefined}
              onToggleOrfs={
                isDna && !disabledPlugins.includes('orf') ? () => setShowOrfs((v) => !v) : undefined
              }
              showPrimers={showPrimers}
              onTogglePrimers={onTogglePrimers}
              showEnzymes={showEnzymes}
              onToggleEnzymes={onToggleEnzymes}
              enzymeLabelLigatures={enzymeLabelLigatures}
              enzymeFilter={enzymeFilter}
              onEnzymeFilterChange={onEnzymeFilterChange}
              enzymeProvider={enzymeProvider}
              onEnzymeProviderChange={onEnzymeProviderChange}
              openPrimerEditorRef={openPrimerEditorRef}
              openFeatureEditorRef={openFeatureEditorRef}
              alignmentCacheRef={alignmentCacheRef}
              alignmentTracks={visibleAlignments}
              alignments={alignments}
              chromatogram={isDna ? mainChromatogram : null}
              alignmentChromatograms={alignmentChromatograms}
              alignmentTraceAvailable={alignmentTraceAvailable}
              expandedChromAlnId={expandedChromAlnId}
              onToggleAlignmentChrom={toggleAlignmentChrom}
              onHideAlignment={handleToggleAlignmentVisible}
              alignmentEnabled={alignmentEnabled}
              primerDesignEnabled={primerDesignEnabled}
              mapWatermark={mapEnabled && background === 'map'}
              background={background}
              backgroundOptions={backgroundOptions}
              onBackgroundChange={(v) => setEditorBackground(moleculeType, v)}
              foldWatermark={
                // Hidden workspaces stay mounted (display:none) — don't fold
                // or render a watermark for them; a forna layout created
                // while hidden gets a degenerate 0-size canvas.
                !hidden && pluginGate('rnaFold') && background === 'folding'
              }
              mapName={mapName}
              showAlignments={showAlignments}
              onToggleAlignments={handleToggleAlignments}
              hiddenAlignIds={hiddenAlignIds}
              onToggleAlignmentVisible={handleToggleAlignmentVisible}
              onAddAlignmentFile={handleAddAlignment}
              onAddAlignmentText={() => {
                if (agentLockedRef.current) return;
                setAlignTextOpen(true);
              }}
              onManageAlignments={() => {
                if (agentLockedRef.current) return;
                setPluginDialogs((prev) => ({ ...prev, alignment: true }));
              }}
              onOpenRnaFold={pluginGate('rnaFold') ? openRnaFoldWindow : undefined}
              onOpenCodonOptimization={
                pluginGate('codonOptimization')
                  ? () => {
                      if (agentLockedRef.current) return;
                      setPluginDialogs((prev) => ({ ...prev, codonOptimization: true }));
                    }
                  : undefined
              }
              onOpenDotplot={
                pluginGate('dotplot')
                  ? () => setPluginDialogs((prev) => ({ ...prev, dotplot: true }))
                  : undefined
              }
              onOpenGel={
                pluginGate('gel')
                  ? (enzymeNames) =>
                      setPluginDialogs((prev) => ({
                        ...prev,
                        gel: enzymeNames?.length ? { enzymes: enzymeNames } : true,
                      }))
                  : undefined
              }
              onOpenMapView={mapEnabled ? openMapWindow : undefined}
              onOpenSnapshots={
                pluginGate('snapgeneHistory')
                  ? () => setPluginDialogs((prev) => ({ ...prev, snapshots: true }))
                  : undefined
              }
              onOpenSessionEditLog={() => setSessionLogOpen(true)}
              blastEnabled={isTauri && (isDna || isProtein) && !disabledPlugins.includes('blast')}
              onEnzymeHoverChange={setEnzymeHoverCuts}
              onOpenMyPrimers={() => {
                if (agentLockedRef.current) return;
                setMyPrimersOpen(true);
              }}
              onOpenPrimerOverview={() => {
                if (agentLockedRef.current) return;
                setPrimerOverviewOpen(true);
              }}
              onOpenDetectFeatures={
                isTauri && (isDna || isProtein)
                  ? () => {
                      if (agentLockedRef.current) return;
                      setDetectFeaturesOpen(true);
                    }
                  : undefined
              }
              onOpenMyEnzymes={() => setMyEnzymesOpen(true)}
              onOpenEnzymeDatabase={() => setEnzymeDbOpen(true)}
              onOpenDigestionOverview={() => setDigestionOverviewOpen(true)}
              onAddPrimerToMyPrimers={handleAddPrimerToMyPrimers}
              onAddAllPrimersToMyPrimers={handleAddAllPrimersToMyPrimers}
              autoAddPrimers={autoAddPrimers}
              onToggleAutoAddPrimers={onToggleAutoAddPrimers}
              autoDetectReversePrimerName={autoDetectReversePrimerName}
              myEnzymes={myEnzymes}
              topology={topologyLive}
              onToggleTopology={handleToggleTopology}
              onResetOrigin={(newOrigin) => handleSequenceTransform('resetOrigin', newOrigin)}
              onReverseComplement={() => handleSequenceTransform('reverseComplement')}
              moleculeType={moleculeType}
              viewMode={viewMode}
              onViewModeChange={onViewModeChange}
              editorFontScale={editorFontScale}
              onEditorFontScaleChange={onEditorFontScaleChange}
              showDoubleStrand={showDoubleStrand}
              onToggleDoubleStrand={onToggleDoubleStrand}
              showTextColor={showTextColor}
              onToggleTextColor={onToggleTextColor}
              highContrastTextColors={highContrastTextColors}
              editorScrollRef={editorScrollRef}
              alignNavRef={alignNavRef}
              leftViewportInset={leftViewportInset}
              agentLocked={agentLocked}
              onUnlockAgent={handleUnlockAgent}
            />
          </main>
          {!hidden && viewMode !== 'continuous' && (
            <FeatureScrollbar
              scrollContainerRef={mainScrollRef}
              features={displayFeatures}
              sequenceLength={sequence.length}
              highlightPositions={enzymeHoverCuts}
              editorFontScale={editorFontScale}
            />
          )}
          {!hidden && viewMode === 'continuous' && (
            <div
              ref={topScrollWrapRef}
              className="pointer-events-none absolute top-0 left-0 right-0"
            >
              <ContinuousOverview
                scrollContainerRef={editorScrollRef}
                features={displayFeatures}
                sequenceLength={sequence.length}
                highlightPositions={enzymeHoverCuts}
                leftInset={leftViewportInset}
              />
              <ContinuousAlignmentNavigator
                show={isDna && visibleAlignments.length > 0}
                shift={alignNavShift}
                alignNavRef={alignNavRef}
                scrollContainerRef={editorScrollRef}
              />
            </div>
          )}
          {!hidden && viewMode === 'continuous' && (
            <ContinuousVerticalScrollbar scrollContainerRef={mainScrollRef} />
          )}
        </>
      ) : null}

      <WorkspaceDialogs
        agentLocked={agentLocked}
        projectId={projectId}
        moleculeType={moleculeType}
        isDna={isDna}
        sequence={sequence}
        features={features}
        enzymes={enzymes}
        topology={topologyLive}
        alignments={alignments}
        hiddenAlignIds={hiddenAlignIds}
        onToggleAlignmentVisible={handleToggleAlignmentVisible}
        primers={primers}
        tmParams={tmParams}
        myPrimers={myPrimers}
        myEnzymes={myEnzymes}
        enzymeFilter={enzymeFilter}
        enzymeLabelLigatures={enzymeLabelLigatures}
        onEnzymeFilterChange={onEnzymeFilterChange}
        enzymeProvider={enzymeProvider}
        onEnzymeProviderChange={onEnzymeProviderChange}
        providerIndex={providerIndex}
        disabledPlugins={disabledPlugins}
        onOpenSnapshot={onOpenSnapshot}
        mapName={mapName}
        background={background}
        setEditorBackground={setEditorBackground}
        alignmentCacheRef={alignmentCacheRef}
        openPrimerEditorRef={openPrimerEditorRef}
        primerOverviewOpen={primerOverviewOpen}
        setPrimerOverviewOpen={setPrimerOverviewOpen}
        detectFeaturesOpen={detectFeaturesOpen}
        setDetectFeaturesOpen={setDetectFeaturesOpen}
        myPrimersOpen={myPrimersOpen}
        setMyPrimersOpen={setMyPrimersOpen}
        myEnzymesOpen={myEnzymesOpen}
        setMyEnzymesOpen={setMyEnzymesOpen}
        enzymeDbOpen={enzymeDbOpen}
        setEnzymeDbOpen={setEnzymeDbOpen}
        digestionOverviewOpen={digestionOverviewOpen}
        setDigestionOverviewOpen={setDigestionOverviewOpen}
        onDigestionCutSelect={handleDigestionCutSelect}
        myPrimerBinding={myPrimerBinding}
        pluginDialogs={pluginDialogs}
        setPluginDialogs={setPluginDialogs}
        alignTextOpen={alignTextOpen}
        setAlignTextOpen={setAlignTextOpen}
        editDialog={editDialog}
        handleEditConfirm={handleEditConfirm}
        handleEditCancel={handleEditCancel}
        primerDeleteConfirm={primerDeleteConfirm}
        setPrimerDeleteConfirm={setPrimerDeleteConfirm}
        handleDeletePrimer={handleDeletePrimer}
        handlePrimerChange={handlePrimerChange}
        handleFeatureAdd={handleFeatureAdd}
        handleAddMyPrimerToFile={handleAddMyPrimerToFile}
        handleAddAllBindingPrimers={handleAddAllBindingPrimers}
        handleDeleteMyPrimer={handleDeleteMyPrimer}
        handleMyEnzymesChange={handleMyEnzymesChange}
        handleAddAlignment={handleAddAlignment}
        handleAddAlignmentText={handleAddAlignmentText}
        handleRemoveAlignment={handleRemoveAlignment}
        refreshProject={refreshProject}
      />
      <SessionEditLogDialog
        open={sessionLogOpen}
        onOpenChange={setSessionLogOpen}
        entries={sessionLogEntries}
        onRollback={handleSessionLogRollback}
        agentLocked={agentLocked}
      />
    </div>
  );
}

export default memo(ProjectWorkspace);
