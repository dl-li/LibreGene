import { useEffect, useState } from 'react';
import { FileUp, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/notice';
import { Label } from '@/components/ui/label';
import { T, useTranslation } from '@/i18n';
import { openFileDialog, readMsaSequences } from '../tauriApi';
import { parseFastaRecords } from './msaAnalysis';

export default function MsaSequenceInput({ open, onRecordsChange, disabled = false, idPrefix }) {
  const { t } = useTranslation();
  const [raw, setRaw] = useState('');
  const [records, setRecords] = useState([]);
  const [fileCount, setFileCount] = useState(0);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setRaw('');
    setRecords([]);
    setFileCount(0);
    setImporting(false);
    setError('');
    onRecordsChange([]);
  }, [open, onRecordsChange]);

  const updateRecords = (next) => {
    setRecords(next);
    onRecordsChange(next);
  };

  const importFiles = async () => {
    const paths = await openFileDialog();
    if (!paths?.length) return;
    setImporting(true);
    setError('');
    try {
      const result = await readMsaSequences(paths);
      if (result?.error || !result?.rows?.length) {
        setError(result?.error || t('No sequences found in the selected files'));
        return;
      }
      setRaw('');
      setFileCount(paths.length);
      updateRecords(result.rows);
    } catch (importError) {
      setError(importError?.message || String(importError));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="rounded-lg border border-border/70 bg-muted/20 p-3">
        <Button
          type="button"
          variant="outline"
          onClick={importFiles}
          disabled={disabled || importing}
        >
          {importing ? (
            <LoaderCircle className="size-4 animate-spin" />
          ) : (
            <FileUp className="size-4" />
          )}
          {importing ? <T>{'Importing…'}</T> : <T>{'Import Sequence Files…'}</T>}
        </Button>
        <p className="mt-2 text-xs text-muted-foreground">
          <T>
            {
              'FASTA, GenBank, and SnapGene are supported. Select multiple files or a multi-record FASTA.'
            }
          </T>
        </p>
        {fileCount > 0 && (
          <p className="mt-1 text-xs font-medium text-teal-700 dark:text-teal-400">
            {t('{count} file(s) imported', { count: fileCount })}
          </p>
        )}
      </div>

      {error && <InlineNotice tone="error">{error}</InlineNotice>}

      <div className="flex min-h-0 flex-1 flex-col">
        <Label htmlFor={`${idPrefix}-msa-input`} className="text-xs text-muted-foreground">
          <T>{'Or paste FASTA or a plain sequence'}</T>
        </Label>
        <textarea
          id={`${idPrefix}-msa-input`}
          value={raw}
          disabled={disabled || importing}
          onChange={(event) => {
            const value = event.target.value;
            setRaw(value);
            setFileCount(0);
            setError('');
            updateRecords(parseFastaRecords(value));
          }}
          placeholder=">sequence_1 description&#10;ACGT...&#10;>sequence_2&#10;ACGT..."
          className="mt-1.5 min-h-32 flex-1 resize-none rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          spellCheck={false}
        />
        <div className="mt-1.5 text-xs text-muted-foreground">
          {t('{count} sequence(s)', { count: records.length })}
        </div>
      </div>
    </div>
  );
}
