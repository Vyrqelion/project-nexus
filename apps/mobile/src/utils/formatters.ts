import * as Haptics from 'expo-haptics';

export interface SnippetSegment {
  text: string;
  highlighted: boolean;
}

/**
 * Safely parses FTS5 `<mark>...</mark>` snippet strings into plain text spans
 * without ever injecting raw HTML or throwing on special characters.
 */
export function parseFtsSnippet(raw: string): SnippetSegment[] {
  if (!raw) return [];
  const segments: SnippetSegment[] = [];
  const regex = /<mark>([\s\S]*?)<\/mark>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        text: raw.slice(lastIndex, match.index),
        highlighted: false,
      });
    }
    const inner = match[1] ?? '';
    if (inner.length > 0) {
      segments.push({ text: inner, highlighted: true });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < raw.length) {
    segments.push({
      text: raw.slice(lastIndex),
      highlighted: false,
    });
  }

  return segments;
}

/**
 * Formats an ISO-8601 timestamp into a compact monospace-friendly relative label.
 */
export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));

  if (diffSec < 45) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 86400 * 7) return `${Math.floor(diffSec / 86400)}d ago`;

  const date = new Date(ts);
  const month = date.toLocaleString('en-US', { month: 'short' });
  return `${month} ${date.getDate()}`;
}

export function triggerHapticLight(): void {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}

export function triggerHapticSuccess(): void {
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
}
