import { useCallback, useEffect, useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import { api } from '../../lib/api';
import type { DictionaryEntry, Mode } from '../../lib/types';

interface ModesViewProps {
  modes: Mode[];
  activeModeId: string;
  onModesChanged: () => Promise<void>;
  onSelectMode: (modeId: string) => void;
  onError: (msg: string | null) => void;
}

export function ModesView({
  modes,
  activeModeId,
  onModesChanged,
  onSelectMode,
  onError,
}: ModesViewProps) {
  const [entries, setEntries] = useState<DictionaryEntry[]>([]);
  const [term, setTerm] = useState('');
  const [replacement, setReplacement] = useState('');

  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPrompt, setNewPrompt] = useState('');
  const [creating, setCreating] = useState(false);

  const loadDict = useCallback(async () => {
    try {
      const res = await api.listDictionary();
      setEntries(res.entries);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }, [onError]);

  useEffect(() => {
    void loadDict();
  }, [loadDict]);

  const handleAddEntry = async () => {
    if (!term.trim()) return;
    try {
      await api.addDictionaryEntry(term.trim(), replacement.trim());
      setTerm('');
      setReplacement('');
      await loadDict();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteEntry = async (id: string) => {
    try {
      await api.deleteDictionaryEntry(id);
      setEntries((prev) => prev.filter((e) => e.id !== id));
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateMode = async () => {
    if (!newName.trim()) return;
    try {
      await api.createMode({
        name: newName.trim(),
        description: newDesc.trim(),
        system_prompt: newPrompt.trim(),
        use_ai: true,
      });
      setNewName('');
      setNewDesc('');
      setNewPrompt('');
      setCreating(false);
      await onModesChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteMode = async (id: string) => {
    try {
      await api.deleteMode(id);
      await onModesChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <div className="section-label">Dictation Modes</div>
      <div className="card-group">
        {modes.map((m) => {
          const isActive = m.id === activeModeId;
          return (
            <div key={m.id} className="group-row">
              <div className="row-meta">
                <div className="row-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span>{m.name}</span>
                  {isActive && <span className="badge accent">Active</span>}
                  {!m.use_ai && <span className="badge">No AI</span>}
                </div>
                <div className="row-desc">{m.description}</div>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                {!isActive && (
                  <button className="btn" onClick={() => onSelectMode(m.id)}>
                    <Check size={13} />
                    Use
                  </button>
                )}
                {!m.is_builtin && (
                  <button
                    className="btn btn-icon"
                    title="Delete mode"
                    onClick={() => void handleDeleteMode(m.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {!creating ? (
        <div>
          <button className="btn" onClick={() => setCreating(true)}>
            <Plus size={14} />
            New Custom Mode
          </button>
        </div>
      ) : (
        <div className="card">
          <div className="row-title">Create Custom Mode</div>
          <div className="split-grid">
            <input
              className="input"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Mode name (e.g. Slack, Notes)"
            />
            <input
              className="input"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Short description"
            />
          </div>
          <textarea
            className="textarea"
            style={{ minHeight: 84 }}
            value={newPrompt}
            onChange={(e) => setNewPrompt(e.target.value)}
            placeholder="System instructions for how AI should rewrite speech transcripts…"
          />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn" onClick={() => setCreating(false)}>
              Cancel
            </button>
            <button
              className="btn btn-primary"
              onClick={() => void handleCreateMode()}
              disabled={!newName.trim()}
            >
              Create Mode
            </button>
          </div>
        </div>
      )}

      <div className="section-label" style={{ marginTop: 12 }}>
        Custom Dictionary
      </div>
      <div className="card">
        <div className="row-desc">
          Terms are passed to Whisper as vocabulary hints and to the AI cleanup prompt for exact spelling.
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            style={{ flex: 1 }}
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Spoken term or jargon (e.g. whisper local)"
          />
          <input
            className="input"
            style={{ flex: 1 }}
            value={replacement}
            onChange={(e) => setReplacement(e.target.value)}
            placeholder="Preferred spelling (optional)"
          />
          <button className="btn btn-primary" onClick={() => void handleAddEntry()} disabled={!term.trim()}>
            <Plus size={14} />
            Add
          </button>
        </div>
      </div>

      {entries.length > 0 && (
        <div className="card-group">
          {entries.map((entry) => (
            <div key={entry.id} className="group-row">
              <div className="row-meta">
                <span className="row-title">
                  {entry.term}
                  {entry.replacement ? ` → ${entry.replacement}` : ''}
                </span>
              </div>
              <button
                className="btn btn-icon"
                onClick={() => void handleDeleteEntry(entry.id)}
                title="Remove entry"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
