import type { GroundedWorkflowResult, ProposedAction, ProposedMemory } from '@nexus/ai-core';
import { AlertTriangle, Brain, Check, FileText, Sparkles } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, fonts, radii, spacing } from '../theme/tokens';

interface GroundedResultCardProps {
  result: GroundedWorkflowResult;
  onPressCitation: (itemId: string) => void;
  onApproveAction?: (action: ProposedAction) => Promise<void>;
  onSaveMemory?: (memory: ProposedMemory) => Promise<void>;
  primaryFooterAction?: {
    label: string;
    onPress: () => Promise<void>;
  };
}

export function GroundedResultCard({
  result,
  onPressCitation,
  onApproveAction,
  onSaveMemory,
  primaryFooterAction,
}: GroundedResultCardProps) {
  const [appliedActions, setAppliedActions] = useState<Record<number, boolean>>({});
  const [savedMemories, setSavedMemories] = useState<Record<number, boolean>>({});
  const [footerDone, setFooterDone] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const modeLabel =
    result.mode === 'offline'
      ? 'Offline Grounded'
      : result.provider === 'gemini'
        ? `Gemini · ${result.modelId}`
        : `Connected · ${result.modelId}`;

  const handleActionPress = async (idx: number, action: ProposedAction) => {
    if (!onApproveAction || appliedActions[idx] || busyKey) return;
    setBusyKey(`action-${idx}`);
    try {
      await onApproveAction(action);
      setAppliedActions((prev) => ({ ...prev, [idx]: true }));
    } finally {
      setBusyKey(null);
    }
  };

  const handleMemoryPress = async (idx: number, memory: ProposedMemory) => {
    if (!onSaveMemory || savedMemories[idx] || busyKey) return;
    setBusyKey(`mem-${idx}`);
    try {
      await onSaveMemory(memory);
      setSavedMemories((prev) => ({ ...prev, [idx]: true }));
    } finally {
      setBusyKey(null);
    }
  };

  const handlePrimaryFooter = async () => {
    if (!primaryFooterAction || footerDone || busyKey) return;
    setBusyKey('footer');
    try {
      await primaryFooterAction.onPress();
      setFooterDone(true);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <View style={styles.card}>
      {/* Badges Row */}
      <View style={styles.badgeRow}>
        <View
          style={[
            styles.modeBadge,
            result.mode === 'connected' ? styles.modeBadgeConnected : styles.modeBadgeOffline,
          ]}
        >
          <Sparkles
            size={11}
            color={result.mode === 'connected' ? colors.success : colors.accent}
          />
          <Text
            style={[
              styles.modeBadgeText,
              { color: result.mode === 'connected' ? colors.success : colors.accent },
            ]}
          >
            {modeLabel}
          </Text>
        </View>

        <View style={styles.groundingBadge}>
          <Text style={styles.groundingBadgeText}>
            Grounded in {result.retrievedCount} {result.retrievedCount === 1 ? 'item' : 'items'}
          </Text>
        </View>
      </View>

      {result.fallbackNotice ? (
        <View style={styles.fallbackNotice}>
          <AlertTriangle size={12} color={colors.warning} />
          <Text style={styles.fallbackText}>{result.fallbackNotice}</Text>
        </View>
      ) : null}

      {/* Answer */}
      <View style={styles.section}>
        <Text style={styles.sectionEyebrow}>ANSWER</Text>
        <Text style={styles.answerText}>{result.response.answer}</Text>
      </View>

      {/* Retrieved Facts & Citations */}
      {result.response.citedFacts.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionEyebrow}>RETRIEVED FACTS &amp; CITATIONS</Text>
          <View style={styles.factsList}>
            {result.response.citedFacts.map((citation, idx) => (
              <View key={`${citation.itemId}-${idx}`} style={styles.factRow}>
                <Text style={styles.factText}>• {citation.fact}</Text>
                <Pressable
                  style={styles.citationPill}
                  onPress={() => onPressCitation(citation.itemId)}
                >
                  <FileText size={11} color={colors.accent} />
                  <Text style={styles.citationPillText} numberOfLines={1}>
                    [[{citation.itemTitle}]]
                  </Text>
                </Pressable>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* Gaps / Assumptions */}
      {result.response.assumptionsOrGaps.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionEyebrow}>GAPS / ASSUMPTIONS</Text>
          {result.response.assumptionsOrGaps.map((gap, idx) => (
            <Text key={idx} style={styles.gapText}>
              • {gap}
            </Text>
          ))}
        </View>
      ) : null}

      {/* Proposed Derived Memories */}
      {result.response.proposedMemories.length > 0 && onSaveMemory ? (
        <View style={styles.section}>
          <Text style={styles.sectionEyebrow}>PROPOSED MEMORIES (APPROVAL REQUIRED)</Text>
          <View style={styles.chipWrap}>
            {result.response.proposedMemories.map((mem, idx) => {
              const saved = Boolean(savedMemories[idx]);
              return (
                <Pressable
                  key={idx}
                  style={[styles.actionChip, saved && styles.actionChipApplied]}
                  onPress={() => void handleMemoryPress(idx, mem)}
                  disabled={saved || busyKey !== null}
                >
                  {saved ? (
                    <Check size={12} color={colors.success} />
                  ) : (
                    <Brain size={12} color={colors.accent} />
                  )}
                  <Text
                    style={[styles.actionChipText, saved && styles.actionChipTextApplied]}
                    numberOfLines={2}
                  >
                    {saved ? 'Saved to Memory Queue' : `+ Remember: ${mem.factText}`}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* Suggested Actions */}
      {result.response.proposedActions.length > 0 && onApproveAction ? (
        <View style={styles.section}>
          <Text style={styles.sectionEyebrow}>SUGGESTED ACTIONS</Text>
          <View style={styles.chipWrap}>
            {result.response.proposedActions.map((action, idx) => {
              const done = Boolean(appliedActions[idx]);
              return (
                <Pressable
                  key={idx}
                  style={[styles.actionChip, done && styles.actionChipApplied]}
                  onPress={() => void handleActionPress(idx, action)}
                  disabled={done || busyKey !== null}
                >
                  {done ? <Check size={12} color={colors.success} /> : null}
                  <Text
                    style={[styles.actionChipText, done && styles.actionChipTextApplied]}
                    numberOfLines={2}
                  >
                    {done ? `Applied: ${action.label}` : action.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {primaryFooterAction ? (
        <Pressable
          style={[styles.footerBtn, footerDone && styles.footerBtnDone]}
          onPress={() => void handlePrimaryFooter()}
          disabled={footerDone || busyKey !== null}
        >
          <Text style={styles.footerBtnText}>
            {footerDone ? 'Saved' : primaryFooterAction.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.md,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  modeBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.pill,
  },
  modeBadgeOffline: {
    backgroundColor: colors.accentDim,
  },
  modeBadgeConnected: {
    backgroundColor: colors.successDim,
  },
  modeBadgeText: {
    fontFamily: fonts.mono,
    fontSize: 10.5,
    fontWeight: '600',
  },
  groundingBadge: {
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.pill,
  },
  groundingBadgeText: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 10.5,
  },
  fallbackNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    backgroundColor: colors.warningDim,
    borderRadius: radii.sm,
    padding: 8,
  },
  fallbackText: {
    flex: 1,
    color: colors.warning,
    fontSize: 11.5,
    lineHeight: 16,
  },
  section: {
    gap: 6,
  },
  sectionEyebrow: {
    color: colors.textMuted,
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1,
  },
  answerText: {
    color: colors.textPrimary,
    fontSize: 13.5,
    lineHeight: 20,
  },
  factsList: {
    gap: 8,
  },
  factRow: {
    gap: 4,
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.sm,
    padding: 8,
  },
  factText: {
    color: colors.textSecondary,
    fontSize: 12.5,
    lineHeight: 18,
  },
  citationPill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.accentDim,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.pill,
    maxWidth: '100%',
  },
  citationPillText: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 11,
    fontWeight: '600',
  },
  gapText: {
    color: colors.warning,
    fontSize: 12,
    lineHeight: 17,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  actionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.canvas,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  actionChipApplied: {
    borderColor: colors.success,
    backgroundColor: colors.successDim,
  },
  actionChipText: {
    color: colors.textPrimary,
    fontSize: 12,
    fontWeight: '500',
  },
  actionChipTextApplied: {
    color: colors.success,
  },
  footerBtn: {
    backgroundColor: colors.accent,
    borderRadius: radii.md,
    paddingVertical: 10,
    alignItems: 'center',
  },
  footerBtnDone: {
    backgroundColor: colors.successDim,
    borderColor: colors.success,
    borderWidth: 1,
  },
  footerBtnText: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
});
