import { useQueryClient } from '@tanstack/react-query';
import { Brain, Check, Plus, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { broadcastDataChanged, useCompanionStore } from '../db/bootstrap';
import { COMPANION_KEYS, useMemories } from '../hooks/useCompanionData';

export function MemoryView() {
  const engine = useCompanionStore((s) => s.engine);
  const queryClient = useQueryClient();
  const { data: memories = [] } = useMemories();

  const [tab, setTab] = useState<'pending' | 'explicit' | 'derived'>('pending');
  const [newFact, setNewFact] = useState('');

  const filtered = memories.filter((m) => {
    if (tab === 'pending') return m.approval_status === 'pending';
    if (tab === 'explicit') return m.tier === 'explicit' && m.approval_status !== 'rejected';
    return m.tier === 'derived' && m.approval_status === 'approved';
  });

  const refresh = async () => {
    await broadcastDataChanged('memories');
    void queryClient.invalidateQueries({ queryKey: COMPANION_KEYS.memories() });
  };

  const handleAddExplicit = async () => {
    if (!engine || !newFact.trim()) return;
    await engine.repos.memories.create({
      content: newFact.trim(),
      tier: 'explicit',
      approvalStatus: 'approved',
      sourceItemIds: [],
      confidence: 1.0,
    });
    setNewFact('');
    setTab('explicit');
    await refresh();
  };

  const handleApprove = async (id: string) => {
    if (!engine) return;
    await engine.repos.memories.approve(id);
    await refresh();
  };

  const handleReject = async (id: string) => {
    if (!engine) return;
    await engine.repos.memories.reject(id);
    await refresh();
  };

  const handleDelete = async (id: string) => {
    if (!engine) return;
    await engine.repos.memories.remove(id);
    await refresh();
  };

  const pendingCount = memories.filter((m) => m.approval_status === 'pending').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
          <Brain size={22} color="#818CF8" /> Personal Memory
        </h1>
        <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
          Approved facts ground future `?` AI answers. Derived memories always wait for your explicit approval.
        </p>
      </div>

      <div className="nexus-card" style={{ display: 'flex', gap: 8 }}>
        <input
          className="nexus-input"
          placeholder="Add an explicit memory (e.g. 'My main dev laptop has 4 GB RAM and runs Windows')…"
          value={newFact}
          onChange={(e) => setNewFact(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void handleAddExplicit();
          }}
        />
        <button className="nexus-btn nexus-btn-primary" onClick={() => void handleAddExplicit()}>
          <Plus size={14} /> Add Memory
        </button>
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        <button
          className={`nexus-btn ${tab === 'pending' ? 'nexus-btn-primary' : ''}`}
          onClick={() => setTab('pending')}
        >
          Pending Approval ({pendingCount})
        </button>
        <button
          className={`nexus-btn ${tab === 'explicit' ? 'nexus-btn-primary' : ''}`}
          onClick={() => setTab('explicit')}
        >
          Explicit
        </button>
        <button
          className={`nexus-btn ${tab === 'derived' ? 'nexus-btn-primary' : ''}`}
          onClick={() => setTab('derived')}
        >
          Derived (Approved)
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {filtered.length === 0 ? (
          <div className="nexus-card" style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
            No memories in this bucket.
          </div>
        ) : (
          filtered.map((mem) => (
            <div
              key={mem.id}
              className="nexus-card"
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ fontSize: 13.5 }}>{mem.content}</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <span className="nexus-pill">{mem.tier}</span>
                  <span className="nexus-pill">{mem.approval_status}</span>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                {mem.approval_status === 'pending' && (
                  <>
                    <button
                      className="nexus-btn nexus-btn-primary"
                      onClick={() => void handleApprove(mem.id)}
                    >
                      <Check size={13} /> Approve
                    </button>
                    <button className="nexus-btn" onClick={() => void handleReject(mem.id)}>
                      <X size={13} /> Reject
                    </button>
                  </>
                )}
                <button
                  className="nexus-btn nexus-btn-danger"
                  onClick={() => void handleDelete(mem.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
