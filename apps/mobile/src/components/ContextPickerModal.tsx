import type { Context } from '@nexus/core-schema';
import { Check, Plus, X } from 'lucide-react-native';
import { useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useContexts } from '../hooks/useNexusData';
import { colors, fonts, radii, spacing } from '../theme/tokens';
import { NewContextModal } from './NewContextModal';

interface ContextPickerModalProps {
  visible: boolean;
  title?: string;
  selectedContextIds?: readonly string[];
  onClose: () => void;
  onSelect: (context: Context) => void;
}

export function ContextPickerModal({
  visible,
  title = 'Assign Context',
  selectedContextIds = [],
  onClose,
  onSelect,
}: ContextPickerModalProps) {
  const { data: contexts = [] } = useContexts();
  const [showNewModal, setShowNewModal] = useState(false);

  return (
    <>
      <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
          <View style={styles.sheet}>
            <View style={styles.header}>
              <Text style={styles.title}>{title}</Text>
              <View style={styles.headerActions}>
                <Pressable
                  style={styles.newBtn}
                  onPress={() => setShowNewModal(true)}
                >
                  <Plus size={14} color={colors.accent} />
                  <Text style={styles.newBtnText}>New</Text>
                </Pressable>
                <Pressable onPress={onClose} style={styles.closeBtn}>
                  <X size={18} color={colors.textSecondary} />
                </Pressable>
              </View>
            </View>

            {contexts.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>No Contexts yet.</Text>
                <Pressable
                  style={styles.createFirstBtn}
                  onPress={() => setShowNewModal(true)}
                >
                  <Text style={styles.createFirstText}>Create First Context</Text>
                </Pressable>
              </View>
            ) : (
              <FlatList
                data={contexts}
                keyExtractor={(item) => item.id}
                style={styles.list}
                renderItem={({ item }) => {
                  const isSelected = selectedContextIds.includes(item.id);
                  return (
                    <Pressable
                      style={({ pressed }) => [
                        styles.row,
                        pressed && styles.rowPressed,
                      ]}
                      onPress={() => {
                        onSelect(item);
                        onClose();
                      }}
                    >
                      <View style={[styles.dot, { backgroundColor: item.color_token }]} />
                      <View style={styles.rowText}>
                        <Text style={styles.rowName}>{item.name}</Text>
                        <Text style={styles.rowSlug}>
                          @{item.slug} · {item.itemCount} items
                        </Text>
                      </View>
                      {isSelected ? <Check size={16} color={colors.accent} /> : null}
                    </Pressable>
                  );
                }}
              />
            )}
          </View>
        </View>
      </Modal>

      <NewContextModal
        visible={showNewModal}
        onClose={() => setShowNewModal(false)}
        onCreated={(created) => {
          onSelect(created);
          onClose();
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: colors.backdrop,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopColor: colors.borderStrong,
    borderTopWidth: 1,
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    padding: spacing.lg,
    maxHeight: '70%',
    gap: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  title: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '600',
  },
  newBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.sm,
    backgroundColor: colors.accentDim,
  },
  newBtnText: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '600',
  },
  closeBtn: {
    padding: 4,
  },
  list: {
    maxHeight: 360,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: 11,
    paddingHorizontal: spacing.sm,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowPressed: {
    backgroundColor: colors.surfaceElevated,
  },
  dot: {
    width: 10,
    height: 10,
    borderRadius: radii.pill,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowName: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '500',
  },
  rowSlug: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 11.5,
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: spacing.xl,
    gap: spacing.md,
  },
  emptyText: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  createFirstBtn: {
    backgroundColor: colors.accent,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    borderRadius: radii.md,
  },
  createFirstText: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600',
  },
});
