import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AudioLines,
  BookText,
  Clock,
  Mic,
  Settings as SettingsIcon,
} from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { register, unregisterAll } from '@tauri-apps/plugin-global-shortcut';
import { api, connectEventSocket, native } from '../lib/api';
import type {
  DictationStatus,
  HistoryRecord,
  Mode,
  Settings,
  WsEvent,
} from '../lib/types';
import { DictateView } from './views/DictateView';
import { HistoryView } from './views/HistoryView';
import { ModesView } from './views/ModesView';
import { SettingsView } from './views/SettingsView';
import { DiagnosticsView } from './views/DiagnosticsView';

type TabId = 'dictate' | 'history' | 'modes' | 'settings' | 'diagnostics';

const HOTKEY_LABELS: Record<string, string> = {
  right_option_hybrid: 'Right ⌥ Hold / 2×',
  double_option: 'Double-Tap ⌥',
  option_space: '⌥ + Space',
  disabled: 'Hotkey Off',
};

const TAB_TITLES: Record<TabId, string> = {
  dictate: 'Dictate',
  history: 'History',
  modes: 'Modes & Dictionary',
  settings: 'Settings',
  diagnostics: 'Diagnostics',
};

export function App() {
  const [tab, setTab] = useState<TabId>('dictate');
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState<DictationStatus>('idle');
  const [modelStatus, setModelStatus] = useState<'unloaded' | 'loading' | 'ready' | 'error'>('unloaded');
  const [level, setLevel] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [lastRecord, setLastRecord] = useState<HistoryRecord | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [modes, setModes] = useState<Mode[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);

  const loadBootstrap = useCallback(async () => {
    try {
      const [s, m, h] = await Promise.all([
        api.getSettings(),
        api.listModes(),
        api.listHistory({ limit: 1 }),
      ]);
      setSettings(s);
      setModes(m.modes);
      if (h.items.length > 0) setLastRecord(h.items[0]);
      native.syncHotkeyMode(s.hotkey_mode);
      setErrorMsg(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Waiting for local backend…');
    }
  }, []);

  // Apply appearance theme
  useEffect(() => {
    const theme = settings?.appearance ?? 'system';
    if (theme === 'system') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', theme);
    }
  }, [settings?.appearance]);

  // Connect WebSocket event stream
  useEffect(() => {
    const disconnect = connectEventSocket(
      (event: WsEvent) => {
        if (event.type === 'snapshot') {
          setStatus(event.status);
          setModelStatus(event.model_status);
          native.syncListeningState(event.status === 'listening');
          return;
        }
        if (event.type === 'status') {
          setStatus(event.status);
          native.syncListeningState(event.status === 'listening');
          if (event.status === 'error' && event.error) {
            setErrorMsg(event.error);
          } else if (event.status === 'listening') {
            setErrorMsg(null);
            setElapsedMs(0);
            setLevel(0);
          }
          return;
        }
        if (event.type === 'level') {
          setLevel(event.level);
          setElapsedMs(event.elapsed_ms);
          return;
        }
        if (event.type === 'model_status') {
          setModelStatus(event.status);
          return;
        }
        if (event.type === 'result') {
          setLastRecord(event.record);
          setHistoryVersion((v) => v + 1);
          if (event.auto_paste && event.record.cleaned_text) {
            native
              .pasteText(event.record.cleaned_text, event.restore_clipboard)
              .catch((e) => setErrorMsg(String(e)));
          } else if (event.record.cleaned_text) {
            native.copyText(event.record.cleaned_text).catch(console.error);
          }
          return;
        }
        if (event.type === 'notice') {
          setErrorMsg(event.message);
          window.setTimeout(() => setErrorMsg((cur) => (cur === event.message ? null : cur)), 2500);
        }
      },
      (isConnected) => {
        setConnected(isConnected);
        if (isConnected) {
          void loadBootstrap();
        }
      }
    );

    return disconnect;
  }, [loadBootstrap]);

  // Listen to Rust native events (hotkey, cancel, tray toggle, backend ready/error)
  useEffect(() => {
    const startOrStop = async (action: 'start' | 'stop') => {
      try {
        if (action === 'start') {
          await api.start();
        } else {
          await api.stop();
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    };

    const unlistenPromises = [
      listen<string>('fn-shortcut', (e) => {
        if (e.payload === 'start') void startOrStop('start');
        if (e.payload === 'stop') void startOrStop('stop');
      }),
      listen('dictation-cancel', () => {
        void api.cancel();
      }),
      listen('tray-toggle-dictation', () => {
        void (status === 'listening' ? startOrStop('stop') : startOrStop('start'));
      }),
      listen('backend-ready', () => {
        void loadBootstrap();
      }),
      listen<string>('backend-error', (e) => {
        setErrorMsg(e.payload);
      }),
    ];

    return () => {
      for (const p of unlistenPromises) {
        void p.then((unlisten) => unlisten());
      }
    };
  }, [loadBootstrap, status]);

  // Optional Option+Space global shortcut registration when selected
  useEffect(() => {
    const syncShortcut = async () => {
      try {
        await unregisterAll();
      } catch {
        // ignore if none registered
      }
      if (settings?.hotkey_mode === 'option_space') {
        try {
          await register('Option+Space', (ev) => {
            if (ev.state === 'Pressed') {
              void (status === 'listening' ? api.stop() : api.start());
            }
          });
        } catch (err) {
          setErrorMsg(`Could not register Option+Space: ${String(err)}`);
        }
      }
    };
    void syncShortcut();
  }, [settings?.hotkey_mode, status]);

  // Keyboard shortcuts Cmd+1..5 for fast view switching
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.metaKey) return;
      const map: Record<string, TabId> = {
        '1': 'dictate',
        '2': 'history',
        '3': 'modes',
        '4': 'settings',
        '5': 'diagnostics',
      };
      if (map[e.key]) {
        e.preventDefault();
        setTab(map[e.key]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleSettingsPatch = async (patch: Partial<Settings>) => {
    try {
      const updated = await api.updateSettings(patch);
      setSettings(updated);
      if (patch.hotkey_mode) {
        native.syncHotkeyMode(patch.hotkey_mode);
      }
      setErrorMsg(null);
      return updated;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      return null;
    }
  };

  const statusDotClass =
    status === 'listening'
      ? 'live'
      : status === 'transcribing' || status === 'polishing'
      ? 'warn'
      : !connected
      ? 'err'
      : modelStatus === 'loading'
      ? 'warn'
      : 'ok';

  const statusLabel =
    status === 'listening'
      ? 'Listening'
      : status === 'transcribing'
      ? 'Transcribing'
      : status === 'polishing'
      ? 'Polishing'
      : !connected
      ? 'Connecting…'
      : modelStatus === 'loading'
      ? 'Loading Whisper…'
      : modelStatus === 'error'
      ? 'Model Error'
      : 'Ready';

  const navItems: { id: TabId; label: string; icon: typeof Mic; key: string }[] = [
    { id: 'dictate', label: 'Dictate', icon: Mic, key: '1' },
    { id: 'history', label: 'History', icon: Clock, key: '2' },
    { id: 'modes', label: 'Modes', icon: BookText, key: '3' },
    { id: 'settings', label: 'Settings', icon: SettingsIcon, key: '4' },
    { id: 'diagnostics', label: 'Diagnostics', icon: Activity, key: '5' },
  ];

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="titlebar-spacer" />
        <div className="brand">
          <span className="brand-icon">
            <AudioLines size={14} strokeWidth={2.2} />
          </span>
          <span>Smart Dictation</span>
        </div>

        <nav className="nav-list" aria-label="Primary navigation">
          {navItems.map(({ id, label, icon: Icon, key }) => (
            <button
              key={id}
              className={`nav-item ${tab === id ? 'active' : ''}`}
              onClick={() => setTab(id)}
            >
              <Icon size={15} strokeWidth={1.9} />
              <span>{label}</span>
              <span className="nav-item-kbd">⌘{key}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="status-chip">
            <span className={`status-dot ${statusDotClass}`} />
            <span>{statusLabel}</span>
          </div>
          <div className="hotkey-pill">
            {HOTKEY_LABELS[settings?.hotkey_mode ?? 'right_option_hybrid']}
          </div>
        </div>
      </aside>

      <main className="main-pane">
        <header className="pane-topbar">
          <h1 className="pane-title">{TAB_TITLES[tab]}</h1>
          <div className="pane-actions">
            {settings && modes.length > 0 && tab === 'dictate' && (
              <select
                className="select"
                style={{ minWidth: 132, height: 28, padding: '2px 8px' }}
                value={settings.active_mode_id}
                onChange={(e) => void handleSettingsPatch({ active_mode_id: e.target.value })}
                aria-label="Active dictation mode"
              >
                {modes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} Mode
                  </option>
                ))}
              </select>
            )}
          </div>
        </header>

        <div className="pane-scroll">
          <div className="pane-inner">
            {errorMsg && (
              <div className="banner error" role="alert">
                <span>{errorMsg}</span>
              </div>
            )}

            {tab === 'dictate' && (
              <DictateView
                status={status}
                level={level}
                elapsedMs={elapsedMs}
                lastRecord={lastRecord}
                modes={modes}
                activeModeId={settings?.active_mode_id ?? 'clean'}
                restoreClipboard={settings?.restore_clipboard ?? true}
                onError={setErrorMsg}
              />
            )}

            {tab === 'history' && (
              <HistoryView
                modes={modes}
                version={historyVersion}
                restoreClipboard={settings?.restore_clipboard ?? true}
                onError={setErrorMsg}
              />
            )}

            {tab === 'modes' && (
              <ModesView
                modes={modes}
                activeModeId={settings?.active_mode_id ?? 'clean'}
                onModesChanged={async () => {
                  const res = await api.listModes();
                  setModes(res.modes);
                }}
                onSelectMode={(modeId) => void handleSettingsPatch({ active_mode_id: modeId })}
                onError={setErrorMsg}
              />
            )}

            {tab === 'settings' && (
              <SettingsView
                settings={settings}
                onSave={handleSettingsPatch}
                onError={setErrorMsg}
              />
            )}

            {tab === 'diagnostics' && (
              <DiagnosticsView
                connected={connected}
                modelStatus={modelStatus}
                onError={setErrorMsg}
              />
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
