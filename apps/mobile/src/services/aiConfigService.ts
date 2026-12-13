import {
  DEFAULT_GEMINI_MODEL,
  type AIProviderMode,
} from '@nexus/ai-core';
import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';

export type ConnectedProviderChoice = 'gemini' | 'openai_compatible';

export interface NexusAiConfig {
  mode: AIProviderMode;
  provider: ConnectedProviderChoice;
  modelId: string;
  customBaseUrl: string;
}

const CONFIG_FILE_NAME = 'nexus_ai_config.json';
const SECURE_KEY_GEMINI = 'nexus.ai.api_key.gemini.v1';
const SECURE_KEY_OPENAI = 'nexus.ai.api_key.openai_compatible.v1';

export const DEFAULT_AI_CONFIG: NexusAiConfig = {
  mode: 'offline',
  provider: 'gemini',
  modelId: DEFAULT_GEMINI_MODEL,
  customBaseUrl: 'https://openrouter.ai/api/v1',
};

function getConfigFile(): File {
  return new File(Paths.document, CONFIG_FILE_NAME);
}

function getSecureKeyName(provider: ConnectedProviderChoice): string {
  return provider === 'gemini' ? SECURE_KEY_GEMINI : SECURE_KEY_OPENAI;
}

export async function loadAiConfig(): Promise<NexusAiConfig> {
  try {
    const file = getConfigFile();
    if (!file.exists) {
      return { ...DEFAULT_AI_CONFIG };
    }
    const raw = await file.text();
    const parsed = JSON.parse(raw) as Partial<NexusAiConfig>;
    return {
      mode: parsed.mode === 'connected' ? 'connected' : 'offline',
      provider: parsed.provider === 'openai_compatible' ? 'openai_compatible' : 'gemini',
      modelId:
        typeof parsed.modelId === 'string' && parsed.modelId.trim().length > 0
          ? parsed.modelId.trim()
          : DEFAULT_GEMINI_MODEL,
      customBaseUrl:
        typeof parsed.customBaseUrl === 'string' && parsed.customBaseUrl.trim().length > 0
          ? parsed.customBaseUrl.trim()
          : DEFAULT_AI_CONFIG.customBaseUrl,
    };
  } catch {
    return { ...DEFAULT_AI_CONFIG };
  }
}

export async function saveAiConfig(patch: Partial<NexusAiConfig>): Promise<NexusAiConfig> {
  const current = await loadAiConfig();
  const next: NexusAiConfig = {
    ...current,
    ...patch,
    modelId: (patch.modelId ?? current.modelId).trim() || DEFAULT_GEMINI_MODEL,
    customBaseUrl: (patch.customBaseUrl ?? current.customBaseUrl).trim(),
  };

  const file = getConfigFile();
  file.write(JSON.stringify(next, null, 2));
  return next;
}

/**
 * Reads the BYOK API key from Android Keystore / iOS Keychain via expo-secure-store.
 * Keys are NEVER written to SQLite, logs, or portable backup ZIPs.
 */
export async function getProviderApiKey(provider: ConnectedProviderChoice): Promise<string | null> {
  try {
    const key = await SecureStore.getItemAsync(getSecureKeyName(provider));
    return key && key.trim().length > 0 ? key.trim() : null;
  } catch {
    return null;
  }
}

export async function setProviderApiKey(
  provider: ConnectedProviderChoice,
  apiKey: string,
): Promise<void> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    await clearProviderApiKey(provider);
    return;
  }
  await SecureStore.setItemAsync(getSecureKeyName(provider), trimmed);
}

export async function clearProviderApiKey(provider: ConnectedProviderChoice): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(getSecureKeyName(provider));
  } catch {
    // Ignore if already absent
  }
}
