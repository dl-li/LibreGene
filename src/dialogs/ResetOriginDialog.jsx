import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/notice';
import { T, useTranslation } from '@/i18n';

export default function ResetOriginDialog({ open, onOpenChange, sequenceLength, onSubmit }) {
  const { t } = useTranslation();
  const [value, setValue] = useState('1');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setValue('1');
      setError('');
      setSubmitting(false);
    }
  }, [open]);

  const submit = async (event) => {
    event.preventDefault();
    const origin = Number(value);
    if (!Number.isInteger(origin) || origin < 1 || origin > sequenceLength) {
      setError(t('Enter an integer from 1 to {length}', { length: sequenceLength }));
      return;
    }
    if (origin === 1) {
      setError(t('The origin is already at position 1'));
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await onSubmit(origin - 1);
      onOpenChange(false);
    } catch (cause) {
      setError(String(cause?.message || cause));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              <T>{'Reset Origin'}</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                {
                  'Choose the current base that will become position 1. Feature coordinates will be adjusted automatically.'
                }
              </T>
            </DialogDescription>
          </DialogHeader>
          <div className="my-5">
            <label htmlFor="new-origin" className="mb-1.5 block text-sm font-medium">
              <T>{'New origin (current position)'}</T>
            </label>
            <input
              id="new-origin"
              type="number"
              min={1}
              max={sequenceLength}
              step={1}
              value={value}
              autoFocus
              disabled={submitting}
              onChange={(event) => {
                setValue(event.target.value);
                setError('');
              }}
              className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm outline-none transition-shadow focus:border-ring focus:ring-[3px] focus:ring-ring/40"
            />
            <p className="mt-1.5 text-xs text-muted-foreground">
              {t('1-based inclusive; sequence length: {length} bp', { length: sequenceLength })}
            </p>
          </div>
          {error && <InlineNotice tone="error">{error}</InlineNotice>}
          <DialogFooter className="mt-4 gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              <T>{'Cancel'}</T>
            </Button>
            <Button type="submit" disabled={submitting}>
              <T>{'Reset Origin'}</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
