import { describe, expect, it } from 'vitest';
import { projectDataFromUpdate, windowProjectName } from '../useWindowProject';

describe('independent window project state', () => {
  it('uses the project name and falls back to the file stem', () => {
    expect(windowProjectName({ name: 'Working copy' }, '/tmp/vector.gbk')).toBe('Working copy');
    expect(windowProjectName({ name: '/tmp/vector.gbk' }, '/tmp/vector.gbk')).toBe('vector');
    expect(windowProjectName(null, 'C:\\sequences\\vector.libregene.gbk')).toBe('vector');
    expect(windowProjectName(null, '/tmp/protein.libregene.gpt')).toBe('protein');
  });

  it('reads only the current sequence project from project broadcasts', () => {
    const active = { sequence: 'ACGT' };
    const inactive = { sequence: 'TTTT' };
    expect(projectDataFromUpdate({ activeId: 'a', data: active }, 'a')).toBe(active);
    expect(projectDataFromUpdate({ activeId: 'b', data: inactive }, 'a')).toBeNull();
    expect(projectDataFromUpdate({ projectData: { a: active } }, 'a')).toBe(active);
    expect(projectDataFromUpdate({ projectData: { b: inactive } }, 'a')).toBeNull();
    expect(projectDataFromUpdate({ activeId: 'a', data: { msaRows: [] } }, 'a')).toBeNull();
  });
});
