import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/notice';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Repeat,
  Trash2,
  AlertTriangle,
  RotateCcw,
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { monoFont } from '../editorConstants';
import { computePrimerAlignment } from '../tauriApi';
import { writePlainClipboard } from '../clipboardAnnotations';
import {
  PRIMER_TM_MODE_OPTIONS,
  primerTmForMode,
  primerTmModeAvailable,
  primerTmModeForSite,
} from '../tmParams';
import { T, useTranslation } from '@/i18n';
import SequenceShortcutInput, {
  SequenceShortcutHint,
  useSequenceShortcuts,
} from '@/components/SequenceShortcutInput';
import { findInvalidSequenceCharacters } from '../sequenceShortcuts';
const COLORS = {
  bg: 'var(--editor-background)',
  fwd: 'var(--primer-forward)',
  rev: 'var(--primer-reverse)',
};

/* Reverse complement (preserves case, supports IUPAC degenerate bases) */
const COMP_MAP = {
  A: 'T',
  a: 't',
  T: 'A',
  t: 'a',
  C: 'G',
  c: 'g',
  G: 'C',
  g: 'c',
  U: 'A',
  u: 'a',
  R: 'Y',
  r: 'y',
  Y: 'R',
  y: 'r',
  S: 'S',
  s: 's',
  W: 'W',
  w: 'w',
  K: 'M',
  k: 'm',
  M: 'K',
  m: 'k',
  B: 'V',
  b: 'v',
  V: 'B',
  v: 'b',
  D: 'H',
  d: 'h',
  H: 'D',
  h: 'd',
  N: 'N',
  n: 'n',
  '.': '.',
};
function reverseComplement(seq) {
  return [...seq]
    .reverse()
    .map((ch) => COMP_MAP[ch] || ch)
    .join('');
}

export function hasReversePrimerSuffix(name) {
  return /(?:^|[-_\s])(?:r|rev|rvs|reverse)$/i.test(name.trim());
}

export function shouldAutoReverseComplement({
  enabled,
  isNewPrimer,
  name,
  site,
  alreadyTriggered,
}) {
  return (
    enabled &&
    !alreadyTriggered &&
    isNewPrimer &&
    hasReversePrimerSuffix(name) &&
    site?.strand === 1 &&
    site?.perfectMatch === true
  );
}

export function beginPrimerPreviewUpdate(previous) {
  return { data: previous?.data ?? null, loading: true, error: null };
}

export function AlignmentView({ data, primerColor: primerColorOverride }) {
  if (!data?.alignment) return null;
  const lines = data.alignment.split('\n');
  // Line 4 (index 3) has the arrow indicators → detect rev from "3' <".
  const primerArrowLine = lines[3] || '';
  const isRev = primerArrowLine.includes("3' <");
  const primerColor = primerColorOverride || (isRev ? COLORS.rev : COLORS.fwd);

  // Forward: primer on top, markers below the template line (↑ points up at
  // the template). Reverse: template on top, markers above it (↓ points
  // down). Rev is detected from the "3' <" primer arrows.
  const displayLines = isRev ? lines : [lines[4], lines[3], lines[2], lines[1], lines[0]];
  const cardBg = 'color-mix(in oklab, var(--muted) 40%, var(--background))';

  return (
    <div
      style={{
        fontFamily: monoFont,
        fontSize: '13px',
        lineHeight: '1.6',
        display: 'inline-block',
        textAlign: 'left',
      }}
    >
      {displayLines.map((line, i) => {
        let color;
        if (i === 2) {
          // Match line: gray
          color = 'var(--editor-secondary)';
        } else if (isRev ? i >= 3 : i <= 1) {
          // Primer lines: top two in forward mode, bottom two in reverse
          color = primerColor;
        }
        // Primer arrow line: highlight only the base run, leaving the
        // "5' >" / "< 5'"-style arrow labels in the plain primer colour.
        const m = line.match(/^(\s*(?:5' > |3' < ))(.*?)( > 3'| < 5')$/);
        if (m) {
          return (
            <div key={i} style={{ whiteSpace: 'pre', color, fontWeight: 'bold' }}>
              {m[1]}
              <span style={{ backgroundColor: primerColor, color: cardBg, padding: '1px 0' }}>
                {m[2]}
              </span>
              {m[3]}
            </div>
          );
        }
        return (
          <div key={i} style={{ whiteSpace: 'pre', color, fontWeight: 'bold' }}>
            {line}
          </div>
        );
      })}
    </div>
  );
}

function OtherBindingSite({ alt, tmMode }) {
  const [expanded, setExpanded] = useState(false);
  const dir = alt.strand === -1 ? 'R' : 'F';
  const tm = primerTmForMode(alt, tmMode);
  return (
    <div
      className={`rounded-lg border bg-card transition-colors dark:bg-orange-950/20 ${
        expanded
          ? 'border-orange-300 shadow-sm dark:border-orange-800'
          : 'border-orange-200/70 hover:border-orange-300 dark:border-orange-900/60 dark:hover:border-orange-800'
      }`}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left"
      >
        <span className="flex size-5 shrink-0 items-center justify-center rounded bg-orange-100 text-orange-700 dark:bg-orange-950/70 dark:text-orange-300">
          {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        </span>
        <span className="rounded bg-orange-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-orange-700 dark:bg-orange-950/70 dark:text-orange-300">
          {dir}
        </span>
        <span className="font-mono text-xs font-medium tabular-nums text-foreground/80">
          {alt.start + 1}..{alt.end}
        </span>
        {tm != null && (
          <span className="ml-auto pr-1 text-[11px] tabular-nums text-muted-foreground">
            <T>{'Tm'}</T>{' '}
            <span className="font-medium text-orange-700 dark:text-orange-400">{tm}°C</span>
          </span>
        )}
      </button>
      {expanded && (
        <div className="mx-2 mb-2 overflow-auto rounded-md border border-orange-100 bg-muted/30 px-3 py-2 text-foreground dark:border-orange-900/50">
          {alt.alignment ? (
            <div className="flex justify-center">
              <AlignmentView data={alt} primerColor="var(--primer-multi-site)" />
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">
              <T>{'Alignment unavailable for this site.'}</T>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function OtherBindingSites({ sites, tmMode = 'annealCore' }) {
  return (
    <div className="max-h-[36vh] overflow-auto rounded-xl border border-orange-200/80 bg-orange-50/50 p-2 dark:border-orange-900/60 dark:bg-orange-950/25">
      <div className="flex items-center justify-between px-1 pb-1.5 text-xs">
        <span className="font-medium text-orange-800 dark:text-orange-300">
          <T>{'Other binding sites'}</T>
        </span>
        <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-orange-700 dark:bg-orange-950/70 dark:text-orange-300">
          {sites.length}
        </span>
      </div>
      <div className="space-y-1.5">
        {sites.map((alt, i) => (
          <OtherBindingSite
            key={`${alt.strand}:${alt.start}:${alt.end}:${i}`}
            alt={alt}
            tmMode={tmMode}
          />
        ))}
      </div>
    </div>
  );
}

function CopyBtn({ text }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const handleCopy = useCallback(() => {
    writePlainClipboard(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  }, [text]);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        handleCopy();
      }}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      title={t('Copy')}
    >
      {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
    </button>
  );
}

const LABEL_CLS = 'shrink-0 text-xs font-medium uppercase tracking-wide text-muted-foreground';

export default function PrimerAlignmentDialog({
  primer,
  alignmentData,
  open,
  onOpenChange,
  seedLength,
  newPrimerSeq,
  onPrimerChange,
  onDeletePrimer,
  primers = [],
  tmParams = {},
  primerTmMode = 'annealCore',
  onPrimerTmModeChange,
  projectId,
  autoDetectReversePrimerName = true,
}) {
  const { t, locale } = useTranslation();
  const labelCls = `${locale === 'zh' ? 'w-10' : 'w-[76px]'} ${LABEL_CLS}`;
  const [editSeq, setEditSeq] = useState('');
  const [editName, setEditName] = useState('');
  const [nameCopyVisible, setNameCopyVisible] = useState(false);
  const [data, setData] = useState(null);
  const [preview, setPreview] = useState(null); // { data, loading, error }
  const [confirmClose, setConfirmClose] = useState(false);
  const [primerType, setPrimerType] = useState('fwd');
  const sequenceInputRef = useRef(null);
  const nameInputRef = useRef(null);
  const editSeqRef = useRef(editSeq);
  const editNameRef = useRef(editName);
  const autoReverseTriggeredRef = useRef(false);
  editSeqRef.current = editSeq;
  editNameRef.current = editName;

  const isNewPrimer = !primer && newPrimerSeq !== undefined;

  // Initialize when dialog opens
  useEffect(() => {
    if (!open) return;
    setNameCopyVisible(false);
    if (isNewPrimer) {
      autoReverseTriggeredRef.current = false;
      setEditSeq(newPrimerSeq || '');
      setEditName('New Primer');
      setPrimerType('fwd');
      setData(null);
      // No alignment computation yet — auto-preview will handle it on type
      setPreview(null);
    } else if (primer) {
      const seq = primer.primerSeq || '';
      setEditSeq(seq);
      setEditName(primer.name || '');
      setPrimerType(primer.type || 'fwd');
      setPreview(null);
      if (alignmentData) {
        setData(alignmentData);
      } else {
        setData(null);
        computePrimerAlignment(projectId, primer.id, seedLength, undefined, undefined, tmParams)
          .then(setData)
          .catch(() => {});
      }
    }
  }, [
    open,
    primer?.id,
    isNewPrimer,
    alignmentData,
    newPrimerSeq,
    primer,
    projectId,
    seedLength,
    tmParams,
  ]);

  const cur = preview?.data?.current || data?.current;
  const alts = preview?.data?.alternatives || data?.alternatives || [];

  const initialSeq = isNewPrimer ? newPrimerSeq || '' : primer?.primerSeq || '';
  const initialName = isNewPrimer ? 'New Primer' : primer?.name || '';

  // For new primers: changes = has any input; for existing: changes = seq or name differs
  const hasChanges = isNewPrimer
    ? editSeq !== ''
    : editSeq !== initialSeq || editName !== initialName;

  const IUPAC = useMemo(() => new Set('ACGTURYSWKMBDHVNacgturyswkmbdhvn'), []);
  const shortcuts = useSequenceShortcuts(editSeq);
  const invalidChars = useMemo(
    () => findInvalidSequenceCharacters(editSeq, (ch) => IUPAC.has(ch), shortcuts.groups),
    [editSeq, IUPAC, shortcuts.groups],
  );
  const isInvalid = invalidChars.length > 0;

  // Check if the edited name conflicts with any other existing primer
  const nameConflict = useMemo(() => {
    const trimmed = editName.trim();
    if (!trimmed) return false;
    return primers.some((p) => {
      if (isNewPrimer) return p.name === trimmed;
      return p.id !== primer?.id && p.name === trimmed;
    });
  }, [editName, primers, isNewPrimer, primer?.id]);

  const stripIUPAC = useCallback(
    (s) => {
      // Remove whitespace and keep only valid DNA/IUPAC chars (including degenerate)
      return [...s].filter((ch) => ch !== ' ' && ch !== '\t' && IUPAC.has(ch)).join('');
    },
    [IUPAC],
  );

  // ── Auto-preview on sequence change (debounced) ──
  const debounceRef = useRef(null);
  const autoPreviewKey = useRef(0); // tracks latest request to avoid stale results
  useEffect(() => {
    if (!open) return;
    const key = ++autoPreviewKey.current;
    if (shortcuts.hasSyntax || shortcuts.loading || isInvalid) {
      setPreview(null);
      return;
    }
    // Cancel previous debounce
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const stripped = stripIUPAC(editSeq);
    if (!isNewPrimer && stripped === primer?.primerSeq) {
      setPreview(null);
      return;
    }
    if (stripped.length < 6) {
      setPreview({ data: null, loading: false, error: null });
      return;
    }

    debounceRef.current = setTimeout(async () => {
      setPreview(beginPrimerPreviewUpdate);
      try {
        const result = isNewPrimer
          ? await computePrimerAlignment(projectId, null, seedLength, editSeq, editName, tmParams)
          : await computePrimerAlignment(
              projectId,
              primer.id,
              seedLength,
              editSeq,
              undefined,
              tmParams,
            );
        if (key === autoPreviewKey.current) {
          setPreview({ data: result, loading: false, error: null });
          if (
            editSeqRef.current === editSeq &&
            editNameRef.current === editName &&
            shouldAutoReverseComplement({
              enabled: autoDetectReversePrimerName,
              isNewPrimer,
              name: editName,
              site: result.current,
              alreadyTriggered: autoReverseTriggeredRef.current,
            })
          ) {
            autoReverseTriggeredRef.current = true;
            setEditSeq(reverseComplement(editSeq));
            setPrimerType('rev');
          }
        }
      } catch (e) {
        if (key === autoPreviewKey.current) {
          setPreview({ data: null, loading: false, error: String(e) });
        }
      }
    }, 350);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [
    editSeq,
    open,
    primer,
    seedLength,
    stripIUPAC,
    isNewPrimer,
    editName,
    tmParams,
    projectId,
    shortcuts.hasSyntax,
    shortcuts.loading,
    isInvalid,
    autoDetectReversePrimerName,
  ]);

  const handleApply = useCallback(async () => {
    if (isInvalid || shortcuts.hasUnresolved || shortcuts.loading) return;
    if (!hasChanges) {
      onOpenChange(false);
      return;
    }
    if (!onPrimerChange) {
      onOpenChange(false);
      return;
    }
    // Reject duplicate names
    if (nameConflict) return;
    try {
      const primerData = isNewPrimer
        ? {
            id: `primer_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            name: editName || 'New Primer',
            type: primerType,
            primerSeq: stripIUPAC(editSeq),
          }
        : {
            id: primer.id,
            name: editName || primer.name,
            type: primerType,
            primerSeq: stripIUPAC(editSeq),
            hidden: !!primer.hidden,
          };
      await onPrimerChange(primerData);
      onOpenChange(false);
    } catch (e) {
      setPreview({ data: null, loading: false, error: String(e) });
    }
  }, [
    editSeq,
    editName,
    hasChanges,
    isNewPrimer,
    primer,
    onOpenChange,
    onPrimerChange,
    stripIUPAC,
    nameConflict,
    primerType,
    isInvalid,
    shortcuts.hasUnresolved,
    shortcuts.loading,
  ]);

  const handleClose = useCallback(() => {
    if (hasChanges) {
      setConfirmClose(true);
    } else {
      onOpenChange(false);
    }
  }, [hasChanges, onOpenChange]);

  const handleConfirmDiscard = useCallback(() => {
    setConfirmClose(false);
    onOpenChange(false);
  }, [onOpenChange]);

  const dialogWidth = useMemo(() => {
    const maxVw = (typeof window !== 'undefined' ? window.innerWidth : 1400) * 0.92;
    const minWidth = Math.min(860, maxVw);
    if (cur?.alignment) {
      const longest = cur.alignment.split('\n').reduce((max, l) => Math.max(max, l.length), 0);
      return Math.max(minWidth, Math.min(longest * 7.8 + 96, maxVw));
    }
    const estChars = 30 + (editSeq?.length || 20);
    return Math.max(minWidth, Math.min(estChars * 7.8 + 96, maxVw));
  }, [cur?.alignment, editSeq?.length]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) handleClose();
      }}
    >
      <DialogContent
        className="max-h-[80vh] flex flex-col"
        style={{ maxWidth: dialogWidth, width: dialogWidth }}
        onOpenAutoFocus={(e) => {
          if (isNewPrimer) {
            e.preventDefault();
            if (newPrimerSeq) {
              nameInputRef.current?.focus();
              nameInputRef.current?.select();
            } else {
              sequenceInputRef.current?.focus();
            }
          }
        }}
        onEscapeKeyDown={(e) => {
          // First Esc dismisses only the discard-confirmation overlay.
          if (confirmClose) {
            e.preventDefault();
            setConfirmClose(false);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            <T>{'Primer'}</T>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          <div
            className="grid items-center gap-x-3"
            style={{
              gridTemplateColumns: `${locale === 'zh' ? '2.5rem' : '4.75rem'} minmax(0, 1fr)`,
            }}
          >
            <span className={labelCls}>
              <T>{'Name'}</T>
            </span>
            <div
              className="flex min-w-0 items-center gap-1"
              onMouseEnter={() => setNameCopyVisible(true)}
              onMouseLeave={() => setNameCopyVisible(false)}
            >
              <input
                ref={nameInputRef}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setEditName(initialName);
                  }
                }}
                className="min-w-0 flex-1 border-b border-dashed border-input bg-transparent py-0.5 text-sm font-semibold outline-none transition-colors focus:border-primary"
                onClick={(e) => e.stopPropagation()}
              />
              <span className="flex size-7 shrink-0 items-center justify-center">
                {nameCopyVisible && <CopyBtn text={editName} />}
              </span>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-3">
              <span className={labelCls}>
                <T>{'Sequence'}</T>
              </span>
              <SequenceShortcutHint align="start" />
            </div>
            <div className="flex min-w-0 items-start gap-1.5">
              <span className="flex h-8 shrink-0 items-center font-mono text-xs font-bold text-muted-foreground">
                5'
              </span>
              <SequenceShortcutInput
                inputRef={sequenceInputRef}
                value={editSeq}
                onChange={setEditSeq}
                shortcuts={shortcuts}
                showHint={false}
                className="flex-1"
                inputClassName={
                  'h-8 w-full min-w-0 rounded-md border bg-background px-2 font-mono text-xs leading-8 outline-none transition-shadow focus:ring-[3px] ' +
                  (hasChanges
                    ? 'border-amber-400 focus:border-amber-400 focus:ring-amber-400/30'
                    : 'border-input focus:border-ring focus:ring-ring/40')
                }
                spellCheck={false}
                placeholder={t('Enter primer sequence…')}
              />
              <span className="flex h-8 shrink-0 items-center font-mono text-xs font-bold text-muted-foreground">
                3'
              </span>
              <CopyBtn text={editSeq} />
              <button
                type="button"
                onClick={() => {
                  setEditSeq(reverseComplement(editSeq));
                  setPrimerType((t) => (t === 'fwd' ? 'rev' : 'fwd'));
                }}
                disabled={shortcuts.hasSyntax}
                className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                title={t('Reverse complement')}
              >
                <Repeat className="size-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Alignment box */}
        <div className="relative flex-1 overflow-auto rounded-lg border border-border/70 bg-muted/40 p-4">
          {preview?.error && (
            <div className="text-sm text-red-600 dark:text-red-400 font-mono">{preview.error}</div>
          )}
          {cur && (
            <div className="flex justify-center">
              <AlignmentView data={cur} />
            </div>
          )}
          {!cur && preview?.loading && (
            <div className="text-sm text-muted-foreground italic">
              <T>{'Computing alignment…'}</T>
            </div>
          )}
          {!cur && !preview?.loading && preview?.data && !preview.data.current && (
            <div className="text-sm text-red-600 dark:text-red-400 font-mono">
              <T>{'No candidate binding sites found.'}</T>
            </div>
          )}
          {!cur && !preview && !data && (
            <div className="text-sm text-muted-foreground italic">
              <T>{'Type a DNA sequence to see alignment preview.'}</T>
            </div>
          )}
          {preview?.loading && cur && (
            <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-background/60 backdrop-blur-[1px]">
              <div className="text-xs text-muted-foreground italic">
                <T>{'Updating…'}</T>
              </div>
            </div>
          )}
        </div>

        {cur && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/45 dark:text-emerald-300">
              <T>{'Tm'}</T>
              <span className="font-semibold tabular-nums">
                {primerTmForMode(cur, primerTmMode)}°C
              </span>
            </span>
            <Select
              value={primerTmModeForSite(cur, primerTmMode)}
              onValueChange={onPrimerTmModeChange}
            >
              <SelectTrigger className="h-7 w-[260px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRIMER_TM_MODE_OPTIONS.map((option) => (
                  <SelectItem
                    key={option.value}
                    value={option.value}
                    disabled={!primerTmModeAvailable(cur, option.value)}
                    title={option.description ? t(option.description) : undefined}
                  >
                    <T>{option.label}</T>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {preview?.loading && (
              <span className="text-xs text-muted-foreground italic">
                <T>{'Computing…'}</T>
              </span>
            )}
          </div>
        )}

        {cur && alts.length > 0 && <OtherBindingSites sites={alts} tmMode={primerTmMode} />}

        {/* Invalid character warning */}
        {isInvalid && !shortcuts.loading && (
          <InlineNotice tone="warning">
            <span>
              <T>{'Invalid character(s):'}</T>{' '}
              <span className="font-mono">{invalidChars.join(', ')}</span>
            </span>
          </InlineNotice>
        )}

        {/* Name conflict */}
        {nameConflict && (
          <InlineNotice tone="error">
            {t('Name "{name}" is already used by another primer', { name: editName })}
          </InlineNotice>
        )}

        {/* Bottom buttons */}
        <DialogFooter className="mt-1">
          <div className="flex w-full items-center gap-2">
            {!isNewPrimer && onDeletePrimer && (
              <Button
                variant="ghost"
                size="sm"
                className="mr-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={async () => {
                  await onDeletePrimer(primer.id);
                  onOpenChange(false);
                }}
              >
                <Trash2 className="size-3.5" />
                <T>{'Delete'}</T>
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={handleClose}>
              <T>{'Cancel'}</T>
            </Button>
            {hasChanges && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setEditSeq(isNewPrimer ? newPrimerSeq || '' : primer?.primerSeq || '');
                  setPreview(null);
                }}
              >
                <RotateCcw className="size-3.5" />
                <T>{'Reset'}</T>
              </Button>
            )}
            {hasChanges && (
              <Button
                size="sm"
                onClick={handleApply}
                disabled={
                  editSeq.length < 6 ||
                  isInvalid ||
                  shortcuts.hasUnresolved ||
                  shortcuts.loading ||
                  nameConflict
                }
              >
                {isNewPrimer ? <T>{'Create Primer'}</T> : <T>{'Apply'}</T>}
              </Button>
            )}
          </div>
        </DialogFooter>

        {/* Confirm discard dialog */}
        {confirmClose && (
          <div className="absolute inset-0 z-50 flex items-center justify-center rounded-xl bg-black/35 backdrop-blur-[2px]">
            <div
              className="mx-4 max-w-sm rounded-xl border bg-card p-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-1.5 flex items-center gap-2 text-sm font-semibold">
                <AlertTriangle className="size-4 text-amber-500" />
                <T>{'Discard changes?'}</T>
              </div>
              <div className="mb-4 text-xs text-muted-foreground">
                <T>{'The primer has unapplied changes. Discard them?'}</T>
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" size="sm" onClick={() => setConfirmClose(false)}>
                  <T>{'Cancel'}</T>
                </Button>
                <Button variant="destructive" size="sm" onClick={handleConfirmDiscard}>
                  <T>{'Discard'}</T>
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
