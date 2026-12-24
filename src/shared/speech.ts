import type { FillerCategory, FillerSpan, SpeechTargets } from './types.js';

/**
 * Shared speech-text helpers used by both the server metrics engine and the
 * client report UI. Keep this module free of Node / DOM dependencies.
 */

export const DEFAULT_SPEECH_TARGETS: SpeechTargets = {
  speechRateMin: 180,
  speechRateMax: 260,
  pauseMaxSec: 1.5,
  pauseRatioMaxPct: 25,
  fillerRatioMaxPer100: 1.5,
  volumeStdMaxDb: 6,
  volumeRangeMaxDb: 12,
  pitchStdMinSemitones: 1.2,
};

export function resolveSpeechTargets(partial?: Partial<SpeechTargets>): SpeechTargets {
  const merged: SpeechTargets = { ...DEFAULT_SPEECH_TARGETS };
  if (!partial) return merged;
  for (const key of Object.keys(merged) as (keyof SpeechTargets)[]) {
    const value = partial[key];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      merged[key] = value;
    }
  }
  if (merged.speechRateMax <= merged.speechRateMin) {
    merged.speechRateMax = merged.speechRateMin + 40;
  }
  return merged;
}

export interface FillerDefinition {
  word: string;
  category: FillerCategory;
}

export const FILLER_DEFINITIONS: FillerDefinition[] = [
  { word: '嗯', category: 'hesitation' },
  { word: '呃', category: 'hesitation' },
  { word: '额', category: 'hesitation' },
  { word: '啊', category: 'hesitation' },
  { word: '那个', category: 'transition' },
  { word: '这个', category: 'transition' },
  { word: '然后', category: 'transition' },
  { word: '就是', category: 'transition' },
  { word: '其实', category: 'transition' },
  { word: '对吧', category: 'transition' },
  { word: '说实话', category: 'phrase' },
  { word: '怎么说呢', category: 'phrase' },
];

export const FILLER_CATEGORY_LABEL: Record<FillerCategory, string> = {
  hesitation: '迟疑音',
  transition: '填充连接词',
  phrase: '口头禅短语',
};

export const FILLER_WORDS = FILLER_DEFINITIONS.map((item) => item.word);

const FILLERS_LONGEST_FIRST = [...FILLER_DEFINITIONS].sort(
  (a, b) => b.word.length - a.word.length || a.word.localeCompare(b.word),
);

export interface FillerScanResult {
  spans: FillerSpan[];
  words: Record<string, number>;
  count: number;
  categories: Record<FillerCategory, number>;
}

/** Longest-first, non-overlapping rule matching. Offsets refer to `text` directly. */
export function scanFillers(text: string): FillerScanResult {
  const spans: FillerSpan[] = [];
  const words: Record<string, number> = {};
  const categories: Record<FillerCategory, number> = { hesitation: 0, transition: 0, phrase: 0 };
  let index = 0;
  while (index < text.length) {
    const match = FILLERS_LONGEST_FIRST.find((item) => text.startsWith(item.word, index));
    if (match) {
      spans.push({
        start: index,
        end: index + match.word.length,
        word: match.word,
        category: match.category,
      });
      words[match.word] = (words[match.word] ?? 0) + 1;
      categories[match.category] += 1;
      index += match.word.length;
    } else {
      index += 1;
    }
  }
  return { spans, words, count: spans.length, categories };
}

const CJK_RANGE = /[㐀-鿿豈-﫿]/g;
const LATIN_TOKEN = /[A-Za-z0-9]+(?:[.'’-][A-Za-z0-9]+)*/g;

/**
 * Approximate spoken units: every CJK character counts as one, every Latin
 * number/word counts as one token. Punctuation and whitespace are ignored.
 */
export function countSpeechUnits(text: string): number {
  if (!text) return 0;
  const cjk = text.match(CJK_RANGE)?.length ?? 0;
  const latin = text.replace(CJK_RANGE, ' ').match(LATIN_TOKEN)?.length ?? 0;
  return cjk + latin;
}

export function nonWhitespaceLength(text: string): number {
  return text.replace(/\s+/g, '').length;
}
