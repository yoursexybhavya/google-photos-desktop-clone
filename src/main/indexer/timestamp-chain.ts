export interface RawDateFields {
  dateTimeOriginal?: string;
  offsetTimeOriginal?: string;
  dateTimeDigitized?: string;
  offsetTimeDigitized?: string;
  modifyDate?: string;
  quicktimeCreationDate?: string;
}

export interface TimestampResolution {
  captureTsUtc: number | null;
  tzOffsetSec: number | null;
  dateSource:
    | 'exif_dto'
    | 'exif_digitized'
    | 'quicktime'
    | 'takeout_json'
    | 'exif_modify'
    | 'filename'
    | 'undated'
    | 'fs_mtime_optin';
  dateConfidence: number;
}

const EXCLUDED_MTIME_ANCESTORS = /^(undated|screenshots|documents|downloads.*)$/i;
const MIN_VALID_MTIME_MS = Date.UTC(1980, 0, 1);

function parseOffsetSec(offsetStr?: string): number | null {
  if (!offsetStr) return null;
  const s = offsetStr.trim().toUpperCase();
  if (s === 'Z') return 0;
  const match = s.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (!match) return null;
  const sign = match[1] === '-' ? -1 : 1;
  const hh = Number(match[2]);
  const mm = Number(match[3]);
  if (hh > 14 || mm > 59) return null;
  return sign * (hh * 3600 + mm * 60);
}

function parseExifOrIsoDate(raw?: string, offsetOverride?: string): { tsUtc: number; tzOffsetSec: number | null } | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  if (!cleaned || cleaned.startsWith('0000:00:00')) return null;

  // Match EXIF "YYYY:MM:DD HH:MM:SS" or ISO "YYYY-MM-DDTHH:MM:SS(.sss)?(Z|+HH:MM|+HHMM)?"
  const m = cleaned.match(
    /^(\d{4})[:-](\d{2})[:-](\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:\s*(Z|[+-]\d{2}:?\d{2}))?$/i
  );
  if (!m) return null;

  const [, y, mo, d, h, mi, s, embeddedTz] = m;
  const year = Number(y);
  if (year < 1970 || year > 2100) return null;

  const tzOffsetSec = parseOffsetSec(offsetOverride) ?? parseOffsetSec(embeddedTz);
  if (tzOffsetSec !== null) {
    const utcMs = Date.UTC(year, Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)) - tzOffsetSec * 1000;
    return Number.isFinite(utcMs) ? { tsUtc: utcMs, tzOffsetSec } : null;
  }

  // No timezone tag: interpret in local wall clock and record local offset
  const localDate = new Date(year, Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (!Number.isFinite(localDate.getTime())) return null;
  return { tsUtc: localDate.getTime(), tzOffsetSec: -localDate.getTimezoneOffset() * 60 };
}

function parseFilenameOrFolderDate(relativePath: string, filename: string): number | null {
  const segments = relativePath.split('/').filter(Boolean);
  const inUndatedFolder = segments.some((seg) => /^undated$/i.test(seg));

  // Strong explicit filename patterns (IMG_YYYYMMDD_HHMMSS, Screenshot YYYY-MM-DD at HH.MM.SS)
  const dtMatch = filename.match(/(?:^|[^0-9a-f])(19\d{2}|20[0-3]\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])[-_ T.]+([01]\d|2[0-3])[._:-]?([0-5]\d)[._:-]?([0-5]\d)(?=$|[^0-9a-f])/i);
  if (dtMatch) {
    const [, y, mo, d, h, mi, s] = dtMatch;
    return new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)).getTime();
  }

  if (inUndatedFolder) return null;

  // Date-only event folder heuristic when not inside Undated/
  for (let i = segments.length - 2; i >= 0; i--) {
    const folderMatch = segments[i].match(/\b(19\d{2}|20[0-3]\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/);
    if (folderMatch) {
      const [, y, mo, d] = folderMatch;
      return new Date(Number(y), Number(mo) - 1, Number(d), 12, 0, 0).getTime();
    }
  }
  return null;
}

/**
 * 7-step capture timestamp resolution chain.
 * fs_mtime_ns is NEVER automatically promoted to capture_ts_utc unless inferFromFsMtime=true
 * and no ancestor folder matches Undated/Screenshots/Documents/Downloads*.
 */
export function resolveCaptureTimestamp(input: {
  rawDates: RawDateFields;
  takeoutTsUtc: number | null;
  relativePath: string;
  filename: string;
  fsMtimeNs: number;
  inferFromFsMtime?: boolean;
}): TimestampResolution {
  const dto = parseExifOrIsoDate(input.rawDates.dateTimeOriginal, input.rawDates.offsetTimeOriginal);
  if (dto) {
    return { captureTsUtc: dto.tsUtc, tzOffsetSec: dto.tzOffsetSec, dateSource: 'exif_dto', dateConfidence: 1.0 };
  }

  const dtd = parseExifOrIsoDate(input.rawDates.dateTimeDigitized, input.rawDates.offsetTimeDigitized);
  if (dtd) {
    return { captureTsUtc: dtd.tsUtc, tzOffsetSec: dtd.tzOffsetSec, dateSource: 'exif_digitized', dateConfidence: 0.9 };
  }

  const qt = parseExifOrIsoDate(input.rawDates.quicktimeCreationDate);
  if (qt) {
    return { captureTsUtc: qt.tsUtc, tzOffsetSec: qt.tzOffsetSec, dateSource: 'quicktime', dateConfidence: 0.9 };
  }

  if (input.takeoutTsUtc !== null && Number.isFinite(input.takeoutTsUtc)) {
    return { captureTsUtc: input.takeoutTsUtc, tzOffsetSec: null, dateSource: 'takeout_json', dateConfidence: 0.85 };
  }

  const mod = parseExifOrIsoDate(input.rawDates.modifyDate);
  if (mod) {
    return { captureTsUtc: mod.tsUtc, tzOffsetSec: mod.tzOffsetSec, dateSource: 'exif_modify', dateConfidence: 0.6 };
  }

  const fromName = parseFilenameOrFolderDate(input.relativePath, input.filename);
  if (fromName !== null) {
    return { captureTsUtc: fromName, tzOffsetSec: null, dateSource: 'filename', dateConfidence: 0.4 };
  }

  if (input.inferFromFsMtime) {
    const fsMtimeMs = Math.floor(input.fsMtimeNs / 1_000_000);
    const segments = input.relativePath.split('/').slice(0, -1);
    const hasExcludedAncestor = segments.some((seg) => EXCLUDED_MTIME_ANCESTORS.test(seg));
    if (fsMtimeMs > MIN_VALID_MTIME_MS && !hasExcludedAncestor) {
      return { captureTsUtc: fsMtimeMs, tzOffsetSec: null, dateSource: 'fs_mtime_optin', dateConfidence: 0.2 };
    }
  }

  return { captureTsUtc: null, tzOffsetSec: null, dateSource: 'undated', dateConfidence: 0.0 };
}
