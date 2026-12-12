import { slugifyContextName } from '@nexus/core-engine';
import type { Context } from '@nexus/core-schema';
import { X } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useCreateContext } from '../hooks/useNexusData';
import {
  colors,
  CONTEXT_COLOR_PALETTE,
  fonts,
  radii,
  spacing,
} from '../theme/tokens';
import { triggerHapticSuccess } from '../utils/formatters';

interface NewContextModalProps {
  visible: boolean;
  initialName?: string;
  onClose: () => void;
  onCreated?: (context: Context) => void;
}

export function NewContextModal({
  visible,
  initialName = '',
  onClose,
  onCreated,
}: NewContextModalProps) {
  const createContext = useCreateContext();
  const [name, setName] = useState(initialName);
  const [slug, setSlug] = useState(slugifyContextName(initialName));
  const [slugTouched, setSlugTouched] = useState(false);
  const [description, setDescription] = useState('');
  const [colorToken, setColorToken] = useState<string>(CONTEXT_COLOR_PALETTE[0]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setName(initialName);
      setSlug(slugifyContextName(initialName));
      setSlugTouched(false);
      setDescription('');
      setColorToken(CONTEXT_COLOR_PALETTE[0]);
      setErrorMsg(null);
    }
  }, [visible, initialName]);

  const handleNameChange = (value: string) => {
    setName(value);
    if (!slugTouched) {
      setSlug(slugifyContextName(value));
    }
  };

  const handleSubmit = async () => {
    const cleanName = name.trim();
    const cleanSlug = slugifyContextName(slug || cleanName);
    if (!cleanName || !cleanSlug) {
      setErrorMsg('Context name and valid kebab-case slug are required.');
      return;
    }

    setErrorMsg(null);
    try {
      const created = await createContext.mutateAsync({
        name: cleanName,
        slug: cleanSlug,
        description: description.trim(),
        color_token: colorToken,
      });
      triggerHapticSuccess();
      onCreated?.(created);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create context');
    }
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>New Context</Text>
            <Pressable onPress={onClose} style={styles.closeBtn}>
              <X size={18} color={colors.textSecondary} />
            </Pressable>
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>NAME</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={handleNameChange}
              placeholder="e.g. Project Nexus"
              placeholderTextColor={colors.textMuted}
              autoFocus
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>SLUG (@HANDLE)</Text>
            <View style={styles.slugRow}>
              <Text style={styles.atPrefix}>@</Text>
              <TextInput
                style={[styles.input, styles.slugInput]}
                value={slug}
                onChangeText={(val) => {
                  setSlugTouched(true);
                  setSlug(val.toLowerCase().replace(/[^a-z0-9-]/g, ''));
                }}
                placeholder="project-nexus"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>DESCRIPTION (OPTIONAL)</Text>
            <TextInput
              style={[styles.input, styles.multiline]}
              value={description}
              onChangeText={setDescription}
              placeholder="Purpose, scope, or active milestone..."
              placeholderTextColor={colors.textMuted}
              multiline
            />
          </View>

          <View style={styles.field}>
            <Text style={styles.label}>COLOR TOKEN</Text>
            <View style={styles.colorRow}>
              {CONTEXT_COLOR_PALETTE.map((hex) => (
                <Pressable
                  key={hex}
                  onPress={() => setColorToken(hex)}
                  style={[
                    styles.colorSwatch,
                    { backgroundColor: hex },
                    colorToken === hex && styles.colorSwatchActive,
                  ]}
                />
              ))}
            </View>
          </View>

          {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

          <Pressable
            style={[styles.submitBtn, createContext.isPending && styles.submitDisabled]}
            onPress={() => void handleSubmit()}
            disabled={createContext.isPending}
          >
            <Text style={styles.submitText}>
              {createContext.isPending ? 'Creating...' : 'Create Context'}
            </Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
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
    padding: spacing.xl,
    gap: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    color: colors.textPrimary,
    fontSize: 17,
    fontWeight: '600',
  },
  closeBtn: {
    padding: spacing.xs,
  },
  field: {
    gap: 6,
  },
  label: {
    color: colors.textSecondary,
    fontFamily: fonts.mono,
    fontSize: 10.5,
    letterSpacing: 1,
  },
  input: {
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    color: colors.textPrimary,
    fontSize: 14,
  },
  slugRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.canvas,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingLeft: spacing.md,
  },
  atPrefix: {
    color: colors.accent,
    fontFamily: fonts.mono,
    fontSize: 14,
    fontWeight: '600',
  },
  slugInput: {
    flex: 1,
    borderWidth: 0,
    fontFamily: fonts.mono,
    paddingLeft: 4,
  },
  multiline: {
    minHeight: 68,
    textAlignVertical: 'top',
  },
  colorRow: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingVertical: 4,
  },
  colorSwatch: {
    width: 26,
    height: 26,
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  colorSwatchActive: {
    borderColor: colors.textPrimary,
  },
  errorText: {
    color: colors.danger,
    fontSize: 12,
    fontFamily: fonts.mono,
  },
  submitBtn: {
    marginTop: spacing.xs,
    backgroundColor: colors.accent,
    borderRadius: radii.md,
    paddingVertical: 13,
    alignItems: 'center',
  },
  submitDisabled: {
    opacity: 0.6,
  },
  submitText: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
});
