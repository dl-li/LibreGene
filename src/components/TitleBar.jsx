import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '@/tauriApi';
import { T } from '@/i18n';

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
const compoundExtensions = ['.libregene.gbk', '.libregene.gpt', '.msa.fa', '.msa.fasta'];

export default function TitleBar({ title, dirty = false }) {
  useEffect(() => {
    if (isTauri) invoke('show_window').catch(() => {});
  }, []);

  if (isTauri && !isMac) return null;

  const compoundExtension = compoundExtensions.find((extension) =>
    title?.toLowerCase().endsWith(extension),
  );
  const extensionIndex = compoundExtension
    ? title.length - compoundExtension.length
    : (title?.lastIndexOf('.') ?? -1);
  const baseName = extensionIndex > 0 ? title.slice(0, extensionIndex) : title;
  const extension = extensionIndex > 0 ? title.slice(extensionIndex) : '';

  return (
    <header
      data-tauri-drag-region="deep"
      className="relative z-50 flex h-10 shrink-0 select-none items-center border-b border-border/70 bg-background px-2"
    >
      <div className="pointer-events-none absolute inset-x-0 flex justify-center">
        <span className="max-w-[45%] truncate text-[13px] font-normal leading-10 text-foreground/75">
          {dirty ? '\u2022 ' : ''}
          {title ? (
            <>
              <span className="font-semibold">{baseName}</span>
              {extension}
            </>
          ) : (
            <T>{'LibreGene'}</T>
          )}
        </span>
      </div>
    </header>
  );
}
