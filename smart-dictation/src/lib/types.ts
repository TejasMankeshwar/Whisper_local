export type DictationStatus =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'polishing'
  | 'done'
  | 'error';

export type HotkeyMode =
  | 'right_option_hybrid'
  | 'double_option'
  | 'option_space'
  | 'disabled';

export type AIProvider = 'apple' | 'ollama' | 'none';
export type Appearance = 'system' | 'light' | 'dark';

export interface BackendConfig {
  base_url: string;
  ws_url: string;
  token: string;
  port: number;
  managed: boolean;
}

export interface Settings {
  provider: AIProvider;
  ollama_model: string;
  ollama_url: string;
  whisper_model: string;
  language: string;
  auto_paste: boolean;
  restore_clipboard: boolean;
  hotkey_mode: HotkeyMode;
  active_mode_id: string;
  microphone_index: number | null;
  appearance: Appearance;
  show_hud: boolean;
  launch_in_tray: boolean;
}

export interface Mode {
  id: string;
  name: string;
  description: string;
  system_prompt: string;
  use_ai: boolean;
  is_builtin: boolean;
  sort_order: number;
}

export interface DictionaryEntry {
  id: string;
  term: string;
  replacement: string;
  created_at: string;
}

export interface HistoryRecord {
  id: string;
  created_at: string;
  raw_text: string;
  cleaned_text: string;
  mode_id: string;
  provider: string;
  model: string;
  duration_ms: number;
  whisper_ms: number;
  clean_ms: number;
  pasted: boolean;
  warning: string | null;
}

export interface AudioDevice {
  index: number;
  name: string;
  channels: number;
  sample_rate: number;
  is_default: boolean;
}

export interface OllamaInfo {
  reachable: boolean;
  models: string[];
  error: string | null;
}

export interface AppleFMStatus {
  available: boolean;
  compiled: boolean;
  reason: string | null;
  binary_path: string | null;
}

export interface HealthInfo {
  ok: boolean;
  status: DictationStatus;
  last_error: string | null;
  whisper: {
    model: string;
    status: 'unloaded' | 'loading' | 'ready' | 'error';
    error: string | null;
  };
  apple_fm: AppleFMStatus;
  ollama: OllamaInfo;
  provider: AIProvider;
}

export interface PermissionStatus {
  accessibility: boolean;
  input_monitoring_hint: boolean;
}

export type WsEvent =
  | {
      type: 'snapshot';
      status: DictationStatus;
      model_status: 'unloaded' | 'loading' | 'ready' | 'error';
      model_size: string;
      model_error: string | null;
    }
  | { type: 'status'; status: DictationStatus; error?: string | null }
  | { type: 'level'; level: number; elapsed_ms: number }
  | {
      type: 'model_status';
      status: 'unloaded' | 'loading' | 'ready' | 'error';
      error: string | null;
    }
  | {
      type: 'result';
      record: HistoryRecord;
      auto_paste: boolean;
      restore_clipboard: boolean;
    }
  | { type: 'notice'; message: string }
  | { type: 'settings_updated'; active_mode_id: string };
