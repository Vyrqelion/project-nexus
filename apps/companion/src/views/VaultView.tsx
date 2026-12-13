import type { ItemType } from '@nexus/core-schema';
import { useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  CheckSquare,
  Code2,
  FileText,
  Folder,
  Plus,
} from 'lucide-react';
import { useState } from 'react';
import { broadcastDataChanged, toContextSlug, useCompanionStore } from '../db/bootstrap';
import { COMPANION_KEYS, useContexts, useRecentItems } from '../hooks/useCompanionData';

interface VaultViewProps {
  onOpenItem: (itemId: string) => void;
  onOpenContext: (contextId: string) => void;
}

type LibraryFilter = 'all' | ItemType | 'archived';

const FILTERS: { id: LibraryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'note', label: 'Notes' },
  { id: 'task', label: 'Tasks' },
  { id: 'bookmark', label: 'Bookmarks' },
  { id: 'snippet', label: 'Snippets' },
  { id: 'file', label: 'Files' },
  { id: 'archived', label: 'Archived' },
];

export function VaultView({ onOpenItem, onOpenContext }: VaultViewProps) {
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();
  const { data: contexts = [] } = useContexts();
  const { data: items = [] } = useRecentItems(200);

  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [newContextName, setNewContextName] = useState('');

  const filteredItems = items.filter((item) => {
    if (filter === 'archived') return item.status === 'archived';
    if (item.status === 'archived') return false;
    if (filter === 'all') return true;
    return item.type === filter;
  });

  const handleCreateItem = async (type: 'note' | 'task') => {
    if (!engine) return;
    const item = await engine.repos.items.create({
      type,
      title: type === 'note' ? 'Untitled Note' : 'New Task',
      body_md: '',
    });
    await broadcastDataChanged('items');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
    onOpenItem(item.id);
  };

  const handleCreateContext = async () => {
    if (!engine || !newContextName.trim()) return;
    const name = newContextName.trim();
    const ctx = await engine.repos.contexts.create({
      name,
      slug: toContextSlug(name),
    });
    setNewContextName('');
    await broadcastDataChanged('contexts');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
    onOpenContext(ctx.id);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700 }}>Vault</h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            All local Contexts, Notes, Tasks, Bookmarks, Snippets, and Indexed Files.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="nexus-btn nexus-btn-primary" onClick={() => void handleCreateItem('note')}>
            <Plus size={14} /> New Note
          </button>
          <button className="nexus-btn" onClick={() => void handleCreateItem('task')}>
            <CheckSquare size={14} /> New Task
          </button>
        </div>
      </div>

      <section className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <span style={{ fontWeight: 600 }}>Contexts ({contexts.length})</span>
          <div style={{ display: 'flex', gap: 6, width: 280 }}>
            <input
              className="nexus-input"
              placeholder="New context name…"
              value={newContextName}
              onChange={(e) => setNewContextName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateContext();
              }}
            />
            <button className="nexus-btn" onClick={() => void handleCreateContext()}>
              Add
            </button>
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {contexts.map((ctx) => (
            <button
              key={ctx.id}
              className="nexus-btn"
              onClick={() => onOpenContext(ctx.id)}
              style={{ borderColor: 'var(--border-strong)' }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  background: ctx.color_token || '#6366F1',
                }}
              />
              @{ctx.slug}
            </button>
          ))}
        </div>
      </section>

      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {FILTERS.map((f) => (
          <button
            key={f.id}
            className={`nexus-btn ${filter === f.id ? 'nexus-btn-primary' : ''}`}
            onClick={() => setFilter(f.id)}
            style={{ padding: '5px 11px', fontSize: 12.5 }}
          >
            {f.label}
          </button>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
        {filteredItems.map((item) => (
          <button
            key={item.id}
            className="nexus-card"
            onClick={() => onOpenItem(item.id)}
            style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 6 }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span className="nexus-pill">
                {item.type === 'task' ? (
                  <CheckSquare size={12} color="#22C55E" />
                ) : item.type === 'bookmark' ? (
                  <Bookmark size={12} color="#38BDF8" />
                ) : item.type === 'snippet' ? (
                  <Code2 size={12} color="#A855F7" />
                ) : item.type === 'file' ? (
                  <Folder size={12} color="#F59E0B" />
                ) : (
                  <FileText size={12} color="#8B92A5" />
                )}
                {item.type}
              </span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                {new Date(item.updated_at).toLocaleDateString()}
              </span>
            </div>
            <div style={{ fontWeight: 600, fontSize: 14 }}>{item.title}</div>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {(item.body_md || item.extracted_text || '').slice(0, 90) || 'Empty item'}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
