import { Platform } from 'react-native';

export const colors = {
  canvas: '#07080B',
  surface: '#111319',
  surfaceElevated: '#181B24',
  glassSheet: 'rgba(17, 19, 25, 0.96)',
  backdrop: 'rgba(4, 5, 8, 0.78)',
  border: 'rgba(255, 255, 255, 0.08)',
  borderStrong: 'rgba(255, 255, 255, 0.16)',
  textPrimary: '#F3F4F6',
  textSecondary: '#8B92A5',
  textMuted: '#5C6375',
  accent: '#6366F1',
  accentDim: 'rgba(99, 102, 241, 0.14)',
  success: '#22C55E',
  successDim: 'rgba(34, 197, 94, 0.14)',
  warning: '#F59E0B',
  warningDim: 'rgba(245, 158, 11, 0.14)',
  danger: '#EF4444',
  dangerDim: 'rgba(239, 68, 68, 0.14)',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
} as const;

export const radii = {
  sm: 6,
  md: 10,
  lg: 14,
  pill: 999,
} as const;

export const fonts = {
  mono: Platform.select({
    ios: 'Menlo',
    android: 'monospace',
    default: 'monospace',
  }),
} as const;

export const CONTEXT_COLOR_PALETTE = [
  '#6366F1',
  '#22C55E',
  '#F59E0B',
  '#38BDF8',
  '#EC4899',
  '#A855F7',
  '#14B8A6',
] as const;

/** Bottom list padding so scrollable content clears the floating Command Bar pill on edge-to-edge Android. */
export const COMMAND_BAR_CLEARANCE = 152;
