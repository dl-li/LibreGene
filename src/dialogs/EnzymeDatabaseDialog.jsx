import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Search, LoaderCircle } from 'lucide-react';
import { monoFont } from '../editorConstants';
import { getEnzymeDatabase } from '../tauriApi';
import EnzymeDetailDialog from './EnzymeDetailDialog';
import {
  ENZYME_PROVIDER_OPTIONS,
  loadProviderData,
  buildProviderIndex,
  findProviderEntry,
  hasProvider,
} from '../enzymeProviders';
import { T, useTranslation } from '@/i18n';

const CUT_TYPE_LABEL = { blunt: 'Blunt', '5overhang': "5' Overhang", '3overhang': "3' Overhang" };

export default function EnzymeDatabaseDialog({
  open,
  onOpenChange,
  enzymeProvider = 'all',
  onEnzymeProviderChange,
  projectEnzymes = null,
  plasmidLength = 0,
  enzymeLabelLigatures = false,
}) {
  const { t } = useTranslation();
  const [records, setRecords] = useState(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [providerIndex, setProviderIndex] = useState(null);
  const [detailRecord, setDetailRecord] = useState(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    loadProviderData().then((data) => {
      if (!cancelled) setProviderIndex(buildProviderIndex(data));
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setRecords(null);
    setError('');
    setQuery('');
    getEnzymeDatabase()
      .then((data) => {
        if (cancelled) return;
        setRecords(Array.isArray(data) ? data : []);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const filtered = useMemo(() => {
    if (!records) return [];
    let out = records;
    if (enzymeProvider !== 'all' && providerIndex) {
      out = out.filter((e) =>
        hasProvider(findProviderEntry(providerIndex, e.name), enzymeProvider),
      );
    }
    const q = query.trim().toLowerCase();
    if (!q) return out;
    return out.filter((e) => {
      if (
        (e.name || '').toLowerCase().includes(q) ||
        (e.site || '').toLowerCase().includes(q) ||
        (e.elucidate || '').toLowerCase().includes(q)
      )
        return true;
      const pEntry = findProviderEntry(providerIndex, e.name);
      return (pEntry?.aliases || []).some((a) => a.toLowerCase().includes(q));
    });
  }, [records, query, enzymeProvider, providerIndex]);

  const detailCutSites = useMemo(() => {
    if (!detailRecord || !projectEnzymes) return null;
    return projectEnzymes
      .filter((e) => e.name.toLowerCase() === detailRecord.name.toLowerCase())
      .flatMap((e) => (e.cutPairs || [{ topCutIndex: e.cutIndex }]).map((p) => p.topCutIndex))
      .sort((a, b) => a - b);
  }, [detailRecord, projectEnzymes]);

  const cutTypeLabel = useCallback((e) => CUT_TYPE_LABEL[e.cutType] || e.cutType || '—', []);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-5xl max-h-[80vh] flex flex-col px-8">
          <DialogHeader>
            <DialogTitle>
              <T>{'Enzyme Database ('}</T>
              {records ? records.length : '…'})
            </DialogTitle>
          </DialogHeader>

          <div className="flex gap-2 pb-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('Filter by name, recognition site…')}
                spellCheck={false}
                className="h-9 w-full rounded-md border border-input bg-transparent pl-8 pr-3 text-sm shadow-xs outline-none transition-shadow placeholder:text-muted-foreground focus:border-ring focus:ring-[3px] focus:ring-ring/50"
              />
            </div>
            <Select value={enzymeProvider} onValueChange={onEnzymeProviderChange}>
              <SelectTrigger className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ENZYME_PROVIDER_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    <T>{opt.label}</T>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex-1 overflow-auto -mx-8 px-8">
            {error ? (
              <div className="py-8 text-center text-sm text-destructive">{error}</div>
            ) : !records ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" /> <T>{'Loading enzyme database…'}</T>
              </div>
            ) : (
              <table className="w-full border-collapse text-sm">
                <thead className="[&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:bg-card">
                  <tr className="border-b border-border/60 text-xs uppercase tracking-wider text-muted-foreground">
                    <th className="text-left font-semibold py-2 pr-3">
                      <T>{'Name'}</T>
                    </th>
                    <th className="text-left font-semibold py-2 pr-3">
                      <T>{'Recognition'}</T>
                    </th>
                    <th className="text-left font-semibold py-2 pr-3">
                      <T>{'Cut'}</T>
                    </th>
                    <th className="text-left font-semibold py-2 pr-3">
                      <T>{'Cut Type'}</T>
                    </th>
                    <th className="text-left font-semibold py-2 pr-3">
                      <T>{'Overhang'}</T>
                    </th>
                    <th className="text-left font-semibold py-2 pr-3">
                      <T>{'bp'}</T>
                    </th>
                    <th className="text-left font-semibold py-2 pr-3">
                      <T>{'Pal.'}</T>
                    </th>
                    <th className="text-left font-semibold py-2 pr-3">
                      <T>{'Cut ×2'}</T>
                    </th>
                    <th className="text-left font-semibold py-2">
                      <T>{'Methyl.'}</T>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((e) => (
                    <tr
                      key={e.name}
                      className="border-b border-border/30 hover:bg-muted/50 cursor-pointer transition-colors"
                      onDoubleClick={() => setDetailRecord(e)}
                      title={t('Double-click for provider details')}
                    >
                      <td className="py-2 pr-3 whitespace-nowrap font-medium">{e.name}</td>
                      <td
                        className="py-2 pr-3 whitespace-nowrap font-mono text-xs"
                        style={{ fontFamily: monoFont }}
                      >
                        {e.site}
                      </td>
                      <td
                        className="py-2 pr-3 whitespace-nowrap font-mono text-xs text-muted-foreground"
                        style={{ fontFamily: monoFont }}
                      >
                        {e.elucidate || '—'}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap text-xs">
                        <T>{cutTypeLabel(e)}</T>
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                        {e.overhangLen != null && e.overhangLen !== 0 ? e.overhangLen : '—'}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap font-mono text-xs tabular-nums text-muted-foreground">
                        {(e.site || '').length}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap text-xs text-muted-foreground">
                        {e.isPalindromic ? <T>{'Yes'}</T> : <T>{'No'}</T>}
                      </td>
                      <td className="py-2 pr-3 whitespace-nowrap text-xs text-muted-foreground">
                        {e.isCutTwice ? <T>{'Yes'}</T> : '—'}
                      </td>
                      <td className="py-2 whitespace-nowrap text-xs">
                        {e.methylation === 'sensitive' ? (
                          <span className="text-amber-700 dark:text-amber-400">
                            <T>{'Sensitive'}</T>
                          </span>
                        ) : e.methylationDependent ? (
                          <span className="text-teal-700 dark:text-teal-400">
                            <T>{'Required'}</T>
                          </span>
                        ) : (
                          <span className="text-muted-foreground/50">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {filtered.length === 0 && (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-sm text-muted-foreground">
                        <T>{'No enzymes match “'}</T>
                        {query}”
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          <DialogFooter className="mt-1">
            <div className="flex w-full items-center gap-2">
              <div className="mr-auto text-xs text-muted-foreground">
                {query
                  ? t('{shown} of {total} enzymes', {
                      shown: filtered.length,
                      total: records ? records.length : 0,
                    })
                  : t('{count} enzymes', { count: records ? records.length : 0 })}
              </div>
              <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                <T>{'Close'}</T>
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <EnzymeDetailDialog
        open={!!detailRecord}
        onOpenChange={(v) => {
          if (!v) setDetailRecord(null);
        }}
        record={detailRecord}
        dbRecords={records}
        providerIndex={providerIndex}
        cutSites={detailCutSites}
        plasmidLength={plasmidLength}
        currentProvider={enzymeProvider}
        enzymeLabelLigatures={enzymeLabelLigatures}
      />
    </>
  );
}
