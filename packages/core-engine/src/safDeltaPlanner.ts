/**
 * Platform-agnostic SAF Delta Scan Planner & Text Normalizer.
 */

export interface ScannedSafEntry {
  uri: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  lastModifiedMs: number;
  relativePath: string;
}

export interface ExistingSafIndexRecord {
  itemId: string;
  safUri: string;
  byteSize: number;
  lastModifiedMs: number | null;
}

export type SafExtractStrategy = 'pdf' | 'plain' | 'metadata_only';

export interface PlannedSafFile extends ScannedSafEntry {
  extractStrategy: SafExtractStrategy;
  shouldExtractText: boolean;
}

export interface SafDeltaPlan {
  toInsert: PlannedSafFile[];
  toReindex: PlannedSafFile[];
  unchangedCount: number;
  missingUris: string[];
  skippedCount: number;
}

export const MAX_EXTRACTABLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB

const TEMP_EXTENSIONS = ['.tmp', '.crdownload', '.part', '.download', '.swp', '.bak'];

const PLAIN_TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.csv',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.py',
  '.kt',
  '.kts',
  '.java',
  '.html',
  '.htm',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.sql',
  '.sh',
  '.log',
]);

const METADATA_ONLY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.heic',
  '.svg',
  '.docx',
  '.doc',
  '.xlsx',
  '.xls',
  '.pptx',
  '.ppt',
  '.odt',
  '.epub',
]);

function getExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx === -1 ? '' : fileName.slice(idx).toLowerCase();
}

/**
 * Determines whether a scanned file should be skipped (hidden dotfiles, temp files).
 */
export function shouldSkipSafFile(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed.startsWith('.')) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  if (TEMP_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return true;
  }
  return false;
}

/**
 * Classifies a file's extraction strategy based on MIME type and extension.
 * Returns `null` if the file type is unsupported/ignored.
 */
export function classifySafFile(
  name: string,
  mimeType: string,
): SafExtractStrategy | null {
  if (shouldSkipSafFile(name)) return null;

  const mime = mimeType.toLowerCase().trim();
  const ext = getExtension(name);

  if (mime === 'application/pdf' || ext === '.pdf') {
    return 'pdf';
  }

  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    PLAIN_TEXT_EXTENSIONS.has(ext)
  ) {
    return 'plain';
  }

  if (
    mime.startsWith('image/') ||
    mime.includes('officedocument') ||
    mime === 'application/msword' ||
    mime === 'application/vnd.ms-excel' ||
    mime === 'application/vnd.ms-powerpoint' ||
    METADATA_ONLY_EXTENSIONS.has(ext)
  ) {
    return 'metadata_only';
  }

  return null;
}

/**
 * Plans an incremental delta scan by comparing scanned SAF directory entries
 * against existing indexed records keyed by `safUri`.
 */
export function planSafDelta(
  scannedEntries: readonly ScannedSafEntry[],
  existingIndexMap: ReadonlyMap<string, ExistingSafIndexRecord>,
): SafDeltaPlan {
  const toInsert: PlannedSafFile[] = [];
  const toReindex: PlannedSafFile[] = [];
  let unchangedCount = 0;
  let skippedCount = 0;

  const seenUris = new Set<string>();

  for (const entry of scannedEntries) {
    const strategy = classifySafFile(entry.name, entry.mimeType);
    if (!strategy) {
      skippedCount += 1;
      continue;
    }

    seenUris.add(entry.uri);
    const shouldExtractText =
      strategy !== 'metadata_only' && entry.sizeBytes <= MAX_EXTRACTABLE_FILE_BYTES;

    const planned: PlannedSafFile = {
      ...entry,
      extractStrategy: strategy,
      shouldExtractText,
    };

    const existing = existingIndexMap.get(entry.uri);
    if (!existing) {
      toInsert.push(planned);
      continue;
    }

    const sizeChanged = existing.byteSize !== entry.sizeBytes;
    const mtimeChanged =
      existing.lastModifiedMs == null || existing.lastModifiedMs !== entry.lastModifiedMs;

    if (sizeChanged || mtimeChanged) {
      toReindex.push(planned);
    } else {
      unchangedCount += 1;
    }
  }

  const missingUris: string[] = [];
  for (const existingUri of existingIndexMap.keys()) {
    if (!seenUris.has(existingUri)) {
      missingUris.push(existingUri);
    }
  }

  return {
    toInsert,
    toReindex,
    unchangedCount,
    missingUris,
    skippedCount,
  };
}

/**
 * Sanitizes and bounds extracted file text for SQLite + FTS5 storage.
 * Strips null bytes, normalizes line endings, collapses excessive whitespace,
 * and caps length safely at `maxChars`.
 */
export function normalizeExtractedText(
  raw: string,
  maxChars: number = 150_000,
): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/\u0000/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  return cleaned.slice(0, maxChars).trimEnd();
}
