import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Clock,
  Copy,
  Search,
  Trash2,
} from 'lucide-react';
import { api, native } from '../../lib/api';
import { diffWords } from '../../lib/diff';
import type { HistoryRecord, Mode } from '../../lib/types';

interface HistoryViewProps {
  modes: Mode[];
  version: number;
  restoreClipboard: boolean;
  onError: (msg: string | null) => void;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function HistoryView({ modes, version, restoreClipboard, onError }: HistoryViewProps) {
  const [items, setItems] = useState<HistoryRecord[]>([]);
  const [query, setQuery] = useState('');
  const [modeFilter, setModeFilter] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.listHistory({ q: query, mode_id: modeFilter, limit: 150 });
      setItems(res.items);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }, [modeFilter, onError, query]);

  useEffect(() => {
    void load();
  }, [load, version]);

  const handleCopy = async (item: HistoryRecord) => {
    await native.copyText(item.cleaned_text);
    setCopiedId(item.id);
    window.setTimeout(() => setCopiedId((cur) => (cur === item.id ? null : cur)), 1300);
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteHistoryItem(id);
      setItems((prev) => prev.filter((x) => x.id !== id));
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleClear = async () => {
    if (items.length === 0) return;
    try {
      await api.clearHistory();
      setItems([]);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const modeName = (id: string) => modes.find((m) => m.id === id)?.name ?? id;

  return (
    <>
      <div className="search-row">
        <div className="search-wrap">
          <Search size={14} />
          <input
            className="input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search dictations…"
          />
        </div>
        <select
          className="select"
          style={{ minWidth: 140 }}
          value={modeFilter}
          onChange={(e) => setModeFilter(e.target.value)}
        >
          <option value="">All Modes</option>
          {modes.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <button className="btn btn-danger" onClick={() => void handleClear()} disabled={items.length === 0}>
          <Trash2 size={13} />
          Clear
        </button>
      </div>

      <div className="card-group">
        {items.length === 0 ? (
          <div className="empty-state">
            <Clock size={24} strokeWidth={1.6} />
            <div style={{ fontWeight: 500, color: 'var(--text-secondary)' }}>No dictations yet</div>
            <div style={{ fontSize: 12 }}>
              Press your global hotkey to start recording. Transcripts appear here automatically.
            </div>
          </div>
        ) : (
          items.map((item) => {
            const expanded = expandedId === item.id;
            const totalSec = ((item.whisper_ms + item.clean_ms) / 1000).toFixed(2);
            return (
              <div key={item.id} className="history-item">
                <div className="history-top">
                  <p className="history-text">{item.cleaned_text || item.raw_text}</p>
                  <div className="history-actions">
                    <button
                      className="btn btn-icon"
                      title="Copy"
                      onClick={() => void handleCopy(item)}
                    >
                      {copiedId === item.id ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                    <button
                      className="btn btn-icon"
                      title="Paste into active app"
                      onClick={() =>
                        void native.pasteText(item.cleaned_text, restoreClipboard).catch((e) => onError(String(e)))
                      }
                    >
                      <ClipboardPaste size={13} />
                    </button>
                    <button
                      className="btn btn-icon"
                      title="Compare raw vs polished"
                      onClick={() => setExpandedId(expanded ? null : item.id)}
                    >
                      {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>
                    <button
                      className="btn btn-icon"
                      title="Delete"
                      onClick={() => void handleDelete(item.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                <div className="history-meta">
                  <span>{formatTime(item.created_at)}</span>
                  <span className="badge accent">{modeName(item.mode_id)}</span>
                  <span className="badge tabular">{totalSec}s</span>
                  <span>
                    {item.provider === 'none' ? 'Raw Whisper' : `${item.provider} · ${item.model}`}
                  </span>
                  {item.warning && <span className="badge warn">Fallback</span>}
                </div>

                {expanded && (
                  <div className="diff-box" style={{ marginTop: 4 }}>
                    {diffWords(item.raw_text, item.cleaned_text).map((t, i) => (
                      <span
                        key={i}
                        className={
                          t.kind === 'added'
                            ? 'diff-add'
                            : t.kind === 'removed'
                            ? 'diff-del'
                            : undefined
                        }
                        style={{ marginRight: 4 }}
                      >
                        {t.text}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </>
  );
}
