import {
  askNexus,
  DEFAULT_GEMINI_MODEL,
  extractTasksAndTags,
  GeminiProvider,
  OfflineDeterministicProvider,
  OpenAiCompatibleProvider,
  summarizeContext,
  summarizeItem,
  type AIProviderAdapter,
  type GroundedWorkflowResult,
  type ProviderConnectionResult,
} from '@nexus/ai-core';
import type { NexusRepositories } from '@nexus/core-schema';
import { invoke } from '@tauri-apps/api/core';

export type ConnectedProviderChoice = 'gemini' | 'openai_compatible';

export interface CompanionAiConfig {
  mode: 'offline' | 'connected';
  provider: ConnectedProviderChoice;
  geminiModel: string;
  openAiBaseUrl: string;
  openAiModel: string;
}

const CONFIG_STORAGE_KEY = 'nexus.companion.ai_config.v1';

const DEFAULT_CONFIG: CompanionAiConfig = {
  mode: 'offline',
  provider: 'gemini',
  geminiModel: DEFAULT_GEMINI_MODEL,
  openAiBaseUrl: 'http://127.0.0.1:11434',
  openAiModel: 'llama3.2',
};

function apiKeySecretName(provider: ConnectedProviderChoice): string {
  return `companion.ai.api_key.${provider}.v1`;
}

export function loadCompanionAiConfig(): CompanionAiConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<CompanionAiConfig>;
    return {
      mode: parsed.mode === 'connected' ? 'connected' : 'offline',
      provider: parsed.provider === 'openai_compatible' ? 'openai_compatible' : 'gemini',
      geminiModel: parsed.geminiModel?.trim() || DEFAULT_GEMINI_MODEL,
      openAiBaseUrl: parsed.openAiBaseUrl?.trim() || DEFAULT_CONFIG.openAiBaseUrl,
      openAiModel: parsed.openAiModel?.trim() || DEFAULT_CONFIG.openAiModel,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveCompanionAiConfig(config: CompanionAiConfig): void {
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
}

export async function getCompanionApiKey(
  provider: ConnectedProviderChoice,
): Promise<string | null> {
  return invoke<string | null>('nexus_secret_get', { key: apiKeySecretName(provider) });
}

export async function setCompanionApiKey(
  provider: ConnectedProviderChoice,
  apiKey: string,
): Promise<void> {
  await invoke<void>('nexus_secret_set', {
    key: apiKeySecretName(provider),
    value: apiKey.trim(),
  });
}

export async function clearCompanionApiKey(provider: ConnectedProviderChoice): Promise<void> {
  await invoke<void>('nexus_secret_delete', { key: apiKeySecretName(provider) });
}

export async function buildCompanionProvider(
  overrideConfig?: CompanionAiConfig,
): Promise<AIProviderAdapter> {
  const cfg = overrideConfig ?? loadCompanionAiConfig();
  if (cfg.mode === 'offline') {
    return new OfflineDeterministicProvider();
  }
  const apiKey = (await getCompanionApiKey(cfg.provider)) ?? '';
  if (cfg.provider === 'gemini') {
    if (!apiKey) return new OfflineDeterministicProvider();
    return new GeminiProvider({ apiKey, modelId: cfg.geminiModel });
  }
  return new OpenAiCompatibleProvider({
    baseUrl: cfg.openAiBaseUrl,
    modelId: cfg.openAiModel,
    apiKey: apiKey || undefined,
  });
}

export async function testCompanionProviderConnection(
  config: CompanionAiConfig,
): Promise<ProviderConnectionResult> {
  const provider = await buildCompanionProvider(config);
  return provider.testConnection();
}

export async function runAskNexus(
  repos: NexusRepositories,
  question: string,
): Promise<GroundedWorkflowResult> {
  const provider = await buildCompanionProvider();
  return askNexus({ repos, provider }, question);
}

export async function runSummarizeItem(
  repos: NexusRepositories,
  itemId: string,
): Promise<GroundedWorkflowResult> {
  const provider = await buildCompanionProvider();
  return summarizeItem({ repos, provider }, itemId);
}

export async function runSummarizeContext(
  repos: NexusRepositories,
  contextId: string,
): Promise<GroundedWorkflowResult> {
  const provider = await buildCompanionProvider();
  return summarizeContext({ repos, provider }, contextId);
}

export async function runExtractTasksAndTags(
  repos: NexusRepositories,
  itemId: string,
): Promise<GroundedWorkflowResult> {
  const provider = await buildCompanionProvider();
  return extractTasksAndTags({ repos, provider }, itemId);
}
