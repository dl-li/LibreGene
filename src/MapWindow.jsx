import { useCallback, useEffect, useRef, useState } from 'react';
import { MapViewContent } from './MapView';
import { T, useTranslation } from './i18n';
import {
  emitMapFeatureOpen,
  emitMapSelection,
  emitMapWindowReady,
  isTauri,
  listenEditorBackground,
  listenEditorMapSelection,
  emitEditorBackground,
} from './tauriApi';
import useWindowProject, { windowProjectName } from './useWindowProject';

function readBackgrounds() {
  const fallback = { dna: 'none', rna: 'none', protein: 'none' };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem('editorBackground')) };
  } catch {
    return fallback;
  }
}

export default function MapWindow() {
  const { t } = useTranslation();
  const { project, activeId, activeIdRef } = useWindowProject();
  const [selection, setSelection] = useState(null);
  const [backgrounds, setBackgrounds] = useState(readBackgrounds);
  const selectionsRef = useRef({});

  useEffect(() => {
    setSelection(selectionsRef.current[activeId] || null);
  }, [activeId]);

  useEffect(() => {
    emitMapWindowReady();
  }, []);

  useEffect(() => {
    const listener = listenEditorMapSelection((message) => {
      if (!message?.projectId) return;
      selectionsRef.current[message.projectId] = message.selection || null;
      if (message.projectId === activeIdRef.current) setSelection(message.selection || null);
    });
    return () => listener.close();
  }, [activeIdRef]);

  useEffect(() => {
    const listener = listenEditorBackground((value) => {
      if (value && typeof value === 'object') {
        setBackgrounds((current) => ({ ...current, ...value }));
      }
    });
    return () => listener.close();
  }, []);

  const name = windowProjectName(project, activeId);
  useEffect(() => {
    if (!isTauri) return;
    const title = name ? `${name} — ${t('Map')}` : `LibreGene ${t('Map')}`;
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title))
      .catch(() => {});
  }, [name, t]);

  const moleculeType = project?.moleculeType || 'dna';
  const background = backgrounds[moleculeType] || 'none';
  const toggleWatermark = useCallback(() => {
    setBackgrounds((current) => {
      const next = {
        ...current,
        [moleculeType]: current[moleculeType] === 'map' ? 'none' : 'map',
      };
      try {
        localStorage.setItem('editorBackground', JSON.stringify(next));
      } catch {
        // The in-memory toggle still applies when storage is unavailable.
      }
      emitEditorBackground(next);
      return next;
    });
  }, [moleculeType]);

  const select = useCallback(
    (start, end) => {
      const projectId = activeIdRef.current;
      if (!projectId) return;
      const next = { selStart: start, selEnd: end };
      selectionsRef.current[projectId] = next;
      setSelection(next);
      emitMapSelection(projectId, next);
    },
    [activeIdRef],
  );

  const clear = useCallback(() => {
    const projectId = activeIdRef.current;
    if (!projectId) return;
    selectionsRef.current[projectId] = null;
    setSelection(null);
    emitMapSelection(projectId, null);
  }, [activeIdRef]);

  if (!project?.sequence) {
    return (
      <main className="flex h-screen items-center justify-center bg-background p-8 text-center text-sm text-muted-foreground">
        <T>{'No map is available for the current project.'}</T>
      </main>
    );
  }

  return (
    <main className="flex h-screen min-h-0 flex-col overflow-hidden bg-background">
      <MapViewContent
        sequenceLength={project.sequence.length}
        features={project.features || []}
        topology={project.topology || 'circular'}
        name={name}
        selection={selection}
        onSelect={select}
        onClear={clear}
        onFeatureOpen={(feature) => emitMapFeatureOpen(activeIdRef.current, feature)}
        moleculeType={moleculeType}
        watermark={background === 'map'}
        onToggleWatermark={toggleWatermark}
      />
    </main>
  );
}
