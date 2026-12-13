import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  Bookmark,
  CheckSquare,
  Clock,
  Code2,
  FileText,
  Folder,
  Inbox,
  Smartphone,
} from 'lucide-react';
import { broadcastDataChanged, useCompanionStore } from '../db/bootstrap';
import {
  COMPANION_KEYS,
  useActivityLog,
  useContexts,
  useInboxItems,
  useRecentItems,
} from '../hooks/useCompanionData';

interface NowViewProps {
  onOpenItem: (itemId: string) => void;
  onOpenContext: (contextId: string) => void;
}

function TypeBadge({ type }: { type: string }) {
  switch (type) {
    case 'task':
      return <CheckSquare size={13} color="#22C55E" />;
    case 'bookmark':
      return <Bookmark size={13} color="#38BDF8" />;
    case 'snippet':
      return <Code2 size={13} color="#A855F7" />;
    case 'file':
      return <Folder size={13} color="#F59E0B" />;
    default:
      return <FileText size={13} color="#8B92A5" />;
  }
}

export function NowView({ onOpenItem, onOpenContext }: NowViewProps) {
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();
  const { data: contexts = [] } = useContexts();
  const { data: recentItems = [] } = useRecentItems(8);
  const { data: inboxItems = [] } = useInboxItems();
  const { data: activity = [] } = useActivityLog(20);

  const recentIds = recentItems.slice(0, 4).map((i) => i.id);
  const { data: provenanceMap = {} } = useQuery<Record<string, string>>({
    queryKey: [...COMPANION_KEYS.all, 'provenance', recentIds.join(',')],
    enabled: Boolean(engine) && recentIds.length > 0,
    queryFn: async () => {
      if (!engine || recentIds.length === 0) return {};
      const [origins, peers] = await Promise.all([
        engine.repos.journal.getLatestOriginForEntities('items', recentIds),
        engine.repos.devices.listActivePeers(),
      ]);
      const peerNames = new Map(peers.map((p) => [p.id, p.name]));
      const out: Record<string, string> = {};
      for (const [entityId, originDeviceId] of Object.entries(origins)) {
        if (originDeviceId !== engine.deviceId) {
          out[entityId] = peerNames.get(originDeviceId) ?? 'Paired Device';
        }
      }
      return out;
    },
  });

  const assignContext = async (itemId: string, contextId: string) => {
    if (!engine) return;
    await engine.repos.edges.link({
      from_id: itemId,
      to_id: contextId,
      relation_type: 'in_context',
    });
    await engine.repos.items.update(itemId, { status: 'active' });
    await broadcastDataChanged('items');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
  };

  const archiveItem = async (itemId: string) => {
    if (!engine) return;
    await engine.repos.items.update(itemId, { status: 'archived' });
    await broadcastDataChanged('items');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.all });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 700 }}>Now</h1>
        <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
          Pick up active Contexts, triage Inbox captures, and review local activity.
        </p>
      </div>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: 0.8 }}>
          CONTINUE
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
          {contexts.slice(0, 4).map((ctx) => (
            <button
              key={ctx.id}
              className="nexus-card"
              onClick={() => onOpenContext(ctx.id)}
              style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 6 }}
            >
              <span className="nexus-pill" style={{ color: ctx.color_token || '#818CF8', width: 'fit-content' }}>
                @{ctx.slug}
              </span>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{ctx.name}</div>
              {ctx.description && (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{ctx.description}</div>
              )}
            </button>
          ))}
          {recentItems.slice(0, 4).map((item) => {
            const syncedFrom = provenanceMap[item.id];
            return (
              <button
                key={item.id}
                className="nexus-card"
                onClick={() => onOpenItem(item.id)}
                style={{ textAlign: 'left', display: 'flex', flexDirection: 'column', gap: 6 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span className="nexus-pill" style={{ width: 'fit-content' }}>
                    <TypeBadge type={item.type} /> {item.type}
                  </span>
                  {syncedFrom && (
                    <span
                      className="nexus-pill"
                      style={{ width: 'fit-content', color: '#86efac', fontSize: 10.5 }}
                    >
                      <Smartphone size={10} /> Synced from {syncedFrom}
                    </span>
                  )}
                </div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{item.title}</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {(item.body_md || '').slice(0, 72) || 'No body yet'}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
            <Inbox size={16} color="#6366F1" /> Inbox Triage ({inboxItems.length})
          </div>
        </div>
        {inboxItems.length === 0 ? (
          <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            Inbox is clear. Press Alt+Space and type <code>+ note title</code> to capture anytime.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {inboxItems.map((item) => (
              <div
                key={item.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'var(--bg-canvas)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                <button
                  onClick={() => onOpenItem(item.id)}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left', flex: 1 }}
                >
                  <TypeBadge type={item.type} />
                  <span style={{ fontWeight: 500 }}>{item.title}</span>
                </button>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {contexts.length > 0 && (
                    <select
                      className="nexus-input"
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) void assignContext(item.id, e.target.value);
                      }}
                      style={{ width: 150, padding: '4px 8px', fontSize: 12 }}
                    >
                      <option value="">Assign @context…</option>
                      {contexts.map((c) => (
                        <option key={c.id} value={c.id}>
                          @{c.slug}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    className="nexus-btn"
                    onClick={() => void archiveItem(item.id)}
                    style={{ padding: '5px 8px', fontSize: 12 }}
                  >
                    <Archive size={13} /> Archive
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="nexus-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
          <Clock size={16} color="#8B92A5" /> Activity Stream
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {activity.length === 0 ? (
            <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>No activity yet.</div>
          ) : (
            activity.map((ev) => (
              <div
                key={ev.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  fontSize: 12.5,
                  padding: '6px 0',
                  borderBottom: '1px solid var(--border-subtle)',
                }}
              >
                <span>
                  <strong style={{ color: 'var(--text-primary)' }}>{ev.event_type}</strong>{' '}
                  <span style={{ color: 'var(--text-secondary)' }}>{ev.summary}</span>
                </span>
                <span className="nexus-mono" style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                  {new Date(ev.created_at).toLocaleTimeString()}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
