import { enzymeFontFeatureSettings, monoFont, splitEnzymeName } from '../editorConstants';
import { T } from '@/i18n';

const PREVIEW_ENZYME_NAMES = ['AflIII', 'BsrI'];

export default function EnzymeLigaturePreview({ enabled = false }) {
  return (
    <div className="flex items-center gap-2" aria-live="polite">
      <span className="text-xs text-muted-foreground">
        <T>{'Preview'}</T>
      </span>
      <div className="flex items-center gap-3 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5">
        {PREVIEW_ENZYME_NAMES.map((name) => {
          const split = splitEnzymeName(name);
          return (
            <span
              key={name}
              className="text-sm"
              style={{
                fontFamily: monoFont,
                fontFeatureSettings: enzymeFontFeatureSettings(enabled),
                fontWeight: 350,
              }}
            >
              <span className="italic">{split.italic}</span>
              {split.normal}
            </span>
          );
        })}
      </div>
    </div>
  );
}
