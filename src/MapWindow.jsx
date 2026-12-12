import { useCallback, useEffect, useRef, useState } from 'react';
import { MapViewContent } from './MapView';
import { T, useTranslation } from './i18n';
import {
  emitMapFeatureOpen,
  emitMapSelection,
  emitMapWindowReady,
  getProjectById,
  getProjects,
  isTauri,
  listenActiveProjectChanged,
  listenEditorBackground,
  listenEditorMapSelection,
  listenProjectUpdates,
  emitEditorBackground,
} from './tauriApi';

function readBackgrounds() {
  const fallback = { dna: 'none', rna: 'none', protein: 'none' };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem('editorBackground')) };
  } catch {
    return fallback;
  }
}

export function mapProjectName(project, projectId) {
  if (project?.name && project.name !== projectId) return project.name;
  return (projectId || '')
    .split('/')
    .pop()
    .split('\\')
    .pop()
    .replace(/\.[^.]+$/, '');
}

export function mapDataFromUpdate(message, projectId) {
  if (!projectId || !message) return null;
  if (message.activeId === projectId && message.data?.sequence) return message.data;
  return message.projectData?.[projectId]?.sequence ? message.projectData[projectId] : null;
}

export default function MapWindow() {
  const { t } = useTranslation();
  const [project, setProject] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const [selection, setSelection] = useState(null);
  const [backgrounds, setBackgrounds] = useState(readBackgrounds);
  const activeIdRef = useRef(null);
  const loadVersionRef = useRef(0);
  const selectionsRef = useRef({});

  const loadProject = useCallback(async (projectId) => {
    const version = ++loadVersionRef.current;
    activeIdRef.current = projectId;
    setActiveId(projectId);
    setProject(null);
    setSelection(selectionsRef.current[projectId] || null);
    if (!projectId) return;
    try {
      const data = await getProjectById(projectId, 'all');
      if (
        version === loadVersionRef.current &&
        activeIdRef.current === projectId &&
        data &&
        !data.error
      ) {
        setProject(data);
      }
    } catch {
      if (version === loadVersionRef.current) setProject(null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const listener = listenProjectUpdates((message) => {
      if (message.activeId !== undefined && message.activeId !== activeIdRef.current) {
        loadProject(message.activeId || null);
        return;
      }
      const currentId = activeIdRef.current;
      const data = mapDataFromUpdate(message, currentId);
      if (data) {
        loadVersionRef.current += 1;
        setProject(data);
      } else if (currentId && message.changedProjectId === currentId) {
        loadProject(currentId);
      }
    });
    getProjects()
      .then((data) => {
        if (!cancelled && loadVersionRef.current === 0 && data && !data.error) {
          loadProject(data.activeId || null);
        }
      })
      .catch(() => {});
    emitMapWindowReady();
    return () => {
      cancelled = true;
      listener.close();
    };
  }, [loadProject]);

  useEffect(() => {
    const listener = listenActiveProjectChanged((message) => {
      if (message?.projectId && message.projectId !== activeIdRef.current) {
        loadProject(message.projectId);
      }
    });
    return () => listener.close();
  }, [loadProject]);

  useEffect(() => {
    const listener = listenEditorMapSelection((message) => {
      if (!message?.projectId) return;
      selectionsRef.current[message.projectId] = message.selection || null;
      if (message.projectId === activeIdRef.current) setSelection(message.selection || null);
    });
    return () => listener.close();
  }, []);

  useEffect(() => {
    const listener = listenEditorBackground((value) => {
      if (value && typeof value === 'object') {
        setBackgrounds((current) => ({ ...current, ...value }));
      }
    });
    return () => listener.close();
  }, []);

  const name = mapProjectName(project, activeId);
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

  const select = useCallback((start, end) => {
    const projectId = activeIdRef.current;
    if (!projectId) return;
    const next = { selStart: start, selEnd: end };
    selectionsRef.current[projectId] = next;
    setSelection(next);
    emitMapSelection(projectId, next);
  }, []);

  const clear = useCallback(() => {
    const projectId = activeIdRef.current;
    if (!projectId) return;
    selectionsRef.current[projectId] = null;
    setSelection(null);
    emitMapSelection(projectId, null);
  }, []);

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
