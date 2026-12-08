import { parseSequenceSvg } from '../sequence';
import type { TranslationSettings } from '../types';
import { readSvg } from './utils';

export const parseSequenceSource = (
  source: string,
  settings: TranslationSettings,
  dom?: Document,
) => {
  const svg = readSvg(source, dom);
  if (!svg) throw new Error('Mermaid did not return an SVG.');
  return parseSequenceSvg(svg, settings);
};
