import type { ItemType } from '@nexus/core-schema';

export interface IncomingSharedFile {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
  size?: number | null;
}

export interface IncomingSharePayload {
  text?: string | null;
  webUrl?: string | null;
  metaTitle?: string | null;
  files?: readonly IncomingSharedFile[] | null;
}

export interface NormalizedShareDraft {
  type: Extract<ItemType, 'file' | 'bookmark' | 'note'>;
  title: string;
  body_md: string;
  source_uri: string | null;
  mime_type: string | null;
  file?: {
    uri: string;
    safeFileName: string;
    mimeType: string;
    size: number;
  };
}

/**
 * Sanitizes an untrusted filename by blocking path traversal (`../`), slashes,
 * null bytes, and ASCII control characters.
 */
export function sanitizeFileName(rawName: string | null | undefined, fallback: string = 'shared-file'): string {
  if (!rawName) return fallback;
  // Strip null bytes and control chars
  let cleaned = rawName.replace(/[\u0000-\u001f\u007f]/g, '');
  // Take only the basename after any forward or backslash
  cleaned = cleaned.split(/[\\/]/).pop() ?? '';
  // Remove traversal sequences and leading dots
  cleaned = cleaned.replace(/\.\.+/g, '.').replace(/^\.+/, '').trim();
  // Replace remaining unsafe chars
  cleaned = cleaned.replace(/[<>:"|?*]/g, '_').trim();

  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  return cleaned.slice(0, 180);
}

const STANDALONE_URL_REGEX = /^https?:\/\/[^\s]+$/i;
const INLINE_URL_REGEX = /(https?:\/\/[^\s]+)/i;

function deriveTitleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, '');
    const pathPart = parsed.pathname.replace(/\/+$/, '');
    if (pathPart && pathPart !== '/') {
      const lastSeg = decodeURIComponent(pathPart.split('/').pop() ?? '').slice(0, 60);
      return lastSeg ? `${host} — ${lastSeg}` : host;
    }
    return host;
  } catch {
    return url.slice(0, 80);
  }
}

function deriveTitleFromText(text: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find((line) => line.length > 0);
  if (!firstLine) return 'Shared Note';
  return firstLine.length > 96 ? `${firstLine.slice(0, 93).trimEnd()}...` : firstLine;
}

/**
 * Classifies an incoming Android/Desktop share payload into normalized NEXUS item drafts.
 */
export function normalizeSharePayload(payload: IncomingSharePayload): NormalizedShareDraft[] {
  const drafts: NormalizedShareDraft[] = [];
  const files = payload.files?.filter((f) => Boolean(f?.uri)) ?? [];

  if (files.length > 0) {
    const extraText = payload.text?.trim() ?? '';
    for (const file of files) {
      const safeFileName = sanitizeFileName(file.fileName, 'shared-file');
      const mimeType = file.mimeType?.trim() || 'application/octet-stream';
      drafts.push({
        type: 'file',
        title: safeFileName,
        body_md: extraText,
        source_uri: file.uri,
        mime_type: mimeType,
        file: {
          uri: file.uri,
          safeFileName,
          mimeType,
          size: Math.max(0, Number(file.size ?? 0)),
        },
      });
    }
    return drafts;
  }

  const rawText = payload.text?.trim() ?? '';
  const explicitUrl = payload.webUrl?.trim() ?? '';
  let detectedUrl: string | null = explicitUrl || null;
  let remainingText = rawText;

  if (!detectedUrl && rawText) {
    if (STANDALONE_URL_REGEX.test(rawText)) {
      detectedUrl = rawText;
      remainingText = '';
    } else {
      const match = INLINE_URL_REGEX.exec(rawText);
      if (match?.[1]) {
        detectedUrl = match[1];
        remainingText = rawText.replace(match[1], '').trim();
      }
    }
  } else if (detectedUrl && remainingText === detectedUrl) {
    remainingText = '';
  }

  if (detectedUrl) {
    const title = payload.metaTitle?.trim() || deriveTitleFromUrl(detectedUrl);
    drafts.push({
      type: 'bookmark',
      title,
      body_md: remainingText,
      source_uri: detectedUrl,
      mime_type: 'text/uri-list',
    });
    return drafts;
  }

  if (rawText) {
    drafts.push({
      type: 'note',
      title: payload.metaTitle?.trim() || deriveTitleFromText(rawText),
      body_md: rawText,
      source_uri: null,
      mime_type: 'text/markdown',
    });
  }

  return drafts;
}
