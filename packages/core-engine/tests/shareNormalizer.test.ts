import { describe, expect, it } from 'vitest';
import { normalizeSharePayload, sanitizeFileName } from '../src/index';

describe('Share Payload Normalizer', () => {
  it('sanitizes untrusted filenames by blocking traversal, slashes, null bytes, and control chars', () => {
    expect(sanitizeFileName('../../etc/passwd\u0000.pdf')).toBe('passwd.pdf');
    expect(sanitizeFileName('C:\\Users\\Evil\\..\\report\n.txt')).toBe('report.txt');
    expect(sanitizeFileName('...')).toBe('shared-file');
    expect(sanitizeFileName('')).toBe('shared-file');
  });

  it('normalizes shared files into file drafts with sanitized names', () => {
    const drafts = normalizeSharePayload({
      text: 'Shared from WhatsApp',
      files: [
        {
          uri: 'content://media/external/file/42',
          fileName: '../Physics Chapter 3.pdf',
          mimeType: 'application/pdf',
          size: 102400,
        },
      ],
    });

    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.type).toBe('file');
    expect(drafts[0]?.title).toBe('Physics Chapter 3.pdf');
    expect(drafts[0]?.body_md).toBe('Shared from WhatsApp');
    expect(drafts[0]?.file?.safeFileName).toBe('Physics Chapter 3.pdf');
  });

  it('normalizes standalone URLs and webUrl shares into bookmarks', () => {
    const d1 = normalizeSharePayload({
      webUrl: 'https://sqlite.org/fts5.html',
      metaTitle: 'SQLite FTS5 Extension',
      text: 'https://sqlite.org/fts5.html',
    });
    expect(d1).toHaveLength(1);
    expect(d1[0]?.type).toBe('bookmark');
    expect(d1[0]?.title).toBe('SQLite FTS5 Extension');
    expect(d1[0]?.source_uri).toBe('https://sqlite.org/fts5.html');
    expect(d1[0]?.body_md).toBe('');

    const d2 = normalizeSharePayload({
      text: 'Check this out https://docs.expo.dev/modules/overview/ super useful',
    });
    expect(d2).toHaveLength(1);
    expect(d2[0]?.type).toBe('bookmark');
    expect(d2[0]?.source_uri).toBe('https://docs.expo.dev/modules/overview/');
    expect(d2[0]?.body_md).toBe('Check this out  super useful');
  });

  it('normalizes plain text shares into notes with first-line title derivation', () => {
    const drafts = normalizeSharePayload({
      text: '# Revision Checklist\nFinish optics derivations\nReview organic mechanisms',
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.type).toBe('note');
    expect(drafts[0]?.title).toBe('Revision Checklist');
    expect(drafts[0]?.body_md).toContain('Finish optics derivations');
  });
});
