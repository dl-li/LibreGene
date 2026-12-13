import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { setDefaultFileAssociations } from '@/tauriApi';
import { applySettingsImport, exportUserSettings, readSettingsImport } from '@/settingsTransfer';
import {
  AlertTriangle,
  Dna,
  SlidersHorizontal,
  Scissors,
  FlaskConical,
  GitCompareArrows,
  Puzzle,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Cog,
} from 'lucide-react';
import { T, useTranslation } from '@/i18n';
import { PRIMER_TM_ALGORITHM_OPTIONS, PRIMER_TM_MODE_OPTIONS } from '@/tmParams';
import EnzymeLigaturePreview from './EnzymeLigaturePreview';

async function notify(message, options = {}) {
  const dialog = await import('@tauri-apps/plugin-dialog');
  return dialog.message(String(message), {
    title: options.title || 'Settings',
    kind: options.kind,
  });
}

const NUM_INPUT = 'w-20 h-8 px-2 py-0 text-sm text-right font-mono';

function SettingRow({ label, hint, labelAccessory, children }) {
  return (
    <div className="flex items-center justify-between gap-6 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[13px] font-medium">
          <T>{label}</T>
          {labelAccessory}
        </div>
        {hint && (
          <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            {typeof hint === 'string' ? <T>{hint}</T> : hint}
          </div>
        )}
      </div>
      <div className="flex w-[25rem] max-w-[60%] shrink-0 items-center justify-end gap-1.5">
        {children}
      </div>
    </div>
  );
}

function TmAlgorithmSummaryTooltip() {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={t('Algorithm summary')}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CircleHelp className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="bottom"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        className="max-h-[70vh] w-[28rem] max-w-[calc(100vw-2rem)] overflow-y-auto p-0 text-left"
      >
        <div className="px-3.5 py-3">
          <div className="font-semibold">
            <T>{'Algorithm summary'}</T>
          </div>
          <div className="mt-2.5 space-y-3">
            {PRIMER_TM_ALGORITHM_OPTIONS.map((option, index) => (
              <section
                key={option.value}
                className={index > 0 ? 'border-t border-background/20 pt-2.5' : undefined}
              >
                <div className="font-medium">
                  <T>{option.label}</T>
                </div>
                <ul className="mt-1.5 list-disc space-y-1 pl-4 leading-relaxed text-background/80">
                  {option.summary.map((item) => (
                    <li key={item}>
                      <T>{item}</T>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function MethylationDetectionTooltip() {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={t('About the methylation detection window')}
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CircleHelp className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" sideOffset={6} className="max-w-80 text-left">
        <div className="space-y-2">
          <p>
            <T>
              {
                'Methylation within this window only indicates possible inhibition. Many enzymes are sensitive only to methylation at specific positions, so methylation elsewhere in the window may have no effect.'
              }
            </T>
          </p>
          <p>
            <T>
              {
                "If a site is marked as blocked, consult the enzyme's methylation sensitivity documentation to confirm the exact positions and mechanism involved."
              }
            </T>
          </p>
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

function NumberField({ value, min, max, step, onCommit, className }) {
  return (
    <Input
      className={cn(NUM_INPUT, className)}
      type="number"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => {
        if (e.target.value === '') return;
        const v = Number(e.target.value);
        if (Number.isFinite(v)) onCommit?.(v);
      }}
    />
  );
}

const METHYLATION_SYSTEMS = [
  { key: 'dam', label: 'Dam', hint: 'Methylates the adenine in GATC' },
  { key: 'dcm', label: 'Dcm', hint: 'Methylates the internal cytosine in CC(A/T)GG' },
  {
    key: 'ecoki',
    label: 'EcoKI',
    hint: 'Methylates adenines in AAC(N6)GTGC / GCAC(N6)GTT',
  },
];

const TM_FIELDS = [
  { key: 'naConc', label: 'Na⁺ + K⁺', unit: 'mM', mult: 1000, step: 1, min: 0, max: 500 },
  { key: 'mgConc', label: 'Mg²⁺', unit: 'mM', mult: 1000, step: 0.1, min: 0, max: 10 },
  { key: 'dntpConc', label: 'dNTPs', unit: 'mM', mult: 1000, step: 0.1, min: 0, max: 10 },
  { key: 'trisConc', label: 'Tris-HCl', unit: 'mM', mult: 1000, step: 1, min: 0, max: 200 },
  { key: 'primerConc', label: 'Primer (each)', unit: 'nM', mult: 1e9, step: 50, min: 0, max: 5000 },
];

const CASE_DISPLAY_OPTIONS = [
  { value: 'asis', label: 'As-is' },
  { value: 'upper', label: 'Uppercase' },
  { value: 'lower', label: 'Lowercase' },
];

const COLOR_THEME_OPTIONS = [
  { value: 'system', label: 'Follow system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const CASE_DISPLAY_TYPES = [
  { key: 'dna', label: 'DNA', hint: 'e.g. .gbk, .dna, .fasta' },
  { key: 'rna', label: 'RNA', hint: 'e.g. .rna' },
  { key: 'protein', label: 'Protein', hint: 'e.g. .faa, .prot' },
];

export default function SettingsPage({
  open,
  onOpenChange,
  // Per-plugin settings-field state, keyed by plugin id:
  // { [pluginId]: { value, onChange } } for plugins declaring settingsField.
  pluginSettings = {},
  colorTheme = 'system',
  onColorThemeChange,
  methylationSystems,
  setMethylationSystems,
  methylationOverlap,
  setMethylationOverlap,
  maxEnzymeSites = 50,
  onMaxEnzymeSitesChange,
  enzymeLabelLigatures = false,
  onToggleEnzymeLabelLigatures,
  primerSeedLength,
  setPrimerSeedLength,
  tmParams,
  setTmParams,
  primerTmMode = 'annealCore',
  onPrimerTmModeChange,
  autoDetectReversePrimerName = true,
  onToggleAutoDetectReversePrimerName,
  caseDisplay = { dna: 'asis', rna: 'asis', protein: 'upper' },
  onCaseDisplayChange,
  highContrastTextColors = false,
  onToggleHighContrastTextColors,
  showTextColor = true,
  plugins = [],
  disabledPlugins = [],
  onTogglePlugin,
  focusSection,
}) {
  const { t, locale, setLocale } = useTranslation();
  const [section, setSection] = useState('general');
  const [showBuiltinPlugins, setShowBuiltinPlugins] = useState(false);
  const [busy, setBusy] = useState('');

  const handleSetDefaultApp = async () => {
    setBusy('default');
    try {
      const res = await setDefaultFileAssociations();
      await notify(res?.message || t('Done'), {
        title: t('Default app'),
        kind: res?.ok ? 'info' : 'warning',
      });
    } catch (e) {
      await notify(e, { title: t('Default app'), kind: 'error' });
    } finally {
      setBusy('');
    }
  };

  const handleExportSettings = async () => {
    setBusy('export');
    try {
      const path = await exportUserSettings();
      if (path) {
        await notify(t('Settings and data exported to:\n{path}', { path }), {
          title: t('Export complete'),
        });
      }
    } catch (e) {
      await notify(e, { title: t('Export failed'), kind: 'error' });
    } finally {
      setBusy('');
    }
  };

  const handleImportSettings = async () => {
    setBusy('import');
    try {
      const entries = await readSettingsImport();
      if (!entries) return;
      const dialog = await import('@tauri-apps/plugin-dialog');
      const yes = await dialog.ask(
        t('Import replaces current settings and data, then reloads the app. Continue?'),
        { title: t('Import settings & data'), kind: 'warning' },
      );
      if (yes) applySettingsImport(entries);
    } catch (e) {
      await notify(e, { title: t('Import failed'), kind: 'error' });
    } finally {
      setBusy('');
    }
  };

  const trackFieldPlugins = plugins.filter(
    (p) => p.settingsField && !disabledPlugins.includes(p.id),
  );
  const distributablePlugins = plugins.filter((p) => p.distributable);
  const builtinPlugins = plugins.filter((p) => !p.distributable);

  const sections = [
    {
      id: 'general',
      label: 'General',
      icon: Cog,
      description: 'Language, appearance, file associations and settings backup',
    },
    {
      id: 'sequence',
      label: 'Sequence',
      icon: Dna,
      description: 'How sequence letters are displayed',
    },
    trackFieldPlugins.length > 0 && {
      id: 'tracks',
      label: 'Tracks',
      icon: SlidersHorizontal,
      description: 'Options for the analysis tracks drawn alongside the sequence',
    },
    {
      id: 'enzymes',
      label: 'Enzymes',
      icon: Scissors,
      description: 'Restriction-site display and methylation blocking',
    },
    {
      id: 'primers',
      label: 'Primers',
      icon: FlaskConical,
      description: 'Primer binding analysis and Tm calculation conditions',
    },
    {
      id: 'alignment',
      label: 'Alignment',
      icon: GitCompareArrows,
      description: 'How sequencing reads are aligned to the template',
    },
    {
      id: 'plugins',
      label: 'Plugins',
      icon: Puzzle,
      description: 'Enable or disable installed plugins',
    },
  ].filter(Boolean);

  const activeSection = sections.find((s) => s.id === section) || sections[0];

  // Re-open on the requested section (sidebar "Plugins" entry → plugins).
  useEffect(() => {
    if (!open) return;
    if (focusSection === 'plugins') setSection('plugins');
    else setSection('general');
  }, [open, focusSection]);

  const renderPluginRow = (p) => (
    <div key={p.id} className="flex items-start gap-2.5 py-2.5">
      <Checkbox
        id={`st-plugin-${p.id}`}
        className="mt-0.5"
        checked={!disabledPlugins.includes(p.id)}
        onCheckedChange={() => onTogglePlugin?.(p.id)}
      />
      <div className="flex min-w-0 flex-col">
        <Label htmlFor={`st-plugin-${p.id}`} className="cursor-pointer text-[13px] font-medium">
          <T>{p.name}</T>
          {p.version && (
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">v{p.version}</span>
          )}
          {p.author && (
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">
              <T>{'by'}</T> {p.author}
            </span>
          )}
        </Label>
        {p.description && (
          <span className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            <T>{p.description}</T>
          </span>
        )}
      </div>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(36rem,85vh)] w-[calc(100vw-2rem)] gap-0 overflow-hidden p-0 sm:max-w-4xl">
        {/* ── Section nav ── */}
        <div className="flex w-44 shrink-0 flex-col border-r border-border/60 bg-muted/40">
          <DialogTitle className="px-4 pb-2 pt-4">
            <T>{'Settings'}</T>
          </DialogTitle>
          <nav className="flex flex-col gap-0.5 p-2">
            {sections.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSection(s.id)}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors',
                  s.id === activeSection.id
                    ? 'bg-background font-medium text-foreground shadow-sm'
                    : 'text-muted-foreground hover:bg-background/60 hover:text-foreground',
                )}
              >
                <s.icon className="size-3.5 shrink-0" />
                <T>{s.label}</T>
              </button>
            ))}
          </nav>
        </div>

        {/* ── Section content ── */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="border-b border-border/60 px-5 pb-3 pt-4">
            <h2 className="text-sm font-semibold">
              <T>{activeSection.label}</T>
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              <T>{activeSection.description}</T>
            </p>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-2">
            {activeSection.id === 'general' && (
              <div className="divide-y divide-border/60">
                <SettingRow label="Language">
                  <Select value={locale} onValueChange={setLocale}>
                    <SelectTrigger
                      className="h-8 w-32 px-2 py-0 text-sm"
                      aria-label={t('Language')}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="zh">中文</SelectItem>
                      <SelectItem value="en">English</SelectItem>
                    </SelectContent>
                  </Select>
                </SettingRow>
                <SettingRow label="Appearance">
                  <Select value={colorTheme} onValueChange={onColorThemeChange}>
                    <SelectTrigger
                      className="h-8 w-36 px-2 py-0 text-sm"
                      aria-label={t('Appearance')}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {COLOR_THEME_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          <T>{option.label}</T>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingRow>
                <SettingRow
                  label="Default app for sequence files"
                  hint="Set LibreGene as the default app for supported sequence formats"
                >
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!!busy}
                    onClick={handleSetDefaultApp}
                  >
                    {busy === 'default' ? <T>{'Setting…'}</T> : <T>{'Set as default'}</T>}
                  </Button>
                </SettingRow>
                <SettingRow
                  label="Settings & data"
                  hint="Preferences, My Primers and My Enzymes in one JSON file"
                >
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!!busy}
                    onClick={handleImportSettings}
                  >
                    {busy === 'import' ? <T>{'Importing…'}</T> : <T>{'Import…'}</T>}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!!busy}
                    onClick={handleExportSettings}
                  >
                    {busy === 'export' ? <T>{'Exporting…'}</T> : <T>{'Export…'}</T>}
                  </Button>
                </SettingRow>
              </div>
            )}

            {activeSection.id === 'sequence' && (
              <div className="divide-y divide-border/60">
                {CASE_DISPLAY_TYPES.map((t) => (
                  <SettingRow
                    key={t.key}
                    label={`${t.label} case display`}
                    hint={
                      t.key === 'protein'
                        ? 'Applies to the editor, map view and copied text'
                        : `As-is keeps the case stored in the file (${t.hint})`
                    }
                  >
                    <Select
                      value={caseDisplay[t.key] || 'asis'}
                      onValueChange={(v) => onCaseDisplayChange?.(t.key, v)}
                    >
                      <SelectTrigger className="h-8 w-32 px-2 py-0 text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {CASE_DISPLAY_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            <T>{o.label}</T>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </SettingRow>
                ))}
                <SettingRow
                  label="High contrast text colors"
                  hint={
                    <>
                      <T>{'Display palette-based text colors vividly and use matching presets'}</T>
                      {!showTextColor && (
                        <span className="mt-1 flex items-center gap-1 text-amber-600 dark:text-amber-500">
                          <AlertTriangle className="size-3.5 shrink-0" />
                          <T>{'“Show Text Color” is currently off'}</T>
                        </span>
                      )}
                    </>
                  }
                >
                  <Checkbox
                    checked={highContrastTextColors}
                    onCheckedChange={onToggleHighContrastTextColors}
                  />
                </SettingRow>
              </div>
            )}

            {activeSection.id === 'tracks' && (
              <div className="divide-y divide-border/60">
                {trackFieldPlugins.map((p) => {
                  const field = p.settingsField;
                  const setting = pluginSettings[p.id];
                  return (
                    <SettingRow
                      key={p.id}
                      label={
                        <>
                          <T>{p.name}</T> — <T>{field.label}</T>
                        </>
                      }
                      hint={<T>{field.description}</T>}
                    >
                      <NumberField
                        min={field.min}
                        max={field.max}
                        value={setting?.value ?? ''}
                        onCommit={(v) => setting?.onChange?.(v)}
                      />
                      {field.unit && (
                        <span className="text-sm text-muted-foreground">
                          <T>{field.unit}</T>
                        </span>
                      )}
                    </SettingRow>
                  );
                })}
              </div>
            )}

            {activeSection.id === 'enzymes' && (
              <div className="divide-y divide-border/60">
                <SettingRow
                  label="Hide enzymes with many cut sites"
                  hint='Applies to every enzyme filter, including "All"'
                >
                  <span className="text-xs text-muted-foreground">&gt;</span>
                  <NumberField min={1} value={maxEnzymeSites} onCommit={onMaxEnzymeSitesChange} />
                  <span className="text-sm text-muted-foreground">
                    <T>{'sites'}</T>
                  </span>
                </SettingRow>
                <div className="py-3">
                  <div className="text-[13px] font-medium">
                    <T>{'Methylation blocking'}</T>
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    <T>{'Sites overlapping these methylation systems are marked as blocked'}</T>
                  </div>
                  <div className="mt-2.5 divide-y divide-border/60 rounded-md border border-border/60 px-3">
                    {METHYLATION_SYSTEMS.map((sys) => (
                      <div key={sys.key} className="flex items-center justify-between gap-4 py-2">
                        <div className="min-w-0">
                          <Label
                            htmlFor={`st-meth-${sys.key}`}
                            className="cursor-pointer text-[13px] font-normal"
                          >
                            {sys.label}
                          </Label>
                          <div className="text-[11px] text-muted-foreground">
                            <T>{sys.hint}</T>
                          </div>
                        </div>
                        <Checkbox
                          id={`st-meth-${sys.key}`}
                          checked={methylationSystems.includes(sys.key)}
                          onCheckedChange={(v) =>
                            setMethylationSystems(
                              v
                                ? [...methylationSystems, sys.key]
                                : methylationSystems.filter((s) => s !== sys.key),
                            )
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>
                <SettingRow
                  label="Methylation detection window"
                  hint="Search for methylation targets within ±N bp of each recognition site"
                  labelAccessory={<MethylationDetectionTooltip />}
                >
                  <span className="text-sm text-muted-foreground">±</span>
                  <NumberField
                    min={0}
                    max={10}
                    value={methylationOverlap}
                    onCommit={setMethylationOverlap}
                  />
                  <span className="text-sm text-muted-foreground">
                    <T>{'bp'}</T>
                  </span>
                </SettingRow>
                <SettingRow
                  label="Handwritten ligatures for enzyme labels"
                  hint={
                    <>
                      <T>{"Use Cascadia Code's cursive connected letterforms for enzyme names"}</T>
                      <div className="mt-2">
                        <EnzymeLigaturePreview enabled={enzymeLabelLigatures} />
                      </div>
                    </>
                  }
                >
                  <Checkbox
                    checked={enzymeLabelLigatures}
                    onCheckedChange={onToggleEnzymeLabelLigatures}
                  />
                </SettingRow>
              </div>
            )}

            {activeSection.id === 'primers' && (
              <div className="divide-y divide-border/60">
                <SettingRow
                  label="Auto-detect reverse primer names"
                  hint="For a new primer ending in -R, -Rev, -Rvs or -Reverse, reverse-complement a perfectly matched forward sequence once per window"
                >
                  <Checkbox
                    checked={autoDetectReversePrimerName}
                    onCheckedChange={onToggleAutoDetectReversePrimerName}
                  />
                </SettingRow>
                <SettingRow
                  label="Seed region length"
                  hint="3′ seed used when checking primer binding"
                >
                  <NumberField
                    min={6}
                    max={20}
                    value={primerSeedLength}
                    onCommit={setPrimerSeedLength}
                  />
                  <span className="text-sm text-muted-foreground">
                    <T>{'bp'}</T>
                  </span>
                </SettingRow>
                <SettingRow
                  label="Primer Tm algorithm"
                  labelAccessory={<TmAlgorithmSummaryTooltip />}
                >
                  <Select
                    value={tmParams.algorithm || 'standard'}
                    onValueChange={(algorithm) => setTmParams({ ...tmParams, algorithm })}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PRIMER_TM_ALGORITHM_OPTIONS.map((option) => (
                        <SelectItem
                          key={option.value}
                          value={option.value}
                          title={option.description ? t(option.description) : undefined}
                        >
                          <T>{option.label}</T>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingRow>
                <SettingRow
                  label="Primer Tm display"
                  hint="Choose which Tm is shown by default in every primer window"
                >
                  <Select value={primerTmMode} onValueChange={onPrimerTmModeChange}>
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PRIMER_TM_MODE_OPTIONS.map((option) => (
                        <SelectItem
                          key={option.value}
                          value={option.value}
                          title={option.description ? t(option.description) : undefined}
                        >
                          <T>{option.label}</T>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingRow>
                <div className="py-3">
                  <div className="text-[13px] font-medium">
                    <T>{'Tm calculation conditions'}</T>
                  </div>
                  <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    <T>
                      {
                        'Defaults: 50 mM Na⁺ and 250 nM primer; other salts are 0, following SnapGene/supplier conventions.'
                      }
                    </T>
                  </div>
                  <div className="mt-2.5 divide-y divide-border/60 rounded-md border border-border/60 px-3">
                    {TM_FIELDS.map(({ key, label, unit, mult, step, min, max }) => (
                      <div key={key} className="flex items-center justify-between gap-4 py-2">
                        <span className="text-[13px]">
                          <T>{label}</T>
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Input
                            className={NUM_INPUT}
                            type="number"
                            step={step}
                            min={min}
                            max={max}
                            value={Math.round(tmParams[key] * mult * 100) / 100}
                            onChange={(e) => {
                              const raw = parseFloat(e.target.value);
                              if (!isNaN(raw) && raw >= min && raw <= max) {
                                setTmParams({ ...tmParams, [key]: raw / mult });
                              }
                            }}
                          />
                          <span className="w-7 text-sm text-muted-foreground">{unit}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {activeSection.id === 'alignment' && (
              <div className="divide-y divide-border/60">
                <SettingRow
                  label="Algorithm"
                  hint="Fast seed chaining with local Smith-Waterman refinement for large indels and circular reads"
                >
                  <span className="text-sm font-medium">
                    <T>{'Seed-and-Extend'}</T>
                  </span>
                </SettingRow>
              </div>
            )}

            {activeSection.id === 'plugins' && (
              <div>
                <div className="divide-y divide-border/60">
                  {distributablePlugins.map(renderPluginRow)}
                </div>
                {builtinPlugins.length > 0 && (
                  <div className="pt-1.5">
                    <button
                      type="button"
                      onClick={() => setShowBuiltinPlugins((v) => !v)}
                      className="flex w-full items-center gap-1.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
                    >
                      {showBuiltinPlugins ? (
                        <ChevronDown className="size-3.5" />
                      ) : (
                        <ChevronRight className="size-3.5" />
                      )}
                      <T>{'Built-in plugins ('}</T>
                      {builtinPlugins.length})
                    </button>
                    {showBuiltinPlugins && (
                      <div className="divide-y divide-border/60">
                        {builtinPlugins.map(renderPluginRow)}
                      </div>
                    )}
                  </div>
                )}
                {plugins.length === 0 && (
                  <div className="py-2 text-sm text-muted-foreground">
                    <T>{'No plugins installed'}</T>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
