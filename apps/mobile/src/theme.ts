import { colors, fonts } from './theme/tokens';

export { colors, fonts };

export const theme = {
  bg: colors.canvas,
  surface: colors.surface,
  surfaceElevated: colors.surfaceElevated,
  border: colors.border,
  borderStrong: colors.borderStrong,
  textPrimary: colors.textPrimary,
  textSecondary: colors.textSecondary,
  textMuted: colors.textMuted,
  accent: colors.accent,
  accentDim: colors.accentDim,
  success: colors.success,
  successDim: colors.successDim,
  warning: colors.warning,
  warningDim: colors.warningDim,
  danger: colors.danger,
  dangerDim: colors.dangerDim,
  monoFont: fonts.mono,
} as const;
