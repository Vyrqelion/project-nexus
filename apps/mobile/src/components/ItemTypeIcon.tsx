import type { ItemType } from '@nexus/core-schema';
import {
  Bell,
  Bookmark,
  CheckSquare,
  Code2,
  FileText,
  StickyNote,
} from 'lucide-react-native';
import { colors } from '../theme/tokens';

interface ItemTypeIconProps {
  type: ItemType;
  size?: number;
  color?: string;
}

export function ItemTypeIcon({
  type,
  size = 15,
  color = colors.textSecondary,
}: ItemTypeIconProps) {
  switch (type) {
    case 'note':
      return <StickyNote size={size} color={color} strokeWidth={1.8} />;
    case 'task':
      return <CheckSquare size={size} color={color} strokeWidth={1.8} />;
    case 'bookmark':
      return <Bookmark size={size} color={color} strokeWidth={1.8} />;
    case 'snippet':
      return <Code2 size={size} color={color} strokeWidth={1.8} />;
    case 'file':
      return <FileText size={size} color={color} strokeWidth={1.8} />;
    case 'notification':
      return <Bell size={size} color={color} strokeWidth={1.8} />;
  }
}
