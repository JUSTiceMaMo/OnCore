/** Small, dependency-free text helpers used by mock planning and scoring. */

export function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s　]+/g, '')
    .replace(/[，。！？、；：,.!?;:"'“”‘’（）()\[\]【】《》<>—\-_/\\]/g, '');
}

export function charBigrams(value: string): Set<string> {
  const normalized = normalizeText(value);
  const grams = new Set<string>();
  for (let i = 0; i < normalized.length - 1; i += 1) {
    grams.add(normalized.slice(i, i + 2));
  }
  return grams;
}

export function extractDigits(value: string): string[] {
  return value.match(/\d+(?:\.\d+)?%?/g) ?? [];
}

/** Approximate how much of each expected point is reflected in an answer. */
export function coverageOfPoints(
  expectedPoints: string[],
  answer: string,
): { ratio: number; missing: string[]; perPoint: number[] } {
  const answerGrams = charBigrams(answer);
  const answerDigits = new Set(extractDigits(answer));
  const perPoint: number[] = [];
  const missing: string[] = [];

  for (const point of expectedPoints) {
    const pointGrams = charBigrams(point);
    let overlap = 0;
    for (const gram of pointGrams) {
      if (answerGrams.has(gram)) overlap += 1;
    }
    const lexical = pointGrams.size > 0 ? overlap / pointGrams.size : 0;

    const digits = extractDigits(point);
    let numericBonus = 0;
    if (digits.length > 0) {
      const hit = digits.filter((digit) => answerDigits.has(digit)).length;
      numericBonus = hit / digits.length;
    }

    const score = digits.length > 0 ? Number((lexical * 0.65 + numericBonus * 0.35).toFixed(3)) : lexical;
    perPoint.push(score);
    if (score < 0.32) missing.push(point);
  }

  const ratio = perPoint.length > 0 ? perPoint.reduce((sum, value) => sum + value, 0) / perPoint.length : 0;
  return { ratio: Math.min(1, ratio), missing, perPoint };
}

export function truncateText(value: string, maxLength: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > maxLength ? `${flat.slice(0, maxLength)}…` : flat;
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[。！？!?；;])|\n+/)
    .map((item) => item.replace(/^[\s\-*•\d.、)]+/, '').trim())
    .filter((item) => item.length >= 12);
}

/** Finds which turn (if any) contains a quote, tolerating whitespace differences. */
export function locateQuote(
  turns: { id: string; transcript: string }[],
  quote: string,
): { turnId: string; quote: string } | null {
  const cleanQuote = quote.replace(/\s+/g, ' ').trim();
  if (!cleanQuote) return null;
  const needle = normalizeText(cleanQuote);
  if (!needle) return null;

  // Prefer an exact raw substring match first.
  for (const turn of turns) {
    if (turn.transcript.includes(cleanQuote)) {
      return { turnId: turn.id, quote: cleanQuote };
    }
  }
  // Fall back to normalized containment.
  for (const turn of turns) {
    if (normalizeText(turn.transcript).includes(needle)) {
      return { turnId: turn.id, quote: cleanQuote };
    }
  }
  return null;
}
