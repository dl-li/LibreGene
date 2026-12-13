import { useEffect, useMemo, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Label,
  InlineNotice,
  useTranslation,
  T,
} from './ui';
import DotplotCanvas from './DotplotCanvas';
import {
  normalizeSequence,
  MIN_WINDOW,
  MAX_WINDOW,
  DEFAULT_WINDOW,
  DEFAULT_VIEW,
  zoomView,
} from './dotplot';

export default function DotplotDialog({ open, onOpenChange, sequence, fileName, features }) {
  const { t } = useTranslation();
  const [windowSize, setWindowSize] = useState(DEFAULT_WINDOW);
  const [view, setView] = useState(DEFAULT_VIEW);
  const seq = useMemo(() => normalizeSequence(sequence || ''), [sequence]);
  const name = fileName || t('Sequence 1');
  const fullName = `${name} (${seq.length.toLocaleString()} nt)`;
  const tooShort = seq.length > 0 && seq.length < windowSize;
  const zoomBy = (factor) => setView((current) => zoomView(current, current.zoom * factor));
  const zoomButtonClass =
    'flex size-6 items-center justify-center rounded text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring';

  useEffect(() => {
    setView(DEFAULT_VIEW);
  }, [sequence]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[85vh] flex-col gap-5 overflow-hidden px-8 sm:max-w-4xl">
        <DialogHeader className="shrink-0 pr-8">
          <DialogTitle>{t('Dotplot')}</DialogTitle>
          <p className="truncate pt-1 text-xs font-normal text-muted-foreground" title={fullName}>
            {name} <span aria-hidden="true">·</span> {seq.length.toLocaleString()} nt
          </p>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-3">
            <div className="flex h-8 items-center gap-3">
              <Label htmlFor="dotplot-window" className="shrink-0 text-xs font-medium">
                {t('Window size: {size}', { size: windowSize })}
              </Label>
              <input
                id="dotplot-window"
                type="range"
                min={MIN_WINDOW}
                max={MAX_WINDOW}
                value={windowSize}
                onChange={(e) => setWindowSize(Number(e.target.value))}
                className="w-36 accent-primary sm:w-40"
              />
            </div>
            <div
              className="ml-auto flex h-8 items-center gap-1 rounded-md border border-border/70 bg-muted/25 p-1 text-xs text-muted-foreground"
              title={t('Wheel or +/− to zoom; drag or arrow keys to pan; 0 to reset')}
            >
              <button
                type="button"
                className={zoomButtonClass}
                onClick={() => zoomBy(1 / 1.5)}
                aria-label={t('Zoom out')}
              >
                −
              </button>
              <span className="w-12 text-center tabular-nums">{Math.round(view.zoom * 100)}%</span>
              <button
                type="button"
                className={zoomButtonClass}
                onClick={() => zoomBy(1.5)}
                aria-label={t('Zoom in')}
              >
                +
              </button>
              <span className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
              <button
                type="button"
                className="h-6 rounded px-2 transition-colors hover:bg-accent hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setView(DEFAULT_VIEW)}
              >
                <T>{'Reset'}</T>
              </button>
            </div>
          </div>
          {tooShort && (
            <InlineNotice tone="error">
              {t('The sequence must be at least {size} nt long.', { size: windowSize })}
            </InlineNotice>
          )}
          {!tooShort && seq.length > 0 && (
            <DotplotCanvas
              seq={seq}
              features={features}
              windowSize={windowSize}
              view={view}
              setView={setView}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
