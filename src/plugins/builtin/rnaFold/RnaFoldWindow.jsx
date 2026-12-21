import { useCallback, useEffect, useMemo, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import FornaView from './FornaView';
import useRnaFold, { countPairs, MAX_INTERACTIVE_NT } from './useRnaFold';
import { T, useTranslation } from '@/i18n';
import useWindowProject, { windowProjectName } from '@/useWindowProject';
import { emitEditorBackground, isTauri, listenEditorBackground } from '@/tauriApi';

function readBackgrounds() {
  const fallback = { dna: 'none', rna: 'none', protein: 'none' };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem('editorBackground')) };
  } catch {
    return fallback;
  }
}

export default function RnaFoldWindow() {
  const { t } = useTranslation();
  const { project, activeId } = useWindowProject();
  const [backgrounds, setBackgrounds] = useState(readBackgrounds);
  const sequence = project?.sequence || '';
  const isRna = project?.moleculeType === 'rna';
  const { result, error, busy } = useRnaFold(sequence, isRna && !!sequence);
  const pairCount = useMemo(() => (result ? countPairs(result.structure) : 0), [result]);
  const canWatermark = !!result && sequence.length <= MAX_INTERACTIVE_NT;
  const watermark = backgrounds.rna === 'folding';
  const name = windowProjectName(project, activeId);

  useEffect(() => {
    const listener = listenEditorBackground((value) => {
      if (value && typeof value === 'object') {
        setBackgrounds((current) => ({ ...current, ...value }));
      }
    });
    return () => listener.close();
  }, []);

  useEffect(() => {
    if (!isTauri) return;
    const title = name
      ? `${name} — ${t('RNA Secondary Structure')}`
      : `LibreGene ${t('RNA Secondary Structure')}`;
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title))
      .catch(() => {});
  }, [name, t]);

  const toggleWatermark = useCallback(() => {
    setBackgrounds((current) => {
      const next = { ...current, rna: current.rna === 'folding' ? 'none' : 'folding' };
      try {
        localStorage.setItem('editorBackground', JSON.stringify(next));
      } catch {
        // The in-memory toggle still applies when storage is unavailable.
      }
      emitEditorBackground(next);
      return next;
    });
  }, []);

  if (!sequence || !isRna) {
    return (
      <main className="flex h-screen items-center justify-center bg-background p-8 text-center text-sm text-muted-foreground">
        <T>{'No RNA secondary structure is available for the current project.'}</T>
      </main>
    );
  }

  return (
    <main className="flex h-screen min-h-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="shrink-0 px-8 pt-6">
        <h1 className="text-lg font-semibold">
          <T>{'RNA Secondary Structure'}</T>
          {name ? ` — ${name}` : ''}
        </h1>
      </header>

      <div className="flex min-h-0 flex-1 flex-col px-8">
        {busy && (
          <div className="flex flex-1 items-center justify-center gap-2 py-12 text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />
            <span className="text-sm">
              <T>{'Folding'}</T> {sequence.length} <T>{'nt…'}</T>
            </span>
          </div>
        )}
        {error && <p className="py-8 text-center text-sm text-destructive">{error}</p>}

        {!busy && !error && result && (
          <>
            <div className="flex shrink-0 gap-6 py-4 text-sm">
              <span>
                <T>{'MFE'}</T>{' '}
                <span className="font-mono font-semibold">{result.mfe.toFixed(2)}</span>{' '}
                <T>{'kcal/mol'}</T>
              </span>
              <span className="text-muted-foreground">
                {pairCount} <T>{'base pairs /'}</T> {sequence.length}{' '}
                <T>{'nt · Turner 2004 (RibossFold)'}</T>
              </span>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              {sequence.length <= MAX_INTERACTIVE_NT ? (
                <FornaView sequence={sequence} structure={result.structure} />
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  <T>{'Sequence too long for interactive layout ('}</T>
                  {sequence.length} <T>{'nt >'}</T> {MAX_INTERACTIVE_NT} <T>{'nt).'}</T>
                </p>
              )}
              <div className="mt-4 select-all whitespace-pre-wrap break-all font-mono text-[11px] leading-5">
                <div>{sequence}</div>
                <div className="text-violet-500 dark:text-violet-400">{result.structure}</div>
              </div>
            </div>
          </>
        )}
      </div>

      <footer className="shrink-0 px-8 py-4">
        <button
          role="switch"
          aria-checked={watermark}
          disabled={!canWatermark}
          onClick={toggleWatermark}
          className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground disabled:opacity-50 disabled:hover:text-muted-foreground"
          title={
            canWatermark
              ? 'Show the folding as a watermark behind the sequence editor'
              : sequence.length > MAX_INTERACTIVE_NT
                ? `Sequence too long for the background layout (> ${MAX_INTERACTIVE_NT} nt)`
                : 'Fold the sequence first'
          }
        >
          <span
            className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
              watermark ? 'bg-primary' : 'bg-input'
            }`}
          >
            <span
              className={`inline-block size-3 rounded-full bg-background shadow transition-transform ${
                watermark ? 'translate-x-3.5' : 'translate-x-0.5'
              }`}
            />
          </span>
          <span>
            <T>{'Show as Background'}</T>
          </span>
        </button>
      </footer>
    </main>
  );
}
