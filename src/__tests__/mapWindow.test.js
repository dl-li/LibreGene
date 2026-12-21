import { describe, expect, it } from 'vitest';
import { mapDataFromUpdate, mapProjectName } from '../MapWindow';

describe('map window project state', () => {
  it('uses the project name and falls back to the file stem', () => {
    expect(mapProjectName({ name: 'Working copy' }, '/tmp/vector.gbk')).toBe('Working copy');
    expect(mapProjectName({ name: '/tmp/vector.gbk' }, '/tmp/vector.gbk')).toBe('vector');
    expect(mapProjectName(null, 'C:\\sequences\\vector.libregene.gbk')).toBe('vector');
    expect(mapProjectName(null, '/tmp/protein.libregene.gpt')).toBe('protein');
  });

  it('reads only the current sequence project from project broadcasts', () => {
    const active = { sequence: 'ACGT' };
    const inactive = { sequence: 'TTTT' };
    expect(mapDataFromUpdate({ activeId: 'a', data: active }, 'a')).toBe(active);
    expect(mapDataFromUpdate({ activeId: 'b', data: inactive }, 'a')).toBeNull();
    expect(mapDataFromUpdate({ projectData: { a: active } }, 'a')).toBe(active);
    expect(mapDataFromUpdate({ projectData: { b: inactive } }, 'a')).toBeNull();
    expect(mapDataFromUpdate({ activeId: 'a', data: { msaRows: [] } }, 'a')).toBeNull();
  });
});
