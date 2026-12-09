export type MoleculeType = 'dna' | 'rna' | 'protein';
export type Topology = 'circular' | 'linear';

export interface Segment {
  start: number;
  end: number;
  color?: string | null;
}

export interface Feature {
  id: string;
  name: string;
  start: number;
  end: number;
  color: string;
  ftype: string;
  segments: Segment[];
  strand: string;
  notes: string;
  translation: string;
  qualifiers: [string, string][];
  orf?: boolean;
}

export interface TextColorRange {
  start: number;
  end: number;
  color: string;
}

export interface AlignmentRenderData {
  displaySequence: string;
  insertionMap?: Record<string, unknown>;
  mismatchIndices?: number[];
  startOffset?: number;
}

export interface PrimerBindingSite {
  primerId: string;
  strand: 1 | -1;
  templateStart: number;
  templateEnd: number;
  tm: number;
  tmScope?: 'fullDuplex' | 'matchedCore';
  alignmentTmAvailable?: boolean;
  alignmentHasGaps?: boolean;
  perfectMatch?: boolean;
  tmOptions?: {
    alignment: number;
    annealCore: number;
    fullPrimer: number;
  };
  gcContent: number;
  matchScore: number;
  has3PrimeMismatch?: boolean;
  fivePrimeTail?: string;
  threePrimeTail?: string;
  displayTail?: string;
  alignment: AlignmentRenderData;
}

export interface Primer {
  id: string;
  name: string;
  type: 'fwd' | 'rev';
  primerSeq: string;
  hidden?: boolean;
  bindingSites: PrimerBindingSite[];
  color?: string;
  [key: string]: unknown;
}

export interface AlignSegment {
  start: number;
  end: number;
  chars: string;
}

export interface AlignInsertion {
  pos: number;
  bases: string;
}

export interface Alignment {
  id: string;
  name: string;
  length: number;
  strand: '+' | '-';
  identity: number;
  algorithm: 'snapgene' | 'blast' | 'smith-waterman';
  segments: AlignSegment[];
  insertions: AlignInsertion[];
  seq: string;
  quality?: number[] | null;
  tracePath?: string | null;
}

export interface CutPair {
  topCutIndex: number;
  botCutIndex: number;
}

export interface Enzyme {
  id: string;
  name: string;
  recSeq: string;
  recStart: number;
  recEnd: number;
  displayStart: number;
  displayEnd: number;
  cutIndex: number;
  botCutIndex: number;
  cutPairs: CutPair[];
  recognitionStrand: string;
  compSeq?: string;
  recSeqPattern?: string;
  spacers?: Segment[] | null;
  isUnique: boolean;
  truncated?: boolean;
  cutType?: string;
  cutTwice?: boolean;
  [key: string]: unknown;
}

export interface MsaRow {
  id: string;
  name: string;
  description: string;
  sequence: string;
  alignedSequence: string;
}

export interface ProjectData {
  sequence: string;
  length: number;
  topology: Topology;
  moleculeType: MoleculeType;
  projectKind?: 'sequence' | 'msa';
  msaRows?: MsaRow[];
  msaAligned?: boolean;
  referenceRowId?: string | null;
  features: Feature[];
  primers: Primer[];
  alignments: Alignment[];
  enzymes: Enzyme[];
  methylationSystems?: string[];
  methylationOverlap?: number;
  roi?: [number, number] | null;
  tracePath?: string | null;
  textColorsTop: TextColorRange[];
  textColorsBottom: TextColorRange[];
  enzymeCount?: number;
  enzymeFilter?: string;
  dirty?: boolean;
  id?: string;
  projectId?: string;
  revision?: number;
  savedRevision?: number;
  currentRevision?: number;
  rekeyedFrom?: string | null;
  error?: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  length: number;
  topology: Topology;
  moleculeType: MoleculeType;
  projectKind?: 'sequence' | 'msa';
  dirty: boolean;
  revision?: number;
  agentLocked?: boolean | null;
}

export interface ProjectListResponse {
  projects: ProjectSummary[];
  activeId: string | null;
  error?: string;
}

export type MutationField =
  | 'sequence'
  | 'features'
  | 'primers'
  | 'enzymes'
  | 'alignments'
  | 'textColorsTop'
  | 'textColorsBottom'
  | 'moleculeType'
  | 'topology'
  | 'tracePath'
  | 'msaRows'
  | 'msaAligned'
  | 'referenceRowId';

export interface MutationMetadata {
  projectId: string;
  revision: number;
  dirty: boolean;
  changedFields: MutationField[];
}

export interface ProjectMutationResponse extends ProjectData, Partial<MutationMetadata> {
  projects?: ProjectSummary[];
  activeId?: string | null;
}

export interface CreateProjectArgs {
  name: string;
  sequence: string;
  moleculeType: MoleculeType;
  topology: Topology;
  features?: Array<Pick<Feature, 'name' | 'ftype' | 'color' | 'strand' | 'segments'>>;
}

export interface CreateMsaArgs {
  name: string;
  sequence?: string;
  rows?: MsaRow[];
  moleculeType?: MoleculeType;
}

export interface ProjectSnapshot {
  sequence: string;
  features: Feature[];
  primers: Primer[];
  textColorsTop: TextColorRange[];
  textColorsBottom: TextColorRange[];
}

export interface ProjectUpdateEvent extends ProjectListResponse {
  source?: string | null;
  data?: ProjectData;
  projectData?: Record<string, ProjectData>;
  changedProjectId?: string | null;
}

export interface SessionEditEntry {
  id: number;
  timestamp: number;
  origin: 'user' | 'agent';
  saved: boolean;
  summary: string;
  details: string[];
}

export interface SessionEditLogResponse {
  projectId: string;
  entries: SessionEditEntry[];
  canUndo: boolean;
  canRedo: boolean;
}

export interface HistoryRestoreResponse extends ProjectMutationResponse {
  entries: SessionEditEntry[];
  canUndo: boolean;
  canRedo: boolean;
}

export interface TmParams {
  algorithm?: 'standard' | 'snapgeneCompatible';
  naConc?: number;
  mgConc?: number;
  dntpConc?: number;
  trisConc?: number;
  primerConc?: number;
}

export interface PrimerAlignmentResult {
  current?: PrimerBindingSite;
  alternatives?: PrimerBindingSite[];
  alignment?: string;
  [key: string]: unknown;
}

export interface Chromatogram {
  traceA: number[];
  traceC: number[];
  traceG: number[];
  traceT: number[];
  peakLocations: number[];
}
