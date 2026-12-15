export type StructuredSearchMediaType = 'video' | 'photo' | 'screenshot' | 'receipt';

export interface ParsedStructuredSearchQuery {
  persons: string[];
  places: string[];
  types: StructuredSearchMediaType[];
  years: number[];
  freeText: string;
  hasStructuredFilters: boolean;
}

export function parseStructuredSearchQuery(rawQuery: string): ParsedStructuredSearchQuery {
  const persons: string[] = [];
  const places: string[] = [];
  const types: StructuredSearchMediaType[] = [];
  const years: number[] = [];
  const freeTokens: string[] = [];

  const tokens = rawQuery.trim().match(/(?:"[^"]*"|'[^']*'|\S)+/g) ?? [];
  for (const token of tokens) {
    const match = token.match(/^(person|place|type|year):(.*)$/i);
    if (!match) {
      freeTokens.push(token);
      continue;
    }

    const key = match[1].toLowerCase();
    let val = match[2].trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1).trim();
    }

    if (val.length === 0) {
      continue;
    }

    if (key === 'person') {
      persons.push(val);
      continue;
    }
    if (key === 'place') {
      places.push(val);
      continue;
    }
    if (key === 'type') {
      const lower = val.toLowerCase();
      const normalized: StructuredSearchMediaType | null =
        lower === 'video' || lower === 'videos'
          ? 'video'
          : lower === 'photo' || lower === 'photos'
            ? 'photo'
            : lower === 'screenshot' || lower === 'screenshots'
              ? 'screenshot'
              : lower === 'receipt' || lower === 'receipts'
                ? 'receipt'
                : null;
      if (normalized) {
        if (!types.includes(normalized)) types.push(normalized);
        continue;
      }
    }
    if (key === 'year' && /^\d{4}$/.test(val)) {
      const yr = Number(val);
      if (!years.includes(yr)) years.push(yr);
      continue;
    }

    freeTokens.push(token);
  }

  const freeText = freeTokens.join(' ').trim();
  const hasStructuredFilters =
    persons.length > 0 || places.length > 0 || types.length > 0 || years.length > 0;

  return { persons, places, types, years, freeText, hasStructuredFilters };
}
