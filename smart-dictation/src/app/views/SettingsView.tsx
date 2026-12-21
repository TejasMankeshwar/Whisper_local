import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import type {
  Appearance,
  AppleFMStatus,
  AudioDevice,
  HotkeyMode,
  OllamaInfo,
  Settings,
} from '../../lib/types';

interface SettingsViewProps {
  settings: Settings | null;
  onSave: (patch: Partial<Settings>) => Promise<Settings | null>;
  onError: (msg: string | null) => void;
}

export function SettingsView({ settings, onSave, onError }: SettingsViewProps) {
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const [appleFm, setAppleFm] = useState<AppleFMStatus | null>(null);
  const [ollama, setOllama] = useState<OllamaInfo | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const loadLocalBackends = async () => {
    try {
      const [devRes, afmRes, olRes] = await Promise.all([
        api.getDevices(),
        api.getAppleFMStatus(),
        api.getOllamaModels(),
      ]);
      setDevices(devRes.devices);
      setAppleFm(afmRes);
      setOllama(olRes);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadLocalBackends();
  }, []);

  if (!settings) {
    return (
      <div className="empty-state">
        <div>Loading settings…</div>
      </div>
    );
  }

  const flashSaved = () => {
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 1400);
  };

  const patch = async (p: Partial<Settings>) => {
    const res = await onSave(p);
    if (res) flashSaved();
  };

  return (
    <>
      <div className="section-label">Global Hotkey</div>
      <div className="card-group">
        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Trigger Mode</span>
            <span className="row-desc">
              Right Option Hold lets you push-to-talk or double-tap for hands-free. Press Esc to cancel.
            </span>
          </div>
          <select
            className="select"
            value={settings.hotkey_mode}
            onChange={(e) => void patch({ hotkey_mode: e.target.value as HotkeyMode })}
          >
            <option value="right_option_hybrid">Right ⌥ (Hold / Double-Tap)</option>
            <option value="double_option">Double-Tap Either ⌥</option>
            <option value="option_space">Option + Space Toggle</option>
            <option value="disabled">Disabled (Manual Only)</option>
          </select>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Floating Dictation Pill</span>
            <span className="row-desc">Show the compact live waveform overlay while recording</span>
          </div>
          <label className="toggle">
            <input
              type="checkbox"
              checked={settings.show_hud}
              onChange={(e) => void patch({ show_hud: e.target.checked })}
            />
            <span className="toggle-track" />
          </label>
        </div>
      </div>

      <div className="section-label">On-Device AI Cleanup</div>
      <div className="card-group">
        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Engine</span>
            <span className="row-desc">100% private and local — no cloud APIs or keys required</span>
          </div>
          <div className="segmented">
            {(['apple', 'ollama', 'none'] as const).map((p) => (
              <button
                key={p}
                className={settings.provider === p ? 'active' : ''}
                onClick={() => void patch({ provider: p })}
              >
                {p === 'apple' ? 'Apple FM' : p === 'ollama' ? 'Ollama' : 'Local Raw'}
              </button>
            ))}
          </div>
        </div>

        {settings.provider === 'apple' && (
          <div className="group-row">
            <div className="row-meta">
              <span className="row-title">Apple Foundation Models</span>
              <span className="row-desc">
                {appleFm?.available
                  ? 'On-device Apple Intelligence model ready'
                  : appleFm?.reason ?? 'Checking on-device availability…'}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className={`badge ${appleFm?.available ? 'ok' : 'warn'}`}>
                {appleFm?.available ? 'Available' : appleFm?.compiled ? 'Unavailable' : 'Not Built'}
              </span>
              <button
                className="btn btn-icon"
                title="Refresh availability"
                onClick={() => void loadLocalBackends()}
              >
                <RefreshCw size={13} />
              </button>
            </div>
          </div>
        )}

        {settings.provider === 'ollama' && (
          <div className="group-row">
            <div className="row-meta">
              <span className="row-title">Ollama Model</span>
              <span className="row-desc">
                {ollama?.reachable
                  ? `${ollama.models.length} local model(s) detected`
                  : 'Ollama server not reachable on localhost:11434'}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              {ollama?.reachable && ollama.models.length > 0 ? (
                <select
                  className="select"
                  value={settings.ollama_model}
                  onChange={(e) => void patch({ ollama_model: e.target.value })}
                >
                  {ollama.models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  className="input"
                  style={{ width: 170 }}
                  value={settings.ollama_model}
                  onChange={(e) => void patch({ ollama_model: e.target.value })}
                  placeholder="qwen2.5:1.5b-instruct-q8_0"
                />
              )}
              <button
                className="btn btn-icon"
                title="Refresh Ollama models"
                onClick={() => void loadLocalBackends()}
              >
                <RefreshCw size={13} />
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="section-label">Speech & Audio</div>
      <div className="card-group">
        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Whisper Model</span>
            <span className="row-desc">Larger models improve accuracy but take longer to load</span>
          </div>
          <select
            className="select"
            value={settings.whisper_model}
            onChange={(e) => void patch({ whisper_model: e.target.value })}
          >
            <option value="tiny.en">tiny.en (Fastest)</option>
            <option value="base.en">base.en (Fast)</option>
            <option value="small.en">small.en (Recommended)</option>
            <option value="small">small (Multilingual)</option>
            <option value="medium">medium (High Accuracy)</option>
          </select>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Language</span>
          </div>
          <select
            className="select"
            value={settings.language}
            onChange={(e) => void patch({ language: e.target.value })}
          >
            <option value="en">English</option>
            <option value="auto">Auto-detect (multilingual models)</option>
          </select>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Microphone</span>
          </div>
          <select
            className="select"
            value={settings.microphone_index === null ? '' : String(settings.microphone_index)}
            onChange={(e) =>
              void patch({
                microphone_index: e.target.value === '' ? null : Number(e.target.value),
              })
            }
          >
            <option value="">System Default</option>
            {devices.map((d) => (
              <option key={d.index} value={String(d.index)}>
                {d.name} {d.is_default ? '(Default)' : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="section-label">Output & Appearance</div>
      <div className="card-group">
        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Auto-Paste into Active App</span>
            <span className="row-desc">Pastes polished text immediately using native Cmd+V</span>
          </div>
          <label className="toggle">
            <input
              type="checkbox"
              checked={settings.auto_paste}
              onChange={(e) => void patch({ auto_paste: e.target.checked })}
            />
            <span className="toggle-track" />
          </label>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Restore Clipboard After Paste</span>
            <span className="row-desc">Preserves whatever you had copied before dictating</span>
          </div>
          <label className="toggle">
            <input
              type="checkbox"
              checked={settings.restore_clipboard}
              onChange={(e) => void patch({ restore_clipboard: e.target.checked })}
            />
            <span className="toggle-track" />
          </label>
        </div>

        <div className="group-row">
          <div className="row-meta">
            <span className="row-title">Appearance</span>
          </div>
          <div className="segmented">
            {(['system', 'light', 'dark'] as Appearance[]).map((theme) => (
              <button
                key={theme}
                className={settings.appearance === theme ? 'active' : ''}
                onClick={() => void patch({ appearance: theme })}
              >
                {theme.charAt(0).toUpperCase() + theme.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {savedNotice && (
        <div style={{ fontSize: 12, color: 'var(--ok-green)', fontWeight: 500 }}>
          Settings saved
        </div>
      )}
    </>
  );
}
