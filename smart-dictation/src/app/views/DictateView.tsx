import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ClipboardPaste,
  Copy,
  GitCompareArrows,
  Mic,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import { api, native } from '../../lib/api';
import { diffWords } from '../../lib/diff';
import { Waveform } from '../../components/Waveform';
import type { DictationStatus, HistoryRecord, Mode } from '../../lib/types';

interface DictateViewProps {
  status: DictationStatus;
  level: number;
  elapsedMs: number;
  lastRecord: HistoryRecord | null;
  modes: Mode[];
  activeModeId: string;
  restoreClipboard: boolean;
  onError: (msg: string | null) => void;
}

export function DictateView({
  status,
  level,
  elapsedMs,
  lastRecord,
  modes,
  activeModeId,
  restoreClipboard,
  onError,
}: DictateViewProps) {
  const [rawText, setRawText] = useState('');
  const [cleanedText, setCleanedText] = useState('');
  const [warning, setWarning] = useState<string | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [recleaning, setRecleaning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [timings, setTimings] = useState<{ whisper: number; clean: number } | null>(null);

  useEffect(() => {
    if (!lastRecord) return;
    setRawText(lastRecord.raw_text);
    setCleanedText(lastRecord.cleaned_text);
    setWarning(lastRecord.warning);
    setTimings({ whisper: lastRecord.whisper_ms, clean: lastRecord.clean_ms });
  }, [lastRecord]);

  const diffTokens = useMemo(() => diffWords(rawText, cleanedText), [rawText, cleanedText]);
  const isListening = status === 'listening';
  const isBusy = status === 'transcribing' || status === 'polishing';

  const handleToggle = async () => {
    try {
      if (isListening) {
        await api.stop();
      } else {
        await api.start(activeModeId);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleReclean = async () => {
    if (!rawText.trim()) return;
    setRecleaning(true);
    setWarning(null);
    try {
      const res = await api.reclean(rawText, activeModeId);
      setCleanedText(res.cleaned_text);
      setWarning(res.warning);
      setTimings((prev) => ({ whisper: prev?.whisper ?? 0, clean: res.clean_ms }));
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRecleaning(false);
    }
  };

  const handleCopy = async () => {
    if (!cleanedText) return;
    await native.copyText(cleanedText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  };

  const handlePaste = async () => {
    if (!cleanedText) return;
    try {
      await native.pasteText(cleanedText, restoreClipboard);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const activeMode = modes.find((m) => m.id === activeModeId);
  const secs = (elapsedMs / 1000).toFixed(1);

  return (
    <>
      <div className="card">
        <div className="hero-bar">
          <div className="hero-left">
            <button
              className={`btn btn-record ${isListening ? 'recording' : 'btn-primary'}`}
              onClick={() => void handleToggle()}
              disabled={isBusy}
            >
              {isListening ? (
                <>
                  <Square size={13} fill="currentColor" />
                  Stop ({secs}s)
                </>
              ) : (
                <>
                  <Mic size={14} />
                  {isBusy ? 'Processing…' : 'Start Dictation'}
                </>
              )}
            </button>

            {isListening && (
              <button className="btn btn-icon" onClick={() => void api.cancel()} title="Cancel (Esc)">
                <X size={14} />
              </button>
            )}

            <Waveform
              level={level}
              active={isListening}
              color={isListening ? '#ff453a' : '#86868b'}
              width={132}
              height={26}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {activeMode && <span className="badge accent">{activeMode.name}</span>}
            {timings && (timings.whisper > 0 || timings.clean > 0) && (
              <span className="badge tabular">
                {((timings.whisper + timings.clean) / 1000).toFixed(2)}s
              </span>
            )}
          </div>
        </div>
      </div>

      {warning && (
        <div className="banner warning">
          <AlertTriangle size={15} />
          <span>{warning}</span>
        </div>
      )}

      <div className="card">
        <div className="col-header" style={{ marginBottom: 2 }}>
          <span className="col-label">Transcript Sandbox</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className={`btn ${showDiff ? 'btn-primary' : ''}`}
              onClick={() => setShowDiff((v) => !v)}
              disabled={!rawText && !cleanedText}
            >
              <GitCompareArrows size={13} />
              Diff
            </button>
            <button
              className="btn"
              onClick={() => void handleReclean()}
              disabled={recleaning || !rawText.trim()}
            >
              <Sparkles size={13} />
              {recleaning ? 'Polishing…' : 'Re-Polish'}
            </button>
            <button className="btn" onClick={() => void handleCopy()} disabled={!cleanedText}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button className="btn" onClick={() => void handlePaste()} disabled={!cleanedText}>
              <ClipboardPaste size={13} />
              Paste
            </button>
          </div>
        </div>

        {showDiff ? (
          <div className="diff-box">
            {diffTokens.length === 0 ? (
              <span style={{ color: 'var(--text-tertiary)' }}>No transcript to compare yet.</span>
            ) : (
              diffTokens.map((tok, idx) => (
                <span
                  key={idx}
                  className={
                    tok.kind === 'added'
                      ? 'diff-add'
                      : tok.kind === 'removed'
                      ? 'diff-del'
                      : undefined
                  }
                  style={{ marginRight: 4 }}
                >
                  {tok.text}
                </span>
              ))
            )}
          </div>
        ) : (
          <div className="split-grid">
            <div>
              <div className="col-header">
                <span className="col-label" style={{ color: 'var(--text-tertiary)' }}>
                  Original Whisper
                </span>
                {timings && timings.whisper > 0 && (
                  <span className="badge tabular">{timings.whisper}ms</span>
                )}
              </div>
              <textarea
                className="textarea"
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Raw Whisper transcription appears here. You can also paste text to test cleanup."
              />
            </div>
            <div>
              <div className="col-header">
                <span className="col-label" style={{ color: 'var(--text-tertiary)' }}>
                  Polished Output
                </span>
                {timings && timings.clean > 0 && (
                  <span className="badge tabular">{timings.clean}ms</span>
                )}
              </div>
              <textarea
                className="textarea"
                value={cleanedText}
                onChange={(e) => setCleanedText(e.target.value)}
                placeholder="Cleaned text ready for auto-paste appears here."
              />
            </div>
          </div>
        )}
      </div>
    </>
  );
}
