import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getProjectById,
  getProjects,
  listenActiveProjectChanged,
  listenProjectUpdates,
} from './tauriApi';
import { fileStemOf } from './recentFiles';

export function windowProjectName(project, projectId) {
  if (project?.name && project.name !== projectId) return project.name;
  return fileStemOf(projectId);
}

export function projectDataFromUpdate(message, projectId) {
  if (!projectId || !message) return null;
  if (message.activeId === projectId && message.data?.sequence) return message.data;
  return message.projectData?.[projectId]?.sequence ? message.projectData[projectId] : null;
}

export default function useWindowProject() {
  const [project, setProject] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const activeIdRef = useRef(null);
  const loadVersionRef = useRef(0);

  const loadProject = useCallback(async (projectId) => {
    const version = ++loadVersionRef.current;
    activeIdRef.current = projectId;
    setActiveId(projectId);
    setProject(null);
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
      const data = projectDataFromUpdate(message, currentId);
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

  return { project, activeId, activeIdRef };
}
