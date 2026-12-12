import { requireOptionalNativeModule } from 'expo-modules-core';

export interface SafDirectoryPickResult {
  treeUri: string;
  displayName: string;
  persistedAt: number;
}

export interface SafScannedDocument {
  documentUri: string;
  relativePath: string;
  displayName: string;
  mimeType: string;
  sizeBytes: number;
  lastModified: number;
}

export interface SafTextExtractionResult {
  text: string;
  truncated: boolean;
  pageCount: number | null;
  status: 'ok' | 'encrypted_pdf' | 'unsupported' | 'error';
  errorMessage: string | null;
}

interface NexusSafNativeModule {
  pickDirectory(): Promise<SafDirectoryPickResult | null>;
  releaseDirectoryPermission(treeUri: string): Promise<boolean>;
  getPersistedDirectories(): Promise<SafDirectoryPickResult[]>;
  scanDirectory(treeUri: string, maxDepth?: number): Promise<SafScannedDocument[]>;
  extractTextFromUri(
    documentUri: string,
    mimeType: string,
    maxChars?: number,
  ): Promise<SafTextExtractionResult>;
  computeUriSha256(documentUri: string): Promise<string>;
  openDocumentUri(documentUri: string, mimeType?: string | null): Promise<boolean>;
}

const nativeModule = requireOptionalNativeModule<NexusSafNativeModule>('NexusSaf');

function requireNative(): NexusSafNativeModule {
  if (!nativeModule) {
    throw new Error(
      'NexusSaf native module is unavailable. Build and install the Android Dev Client APK to enable Storage Access Framework indexing.',
    );
  }
  return nativeModule;
}

export const NexusSaf = {
  isNativeAvailable: nativeModule !== null,

  async pickDirectory(): Promise<SafDirectoryPickResult | null> {
    return requireNative().pickDirectory();
  },

  async releaseDirectoryPermission(treeUri: string): Promise<boolean> {
    return requireNative().releaseDirectoryPermission(treeUri);
  },

  async getPersistedDirectories(): Promise<SafDirectoryPickResult[]> {
    if (!nativeModule) return [];
    return nativeModule.getPersistedDirectories();
  },

  async scanDirectory(treeUri: string, maxDepth: number = 8): Promise<SafScannedDocument[]> {
    return requireNative().scanDirectory(treeUri, maxDepth);
  },

  async extractTextFromUri(
    documentUri: string,
    mimeType: string,
    maxChars: number = 100_000,
  ): Promise<SafTextExtractionResult> {
    return requireNative().extractTextFromUri(documentUri, mimeType, maxChars);
  },

  async computeUriSha256(documentUri: string): Promise<string> {
    return requireNative().computeUriSha256(documentUri);
  },

  async openDocumentUri(documentUri: string, mimeType?: string | null): Promise<boolean> {
    return requireNative().openDocumentUri(documentUri, mimeType ?? null);
  },
};

export default NexusSaf;
