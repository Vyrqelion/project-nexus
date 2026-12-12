import { describe, expect, it } from 'vitest';
import {
  MAX_EXTRACTABLE_FILE_BYTES,
  classifySafFile,
  normalizeExtractedText,
  planSafDelta,
  type ExistingSafIndexRecord,
  type ScannedSafEntry,
} from '../src/index';

describe('SAF Delta Scan Planner & Text Normalizer', () => {
  it('classifies PDFs, plain text/code, metadata-only files, and skips hidden/temp files', () => {
    expect(classifySafFile('notes.pdf', 'application/pdf')).toBe('pdf');
    expect(classifySafFile('README.md', 'text/markdown')).toBe('plain');
    expect(classifySafFile('schema.ts', 'application/octet-stream')).toBe('plain');
    expect(classifySafFile('diagram.png', 'image/png')).toBe('metadata_only');
    expect(classifySafFile('report.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('metadata_only');
    expect(classifySafFile('.DS_Store', 'application/octet-stream')).toBeNull();
    expect(classifySafFile('download.pdf.crdownload', 'application/octet-stream')).toBeNull();
    expect(classifySafFile('scratch.tmp', 'text/plain')).toBeNull();
  });

  it('computes toInsert, toReindex, unchangedCount, missingUris, and guards >25MB extraction', () => {
    const existing = new Map<string, ExistingSafIndexRecord>([
      [
        'uri://unchanged',
        { itemId: 'i1', safUri: 'uri://unchanged', byteSize: 500, lastModifiedMs: 1000 },
      ],
      [
        'uri://modified',
        { itemId: 'i2', safUri: 'uri://modified', byteSize: 500, lastModifiedMs: 1000 },
      ],
      [
        'uri://deleted-externally',
        { itemId: 'i3', safUri: 'uri://deleted-externally', byteSize: 200, lastModifiedMs: 900 },
      ],
    ]);

    const scanned: ScannedSafEntry[] = [
      {
        uri: 'uri://unchanged',
        name: 'same.md',
        mimeType: 'text/markdown',
        sizeBytes: 500,
        lastModifiedMs: 1000,
        relativePath: 'same.md',
      },
      {
        uri: 'uri://modified',
        name: 'updated.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 650,
        lastModifiedMs: 2000,
        relativePath: 'updated.pdf',
      },
      {
        uri: 'uri://huge-pdf',
        name: 'textbook.pdf',
        mimeType: 'application/pdf',
        sizeBytes: MAX_EXTRACTABLE_FILE_BYTES + 1024,
        lastModifiedMs: 3000,
        relativePath: 'textbook.pdf',
      },
      {
        uri: 'uri://hidden',
        name: '.hidden.txt',
        mimeType: 'text/plain',
        sizeBytes: 10,
        lastModifiedMs: 100,
        relativePath: '.hidden.txt',
      },
    ];

    const plan = planSafDelta(scanned, existing);
    expect(plan.unchangedCount).toBe(1);
    expect(plan.skippedCount).toBe(1);
    expect(plan.toReindex).toHaveLength(1);
    expect(plan.toReindex[0]?.uri).toBe('uri://modified');
    expect(plan.toReindex[0]?.shouldExtractText).toBe(true);
    expect(plan.toInsert).toHaveLength(1);
    expect(plan.toInsert[0]?.uri).toBe('uri://huge-pdf');
    expect(plan.toInsert[0]?.shouldExtractText).toBe(false);
    expect(plan.missingUris).toEqual(['uri://deleted-externally']);
  });

  it('normalizes extracted text by stripping null bytes, collapsing whitespace, and capping length', () => {
    const raw = 'Hello\u0000   world\r\n\r\n\r\n\r\nSecond\t\tline   ';
    expect(normalizeExtractedText(raw)).toBe('Hello world\n\nSecond line');
    expect(normalizeExtractedText('abcdefghij', 5)).toBe('abcde');
  });
});
