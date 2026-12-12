import { StyleSheet, Text, type TextStyle } from 'react-native';
import { colors } from '../theme/tokens';
import { parseFtsSnippet } from '../utils/formatters';

interface SnippetTextProps {
  snippet: string;
  numberOfLines?: number;
  style?: TextStyle;
}

export function SnippetText({ snippet, numberOfLines = 2, style }: SnippetTextProps) {
  const segments = parseFtsSnippet(snippet);

  return (
    <Text style={[styles.base, style]} numberOfLines={numberOfLines}>
      {segments.map((seg, index) =>
        seg.highlighted ? (
          <Text key={index} style={styles.highlight}>
            {seg.text}
          </Text>
        ) : (
          <Text key={index}>{seg.text}</Text>
        ),
      )}
    </Text>
  );
}

const styles = StyleSheet.create({
  base: {
    color: colors.textSecondary,
    fontSize: 12.5,
    lineHeight: 18,
  },
  highlight: {
    color: colors.textPrimary,
    backgroundColor: colors.accentDim,
    fontWeight: '600',
  },
});
