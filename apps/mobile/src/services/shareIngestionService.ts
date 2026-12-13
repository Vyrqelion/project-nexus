import { emitMobileAutomationEvent } from './automationRuntime';
import {
  normalizeSharePayload,
  sanitizeFileName,
  type NormalizedShareDraft,
} from '@nexus/core-engine';
import { ulid, type Item } from '@nexus/core-schema';
import * as Crypto from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import type { ShareIntent } from 'expo-share-intent';
import type { NexusEngine } from '../db/nexusClient';

export const ATTACHMENTS_DIR_NAME = 'nexus-attachments';

export interface PreparedShareDraft {
  normalized: NormalizedShareDraft;
  resolvedTitle: string;
  sha256: string | null;
  fileSizeBytes: number;
  duplicateOf: Item | null;
}

export interface CommitShareOverrides {
  title: string;
  body_md: string;
  contextIds: string[];
  tags: string[];
}

export function ensureAttachmentsDirectory(): Directory {
  const dir = new Directory(Paths.document, ATTACHMENTS_DIR_NAME);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Best-effort 3-second HTML `<title>` fetch for shared URLs.
 * Silently returns `null` when offline, non-HTML, or timed out.
 */
export async function fetchUrlTitleBestEffort(
  url: string,
  timeoutMs: number = 3000,
): Promise<string | null> {
  if (!/^https?:\/\//i.test(url)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
      },
    });
    if (!response.ok) return null;

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType && !/text\/html|application\/xhtml/i.test(contentType)) {
      return null;
    }

    const html = (await response.text()).slice(0, 65536);
    const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!match?.[1]) return null;

    const cleaned = decodeHtmlEntities(match[1]);
    return cleaned.length > 0 ? cleaned.slice(0, 140) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function computeFileSha256(uri: string): Promise<{ sha256: string | null; size: number }> {
  try {
    const file = new File(uri);
    const info = file.info();
    const size = typeof info.size === 'number' ? info.size : 0;

    if (typeof file.digest === 'function') {
      const hex = await file.digest('SHA-256');
      return { sha256: hex.toLowerCase(), size };
    }

    const bytes = await file.bytes();
    const digestBuf = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
    const hex = Array.from(new Uint8Array(digestBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return { sha256: hex, size: size || bytes.byteLength };
  } catch {
    return { sha256: null, size: 0 };
  }
}

/**
 * Normalizes an incoming `expo-share-intent` payload, computes file hashes, checks for
 * existing duplicates by SHA-256, and optionally enriches bookmark titles offline-safely.
 */
export async function prepareShareDrafts(
  engine: NexusEngine,
  shareIntent: ShareIntent,
): Promise<PreparedShareDraft[]> {
  const normalizedList = normalizeSharePayload({
    text: shareIntent.text ?? null,
    webUrl: shareIntent.webUrl ?? null,
    metaTitle: shareIntent.meta?.title ?? null,
    files:
      shareIntent.files?.map((f) => ({
        uri: f.path,
        fileName: f.fileName,
        mimeType: f.mimeType,
        size: f.size,
      })) ?? null,
  });

  const prepared: PreparedShareDraft[] = [];

  for (const draft of normalizedList) {
    let resolvedTitle = draft.title;
    let sha256: string | null = null;
    let fileSizeBytes = draft.file?.size ?? 0;
    let duplicateOf: Item | null = null;

    if (draft.type === 'bookmark' && draft.source_uri && !shareIntent.meta?.title) {
      const fetched = await fetchUrlTitleBestEffort(draft.source_uri, 3000);
      if (fetched) {
        resolvedTitle = fetched;
      }
    }

    if (draft.file) {
      const hashResult = await computeFileSha256(draft.file.uri);
      sha256 = hashResult.sha256;
      if (hashResult.size > 0) {
        fileSizeBytes = hashResult.size;
      }
      if (sha256) {
        duplicateOf = await engine.repos.items.findByContentHash(sha256);
      }
    } else if (draft.type === 'bookmark' && draft.source_uri) {
      const urlHash = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        draft.source_uri.trim().toLowerCase(),
      );
      sha256 = urlHash.toLowerCase();
      duplicateOf = await engine.repos.items.findByContentHash(sha256);
    }

    prepared.push({
      normalized: draft,
      resolvedTitle,
      sha256,
      fileSizeBytes,
      duplicateOf,
    });
  }

  return prepared;
}

/**
 * Copies any shared file into persistent app storage (`nexus-attachments/`) and
 * persists the Item, ItemAttachment, Context links, and optional `duplicate_of` edge.
 */
export async function commitShareDrafts(
  engine: NexusEngine,
  drafts: readonly PreparedShareDraft[],
  primaryOverrides: CommitShareOverrides,
): Promise<Item[]> {
  const createdItems: Item[] = [];
  const attachmentsDir = ensureAttachmentsDirectory();

  for (let i = 0; i < drafts.length; i += 1) {
    const entry = drafts[i];
    if (!entry) continue;

    const isPrimary = i === 0;
    const title = isPrimary ? primaryOverrides.title.trim() || entry.resolvedTitle : entry.resolvedTitle;
    const bodyMd = isPrimary ? primaryOverrides.body_md : entry.normalized.body_md;
    const tags = primaryOverrides.tags;

    let copiedLocalPath: string | null = null;
    let byteSize = entry.fileSizeBytes;

    if (entry.normalized.file) {
      const safeName = sanitizeFileName(entry.normalized.file.safeFileName, 'shared-file');
      const targetName = `${ulid()}-${safeName}`;
      const destination = new File(attachmentsDir, targetName);
      const source = new File(entry.normalized.file.uri);

      try {
        await source.copy(destination);
        copiedLocalPath = destination.uri;
        const info = destination.info();
        if (typeof info.size === 'number' && info.size > 0) {
          byteSize = info.size;
        }
      } catch {
        // Fallback: copy via raw bytes if direct copy across content:// fails
        const bytes = await source.bytes();
        destination.create({ intermediates: true, overwrite: true });
        await destination.write(bytes);
        copiedLocalPath = destination.uri;
        byteSize = bytes.byteLength;
      }
    }

    const created = await engine.repos.items.create({
      type: entry.normalized.type,
      title,
      body_md: bodyMd,
      source_uri: copiedLocalPath ?? entry.normalized.source_uri,
      source_app: 'android_share_sheet',
      mime_type: entry.normalized.mime_type,
      content_hash: entry.sha256,
      status: 'inbox',
      tags,
    });

    if (copiedLocalPath) {
      await engine.repos.items.upsertAttachment({
        item_id: created.id,
        local_path: copiedLocalPath,
        saf_uri: null,
        byte_size: byteSize,
        sha256: entry.sha256,
        ocr_status: 'none',
      });
    }

    for (const contextId of primaryOverrides.contextIds) {
      await engine.repos.edges.link({ from_id: created.id, to_id: contextId, relation_type: 'in_context', created_by: 'user' });
    }

    if (entry.duplicateOf && entry.duplicateOf.id !== created.id) {
      await engine.repos.edges.link({
        from_id: created.id,
        to_id: entry.duplicateOf.id,
        relation_type: 'duplicate_of',
        created_by: 'system',
      });
    }

    createdItems.push(created);
    emitMobileAutomationEvent({
      type: 'share.received',
      itemId: created.id,
      itemType: created.type,
      meta: { origin: 'user', depth: 0 },
    });
  }

  return createdItems;
}
