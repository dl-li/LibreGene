import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { InlineNotice } from '@/components/ui/notice';
import {
  LoaderCircle,
  ScanSearch,
  AlertTriangle,
  Map as MapIcon,
  Table as TableIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { annotateSequenceText } from '../tauriApi';
import { locationString1based } from '../editorConstants';
import { CircularMap, LinearMap } from '../MapView';
import FornaView from '../plugins/builtin/rnaFold/FornaView';
import useRnaFold, { countPairs, MAX_INTERACTIVE_NT } from '../plugins/builtin/rnaFold/useRnaFold';
import { detectMsaMoleculeType, parseFastaRecords } from '../msa/msaAnalysis';
import { convertFastaThymineToUracil } from '../sequenceShortcuts';
import { T, useTranslation } from '@/i18n';

const EMPTY_ARRAY = [];
const NOOP = () => {};

const DNA_IUPAC = 'ACGTURYSWKMBDHVN';

/** FASTA or plain text → uppercase sequence: skip `>` headers, drop whitespace and digits. */
function parseSequence(raw) {
  let out = '';
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith('>')) continue;
    out += t;
  }
  return out.replace(/[\s\d]/g, '').toUpperCase();
}

function validateSequence(molType, seq) {
  if (!seq) return { valid: false, sequence: '', invalidChars: [] };
  if (molType === 'protein') {
    // A single trailing '*' is a stop codon marker — strip it; any other '*' is illegal.
    const stripped = seq.endsWith('*') ? seq.slice(0, -1) : seq;
    const invalidChars = [...new Set([...stripped].filter((c) => !/[A-Z]/.test(c)))];
    return { valid: invalidChars.length === 0, sequence: stripped, invalidChars };
  }
  const invalidChars = [...new Set([...seq].filter((c) => !DNA_IUPAC.includes(c)))];
  return { valid: invalidChars.length === 0, sequence: seq, invalidChars };
}

/**
 * New File dialog: create a sequence project with optional detected features,
 * or start an MSA from one sequence. Both callbacks resolve with `{ ok, error? }`.
 */
export default function NewSequenceDialog({ open, onOpenChange, onConfirm, onCreateMsa }) {
  const { t } = useTranslation();
  const [fileType, setFileType] = useState('sequence');
  const [molType, setMolType] = useState('dna');
  const [name, setName] = useState('Untitled');
  const [topology, setTopology] = useState('circular');
  const [raw, setRaw] = useState('');
  const [items, setItems] = useState(EMPTY_ARRAY);
  const [selected, setSelected] = useState(() => new Set());
  const [viewMode, setViewMode] = useState('map');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const reqRef = useRef(0);

  const isMsa = fileType === 'msa';
  const parsed = useMemo(() => parseSequence(raw), [raw]);
  const validation = useMemo(() => validateSequence(molType, parsed), [molType, parsed]);
  const effectiveSeq = validation.sequence;
  const msaRecords = useMemo(() => (isMsa ? parseFastaRecords(raw) : []), [isMsa, raw]);
  const unit = molType === 'protein' ? 'aa' : molType === 'rna' ? 'nt' : 'bp';
  const isRna = molType === 'rna';

  // RNA: the right panel shows a live folding preview (auto-annotation is
  // DNA/protein-only), debounced like the annotation below.
  const fold = useRnaFold(
    effectiveSeq,
    open && !isMsa && isRna && validation.valid && !!effectiveSeq,
  );

  useEffect(() => {
    if (open) {
      setFileType('sequence');
      setMolType('dna');
      setName('Untitled');
      setTopology('circular');
      setRaw('');
      setItems(EMPTY_ARRAY);
      setSelected(new Set());
      setViewMode('map');
      setLoading(false);
      setError('');
      setSubmitting(false);
      setSubmitError('');
      reqRef.current++;
    }
  }, [open]);

  useEffect(() => {
    if (!isMsa) return;
    setSubmitError('');
    if (msaRecords.length) setMolType(detectMsaMoleculeType(msaRecords));
  }, [isMsa, msaRecords]);

  // Debounced live annotation on a valid sequence.
  useEffect(() => {
    if (!open) return;
    if (isMsa || !validation.valid || !effectiveSeq || isRna) {
      reqRef.current++;
      setItems(EMPTY_ARRAY);
      setLoading(false);
      setError('');
      return;
    }
    const req = ++reqRef.current;
    let cancelled = false;
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      annotateSequenceText(effectiveSeq, topology === 'circular', molType)
        .then((list) => {
          if (cancelled || reqRef.current !== req) return;
          const arr = Array.isArray(list) ? list : [];
          arr.sort((a, b) => Number(a.fragment) - Number(b.fragment));
          setItems(arr);
          setSelected(new Set(arr.map((h, i) => (h.fragment ? -1 : i)).filter((i) => i >= 0)));
        })
        .catch((e) => {
          if (cancelled || reqRef.current !== req) return;
          setError(e?.message || String(e));
          setItems(EMPTY_ARRAY);
        })
        .finally(() => {
          if (!cancelled && reqRef.current === req) setLoading(false);
        });
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, isMsa, molType, effectiveSeq, topology, validation.valid, isRna]);

  const toggle = useCallback((i) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  }, []);

  // checked features, shaped for the map components
  const mapFeatures = useMemo(
    () =>
      items
        .map((h, i) => ({ h, i }))
        .filter(({ i }) => selected.has(i))
        .map(({ h, i }) => ({
          id: `nf-${i}`,
          name: h.name,
          ftype: h.ftype,
          color: h.color,
          strand: h.strand,
          start: h.start,
          end: h.end,
          segments: h.segments?.length ? h.segments : [{ start: h.start, end: h.end }],
        })),
    [items, selected],
  );

  const handleConfirm = useCallback(async () => {
    if (submitting || (isMsa ? !msaRecords.length : !validation.valid || !effectiveSeq)) return;
    if (isMsa && msaRecords.length !== 1) {
      setSubmitError(t('Paste exactly one sequence. Add more after creating the MSA.'));
      return;
    }
    setSubmitting(true);
    setSubmitError('');
    const features = items
      .filter((h, i) => selected.has(i))
      .map((h) => ({
        name: h.name,
        ftype: h.ftype,
        color: h.color,
        strand: h.strand,
        segments: h.segments?.length ? h.segments : [{ start: h.start, end: h.end }],
      }));
    try {
      const res = isMsa
        ? await onCreateMsa({
            name: name.trim() || 'Untitled MSA',
            sequence: msaRecords[0].sequence,
            moleculeType: molType,
          })
        : await onConfirm({
            name: name.trim() || 'Untitled',
            sequence: effectiveSeq,
            moleculeType: molType,
            topology: molType === 'dna' ? topology : 'linear',
            features,
          });
      if (res && res.ok) {
        onOpenChange(false);
      } else {
        setSubmitError(
          res?.error || t('Failed to create {kind}', { kind: isMsa ? 'MSA' : t('project') }),
        );
      }
    } catch (e) {
      setSubmitError(e?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }, [
    submitting,
    isMsa,
    msaRecords,
    validation.valid,
    effectiveSeq,
    items,
    selected,
    onCreateMsa,
    onConfirm,
    name,
    molType,
    topology,
    onOpenChange,
    t,
  ]);

  const selectSegment = (group, value) => {
    if (group === 'mol') {
      setMolType(value);
    } else if (group === 'topo') {
      setTopology(value);
    } else if (value !== fileType) {
      setFileType(value);
      setName(value === 'msa' ? 'Untitled MSA' : 'Untitled');
      setSubmitError('');
    }
  };

  const segBtn = (value, label, group) => {
    const selectedValue = group === 'mol' ? molType : group === 'topo' ? topology : fileType;
    return (
      <button
        key={value}
        type="button"
        onClick={() => selectSegment(group, value)}
        className={cn(
          'rounded-md px-2 py-1.5 text-xs font-medium capitalize transition-colors',
          selectedValue === value
            ? 'bg-background text-foreground shadow-sm'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        <T>{label}</T>
      </button>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn('max-h-[85vh] flex flex-col px-8', isMsa ? 'sm:max-w-2xl' : 'sm:max-w-4xl')}
      >
        <DialogHeader>
          <DialogTitle>
            <T>{'New File'}</T>
          </DialogTitle>
          <DialogDescription>
            {isMsa ? (
              <T>
                {'Start with one sequence. Annotations are not imported; add other sequences next.'}
              </T>
            ) : (
              <T>{'Create a sequence project or start a multiple sequence alignment.'}</T>
            )}
          </DialogDescription>
        </DialogHeader>

        <div>
          <Label className="text-xs text-muted-foreground">
            <T>{'File type'}</T>
          </Label>
          <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/40 p-1">
            {segBtn('sequence', 'Sequence', 'file')}
            {segBtn('msa', 'Multiple Sequence Alignment', 'file')}
          </div>
        </div>

        <div
          className={cn(
            'min-h-0 flex-1',
            !isMsa && 'grid gap-5 sm:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]',
          )}
        >
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-1">
            <div>
              <Label className="text-xs text-muted-foreground">
                <T>{'Molecule type'}</T>
              </Label>
              <div className="mt-1.5 grid grid-cols-3 gap-1 rounded-lg border border-border bg-muted/40 p-1">
                {segBtn('dna', 'DNA', 'mol')}
                {segBtn('rna', 'RNA', 'mol')}
                {segBtn('protein', isMsa ? 'Protein' : 'Peptide', 'mol')}
              </div>
            </div>
            <div>
              <Label htmlFor="new-file-name" className="text-xs text-muted-foreground">
                <T>{'Name'}</T>
              </Label>
              <Input
                id="new-file-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1.5"
                placeholder={isMsa ? t('Untitled MSA') : t('Untitled')}
              />
            </div>
            {!isMsa && molType === 'dna' && (
              <div>
                <Label className="text-xs text-muted-foreground">
                  <T>{'Topology'}</T>
                </Label>
                <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/40 p-1">
                  {segBtn('circular', 'Circular', 'topo')}
                  {segBtn('linear', 'Linear', 'topo')}
                </div>
              </div>
            )}
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="new-file-input" className="text-xs text-muted-foreground">
                  {isMsa ? <T>{'Sequence or FASTA'}</T> : <T>{'Sequence (FASTA or plain text)'}</T>}
                </Label>
                {!isMsa && isRna && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={!parsed.includes('T')}
                    onClick={() => setRaw(convertFastaThymineToUracil(raw))}
                  >
                    T → U
                  </Button>
                )}
              </div>
              <textarea
                id="new-file-input"
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
                placeholder={
                  isMsa ? '>sequence_1\nACGT...' : '>Example plasmid\nATGCATGCATGCATGCATGC'
                }
                className="mt-1.5 min-h-[160px] flex-1 resize-none rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
                spellCheck={false}
              />
              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                {isMsa ? (
                  <>
                    <span
                      className={
                        msaRecords.length === 1
                          ? 'text-muted-foreground'
                          : 'font-medium text-red-600 dark:text-red-400'
                      }
                    >
                      {t('{count} sequence(s)', { count: msaRecords.length })}
                    </span>
                    {msaRecords.length !== 1 && (
                      <span className="text-muted-foreground">
                        <T>{'Exactly one sequence is required'}</T>
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span
                      className={
                        validation.valid
                          ? 'text-muted-foreground'
                          : 'font-medium text-red-600 dark:text-red-400'
                      }
                    >
                      {validation.valid
                        ? `${effectiveSeq.length} ${unit}`
                        : validation.invalidChars.length
                          ? t('Invalid characters: {chars}', {
                              chars: validation.invalidChars.join(', '),
                            })
                          : t('Enter a sequence')}
                    </span>
                    {!validation.valid && validation.invalidChars.length > 0 && (
                      <span className="text-muted-foreground">
                        <T>{'Allowed:'}</T>{' '}
                        {molType === 'protein' ? (
                          <T>{'A–Z (* only as trailing stop)'}</T>
                        ) : (
                          <T>{'ACGTURYSWKMBDHVN'}</T>
                        )}
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          {!isMsa && (
            <div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-muted/20">
              <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {isRna ? <T>{'RNA Folding'}</T> : <T>{'Detected Features'}</T>}
                </span>
                {!isRna && (
                  <div className="grid grid-cols-2 gap-1 rounded-md border border-border bg-muted/40 p-0.5">
                    {[
                      { value: 'map', label: 'Map', Icon: MapIcon },
                      { value: 'table', label: 'Table', Icon: TableIcon },
                    ].map(({ value, label, Icon }) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => setViewMode(value)}
                        className={cn(
                          'flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium transition-colors',
                          viewMode === value
                            ? 'bg-background text-foreground shadow-sm'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <Icon className="size-3" />
                        <T>{label}</T>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                {isRna ? (
                  fold.busy ? (
                    <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
                      <LoaderCircle className="size-4 animate-spin" />
                      <T>{'Folding'}</T> {effectiveSeq.length} <T>{'nt…'}</T>
                    </div>
                  ) : fold.error ? (
                    <div className="flex items-center justify-center gap-2 py-12 text-sm text-red-600 dark:text-red-400">
                      <AlertTriangle className="size-4" />
                      <span>{fold.error}</span>
                    </div>
                  ) : !fold.result ? (
                    <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
                      <ScanSearch className="size-5 opacity-50" />
                      <span>
                        <T>{'Enter a sequence to fold'}</T>
                      </span>
                    </div>
                  ) : (
                    <div className="flex min-h-full flex-col p-3">
                      <div className="flex flex-wrap gap-x-4 gap-y-1 pb-2 text-xs">
                        <span>
                          <T>{'MFE'}</T>{' '}
                          <span className="font-mono font-semibold">
                            {fold.result.mfe.toFixed(2)}
                          </span>{' '}
                          <T>{'kcal/mol'}</T>
                        </span>
                        <span className="text-muted-foreground">
                          {countPairs(fold.result.structure)} <T>{'base pairs /'}</T>{' '}
                          {effectiveSeq.length} <T>{'nt'}</T>
                        </span>
                      </div>
                      {effectiveSeq.length <= MAX_INTERACTIVE_NT ? (
                        <FornaView
                          sequence={effectiveSeq}
                          structure={fold.result.structure}
                          height={380}
                        />
                      ) : (
                        <p className="py-4 text-center text-xs text-muted-foreground">
                          <T>{'Sequence too long for interactive layout ('}</T>
                          {effectiveSeq.length} <T>{'nt >'}</T> {MAX_INTERACTIVE_NT} <T>{'nt).'}</T>
                        </p>
                      )}
                    </div>
                  )
                ) : loading ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
                    <LoaderCircle className="size-4 animate-spin" />
                    <T>{'Detecting common features…'}</T>
                  </div>
                ) : error ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-sm text-red-600 dark:text-red-400">
                    <AlertTriangle className="size-4" />
                    <span>{error}</span>
                  </div>
                ) : items.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
                    <ScanSearch className="size-5 opacity-50" />
                    <span>
                      <T>{'No common features detected'}</T>
                    </span>
                  </div>
                ) : viewMode === 'map' ? (
                  <div className="flex min-h-full items-center justify-center p-3">
                    {molType === 'dna' && topology === 'circular' ? (
                      <CircularMap
                        length={effectiveSeq.length}
                        features={mapFeatures}
                        name={name.trim() || 'Untitled'}
                        selection={null}
                        onSelect={NOOP}
                        onClear={NOOP}
                        onFeatureOpen={NOOP}
                        bg="transparent"
                      />
                    ) : (
                      <LinearMap
                        length={effectiveSeq.length}
                        features={mapFeatures}
                        selection={null}
                        onSelect={NOOP}
                        onClear={NOOP}
                        onFeatureOpen={NOOP}
                        bg="transparent"
                      />
                    )}
                  </div>
                ) : (
                  <table className="w-full border-collapse text-sm">
                    <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-muted">
                      <tr className="border-b border-border/60 text-xs uppercase tracking-wider text-muted-foreground">
                        <th className="w-8 py-2 pl-3 pr-3" />
                        <th className="py-2 pr-3 text-left font-semibold">
                          <T>{'Name'}</T>
                        </th>
                        <th className="py-2 pr-3 text-left font-semibold">
                          <T>{'Type'}</T>
                        </th>
                        <th className="py-2 pr-3 text-left font-semibold">
                          <T>{'Strand'}</T>
                        </th>
                        <th className="py-2 pr-3 text-left font-semibold">
                          <T>{'Location'}</T>
                        </th>
                        <th className="py-2 text-left font-semibold">
                          <T>{'Identity'}</T>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((hit, i) => (
                        <tr key={i} className="border-b border-border/30">
                          <td className="py-2 pl-3 pr-3">
                            <input
                              type="checkbox"
                              checked={selected.has(i)}
                              disabled={submitting}
                              onChange={() => toggle(i)}
                              aria-label={t('Select {name}', { name: hit.name })}
                            />
                          </td>
                          <td className="py-2 pr-3 whitespace-nowrap">
                            <span
                              className="mr-2 inline-block size-3 shrink-0 rounded-sm align-middle ring-1 ring-inset ring-black/10 dark:ring-white/15"
                              style={{ backgroundColor: hit.color }}
                            />
                            <span className="font-medium">{hit.name}</span>
                            {hit.fragment && (
                              <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-px text-[10px] text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                                <T>{'fragment'}</T>
                              </span>
                            )}
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs">{hit.ftype}</td>
                          <td className="py-2 pr-3">
                            <span
                              className={cn(
                                'font-mono text-xs font-bold',
                                hit.strand === '-'
                                  ? 'text-purple-700 dark:text-purple-400'
                                  : 'text-emerald-700 dark:text-emerald-400',
                              )}
                            >
                              {hit.strand === '-' ? '−' : '+'}
                            </span>
                          </td>
                          <td className="py-2 pr-3 font-mono text-xs whitespace-nowrap">
                            {locationString1based(hit)}
                          </td>
                          <td className="py-2 font-mono text-xs tabular-nums">
                            {hit.identity != null ? `${hit.identity.toFixed(1)}%` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}
        </div>

        {submitError && <InlineNotice tone="error">{submitError}</InlineNotice>}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            <T>{'Cancel'}</T>
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={
              (isMsa ? !msaRecords.length : !validation.valid || !effectiveSeq) || submitting
            }
          >
            {submitting && <LoaderCircle className="size-4 animate-spin" />}
            {submitting ? (
              <T>{'Creating…'}</T>
            ) : isMsa ? (
              <T>{'Create MSA'}</T>
            ) : (
              <T>{'Create Project'}</T>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
