/**
 * LibreGene Tauri IPC API layer.
 *
 * Tauri-desktop-only. Uses invoke() for IPC commands and listen() for events.
 */

import {
  ensureMsaSaveExtension,
  ensureNativeSaveExtension,
  MSA_SAVE_EXTENSION,
  saveFormatLabel,
} from './saveFormats';
import type {
  Chromatogram,
  CreateMsaArgs,
  CreateProjectArgs,
  Enzyme,
  Feature,
  HistoryRestoreResponse,
  MoleculeType,
  MsaRow,
  Primer,
  PrimerAlignmentResult,
  ProjectListResponse,
  ProjectMutationResponse,
  ProjectUpdateEvent,
  TextColorRange,
  TmParams,
  Topology,
} from './contracts';

// Detect if running inside Tauri
export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// --- MCP agent edit lock ------------------------------------------------------
// While an MCP agent holds the active project's edit lock, commands that would
// dirty the project are refused before reaching the backend
// (ProjectWorkspace also guards its own handlers ahead of optimistic UI
// updates; this is the catch-all for direct callers such as dialogs).
// Read-only commands, scrolling and selection are never affected.
let agentEditLocked = false;
export function setAgentEditLock(locked) {
  agentEditLocked = !!locked;
}
const AGENT_LOCK_MSG =
  'This project is controlled by an MCP agent. Unlock it from the bottom bar to edit.';
function assertEditable() {
  if (agentEditLocked) throw new Error(AGENT_LOCK_MSG);
}

let invoke;
let listen;
let emit;
let dialog;

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

/**
 * Set the Tauri window title.
 * No-op on macOS: the titlebar is hidden (Overlay + hiddenTitle) and the
 * title is drawn by TitleBar itself, while native setTitle triggers an
 * AppKit titlebar relayout that visibly displaces the traffic lights.
 */
export async function setWindowTitle(title) {
  if (!isTauri || isMac) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setTitle(title);
  } catch {
    /* ignore */
  }
}

async function tauriInvoke<T = any>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!invoke) {
    const mod = await import('@tauri-apps/api/core');
    invoke = mod.invoke;
  }
  return invoke(cmd, args);
}

async function tauriListen(event, callback) {
  if (!listen) {
    const mod = await import('@tauri-apps/api/event');
    listen = mod.listen;
  }
  return listen(event, callback);
}

async function tauriEmit(event, payload) {
  if (!emit) {
    const mod = await import('@tauri-apps/api/event');
    emit = mod.emit;
  }
  return emit(event, payload);
}

function tauriEventListener(event, callback) {
  let closed = false;
  const ready = tauriListen(event, (message) => {
    if (!closed) callback(message.payload);
  });
  return {
    close: () => {
      closed = true;
      ready.then((fn) => fn()).catch(() => {});
    },
  };
}

async function tauriOpen(options) {
  if (!dialog) {
    const mod = await import('@tauri-apps/plugin-dialog');
    dialog = mod;
  }
  return dialog.open(options);
}

async function tauriSave(options) {
  if (!dialog) {
    const mod = await import('@tauri-apps/plugin-dialog');
    dialog = mod;
  }
  return dialog.save(options);
}

// ---------------------------------------------------------------------------
// Project
// ---------------------------------------------------------------------------

export async function getProject(filter = 'unique', cpl = 60): Promise<ProjectMutationResponse> {
  return tauriInvoke('get_project', { enzymeFilter: filter, cpl });
}

export async function openFile(
  path: string,
  recordIndex?: number,
  methylation?: { systems: string[]; overlap: number },
): Promise<ProjectMutationResponse> {
  return tauriInvoke('open_file', {
    path,
    recordIndex: recordIndex ?? null,
    methylationSystems: methylation?.systems ?? null,
    methylationOverlap: methylation?.overlap ?? null,
  });
}

/**
 * Scan a FASTA file's records (name + length) without opening it, so the
 * caller can offer to split a multi-record file into separate projects.
 * Returns `{ records: [{name, length}] }` (empty for non-FASTA extensions).
 */
export async function openMsaFasta(path) {
  return tauriInvoke('open_msa_fasta', { path });
}

export async function peekFastaRecords(path) {
  return tauriInvoke('peek_fasta_records', { path });
}

/**
 * Create a new in-memory project from pasted sequence (Empty-page "New
 * Sequence" dialog). Returns the same shape as openFile plus `id` (the
 * generated project id, `untitled-<millis>-<counter>`).
 * @param {object} args
 * @param {string} args.name
 * @param {string} args.sequence
 * @param {'dna'|'rna'|'protein'} args.moleculeType
 * @param {'circular'|'linear'} args.topology
 * @param {Array<{name:string,ftype:string,color:string,strand:string,segments:Array<{start:number,end:number}>}>} [args.features]
 */
export async function createProject(args: CreateProjectArgs): Promise<ProjectMutationResponse> {
  return tauriInvoke('create_project', {
    name: args.name,
    sequence: args.sequence,
    moleculeType: args.moleculeType,
    topology: args.topology,
    features: args.features ?? [],
  });
}

/**
 * Run automatic annotation on a bare sequence (no project required), for the
 * New File dialog's live feature preview. Returns read-only AnnotatedFeature
 * (camelCase, 0-based inclusive).
 */
export async function annotateSequenceText(sequence, circular = false, moleculeType = 'dna') {
  return tauriInvoke('annotate_sequence', { sequence, circular, moleculeType });
}

export async function createMsaProject(args: CreateMsaArgs): Promise<ProjectMutationResponse> {
  return tauriInvoke('create_msa_project', {
    name: args.name,
    sequence: args.sequence ?? null,
    rows: args.rows ?? null,
    moleculeType: args.moleculeType ?? null,
  });
}

export async function readMsaSequences(paths: string[]): Promise<{
  rows?: MsaRow[];
  moleculeType?: MoleculeType;
  error?: string;
}> {
  return tauriInvoke('read_msa_sequences', { paths });
}

export async function updateMsa(projectId, rows, moleculeType, aligned, referenceRowId = null) {
  assertEditable();
  return tauriInvoke('update_msa', {
    projectId,
    rows,
    moleculeType,
    aligned,
    referenceRowId,
  });
}

export async function alignMsa(projectId) {
  assertEditable();
  return tauriInvoke('align_msa', { projectId });
}

export async function exportMsaFasta(projectId, path, unaligned = false) {
  return tauriInvoke('export_msa_fasta', { projectId, path, unaligned });
}

export async function saveFile(projectId: string, path: string) {
  return tauriInvoke('save_file', { projectId, path });
}

export async function getSessionEditLog(projectId: string) {
  return tauriInvoke('get_session_edit_log', { projectId });
}

export async function rollbackSessionEdit(projectId: string, entryId: number) {
  assertEditable();
  return tauriInvoke('rollback_session_edit', { projectId, entryId });
}

export async function undoProjectEdit(projectId: string): Promise<HistoryRestoreResponse> {
  assertEditable();
  return tauriInvoke('undo_project_edit', { projectId });
}

export async function redoProjectEdit(projectId: string): Promise<HistoryRestoreResponse> {
  assertEditable();
  return tauriInvoke('redo_project_edit', { projectId });
}

export async function writeTextFile(path, contents) {
  return tauriInvoke('write_text_file', { path, contents });
}

export async function readTextFile(path) {
  return tauriInvoke('read_text_file', { path });
}

/**
 * Register LibreGene as the OS default app for every supported sequence-file
 * extension. Returns `{ ok, message, groups }` (per-format-group results).
 */
export async function setDefaultFileAssociations() {
  return tauriInvoke('set_default_file_associations');
}

// ---------------------------------------------------------------------------
// Sequence
// ---------------------------------------------------------------------------

export async function updateSequence(
  projectId: string,
  sequence: string,
  features?: Feature[],
  primers?: Primer[],
  textColorsTop?: TextColorRange[],
  textColorsBottom?: TextColorRange[],
): Promise<ProjectMutationResponse> {
  assertEditable();
  return tauriInvoke('update_sequence', {
    projectId,
    sequence,
    features: features || null,
    // Optional full replacement of the project's primers (undo/redo restores
    // the snapshot's primers); the backend recomputes binding sites.
    primers: primers || null,
    // Text color runs already adjusted for the edit (same client-side
    // contract as features); omitted keys keep the backend state.
    textColorsTop: textColorsTop || null,
    textColorsBottom: textColorsBottom || null,
  });
}

export async function transformSequence(
  projectId: string,
  operation: 'resetOrigin' | 'reverseComplement',
  newOrigin?: number,
): Promise<ProjectMutationResponse> {
  assertEditable();
  return tauriInvoke('transform_sequence', {
    projectId,
    operation,
    newOrigin: newOrigin ?? null,
  });
}

/**
 * Authoritative derived enzyme list. `update_sequence` omits it (it dominates
 * the payload) and flags `enzymesStale`, so the editor refreshes it after the
 * edit has painted.
 */
export async function getEnzymes(projectId: string): Promise<{
  enzymes?: Enzyme[];
  revision?: number;
  enzymeCount?: number;
  error?: string;
}> {
  return tauriInvoke('get_enzymes', { projectId });
}

// Color the sequence text of [start, end] (0-based inclusive) on one strand
// ('+' | '-' | 'both'); an empty color clears the span.
export async function setTextColors(projectId, strand, start, end, color) {
  assertEditable();
  return tauriInvoke('set_text_colors', { projectId, strand, start, end, color });
}

// ---------------------------------------------------------------------------
// Features
// ---------------------------------------------------------------------------

export async function addFeature(projectId, feature, locationStr, recordHistory = true) {
  assertEditable();
  return tauriInvoke('add_feature', {
    projectId,
    feature,
    locationStr: locationStr || null,
    recordHistory,
  });
}

export async function deleteFeature(projectId, id) {
  assertEditable();
  return tauriInvoke('delete_feature', { projectId, id });
}

export async function updateFeatureFtype(projectId, featureId, newFtype) {
  assertEditable();
  return tauriInvoke('update_feature_ftype', { projectId, featureId, newFtype });
}

export async function updateFeatureColor(projectId, featureId, newColor) {
  assertEditable();
  return tauriInvoke('update_feature_color', { projectId, featureId, newColor });
}

export async function updateFeatureLocation(projectId, featureId, locationStr) {
  assertEditable();
  return tauriInvoke('update_feature_location', { projectId, featureId, locationStr });
}

export async function updateFeatureName(projectId, featureId, newName) {
  assertEditable();
  return tauriInvoke('update_feature_name', { projectId, featureId, newName });
}

export async function updateFeatureNote(projectId, featureId, note) {
  assertEditable();
  return tauriInvoke('update_feature_note', { projectId, featureId, note });
}

export async function updateFeatureStrand(projectId, featureId, strand) {
  assertEditable();
  return tauriInvoke('update_feature_strand', { projectId, featureId, strand });
}

// ---------------------------------------------------------------------------
// Primers
// ---------------------------------------------------------------------------

export async function addPrimer(projectId, primer, recordHistory = true) {
  assertEditable();
  return tauriInvoke('add_primer', { projectId, primer, recordHistory });
}

export async function deletePrimer(projectId, id) {
  assertEditable();
  return tauriInvoke('delete_primer', { projectId, id });
}

export async function addPrimers(projectId, primers) {
  assertEditable();
  return tauriInvoke('add_primers', { projectId, primers });
}

export async function checkPrimersBinding(projectId, primers) {
  return tauriInvoke('check_primers_binding', { projectId, primers });
}

export async function computePrimerAlignment(
  projectId: string,
  primerId: string | null,
  seedLength?: number,
  customSeq?: string,
  customName?: string,
  tmParams: TmParams = {},
): Promise<PrimerAlignmentResult> {
  return tauriInvoke('compute_primer_alignment', {
    primerId: primerId || null,
    seedLength,
    customSeq: customSeq || null,
    customName: customName || null,
    naConc: tmParams.naConc ?? null,
    mgConc: tmParams.mgConc ?? null,
    dntpConc: tmParams.dntpConc ?? null,
    trisConc: tmParams.trisConc ?? null,
    primerConc: tmParams.primerConc ?? null,
    tmAlgorithm: tmParams.algorithm ?? null,
    projectId: projectId ?? null,
  });
}

// ---------------------------------------------------------------------------
// Alignments
// ---------------------------------------------------------------------------

export async function addAlignment(projectId, path, algorithm) {
  assertEditable();
  return tauriInvoke('add_alignment', { projectId, path, algorithm });
}

export async function addAlignments(projectId, paths, algorithm) {
  assertEditable();
  return tauriInvoke('add_alignments', { projectId, paths, algorithm });
}

export async function addAlignmentSeq(projectId, name, seq, algorithm) {
  assertEditable();
  return tauriInvoke('add_alignment_seq', { projectId, name, seq, algorithm });
}

export async function removeAlignment(projectId, alignmentId) {
  assertEditable();
  return tauriInvoke('remove_alignment', { projectId, alignmentId });
}

/**
 * Load the chromatogram (trace channels + peak locations) of an .ab1 file.
 * Traces are fetched lazily per source path and cached frontend-side — they
 * never travel inside the project payload.
 */
export async function getChromatogram(path) {
  return tauriInvoke('get_chromatogram', { path });
}

// ---------------------------------------------------------------------------
// SnapGene history snapshots (.dna files)
// ---------------------------------------------------------------------------

/**
 * Flat SnapGene history list of a .dna-sourced project: rows of
 * {id, depth, name, seqLen, circular, operation, edge, hasSnapshot}.
 * `entries` is null when the file carries no history.
 */
export async function getSnapgeneHistory(projectId) {
  return tauriInvoke('get_snapgene_history', { projectId });
}

/**
 * Open one history snapshot as a new in-memory project (Save As to keep it).
 * Returns the same shape as openFile plus the generated `snapshot-<millis>` id.
 */
export async function openSnapgeneSnapshot(projectId, nodeId) {
  return tauriInvoke('open_snapgene_snapshot', { projectId, nodeId });
}

// ---------------------------------------------------------------------------
// Methylation
// ---------------------------------------------------------------------------

export async function setMethylation(systems, overlap = 2, projectId) {
  return tauriInvoke('set_methylation', { systems, overlap, projectId });
}

export async function setTopology(topology, projectId) {
  assertEditable();
  return tauriInvoke('set_topology', { topology, projectId });
}

export async function getEnzymeDatabase() {
  return tauriInvoke('get_enzyme_database');
}

export async function getEnzymeProviders() {
  return tauriInvoke('get_enzyme_providers');
}

// ---------------------------------------------------------------------------
// Multi-project
// ---------------------------------------------------------------------------

export async function getProjects(): Promise<ProjectListResponse> {
  return tauriInvoke('get_projects');
}

export async function getProjectById(id: string, filter = 'all'): Promise<ProjectMutationResponse> {
  return tauriInvoke('get_project_by_id', { id, enzymeFilter: filter });
}

export async function activateProject(id: string): Promise<ProjectMutationResponse> {
  return tauriInvoke('activate_project', { id });
}

export async function deleteProject(id) {
  return tauriInvoke('delete_project', { id });
}

// --- MCP agent project locks ---

/** Unlock/lock the project for MCP agent access (the on-screen button). */
export async function setAgentTabLocked(projectId, locked) {
  return tauriInvoke('set_agent_tab_locked', { projectId, locked });
}

/** Listen for MCP project lock-state changes (app-wide, payload {projectId, locked}). */
export function listenAgentTabLock(callback) {
  let closed = false;
  const ready = tauriListen('agent-tab-lock', (event) => {
    if (!closed) callback(event.payload);
  });
  return {
    close: () => {
      closed = true;
      ready.then((fn) => fn()).catch(() => {});
    },
  };
}

/** Listen for agent-mutation focus requests (app-wide, payload {projectId, start, end, kind}, 0-based inclusive). */
export function listenAgentMutationFocus(callback) {
  let closed = false;
  const ready = tauriListen('agent-mutation-focus', (event) => {
    if (!closed) callback(event.payload);
  });
  return {
    close: () => {
      closed = true;
      ready.then((fn) => fn()).catch(() => {});
    },
  };
}

export async function rekeyProject(oldId, newId) {
  return tauriInvoke('rekey_project', { oldId, newId });
}

/** Quit the app immediately, discarding unsaved changes (user-confirmed). */
export async function forceQuit() {
  return tauriInvoke('force_quit');
}

/** Listen for tray Quit requests blocked by unsaved changes (payload: dirty project ids). */
export function listenQuitRequested(callback) {
  let closed = false;
  const ready = tauriListen('quit-requested', (event) => {
    if (!closed) callback(event.payload);
  });
  return {
    close: () => {
      closed = true;
      ready.then((fn) => fn()).catch(() => {});
    },
  };
}

// ---------------------------------------------------------------------------
// Tm
// ---------------------------------------------------------------------------

export async function computeTm(seq, tmParams: TmParams = {}) {
  return tauriInvoke('compute_tm', {
    seq,
    naConc: tmParams.naConc ?? null,
    mgConc: tmParams.mgConc ?? null,
    dntpConc: tmParams.dntpConc ?? null,
    trisConc: tmParams.trisConc ?? null,
    primerConc: tmParams.primerConc ?? null,
    tmAlgorithm: tmParams.algorithm ?? null,
  });
}

// ---------------------------------------------------------------------------
// BLAST (NCBI URL API; results open in the system browser)
// ---------------------------------------------------------------------------

export async function blastSubmit(sequence, moleculeType) {
  return tauriInvoke('blast_submit', { sequence, moleculeType });
}

/** Open a URL in the system browser. */
export async function openUrl(url) {
  return tauriInvoke('open_url', { url });
}

// ---------------------------------------------------------------------------
// MCP server settings
// ---------------------------------------------------------------------------

export async function getMcpConfig() {
  return tauriInvoke('get_mcp_config');
}

export async function setMcpConfig(enabled, port, requireAuth) {
  return tauriInvoke('set_mcp_config', { enabled, port, requireAuth });
}

export async function getMcpToken() {
  return tauriInvoke('get_mcp_token');
}

export async function regenerateMcpToken() {
  return tauriInvoke('regenerate_mcp_token');
}

// ---------------------------------------------------------------------------
// ORF search / sequence search / primer design / auto-annotation (backend-computed)
// ---------------------------------------------------------------------------

export async function findOrfs(sequence: string, topology: string, minAa = 75) {
  return tauriInvoke('find_orfs', { sequence, topology, minAa: minAa ?? null });
}

/**
 * Detect common features (promoters, CDS, origins, …) in the active project's
 * sequence against the embedded SnapGene feature database.
 * Returns a read-only array of AnnotatedFeature (camelCase).
 */
export async function annotateFeatures(projectId) {
  return tauriInvoke('annotate_features', { projectId });
}

/**
 * Generate primer design candidates in the backend.
 * @param {object} args
 * @param {'amplify'|'oepcr'|'mutagenesis'} args.mode
 * @param {{start:number,end:number}} args.seg  first segment (0-based inclusive)
 * @param {{start:number,end:number}} [args.seg2] second segment (oepcr)
 * @param {string} [args.name] amplify primer-pair name
 * @param {string} [args.name1] oepcr fragment 1 name
 * @param {string} [args.name2] oepcr fragment 2 name
 * @param {string} [args.siteName] mutagenesis site name
 * @param {number} [args.targetTm]
 * @param {number} [args.overlapLen] oepcr overlap length
 * @param {number} [args.armLen] mutagenesis homology arm length
 * @param {string} [args.mutSeq] mutagenesis replacement sequence
 * @param {object} [args.tmParams] algorithm and concentration overrides (naConc/mgConc/dntpConc/trisConc/primerConc)
 */
export async function designPrimerCandidates(args: any = {}) {
  const tmParams = args.tmParams || {};
  return tauriInvoke('design_primer_candidates', {
    projectId: args.projectId,
    mode: args.mode,
    seg: args.seg ?? null,
    seg2: args.seg2 ?? null,
    name: args.name ?? null,
    name1: args.name1 ?? null,
    name2: args.name2 ?? null,
    siteName: args.siteName ?? null,
    targetTm: args.targetTm ?? 60,
    overlapLen: args.overlapLen ?? null,
    armLen: args.armLen ?? null,
    mutSeq: args.mutSeq ?? null,
    naConc: tmParams.naConc ?? null,
    mgConc: tmParams.mgConc ?? null,
    dntpConc: tmParams.dntpConc ?? null,
    trisConc: tmParams.trisConc ?? null,
    primerConc: tmParams.primerConc ?? null,
    tmAlgorithm: tmParams.algorithm ?? null,
  });
}

// ---------------------------------------------------------------------------
// Codon optimization
// ---------------------------------------------------------------------------

/** List built-in codon-usage species keys (e.g. "e_coli", "h_sapiens"). */
export async function listCodonSpecies() {
  return tauriInvoke('list_codon_species');
}

/**
 * Read-only preview of a CDS/mRNA feature's synonymous codon optimization.
 * @param {object} args
 * @param {string} args.featureId
 * @param {string} args.species  species key, or "custom" when customTable is given
 * @param {'use_best_codon'|'match_codon_usage'|'harmonize_rca'} args.method
 * @param {Array<[string,string,number]>} [args.customTable] parsed Kazusa rows (aa, codon, freq)
 * @param {string} [args.originalSpecies] required by harmonize_rca
 * @param {string[]} [args.avoidEnzymeSites] recognition sequences to avoid
 * @param {[number,number,number]} [args.gcWindow] (windowBp, minGC, maxGC)
 */
export async function previewCodonOptimization(args: any = {}) {
  return tauriInvoke('preview_codon_optimization', {
    projectId: args.projectId,
    featureId: args.featureId,
    species: args.species,
    method: args.method,
    customTable: args.customTable ?? null,
    originalSpecies: args.originalSpecies ?? null,
    avoidEnzymeSites: args.avoidEnzymeSites ?? null,
    gcWindow: args.gcWindow ?? null,
  });
}

/** Apply a codon optimization (same args as preview); returns summary + { ok, message }. */
export async function applyCodonOptimization(args: any = {}) {
  assertEditable();
  return tauriInvoke('apply_codon_optimization', {
    projectId: args.projectId,
    featureId: args.featureId,
    species: args.species,
    method: args.method,
    customTable: args.customTable ?? null,
    originalSpecies: args.originalSpecies ?? null,
    avoidEnzymeSites: args.avoidEnzymeSites ?? null,
    gcWindow: args.gcWindow ?? null,
  });
}

// ---------------------------------------------------------------------------
// Tauri dialog helpers
// ---------------------------------------------------------------------------

export async function openFileDialog(defaultPath) {
  if (!isTauri) return null;
  const opts: any = {
    title: 'Open GenBank/DNA/RNA/Protein files',
    filters: [
      {
        name: 'Sequence Files',
        extensions: [
          'gbk',
          'gb',
          'genbank',
          'gbf',
          'gbff',
          'dna',
          'rna',
          'prot',
          'gpt',
          'gp',
          'gpe',
          'gpff',
          'fasta',
          'fa',
          'fna',
          'fas',
          'ffn',
          'fsa',
          'faa',
          'frn',
          'seq',
          'ab1',
        ],
      },
      { name: 'All Files', extensions: ['*'] },
    ],
    multiple: true,
  };
  if (defaultPath) opts.defaultPath = defaultPath;
  const result = await tauriOpen(opts);
  if (!result) return null;
  return Array.isArray(result) ? result : [result];
}

export async function openAlignmentFileDialog() {
  if (!isTauri) return null;
  const result = await tauriOpen({
    title: 'Add alignment sequence',
    filters: [
      {
        name: 'Sequence Files',
        extensions: [
          'ab1',
          'fasta',
          'fa',
          'fna',
          'fas',
          'ffn',
          'fsa',
          'faa',
          'frn',
          'seq',
          'gbk',
          'gb',
          'genbank',
          'gbf',
          'gbff',
          'dna',
        ],
      },
      { name: 'All Files', extensions: ['*'] },
    ],
    multiple: true,
  });
  if (!result) return null;
  return Array.isArray(result) ? result : [result];
}

export async function saveFileDialog(defaultName = 'project.libregene.gbk', ext = 'libregene.gbk') {
  if (!isTauri) return null;
  const label = saveFormatLabel(ext);
  const result = await tauriSave({
    title: `Save ${label} file`,
    defaultPath: defaultName,
    filters: [{ name: label, extensions: [ext] }],
  });
  // macOS hides the extension for the selected filter and may return the
  // chosen name without one; force the native suffix before the backend
  // validates the path (it rejects an empty extension).
  if (ext === MSA_SAVE_EXTENSION) return ensureMsaSaveExtension(result);
  return ext.startsWith('libregene.') ? ensureNativeSaveExtension(result, ext) : result;
}

export async function saveTextDialog(defaultName = 'export.txt') {
  if (!isTauri) return null;
  const result = await tauriSave({
    title: 'Save text file',
    defaultPath: defaultName,
    filters: [{ name: 'Text', extensions: ['txt'] }],
  });
  return result;
}

export async function saveSettingsDialog(defaultName = 'libregene-settings.json') {
  if (!isTauri) return null;
  const result = await tauriSave({
    title: 'Export settings & data',
    defaultPath: defaultName,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  return result;
}

export async function openSettingsDialog() {
  if (!isTauri) return null;
  const result = await tauriOpen({
    title: 'Import settings & data',
    filters: [
      { name: 'JSON', extensions: ['json'] },
      { name: 'All Files', extensions: ['*'] },
    ],
    multiple: false,
  });
  return Array.isArray(result) ? result[0] : result;
}

// ---------------------------------------------------------------------------
// Tauri event listener
// ---------------------------------------------------------------------------

export function listenProjectUpdates(callback) {
  let closed = false;
  // Hold the listen() promise so close() can still unregister the listener
  // if the component unmounts before the promise resolves — otherwise the
  // unlisten function would be assigned to a discarded closure and the
  // backend subscription would leak.
  const ready = tauriListen('project-update', (event) => {
    if (!closed) callback(event.payload);
  });
  return {
    close: () => {
      closed = true;
      ready.then((fn) => fn()).catch(() => {});
    },
  };
}

export function listenSessionEditLog(callback) {
  let closed = false;
  const ready = tauriListen('session-edit-log-update', (event) => {
    if (!closed) callback(event.payload);
  });
  return {
    close: () => {
      closed = true;
      ready.then((fn) => fn()).catch(() => {});
    },
  };
}

/** Drain OS-opened file paths queued before the webview was ready. */
export async function takePendingOpens() {
  return tauriInvoke('take_pending_opens');
}

/** Listen for OS file-open events (Open With / double-click / second instance). */
export function listenFileOpened(callback) {
  let closed = false;
  const ready = tauriListen('file-opened', (event) => {
    if (!closed) callback(event.payload);
  });
  return {
    close: () => {
      closed = true;
      ready.then((fn) => fn()).catch(() => {});
    },
  };
}

// Mirrors SEQ_EXTS in src-tauri/src/lib.rs — keep the two lists in sync.
const SEQ_FILE_EXTS = [
  'gbk',
  'gb',
  'genbank',
  'gbf',
  'gbff',
  'dna',
  'rna',
  'prot',
  'gpt',
  'gp',
  'gpe',
  'gpff',
  'fasta',
  'fa',
  'fna',
  'fas',
  'ffn',
  'fsa',
  'faa',
  'frn',
  'ab1',
  'seq',
];

export function isSequenceFilePath(path) {
  if (!path || typeof path !== 'string') return false;
  const base = path.replace(/\\/g, '/').split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return false;
  return SEQ_FILE_EXTS.includes(base.slice(dot + 1).toLowerCase());
}

/** Listen for files dragged onto this webview window (all OSes). */
export function listenDragDrop(callback) {
  if (!isTauri) return { close: () => {} };
  let closed = false;
  const ready = import('@tauri-apps/api/webview')
    .then((mod) =>
      mod.getCurrentWebview().onDragDropEvent((event) => {
        if (closed || event.payload.type !== 'drop') return;
        callback(event.payload.paths || []);
      }),
    )
    .catch(() => () => {});
  return {
    close: () => {
      closed = true;
      ready.then((fn) => fn && fn()).catch(() => {});
    },
  };
}

/** Broadcast the per-molecule-type editor background map to every workspace. */
export function emitEditorBackground(backgrounds) {
  if (!isTauri) return;
  (async () => {
    if (!emit) {
      const mod = await import('@tauri-apps/api/event');
      emit = mod.emit;
    }
    await emit('editor-background-changed', backgrounds);
  })().catch(() => {});
}

/** Listen for editor-background changes broadcast between workspaces. */
export function listenEditorBackground(callback) {
  let closed = false;
  const ready = tauriListen('editor-background-changed', (event) => {
    if (!closed) callback(event.payload);
  });
  return {
    close: () => {
      closed = true;
      ready.then((fn) => fn()).catch(() => {});
    },
  };
}

export function emitMapWindowReady() {
  if (isTauri) tauriEmit('map-window-ready', null).catch(() => {});
}

export function listenMapWindowReady(callback) {
  return tauriEventListener('map-window-ready', callback);
}

export function emitMapSelection(projectId, selection) {
  if (isTauri) tauriEmit('map-selection-changed', { projectId, selection }).catch(() => {});
}

export function listenMapSelection(callback) {
  return tauriEventListener('map-selection-changed', callback);
}

export function emitMapFeatureOpen(projectId, feature) {
  if (isTauri) tauriEmit('map-feature-open', { projectId, feature }).catch(() => {});
}

export function listenMapFeatureOpen(callback) {
  return tauriEventListener('map-feature-open', callback);
}

export function emitEditorMapSelection(projectId, selection) {
  if (isTauri) tauriEmit('editor-map-selection-changed', { projectId, selection }).catch(() => {});
}

export function listenEditorMapSelection(callback) {
  return tauriEventListener('editor-map-selection-changed', callback);
}

export function listenActiveProjectChanged(callback) {
  return tauriEventListener('active-project-changed', callback);
}
