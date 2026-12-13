import {
  DEFAULT_GEMINI_MODEL,
  GEMINI_PRESET_MODELS,
  type ProviderConnectionResult,
} from '@nexus/ai-core';
import type { AiAuditLogEntry, AiMemory } from '@nexus/core-schema';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  KeyRound,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  clearProviderApiKey,
  getProviderApiKey,
  loadAiConfig,
  saveAiConfig,
  setProviderApiKey,
  type ConnectedProviderChoice,
  type NexusAiConfig,
} from '../services/aiConfigService';
import { testActiveProviderConnection } from '../services/aiRuntimeService';
import { useNexusStore } from '../store/useNexusStore';
import { theme } from '../theme';
import { triggerHapticLight, triggerHapticSuccess } from '../utils/formatters';

export const AI_AUDIT_QUERY_KEY = ['nexus', 'ai-audit-log'] as const;
const AI_MEMORIES_SUMMARY_KEY = ['nexus', 'ai-memories-summary'] as const;

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function IntelligenceSettingsCard() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const engine = useNexusStore((s) => s.engine);

  const [config, setConfig] = useState<NexusAiConfig | null>(null);
  const [hasStoredKey, setHasStoredKey] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [keyStatusMsg, setKeyStatusMsg] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ProviderConnectionResult | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const loaded = await loadAiConfig();
      const existingKey = await getProviderApiKey(loaded.provider);
      if (!mounted) return;
      setConfig(loaded);
      setHasStoredKey(Boolean(existingKey));
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const memoriesQuery = useQuery<AiMemory[]>({
    queryKey: AI_MEMORIES_SUMMARY_KEY,
    queryFn: async () => (engine ? engine.repos.memories.list({ limit: 200 }) : []),
    enabled: Boolean(engine),
  });

  const auditQuery = useQuery<AiAuditLogEntry[]>({
    queryKey: AI_AUDIT_QUERY_KEY,
    queryFn: async () => (engine ? engine.repos.aiAudit.listRecent(25) : []),
    enabled: Boolean(engine),
  });

  const memories = memoriesQuery.data ?? [];
  const approvedMemCount = memories.filter((m) => m.approval_status === 'approved').length;
  const pendingMemCount = memories.filter(
    (m) => m.tier === 'derived' && m.approval_status === 'pending',
  ).length;
  const auditRows = auditQuery.data ?? [];

  const updateConfig = async (patch: Partial<NexusAiConfig>) => {
    const next = await saveAiConfig(patch);
    setConfig(next);
    if (patch.provider) {
      const k = await getProviderApiKey(patch.provider);
      setHasStoredKey(Boolean(k));
      setApiKeyInput('');
      setKeyStatusMsg(null);
      setTestResult(null);
    }
  };

  const handleProviderSwitch = async (provider: ConnectedProviderChoice) => {
    triggerHapticLight();
    const defaultModel =
      provider === 'gemini' ? DEFAULT_GEMINI_MODEL : 'openai/gpt-4o-mini';
    await updateConfig({ provider, modelId: defaultModel });
  };

  const handleSaveKey = async () => {
    if (!config || !apiKeyInput.trim()) return;
    await setProviderApiKey(config.provider, apiKeyInput.trim());
    setApiKeyInput('');
    setHasStoredKey(true);
    setKeyStatusMsg('API key saved securely in Android Keystore.');
    setTestResult(null);
    triggerHapticSuccess();
  };

  const handleClearKey = async () => {
    if (!config) return;
    await clearProviderApiKey(config.provider);
    setHasStoredKey(false);
    setApiKeyInput('');
    setKeyStatusMsg('API key cleared from Keystore.');
    setTestResult(null);
    triggerHapticLight();
  };

  const handleTestConnection = async () => {
    if (!config || testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testActiveProviderConnection(config);
      setTestResult(res);
      if (res.ok) triggerHapticSuccess();
    } finally {
      setTesting(false);
    }
  };

  const handleClearAudit = async () => {
    if (!engine) return;
    await engine.repos.aiAudit.clearAll();
    await queryClient.invalidateQueries({ queryKey: AI_AUDIT_QUERY_KEY });
    triggerHapticLight();
  };

  if (!config) {
    return (
      <View style={styles.card}>
        <Text style={styles.eyebrow}>INTELLIGENCE &amp; PERSONAL MEMORY</Text>
        <ActivityIndicator size="small" color={theme.accent} />
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <Text style={styles.eyebrow}>INTELLIGENCE &amp; PERSONAL MEMORY</Text>
        <Sparkles size={15} color={theme.accent} />
      </View>

      <Text style={styles.description}>
        Runs locally by default with zero API keys. Optionally connect your own free-tier Gemini or
        OpenAI-compatible key. Items tagged #private or #secret are strictly excluded from all
        outbound prompts.
      </Text>

      {/* Mode Switch */}
      <View style={styles.segmented}>
        <Pressable
          style={[styles.segBtn, config.mode === 'offline' && styles.segBtnActive]}
          onPress={() => {
            triggerHapticLight();
            void updateConfig({ mode: 'offline' });
          }}
        >
          <Text style={[styles.segText, config.mode === 'offline' && styles.segTextActive]}>
            Offline Deterministic
          </Text>
        </Pressable>
        <Pressable
          style={[styles.segBtn, config.mode === 'connected' && styles.segBtnActive]}
          onPress={() => {
            triggerHapticLight();
            void updateConfig({ mode: 'connected' });
          }}
        >
          <Text style={[styles.segText, config.mode === 'connected' && styles.segTextActive]}>
            Connected BYOK AI
          </Text>
        </Pressable>
      </View>

      {config.mode === 'connected' ? (
        <View style={styles.connectedBlock}>
          {/* Provider Selector */}
          <Text style={styles.fieldLabel}>PROVIDER</Text>
          <View style={styles.chipRow}>
            <Pressable
              style={[styles.chip, config.provider === 'gemini' && styles.chipActive]}
              onPress={() => void handleProviderSwitch('gemini')}
            >
              <Text
                style={[styles.chipText, config.provider === 'gemini' && styles.chipTextActive]}
              >
                Gemini API (Free Tier)
              </Text>
            </Pressable>
            <Pressable
              style={[styles.chip, config.provider === 'openai_compatible' && styles.chipActive]}
              onPress={() => void handleProviderSwitch('openai_compatible')}
            >
              <Text
                style={[
                  styles.chipText,
                  config.provider === 'openai_compatible' && styles.chipTextActive,
                ]}
              >
                OpenAI-Compatible
              </Text>
            </Pressable>
          </View>

          {/* Model Picker */}
          <Text style={styles.fieldLabel}>MODEL ID</Text>
          {config.provider === 'gemini' ? (
            <View style={styles.chipRow}>
              {GEMINI_PRESET_MODELS.map((m) => (
                <Pressable
                  key={m}
                  style={[styles.chip, config.modelId === m && styles.chipActive]}
                  onPress={() => {
                    triggerHapticLight();
                    void updateConfig({ modelId: m });
                  }}
                >
                  <Text style={[styles.chipText, config.modelId === m && styles.chipTextActive]}>
                    {m}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          <TextInput
            style={styles.input}
            value={config.modelId}
            onChangeText={(val) => setConfig({ ...config, modelId: val })}
            onBlur={() => void updateConfig({ modelId: config.modelId })}
            placeholder="Custom model ID"
            placeholderTextColor={theme.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
          />

          {config.provider === 'openai_compatible' ? (
            <>
              <Text style={styles.fieldLabel}>BASE URL (OPENROUTER / GROQ / OLLAMA)</Text>
              <TextInput
                style={styles.input}
                value={config.customBaseUrl}
                onChangeText={(val) => setConfig({ ...config, customBaseUrl: val })}
                onBlur={() => void updateConfig({ customBaseUrl: config.customBaseUrl })}
                placeholder="https://openrouter.ai/api/v1"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </>
          ) : null}

          {/* Secure API Key */}
          <View style={styles.keyHeaderRow}>
            <Text style={styles.fieldLabel}>API KEY (KEYSTORE ONLY)</Text>
            {hasStoredKey ? (
              <Text style={styles.storedBadge}>Stored securely</Text>
            ) : (
              <Text style={styles.missingKeyBadge}>Not set</Text>
            )}
          </View>
          <View style={styles.keyRow}>
            <TextInput
              style={[styles.input, { flex: 1 }]}
              value={apiKeyInput}
              onChangeText={setApiKeyInput}
              placeholder={hasStoredKey ? '•••••••••••• (enter to replace)' : 'Paste API key'}
              placeholderTextColor={theme.textMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Pressable
              style={[styles.keySaveBtn, !apiKeyInput.trim() && styles.disabledBtn]}
              onPress={() => void handleSaveKey()}
              disabled={!apiKeyInput.trim()}
            >
              <KeyRound size={14} color={theme.textPrimary} />
              <Text style={styles.keySaveText}>Save</Text>
            </Pressable>
            {hasStoredKey ? (
              <Pressable style={styles.keyClearBtn} onPress={() => void handleClearKey()}>
                <Trash2 size={14} color={theme.danger} />
              </Pressable>
            ) : null}
          </View>

          {keyStatusMsg ? <Text style={styles.statusHint}>{keyStatusMsg}</Text> : null}
        </View>
      ) : null}

      {/* Test Connection */}
      <Pressable
        style={[styles.secondaryButton, testing && styles.disabledBtn]}
        onPress={() => void handleTestConnection()}
        disabled={testing}
      >
        {testing ? (
          <ActivityIndicator size="small" color={theme.accent} />
        ) : (
          <Text style={styles.secondaryButtonText}>
            Test {config.mode === 'offline' ? 'Offline Engine' : 'Connection'}
          </Text>
        )}
      </Pressable>

      {testResult ? (
        <View style={testResult.ok ? styles.successBox : styles.errorBox}>
          <View style={styles.testResultRow}>
            {testResult.ok ? (
              <CheckCircle2 size={14} color={theme.success} />
            ) : (
              <XCircle size={14} color={theme.danger} />
            )}
            <Text style={testResult.ok ? styles.successText : styles.errorText}>
              {testResult.message} ({testResult.latencyMs} ms)
            </Text>
          </View>
        </View>
      ) : null}

      {/* Personal Memory Manager Link */}
      <Pressable
        style={styles.memoryLinkRow}
        onPress={() => {
          triggerHapticLight();
          router.push('/memory');
        }}
      >
        <Brain size={16} color={theme.accent} />
        <View style={{ flex: 1 }}>
          <Text style={styles.memoryLinkTitle}>Personal Memory Manager</Text>
          <Text style={styles.memoryLinkSub}>
            {approvedMemCount} approved · {pendingMemCount} pending review
          </Text>
        </View>
        <ChevronRight size={16} color={theme.textMuted} />
      </Pressable>

      {/* Outbound Privacy Audit Log */}
      <View style={styles.auditSection}>
        <Pressable
          style={styles.auditHeader}
          onPress={() => {
            triggerHapticLight();
            setAuditOpen((v) => !v);
          }}
        >
          <View style={styles.auditTitleRow}>
            <ShieldCheck size={14} color={theme.success} />
            <Text style={styles.auditTitle}>
              OUTBOUND PRIVACY AUDIT LOG ({auditRows.length})
            </Text>
          </View>
          {auditOpen ? (
            <ChevronUp size={15} color={theme.textSecondary} />
          ) : (
            <ChevronDown size={15} color={theme.textSecondary} />
          )}
        </Pressable>

        {auditOpen ? (
          <View style={styles.auditBody}>
            <Text style={styles.auditPrivacyNote}>
              Every local and external AI request is logged here with exact item and character
              counts. Items tagged #private or #secret are never transmitted.
            </Text>

            {auditRows.length === 0 ? (
              <Text style={styles.emptyAudit}>No AI requests recorded yet.</Text>
            ) : (
              <>
                {auditRows.slice(0, 12).map((row) => {
                  let itemCount = 0;
                  try {
                    const arr = JSON.parse(row.sent_item_ids_json) as unknown[];
                    itemCount = Array.isArray(arr) ? arr.length : 0;
                  } catch {
                    itemCount = 0;
                  }
                  return (
                    <View key={row.id} style={styles.auditRow}>
                      <View style={styles.auditRowTop}>
                        <Text style={styles.auditMeta}>
                          {row.provider} · {row.model_id} · {row.task_type}
                        </Text>
                        <Text
                          style={[
                            styles.auditStatus,
                            row.status === 'success'
                              ? { color: theme.success }
                              : { color: theme.danger },
                          ]}
                        >
                          {row.status} · {row.latency_ms}ms
                        </Text>
                      </View>
                      <Text style={styles.auditPrompt} numberOfLines={1}>
                        {row.prompt_preview}
                      </Text>
                      <Text style={styles.auditCounts}>
                        {itemCount} item(s) · {row.sent_char_count.toLocaleString()} chars ·{' '}
                        {formatTime(row.created_at)}
                      </Text>
                    </View>
                  );
                })}
                <Pressable style={styles.clearAuditBtn} onPress={() => void handleClearAudit()}>
                  <Trash2 size={12} color={theme.danger} />
                  <Text style={styles.clearAuditText}>Clear Audit Log</Text>
                </Pressable>
              </>
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: theme.surface,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 18,
    gap: 12,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  eyebrow: {
    color: theme.accent,
    fontFamily: theme.monoFont,
    fontSize: 11,
    letterSpacing: 1.2,
  },
  description: {
    color: theme.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  segmented: {
    flexDirection: 'row',
    backgroundColor: theme.bg,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 3,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 6,
    alignItems: 'center',
  },
  segBtnActive: {
    backgroundColor: theme.accentDim,
    borderColor: theme.accent,
    borderWidth: 1,
  },
  segText: {
    color: theme.textSecondary,
    fontSize: 12,
    fontWeight: '500',
  },
  segTextActive: {
    color: theme.textPrimary,
    fontWeight: '600',
  },
  connectedBlock: {
    gap: 8,
    paddingTop: 4,
  },
  fieldLabel: {
    color: theme.textMuted,
    fontFamily: theme.monoFont,
    fontSize: 10,
    letterSpacing: 0.9,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.bg,
  },
  chipActive: {
    borderColor: theme.accent,
    backgroundColor: theme.accentDim,
  },
  chipText: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 11,
  },
  chipTextActive: {
    color: theme.textPrimary,
    fontWeight: '600',
  },
  input: {
    backgroundColor: theme.bg,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    color: theme.textPrimary,
    fontFamily: theme.monoFont,
    fontSize: 12,
  },
  keyHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  storedBadge: {
    color: theme.success,
    fontFamily: theme.monoFont,
    fontSize: 10.5,
  },
  missingKeyBadge: {
    color: theme.warning,
    fontFamily: theme.monoFont,
    fontSize: 10.5,
  },
  keyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  keySaveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: theme.accent,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
  },
  keySaveText: {
    color: theme.textPrimary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  keyClearBtn: {
    backgroundColor: theme.dangerDim,
    borderColor: 'rgba(239,68,68,0.35)',
    borderWidth: 1,
    padding: 10,
    borderRadius: 8,
  },
  statusHint: {
    color: theme.success,
    fontFamily: theme.monoFont,
    fontSize: 11,
  },
  secondaryButton: {
    backgroundColor: theme.bg,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: {
    color: theme.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
  },
  disabledBtn: {
    opacity: 0.5,
  },
  successBox: {
    backgroundColor: theme.successDim,
    borderColor: theme.success,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  },
  errorBox: {
    backgroundColor: theme.dangerDim,
    borderColor: theme.danger,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
  },
  testResultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  successText: {
    flex: 1,
    color: theme.success,
    fontFamily: theme.monoFont,
    fontSize: 11.5,
  },
  errorText: {
    flex: 1,
    color: theme.danger,
    fontFamily: theme.monoFont,
    fontSize: 11.5,
  },
  memoryLinkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: theme.bg,
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    padding: 12,
  },
  memoryLinkTitle: {
    color: theme.textPrimary,
    fontSize: 13.5,
    fontWeight: '600',
  },
  memoryLinkSub: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 11,
    marginTop: 2,
  },
  auditSection: {
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 10,
    backgroundColor: theme.bg,
    overflow: 'hidden',
  },
  auditHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
  },
  auditTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  auditTitle: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 10.5,
    letterSpacing: 0.8,
  },
  auditBody: {
    borderTopColor: theme.border,
    borderTopWidth: 1,
    padding: 12,
    gap: 8,
  },
  auditPrivacyNote: {
    color: theme.textMuted,
    fontSize: 11.5,
    lineHeight: 16,
  },
  emptyAudit: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 11.5,
  },
  auditRow: {
    borderColor: theme.border,
    borderWidth: 1,
    borderRadius: 8,
    padding: 9,
    gap: 3,
    backgroundColor: theme.surface,
  },
  auditRowTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  auditMeta: {
    flex: 1,
    color: theme.accent,
    fontFamily: theme.monoFont,
    fontSize: 10,
  },
  auditStatus: {
    fontFamily: theme.monoFont,
    fontSize: 10,
  },
  auditPrompt: {
    color: theme.textPrimary,
    fontSize: 12,
  },
  auditCounts: {
    color: theme.textMuted,
    fontFamily: theme.monoFont,
    fontSize: 10,
  },
  clearAuditBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: theme.dangerDim,
  },
  clearAuditText: {
    color: theme.danger,
    fontSize: 11.5,
    fontWeight: '500',
  },
});
