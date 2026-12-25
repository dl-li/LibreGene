import { describe, expect, it } from 'vitest';
import { featureScrollbarGeometry, scrollTopForFeatureRatio } from '../components/FeatureScrollbar';

describe('FeatureScrollbar geometry', () => {
  it('keeps the thumb inside the track at the true document bottom', () => {
    const viewportLen = 200;
    const scrollLen = 1000;
    const documentRange = scrollLen - viewportLen;
    const barLen = 400;
    const geometry = featureScrollbarGeometry(documentRange, viewportLen, scrollLen, barLen);

    expect(geometry.thumbPos).toBe(barLen - geometry.thumbLen);
    expect(scrollTopForFeatureRatio(1, documentRange)).toBe(documentRange);
  });

  it('clamps the thumb at both ends of the usable scroll range', () => {
    const top = featureScrollbarGeometry(0, 200, 1000, 400);
    const bottom = featureScrollbarGeometry(5000, 200, 1000, 400);
    expect(top.thumbPos).toBe(0);
    expect(bottom.thumbPos).toBe(400 - bottom.thumbLen);
  });

  it('caps the thumb length for very short tracks', () => {
    const geometry = featureScrollbarGeometry(100, 200, 1000, 16);
    expect(geometry.thumbLen).toBe(16);
    expect(geometry.thumbPos).toBe(0);
  });

  it('scales the top content offset with the editor font size', () => {
    const documentRange = 800;
    expect(scrollTopForFeatureRatio(0, documentRange, 90)).toBe(90);
    expect(scrollTopForFeatureRatio(1, documentRange, 90)).toBe(documentRange);
    const geometry = featureScrollbarGeometry(90, 200, 1000, 400, 90);
    expect(geometry.thumbPos).toBe(0);
  });
});
