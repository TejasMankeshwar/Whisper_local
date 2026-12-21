import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Sparkles, X } from 'lucide-react';
import { api, connectEventSocket, native } from '../lib/api';
import { Waveform } from '../components/Waveform';
import type { DictationStatus, WsEvent } from '../lib/types';

function formatTimer(ms: number): string {
  const secs = Math.floor(ms / 1000);
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export function HudApp() {
  const [status, setStatus] = useState<DictationStatus>('idle');
  const [level, setLevel] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [latencyLabel, setLatencyLabel] = useState('');
  const [message, setMessage] = useState('');
  const hideTimerRef = useRef<number | null>(null);

  const scheduleHide = (delayMs: number) => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      setStatus('idle');
      setMessage('');
      native.setHudVisible(false);
    }, delayMs);
  };

  useEffect(() => {
    const disconnect = connectEventSocket((event: WsEvent) => {
      if (event.type === 'level') {
        setLevel(event.level);
        setElapsedMs(event.elapsed_ms);
        return;
      }

      if (event.type === 'notice') {
        setMessage(event.message);
        setStatus('done');
        native.setHudVisible(true);
        scheduleHide(1400);
        return;
      }

      if (event.type === 'result') {
        const totalSec = ((event.record.whisper_ms + event.record.clean_ms) / 1000).toFixed(1);
        setLatencyLabel(`${totalSec}s`);
        setMessage(event.record.warning ? 'Copied raw (AI warning)' : event.auto_paste ? 'Pasted' : 'Copied');
        setStatus('done');
        scheduleHide(event.record.warning ? 2400 : 1350);
        return;
      }

      if (event.type === 'status') {
        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = null;
        }
        setStatus(event.status);
        if (event.status === 'listening') {
          setElapsedMs(0);
          setLevel(0);
          setMessage('');
          setLatencyLabel('');
          native.setHudVisible(true);
        } else if (event.status === 'transcribing' || event.status === 'polishing') {
          native.setHudVisible(true);
        } else if (event.status === 'error') {
          setMessage(event.error || 'Dictation error');
          native.setHudVisible(true);
          scheduleHide(2600);
        } else if (event.status === 'idle') {
          native.setHudVisible(false);
        }
      }
    });

    return () => {
      disconnect();
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    };
  }, []);

  if (status === 'idle') return null;

  return (
    <div className="hud-pill" role="status" aria-live="polite">
      {status === 'listening' && (
        <>
          <span className="hud-dot listening" />
          <Waveform level={level} active={true} color="#ff453a" width={116} height={24} />
          <span className="hud-timer">{formatTimer(elapsedMs)}</span>
          <button
            className="hud-cancel"
            onClick={() => void api.cancel()}
            title="Cancel dictation (Esc)"
            aria-label="Cancel dictation"
          >
            <X size={12} strokeWidth={2.2} />
          </button>
        </>
      )}

      {status === 'transcribing' && (
        <>
          <span className="hud-spinner" />
          <span className="hud-label">Transcribing…</span>
        </>
      )}

      {status === 'polishing' && (
        <>
          <Sparkles size={14} color="#0a84ff" />
          <span className="hud-label">Polishing…</span>
        </>
      )}

      {status === 'done' && (
        <>
          <span className="hud-icon-ok">
            <Check size={15} strokeWidth={2.4} />
          </span>
          <span className="hud-label">{message || 'Pasted'}</span>
          {latencyLabel && <span className="hud-meta">{latencyLabel}</span>}
        </>
      )}

      {status === 'error' && (
        <>
          <span className="hud-icon-err">
            <AlertCircle size={15} strokeWidth={2.2} />
          </span>
          <span className="hud-label">{message.slice(0, 44)}</span>
        </>
      )}
    </div>
  );
}
