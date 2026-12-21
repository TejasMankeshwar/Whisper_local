import { invoke } from '@tauri-apps/api/core';
import type {
  AppleFMStatus,
  AudioDevice,
  BackendConfig,
  DictionaryEntry,
  HealthInfo,
  HistoryRecord,
  Mode,
  OllamaInfo,
  PermissionStatus,
  Settings,
  WsEvent,
} from './types';

let cachedConfig: BackendConfig | null = null;

export async function getBackendConfig(): Promise<BackendConfig> {
  if (cachedConfig) return cachedConfig;
  cachedConfig = await invoke<BackendConfig>('get_backend_config');
  return cachedConfig;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const cfg = await getBackendConfig();
  const headers = new Headers(init.headers);
  if (cfg.token) {
    headers.set('Authorization', `Bearer ${cfg.token}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(`${cfg.base_url}${path}`, { ...init, headers });
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = body.detail;
    } catch {
      // ignore json parse error
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => request<HealthInfo>('/health'),
  getDevices: () => request<{ devices: AudioDevice[] }>('/devices'),
  getAppleFMStatus: () => request<AppleFMStatus>('/apple-fm/status'),
  getOllamaModels: () => request<OllamaInfo>('/ollama/models'),
  reloadModel: () => request<{ status: string; model: string }>('/model/reload', { method: 'POST' }),

  getSettings: () => request<Settings>('/settings'),
  updateSettings: (patch: Partial<Settings>) =>
    request<Settings>('/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  listModes: () => request<{ modes: Mode[] }>('/modes'),
  createMode: (payload: Pick<Mode, 'name' | 'description' | 'system_prompt' | 'use_ai'>) =>
    request<Mode>('/modes', { method: 'POST', body: JSON.stringify(payload) }),
  updateMode: (id: string, payload: Partial<Pick<Mode, 'name' | 'description' | 'system_prompt' | 'use_ai'>>) =>
    request<Mode>(`/modes/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteMode: (id: string) =>
    request<{ deleted: boolean }>(`/modes/${id}`, { method: 'DELETE' }),

  listDictionary: () => request<{ entries: DictionaryEntry[] }>('/dictionary'),
  addDictionaryEntry: (term: string, replacement: string) =>
    request<DictionaryEntry>('/dictionary', {
      method: 'POST',
      body: JSON.stringify({ term, replacement }),
    }),
  deleteDictionaryEntry: (id: string) =>
    request<{ deleted: boolean }>(`/dictionary/${id}`, { method: 'DELETE' }),

  listHistory: (params?: { q?: string; mode_id?: string; limit?: number }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.mode_id) sp.set('mode_id', params.mode_id);
    if (params?.limit) sp.set('limit', String(params.limit));
    const qs = sp.toString();
    return request<{ items: HistoryRecord[] }>(`/history${qs ? `?${qs}` : ''}`);
  },
  deleteHistoryItem: (id: string) =>
    request<{ deleted: boolean }>(`/history/${id}`, { method: 'DELETE' }),
  clearHistory: () => request<{ cleared: number }>('/history', { method: 'DELETE' }),

  start: (modeId?: string) =>
    request<{ status: string }>('/start', {
      method: 'POST',
      body: JSON.stringify(modeId ? { mode_id: modeId } : {}),
    }),
  stop: () => request<{ status: string; reason?: string; duration_ms?: number }>('/stop', { method: 'POST' }),
  cancel: () => request<{ status: string }>('/cancel', { method: 'POST' }),
  reclean: (raw_text: string, mode_id?: string) =>
    request<{
      cleaned_text: string;
      warning: string | null;
      clean_ms: number;
      provider: string;
      model: string;
      mode_id: string;
    }>('/reclean', {
      method: 'POST',
      body: JSON.stringify({ raw_text, mode_id }),
    }),
};

export const native = {
  syncListeningState: (listening: boolean) =>
    invoke('sync_listening_state', { listening }).catch(console.error),
  syncHotkeyMode: (mode: string) =>
    invoke('sync_hotkey_mode', { mode }).catch(console.error),
  pasteText: (text: string, restorePrevious: boolean) =>
    invoke<void>('paste_text', { text, restorePrevious }),
  copyText: (text: string) => invoke<void>('copy_text', { text }),
  checkPermissions: () => invoke<PermissionStatus>('check_permissions'),
  openPrivacyPane: (pane: 'microphone' | 'accessibility' | 'input_monitoring') =>
    invoke<void>('open_privacy_pane', { pane }),
  getBackendLogs: () => invoke<string[]>('get_backend_logs'),
  restartBackend: () => invoke<void>('restart_backend'),
  showMainWindow: () => invoke<void>('show_main_window'),
  setHudVisible: (visible: boolean) =>
    invoke<void>('set_hud_visible', { visible }).catch(console.error),
};

export function connectEventSocket(
  onEvent: (event: WsEvent) => void,
  onConnectionChange?: (connected: boolean) => void
): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let reconnectTimer: number | null = null;

  const connect = async () => {
    if (closed) return;
    try {
      const cfg = await getBackendConfig();
      ws = new WebSocket(cfg.ws_url);
      ws.onopen = () => {
        onConnectionChange?.(true);
      };
      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data) as WsEvent;
          onEvent(parsed);
        } catch {
          // ignore malformed messages
        }
      };
      ws.onerror = () => {
        ws?.close();
      };
      ws.onclose = () => {
        onConnectionChange?.(false);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 1200);
        }
      };
    } catch {
      onConnectionChange?.(false);
      if (!closed) {
        reconnectTimer = window.setTimeout(connect, 1200);
      }
    }
  };

  void connect();

  return () => {
    closed = true;
    if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
    ws?.close();
  };
}
