import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, RotateCcw } from 'lucide-react';
import { api, native } from '../../lib/api';
import type { HealthInfo, PermissionStatus } from '../../lib/types';

interface DiagnosticsViewProps {
  connected: boolean;
  modelStatus: 'unloaded' | 'loading' | 'ready' | 'error';
  onError: (msg: string | null) => void;
}

export function DiagnosticsView({ connected, modelStatus, onError }: DiagnosticsViewProps) {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [perms, setPerms] = useState<PermissionStatus | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [p, l] = await Promise.all([
        native.checkPermissions(),
        native.getBackendLogs(),
      ]);
      setPerms(p);
      setLogs(l);
      try {
        const h = await api.health();
        setHealth(h);
      } catch {
        setHealth(null);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void refresh();
  }, [refresh, connected, modelStatus]);

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw size={13} />
          Refresh
        </button>
        <button
          className="btn"
          onClick={() => {
            void native.restartBackend();
            window.setTimeout(() => void refresh(), 1200);
          }}
        >
          <RotateCcw size={13} />
          Restart Backend
        </button>
      </div>

      <div className="section-label">macOS Permissions</div>
      <div className="card-group">
        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Accessibility</span>
            <span className="row-desc">Required for global Option key detection and native Cmd+V paste</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className={`badge ${perms?.accessibility ? 'ok' : 'warn'}`}>
              {perms?.accessibility ? 'Granted' : 'Not Granted'}
            </span>
            <button
              className="btn"
              onClick={() => void native.openPrivacyPane('accessibility')}
            >
              Open
              <ExternalLink size={12} />
            </button>
          </div>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Input Monitoring</span>
            <span className="row-desc">Sometimes needed on newer macOS versions for CGEventTap</span>
          </div>
          <button
            className="btn"
            onClick={() => void native.openPrivacyPane('input_monitoring')}
          >
            Open Settings
            <ExternalLink size={12} />
          </button>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Microphone</span>
            <span className="row-desc">Required to record audio for local Whisper transcription</span>
          </div>
          <button
            className="btn"
            onClick={() => void native.openPrivacyPane('microphone')}
          >
            Open Settings
            <ExternalLink size={12} />
          </button>
        </div>
      </div>

      <div className="section-label">Runtime Health</div>
      <div className="card-group">
        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Python Sidecar</span>
            <span className="row-desc">Managed local FastAPI + WebSocket server</span>
          </div>
          <span className={`badge ${connected ? 'ok' : 'err'}`}>
            {connected ? 'Connected' : 'Disconnected'}
          </span>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Whisper Model</span>
            <span className="row-desc">
              {health?.whisper.error || `Checkpoint: ${health?.whisper.model ?? '—'}`}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              className={`badge ${
                (health?.whisper.status ?? modelStatus) === 'ready'
                  ? 'ok'
                  : (health?.whisper.status ?? modelStatus) === 'error'
                  ? 'err'
                  : 'warn'
              }`}
            >
              {health?.whisper.status ?? modelStatus}
            </span>
            <button className="btn" onClick={() => void api.reloadModel().then(refresh)}>
              Reload
            </button>
          </div>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Apple Foundation Models</span>
            <span className="row-desc">
              {health?.apple_fm.available
                ? 'On-device model ready (macOS FoundationModels)'
                : health?.apple_fm.reason ?? 'Unavailable'}
            </span>
          </div>
          <span className={`badge ${health?.apple_fm.available ? 'ok' : 'warn'}`}>
            {health?.apple_fm.available
              ? 'Available'
              : health?.apple_fm.compiled
              ? 'Unavailable'
              : 'Not Built'}
          </span>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Ollama Local Server</span>
            <span className="row-desc">
              {health?.ollama.reachable
                ? `Models: ${health.ollama.models.join(', ') || 'none'}`
                : 'Not reachable'}
            </span>
          </div>
          <span className={`badge ${health?.ollama.reachable ? 'ok' : 'warn'}`}>
            {health?.ollama.reachable ? 'Online' : 'Offline'}
          </span>
        </div>
      </div>

      <div className="section-label">Backend Logs</div>
      <div className="card">
        <div className="logs-box">
          {logs.length === 0 ? 'No logs captured yet.' : logs.join('\n')}
        </div>
      </div>
    </>
  );
}
