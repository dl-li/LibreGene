import { useEffect, useMemo, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { T, useTranslation } from '@/i18n';
import { getEnzymeDatabase } from '../tauriApi';
import {
  parseSequenceShortcuts,
  replaceSequenceShortcut,
  stripValidSequenceShortcuts,
} from '../sequenceShortcuts';

let enzymeRecordsCache = null;
let enzymeRecordsPromise = null;

function loadEnzymeRecords() {
  if (enzymeRecordsCache) return Promise.resolve(enzymeRecordsCache);
  if (!enzymeRecordsPromise) {
    enzymeRecordsPromise = getEnzymeDatabase()
      .then((records) => {
        enzymeRecordsCache = Array.isArray(records) ? records : [];
        return enzymeRecordsCache;
      })
      .catch(() => {
        enzymeRecordsCache = [];
        return enzymeRecordsCache;
      });
  }
  return enzymeRecordsPromise;
}

export function useSequenceShortcuts(value, enabled = true) {
  const [enzymeRecords, setEnzymeRecords] = useState(enzymeRecordsCache);
  const needsEnzymes =
    enabled && (value.includes('[') || value.includes('{')) && enzymeRecords === null;

  useEffect(() => {
    if (!needsEnzymes) return;
    let cancelled = false;
    loadEnzymeRecords().then((records) => {
      if (!cancelled) setEnzymeRecords(records);
    });
    return () => {
      cancelled = true;
    };
  }, [needsEnzymes]);

  const parsed = useMemo(
    () =>
      enabled ? parseSequenceShortcuts(value, enzymeRecords || []) : { groups: [], tokens: [] },
    [value, enzymeRecords, enabled],
  );
  const plainText = useMemo(
    () => stripValidSequenceShortcuts(value, parsed.groups),
    [value, parsed.groups],
  );

  return {
    ...parsed,
    enabled,
    plainText,
    loading: needsEnzymes,
    hasSyntax:
      enabled &&
      (value.includes('[') || value.includes(']') || value.includes('{') || value.includes('}')),
    hasUnresolved: parsed.groups.some((group) => group.valid),
  };
}

export function isShortcutBadgeHighlighted(active, tokenId, kind) {
  if (!active || active.tokenId !== tokenId) return false;
  return active.kind === null || active.kind === kind;
}

export function shortenSequenceForDisplay(sequence, edgeLength = 6) {
  if (sequence.length <= edgeLength * 2) return sequence;
  return `${sequence.slice(0, edgeLength)}…${sequence.slice(-edgeLength)}`;
}

function HighlightedText({ value, tokens, groups, active, setActive, className, scrollRef }) {
  const segments = [];
  let cursor = 0;
  for (const group of groups) {
    if (!group.valid || group.start < cursor) continue;
    if (group.start > cursor) segments.push(value.slice(cursor, group.start));
    const inner = [];
    let innerCursor = group.start;
    for (const token of tokens) {
      if (token.group !== group) continue;
      if (token.start > innerCursor) inner.push(value.slice(innerCursor, token.start));
      inner.push(
        <span
          key={token.id}
          className={cn(
            'pointer-events-auto rounded-[2px]',
            active?.tokenId === token.id &&
              'bg-[var(--editor-selection)] text-[var(--editor-background)] underline decoration-current',
          )}
          onMouseEnter={() => setActive({ tokenId: token.id, kind: null })}
          onMouseLeave={() => setActive(null)}
        >
          {value.slice(token.start, token.end)}
        </span>,
      );
      innerCursor = token.end;
    }
    inner.push(value.slice(innerCursor, group.end));
    segments.push(
      <span
        key={`group:${group.id}`}
        className="underline decoration-foreground decoration-1 underline-offset-2"
      >
        {inner}
      </span>,
    );
    cursor = group.end;
  }
  segments.push(value.slice(cursor));

  return (
    <div
      ref={scrollRef}
      aria-hidden="true"
      className={cn(
        className,
        'pointer-events-none absolute inset-0 z-10 m-0 overflow-hidden border-transparent bg-transparent text-transparent shadow-none ring-0',
      )}
    >
      {segments}
    </div>
  );
}

export function SequenceShortcutHint({ align = 'end' }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-normal normal-case tracking-normal text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <Info className="size-3" />
            <T>{'Sequence shortcut input'}</T>
          </button>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align={align}
          sideOffset={6}
          className="w-[340px] max-w-[calc(100vw-2rem)] p-3 text-left text-pretty"
        >
          <div className="mb-2.5 font-sans text-xs font-semibold">
            <T>{'Sequence shortcut input'}</T>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-start gap-2.5 rounded-md bg-background/10 p-2">
              <code className="min-w-14 rounded bg-background/10 px-1.5 py-0.5 text-center text-[11px] leading-4">
                5N
              </code>
              <div className="min-w-0 font-sans">
                <div className="text-[11px] font-medium leading-4">
                  <T>{'Random bases'}</T>
                </div>
                <div className="mt-0.5 text-[11px] leading-4 opacity-75">
                  <T>{'A number + N sets the random-base length.'}</T>
                </div>
              </div>
            </div>

            <div className="flex items-start gap-2.5 rounded-md bg-background/10 p-2">
              <code className="min-w-14 rounded bg-background/10 px-1.5 py-0.5 text-center text-[11px] leading-4">
                EcoRI
              </code>
              <div className="min-w-0 font-sans">
                <div className="text-[11px] font-medium leading-4">
                  <T>{'Restriction enzyme'}</T>
                </div>
                <div className="mt-0.5 text-[11px] leading-4 opacity-75">
                  <T>{'Case-insensitive enzyme name → recognition sequence.'}</T>
                </div>
              </div>
            </div>

            <div className="flex items-start gap-2.5 rounded-md bg-background/10 p-2">
              <code className="min-w-14 rounded bg-background/10 px-1.5 py-0.5 text-center text-[11px] leading-4">
                HHHHHH
              </code>
              <div className="min-w-0 font-sans">
                <div className="text-[11px] font-medium leading-4">
                  <T>{'Amino acids'}</T>
                </div>
                <div className="mt-0.5 text-[11px] leading-4 opacity-75">
                  <T>{'Random synonymous codons; * → stop codon.'}</T>
                </div>
              </div>
            </div>
          </div>

          <div className="mt-3 border-t border-background/20 pt-2.5">
            <div className="mb-1.5 font-sans text-[10px] font-medium uppercase tracking-wider opacity-60">
              <T>{'Examples'}</T>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <code className="rounded bg-background/10 px-1.5 py-0.5 text-[11px]">
                [5N, EcoRI]
              </code>
              <code className="rounded bg-background/10 px-1.5 py-0.5 text-[11px]">[HHHHHH]</code>
              <code className="rounded bg-background/10 px-1.5 py-0.5 text-[11px]">
                {'{HHHHHH}'}
              </code>
            </div>
            <div className="mt-2 space-y-1 font-sans text-[11px] leading-4 opacity-75">
              <div>
                <T>{'Separate codes with commas. Click a badge to replace it.'}</T>
              </div>
              <div>
                <T>
                  {
                    'Use curly braces to insert the reverse complement (inverted repeat) of the generated sequence.'
                  }
                </T>
              </div>
            </div>
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export default function SequenceShortcutInput({
  value,
  onChange,
  shortcuts,
  inputRef,
  multiline = false,
  className,
  inputClassName,
  onScroll,
  showHint = true,
  ...inputProps
}) {
  const { t } = useTranslation();
  const localRef = useRef(null);
  const overlayRef = useRef(null);
  const actualRef = inputRef || localRef;
  const [active, setActive] = useState(null);
  const InputTag = multiline ? 'textarea' : 'input';

  const handleScroll = (event) => {
    if (overlayRef.current) {
      overlayRef.current.scrollTop = event.currentTarget.scrollTop;
      overlayRef.current.scrollLeft = event.currentTarget.scrollLeft;
    }
    onScroll?.(event);
  };

  const replaceToken = (token, replacement) => {
    onChange(replaceSequenceShortcut(value, token, replacement));
    setActive(null);
    requestAnimationFrame(() => actualRef.current?.focus());
  };

  const optionKind = (kind) => {
    if (kind === 'enzyme') return t('Restriction enzyme');
    if (kind === 'aminoAcids') return t('Amino acids');
    return t('Random bases');
  };

  return (
    <div className={cn('min-w-0 max-w-full', className)}>
      <div className="relative">
        <InputTag
          ref={actualRef}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onScroll={handleScroll}
          className={inputClassName}
          {...inputProps}
        />
        {shortcuts.tokens.length > 0 && (
          <HighlightedText
            value={value}
            tokens={shortcuts.tokens}
            groups={shortcuts.groups}
            active={active}
            setActive={setActive}
            className={cn(
              inputClassName,
              multiline ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
            )}
            scrollRef={overlayRef}
          />
        )}
      </div>

      {shortcuts.tokens.length > 0 && (
        <div className="mt-1.5 flex min-w-0 max-w-full flex-wrap gap-1.5 overflow-hidden">
          {shortcuts.tokens.flatMap((token) =>
            token.options.map((option) => {
              const label = `${option.display ?? token.text} → ${option.replacement}`;
              const replacement = shortenSequenceForDisplay(option.replacement);
              return (
                <button
                  key={`${token.id}:${option.kind}`}
                  type="button"
                  title={`${optionKind(option.kind)}: ${label}`}
                  aria-label={label}
                  onMouseEnter={() => setActive({ tokenId: token.id, kind: option.kind })}
                  onMouseLeave={() => setActive(null)}
                  onFocus={() => setActive({ tokenId: token.id, kind: option.kind })}
                  onBlur={() => setActive(null)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => replaceToken(token, option.replacement)}
                  className={cn(
                    'inline-flex min-w-0 max-w-full items-center overflow-hidden rounded-md border px-2 py-0.5 font-mono text-[11px] leading-4 transition-colors',
                    isShortcutBadgeHighlighted(active, token.id, option.kind)
                      ? 'border-[var(--editor-selection)] bg-[var(--editor-selection)] text-[var(--editor-background)]'
                      : 'border-amber-200 bg-amber-50 text-amber-950 hover:border-amber-300 dark:border-amber-900/70 dark:bg-amber-950/45 dark:text-amber-200 dark:hover:border-amber-800',
                  )}
                >
                  <span className="min-w-0 truncate">
                    {option.display ?? token.text} → {replacement}
                  </span>
                </button>
              );
            }),
          )}
        </div>
      )}

      {showHint && shortcuts.enabled && (
        <div className="mt-1.5 flex justify-end">
          <SequenceShortcutHint />
        </div>
      )}
    </div>
  );
}
