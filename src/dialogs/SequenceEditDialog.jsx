import { useState, useRef, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogClose,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { InlineNotice } from '@/components/ui/notice';
import { Repeat } from 'lucide-react';
import {
  filterClipboardMeta,
  metaMatchesText,
  revCompClipboardMeta,
} from '../clipboardAnnotations';
import { T, useTranslation } from '@/i18n';
import SequenceShortcutInput, {
  SequenceShortcutHint,
  useSequenceShortcuts,
} from '@/components/SequenceShortcutInput';
import { findInvalidSequenceCharacters } from '../sequenceShortcuts';

// IUPAC 互补碱基对照表（含简并碱基）
const IUPAC_COMP = {
  A: 'T',
  T: 'A',
  U: 'A',
  C: 'G',
  G: 'C',
  R: 'Y',
  Y: 'R',
  S: 'S',
  W: 'W',
  K: 'M',
  M: 'K',
  B: 'V',
  D: 'H',
  H: 'D',
  V: 'B',
  N: 'N',
};

function reverseComplement(seq) {
  let result = '';
  for (let i = seq.length - 1; i >= 0; i--) {
    const ch = seq[i];
    const upper = ch.toUpperCase();
    const comp = IUPAC_COMP[upper] || upper;
    result += ch === upper ? comp : comp.toLowerCase();
  }
  return result;
}

/**
 * 去掉空白字符
 */
function stripWhitespace(s) {
  return s.replace(/\s/g, '');
}

/**
 * 只保留英文字母（IUPAC 碱基均为 A-Z），其余字符直接过滤
 */
function filterLetters(s) {
  return (s || '').replace(/[^a-zA-Z]/g, '');
}

/**
 * 标记序列中的非法字符位置 → 返回 { chars, positions } 用于显示
 */
const MODE_TITLE = {
  insert: 'Insert Sequence',
  delete: 'Delete Sequence',
  replace: 'Edit Sequence',
};

/**
 * SequenceEditDialog — 序列编辑确认弹窗
 *
 * Props:
 *   open         - boolean 是否显示
 *   mode         - 'insert' | 'delete' | 'replace'
 *   cursorIndex  - 光标位置（insert mode）
 *   selStart     - 选区起点（delete / replace mode）
 *   selEnd       - 选区终点（delete / replace mode）
 *   selectedText - 被选中的序列文本
 *   initialText  - 预填文本（例如粘贴时从剪贴板读出的内容）
 *   onConfirm    - (result: { type, sequence? }) => void
 *   onCancel     - () => void
 */
export default function SequenceEditDialog({
  open,
  mode = 'insert',
  cursorIndex = null,
  selStart = null,
  selEnd = null,
  selectedText = '',
  initialText = '',
  onConfirm,
  onCancel,
  moleculeType = 'dna',
  clipboardMeta = null,
}) {
  const { t } = useTranslation();
  // Length unit: base pairs (DNA), nucleotides (ss-RNA), amino acids (protein).
  const isProtein = moleculeType === 'protein';
  const unit = moleculeType === 'dna' ? 'bp' : moleculeType === 'protein' ? 'aa' : 'nt';
  // 输入框中的文本
  const [inputText, setInputText] = useState('');
  const [pasteFeatures, setPasteFeatures] = useState(true);
  const [pastePrimers, setPastePrimers] = useState(true);
  const inputRef = useRef(null);

  // 每次打开弹窗时预填文本（粘贴场景用 initialText，手打时保持清空）
  useEffect(() => {
    if (open) {
      setInputText(initialText);
      setPasteFeatures(true);
      setPastePrimers(true);
    }
  }, [open, initialText]);

  // 打开后自动聚焦输入框，光标移到末尾（便于接着预填字符继续输入）
  useEffect(() => {
    if (open && (mode === 'insert' || mode === 'replace')) {
      // 小延迟确保 DOM 渲染完成
      const timer = setTimeout(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [open, mode]);

  const shortcuts = useSequenceShortcuts(inputText, !isProtein);
  const cleaned = stripWhitespace(shortcuts.plainText);
  const invalidChars = findInvalidSequenceCharacters(
    inputText,
    (ch) => /[a-zA-Z]/.test(ch),
    shortcuts.groups,
  );
  const isInvalid = invalidChars.length > 0;
  // Length alone is not enough — the annotations only apply when the pasted
  // text is still equivalent to the one they were copied from. A text that
  // matches after reverse-complementing carries the same annotations, mapped
  // to the opposite orientation.
  const metaMatch = metaMatchesText(clipboardMeta, cleaned, filterLetters(initialText));
  const metaRcMatch =
    !metaMatch && metaMatchesText(clipboardMeta, reverseComplement(cleaned), null);
  const insertLen = cleaned.length;
  const deleteLen =
    mode === 'delete' || mode === 'replace' ? stripWhitespace(selectedText).length : 0;
  const netChange = mode === 'replace' ? insertLen - deleteLen : 0;

  // DNA 序列混入 U / RNA 序列混入 T 时提醒，并提供一键转换（保持大小写）
  const wrongBase =
    moleculeType === 'dna' ? ['U', 'T'] : moleculeType === 'rna' ? ['T', 'U'] : null;
  const wrongCount = wrongBase ? (cleaned.match(new RegExp(wrongBase[0], 'gi')) || []).length : 0;
  const convertWrongBase = () => {
    if (!wrongBase) return;
    const [from, to] = wrongBase;
    setInputText(
      inputText.replace(new RegExp(from, 'gi'), (c) =>
        c === from.toLowerCase() ? to.toLowerCase() : to,
      ),
    );
  };

  const canConfirm =
    mode === 'delete' ||
    (cleaned.length > 0 && !isInvalid && !shortcuts.hasUnresolved && !shortcuts.loading);

  const handleConfirm = () => {
    if (!canConfirm) return;

    const result = { type: mode };
    if (mode !== 'delete') {
      result.sequence = cleaned;
    }
    if (metaMatch || metaRcMatch) {
      const meta = metaRcMatch ? revCompClipboardMeta(clipboardMeta) : clipboardMeta;
      const annotations = filterClipboardMeta(meta, {
        includeFeatures: pasteFeatures,
        includePrimers: pastePrimers,
      });
      if (annotations) result.annotations = annotations;
    }
    onConfirm(result);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleConfirm();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>
            <T>{MODE_TITLE[mode] || 'Edit Sequence'}</T>
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          {/* 光标/选区位置信息 */}
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {mode === 'insert' && cursorIndex !== null && (
              <>
                <span>
                  <T>{'Cursor'}</T>
                </span>
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground">
                  {cursorIndex + 1}
                </code>
              </>
            )}
            {(mode === 'delete' || mode === 'replace') && selStart !== null && selEnd !== null && (
              <>
                <span>
                  <T>{'Selection'}</T>
                </span>
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground">
                  {selStart + 1} – {selEnd + 1}
                </code>
                <span className="tabular-nums">
                  ({deleteLen} {unit})
                </span>
              </>
            )}
          </div>

          {/* 删除/替换：显示被选中的序列 */}
          {(mode === 'delete' || mode === 'replace') && selectedText && (
            <div>
              <label className="text-xs font-medium text-muted-foreground block mb-1.5">
                {mode === 'delete' ? (
                  <T>{'Region to delete'}</T>
                ) : (
                  <T>{'Region to replace (old)'}</T>
                )}
              </label>
              <div className="max-h-[120px] overflow-auto select-all break-all rounded-lg border border-border/70 bg-muted/50 p-2.5 font-mono text-xs leading-relaxed">
                {selectedText}
              </div>
            </div>
          )}

          {/* 插入/替换：输入新序列 */}
          {(mode === 'insert' || mode === 'replace') && (
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-3">
                <label className="text-xs font-medium text-muted-foreground">
                  {mode === 'insert' ? <T>{'Sequence to insert'}</T> : <T>{'New sequence'}</T>}
                </label>
                {!isProtein && <SequenceShortcutHint />}
              </div>
              <SequenceShortcutInput
                inputRef={inputRef}
                value={inputText}
                onChange={setInputText}
                shortcuts={shortcuts}
                showHint={false}
                multiline
                onKeyDown={handleKeyDown}
                placeholder={
                  isProtein ? t('Enter amino acid sequence…') : t('Enter DNA / RNA sequence…')
                }
                rows={4}
                spellCheck={false}
                inputClassName="font-mono text-sm w-full rounded-lg border border-input bg-transparent p-2.5 resize-y min-h-[80px] leading-relaxed outline-none transition-shadow focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
              />
            </div>
          )}

          {/* 统计信息 */}
          <div className="flex flex-wrap gap-1.5 text-xs">
            {mode === 'insert' && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/45 dark:text-emerald-300">
                <T>{'Insert'}</T>
                <span className="font-semibold tabular-nums">
                  +{insertLen} {unit}
                </span>
              </span>
            )}
            {mode === 'delete' && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-red-700 dark:border-red-900/70 dark:bg-red-950/45 dark:text-red-300">
                <T>{'Delete'}</T>
                <span className="font-semibold tabular-nums">
                  −{deleteLen} {unit}
                </span>
              </span>
            )}
            {mode === 'replace' && (
              <>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-red-700 dark:border-red-900/70 dark:bg-red-950/45 dark:text-red-300">
                  <T>{'Delete'}</T>
                  <span className="font-semibold tabular-nums">
                    −{deleteLen} {unit}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/45 dark:text-emerald-300">
                  <T>{'Insert'}</T>
                  <span className="font-semibold tabular-nums">
                    +{insertLen} {unit}
                  </span>
                </span>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 ${netChange > 0 ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/45 dark:text-emerald-300' : netChange < 0 ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/45 dark:text-red-300' : 'border-border bg-muted text-muted-foreground'}`}
                >
                  <T>{'Net'}</T>
                  <span className="font-semibold tabular-nums">
                    {netChange > 0 ? '+' : ''}
                    {netChange} {unit}
                  </span>
                </span>
              </>
            )}
          </div>

          {isInvalid && !shortcuts.loading && (
            <InlineNotice tone="warning">
              <span>
                <T>{'Invalid character(s):'}</T>{' '}
                <span className="font-mono">{invalidChars.join(', ')}</span>
              </span>
            </InlineNotice>
          )}

          {/* U/T 混入提醒 */}
          {wrongCount > 0 && wrongBase && (
            <InlineNotice tone="warning">
              <div className="flex items-center justify-between gap-2">
                <span>
                  {moleculeType === 'dna'
                    ? t('DNA sequences use T, not U — found {count} U.', { count: wrongCount })
                    : t('RNA sequences use U, not T — found {count} T.', { count: wrongCount })}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  onClick={convertWrongBase}
                  disabled={shortcuts.hasSyntax}
                >
                  {wrongBase[0]} → {wrongBase[1]}
                </Button>
              </div>
            </InlineNotice>
          )}

          {/* Clipboard annotation info */}
          {clipboardMeta && (
            <div className="text-xs text-muted-foreground">
              {metaMatch || metaRcMatch ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <span>
                    <T>{'Paste annotations'}</T>
                    {metaRcMatch ? <T>{' (reverse-complemented)'}</T> : ''}:
                  </span>
                  {(clipboardMeta.features?.length ?? 0) > 0 && (
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="paste-features"
                        checked={pasteFeatures}
                        onCheckedChange={(v) => setPasteFeatures(!!v)}
                      />
                      <label htmlFor="paste-features" className="cursor-pointer select-none">
                        {t('{count} feature(s)', { count: clipboardMeta.features.length })}
                      </label>
                    </div>
                  )}
                  {(clipboardMeta.primers?.length ?? 0) > 0 && (
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id="paste-primers"
                        checked={pastePrimers}
                        onCheckedChange={(v) => setPastePrimers(!!v)}
                      />
                      <label htmlFor="paste-primers" className="cursor-pointer select-none">
                        {t('{count} primer(s)', { count: clipboardMeta.primers.length })}
                      </label>
                    </div>
                  )}
                </div>
              ) : (
                <span className="italic">
                  <T>{"Annotations won't be pasted (sequence modified)"}</T>
                </span>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          {(mode === 'insert' || mode === 'replace') &&
            inputText.trim().length > 0 &&
            !isProtein && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setInputText(reverseComplement(inputText))}
                disabled={shortcuts.hasSyntax}
                className="mr-auto"
              >
                <Repeat className="size-3.5" />
                <T>{'Reverse Complement'}</T>
              </Button>
            )}
          <DialogClose asChild>
            <Button variant="outline" onClick={onCancel}>
              <T>{'Cancel'}</T>
            </Button>
          </DialogClose>
          <Button
            variant={mode === 'delete' ? 'destructive' : 'default'}
            disabled={!canConfirm}
            onClick={handleConfirm}
          >
            {mode === 'insert' && <T>{'Confirm Insertion'}</T>}
            {mode === 'delete' && <T>{'Confirm Deletion'}</T>}
            {mode === 'replace' && <T>{'Apply'}</T>}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
