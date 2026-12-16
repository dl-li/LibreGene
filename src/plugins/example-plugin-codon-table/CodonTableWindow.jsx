import { useMemo, useState } from 'react';
import { AMINO_ACIDS, BASES, SPECIES, displayCodon, getCodonTable } from './codonUsage';
import { cx, useTranslation } from './ui';

function readPreference(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function savePreference(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The in-memory preference still applies when storage is unavailable.
  }
}

export function CodonRow({ row, alphabet, hoveredAa, onHover, t }) {
  const aminoAcid = AMINO_ACIDS[row.aa];
  const shownCodon = displayCodon(row.codon, alphabet);
  const fullName = t(aminoAcid.name);
  return (
    <div
      tabIndex={0}
      onMouseEnter={() => onHover(row.aa)}
      onFocus={() => onHover(row.aa)}
      onBlur={() => onHover(null)}
      title={`${fullName} (${row.aa})`}
      aria-label={`${shownCodon}, ${fullName}, ${row.frequency.toFixed(2)}`}
      className={cx(
        'grid h-8 cursor-default grid-cols-[3.5rem_1.25rem_minmax(4.5rem,1fr)_2.75rem] items-center border-b border-foreground/15 px-2 font-mono text-[15px] outline-none last:border-b-0 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-emerald-600/50',
        hoveredAa === row.aa ? 'bg-emerald-100/80 dark:bg-emerald-900/30' : 'bg-card',
      )}
    >
      <span
        className={cx(
          'inline-flex h-6 w-full items-center justify-center text-[16px] font-semibold tracking-wider',
          row.preferred && 'bg-emerald-600 text-white',
        )}
      >
        {shownCodon}
      </span>
      <span className="text-center text-muted-foreground">→</span>
      <span className="inline-flex w-[4.5rem] items-center justify-between whitespace-nowrap font-medium">
        {row.aa === '*' ? (
          <span className="inline-flex h-6 w-full items-center justify-center bg-red-600 font-sans text-sm font-bold text-white">
            *
          </span>
        ) : (
          <>
            {aminoAcid.short} <span className="text-muted-foreground">({row.aa})</span>
          </>
        )}
      </span>
      <span className="text-right font-semibold tabular-nums">{row.frequency.toFixed(2)}</span>
    </div>
  );
}

export default function CodonTableWindow() {
  const { t } = useTranslation();
  const [speciesId, setSpeciesId] = useState(() => readPreference('codonTableSpecies', 'e_coli'));
  const [alphabet, setAlphabet] = useState(() => readPreference('codonTableAlphabet', 'dna'));
  const [hoveredAa, setHoveredAa] = useState(null);
  const selectedSpeciesId = SPECIES.some((species) => species.id === speciesId)
    ? speciesId
    : 'e_coli';
  const table = useMemo(() => getCodonTable(selectedSpeciesId), [selectedSpeciesId]);

  const selectSpecies = (value) => {
    setSpeciesId(value);
    savePreference('codonTableSpecies', value);
  };
  const selectAlphabet = (value) => {
    setAlphabet(value);
    savePreference('codonTableAlphabet', value);
  };

  return (
    <main className="flex h-screen min-h-0 flex-col overflow-hidden bg-background text-foreground">
      <header className="flex shrink-0 items-center justify-center gap-3 px-6 py-4">
        <h1 className="text-base font-semibold">{t('Codon Table')}:</h1>
        <select
          value={selectedSpeciesId}
          onChange={(event) => selectSpecies(event.target.value)}
          className="h-10 w-80 max-w-[70vw] rounded-md border border-input bg-card px-3 text-sm text-foreground shadow-sm outline-none focus:ring-2 focus:ring-ring"
          aria-label={t('Organism')}
        >
          {SPECIES.map((species) => (
            <option key={species.id} value={species.id}>
              {species.name}
            </option>
          ))}
        </select>
      </header>

      <div className="min-h-0 flex-1 overflow-auto px-5 pb-5">
        <div className="mx-auto flex min-w-[1100px] max-w-[1120px] items-center gap-3">
          <div className="w-16 shrink-0 text-center text-sm font-medium text-muted-foreground">
            {t('First position')}
          </div>

          <div className="min-w-0 flex-1">
            <div className="pb-1.5 text-center text-sm font-medium">{t('Second position')}</div>
            <div className="border border-foreground/30 bg-card">
              <div className="grid grid-cols-[3rem_1fr_2.2rem] border-b border-foreground/30 bg-amber-50 dark:bg-muted">
                <div />
                <div className="grid grid-cols-4">
                  {BASES.map((base) => (
                    <div
                      key={base}
                      className="border-l border-foreground/25 py-1.5 text-center font-mono text-base font-semibold"
                    >
                      {displayCodon(base, alphabet)}
                    </div>
                  ))}
                </div>
                <div className="border-l border-foreground/25" />
              </div>

              <div onMouseLeave={() => setHoveredAa(null)}>
                {BASES.map((firstBase) => (
                  <div
                    key={firstBase}
                    className="grid grid-cols-[3rem_1fr_2.2rem] border-b border-foreground/30 last:border-b-0"
                  >
                    <div className="flex items-center justify-center bg-amber-50 font-mono text-base font-semibold dark:bg-muted">
                      {displayCodon(firstBase, alphabet)}
                    </div>
                    <div className="grid grid-cols-4">
                      {BASES.map((secondBase) => (
                        <div key={secondBase} className="border-l border-foreground/25">
                          {BASES.map((thirdBase) => {
                            const codon = `${firstBase}${secondBase}${thirdBase}`;
                            return (
                              <CodonRow
                                key={codon}
                                row={table.byCodon[codon]}
                                alphabet={alphabet}
                                hoveredAa={hoveredAa}
                                onHover={setHoveredAa}
                                t={t}
                              />
                            );
                          })}
                        </div>
                      ))}
                    </div>
                    <div className="grid grid-rows-4 border-l border-foreground/25 bg-amber-50 dark:bg-muted">
                      {BASES.map((base) => (
                        <div
                          key={base}
                          className="flex items-center justify-center font-mono text-sm font-medium"
                        >
                          {displayCodon(base, alphabet)}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="w-16 shrink-0 text-center text-sm font-medium text-muted-foreground">
            {t('Third position')}
          </div>
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-4 px-6 py-2.5 text-sm">
        <span className="font-medium text-emerald-700 dark:text-emerald-400">
          {t('Green = preferred codon')}
        </span>
        <label className="flex items-center gap-3">
          <span>{t('Format')}:</span>
          <select
            value={alphabet}
            onChange={(event) => selectAlphabet(event.target.value)}
            className="h-9 w-24 rounded-md border border-input bg-card px-2 text-sm uppercase shadow-sm outline-none focus:ring-2 focus:ring-ring"
            aria-label={t('Format')}
          >
            <option value="dna">DNA</option>
            <option value="rna">RNA</option>
          </select>
        </label>
      </footer>
    </main>
  );
}
