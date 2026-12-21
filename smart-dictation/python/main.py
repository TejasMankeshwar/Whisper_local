"""Smart Dictation local FastAPI + WebSocket backend (100% on-device)."""

from __future__ import annotations

import asyncio
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

import uvicorn
from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from cleaner import Cleaner, get_apple_fm_status, list_ollama_models
from recorder import AudioRecorder, list_input_devices
from storage import Storage
from transcriber import Transcriber

API_TOKEN = os.environ.get("DICTATION_API_TOKEN", "").strip()
PORT = int(os.environ.get("DICTATION_PORT", "8765"))
LEGACY_SETTINGS_PATH = Path(__file__).parent / "settings.json"


class ConnectionManager:
    """Broadcasts structured real-time events to connected UI windows."""

    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._connections.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self._connections.discard(ws)

    async def broadcast(self, event: dict[str, Any]) -> None:
        stale: list[WebSocket] = []
        for ws in list(self._connections):
            try:
                await ws.send_json(event)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self._connections.discard(ws)

    def broadcast_threadsafe(self, event: dict[str, Any]) -> None:
        if self._loop is None or not self._loop.is_running():
            return
        try:
            asyncio.run_coroutine_threadsafe(self.broadcast(event), self._loop)
        except Exception:
            pass


ws_manager = ConnectionManager()
storage = Storage(legacy_settings_path=LEGACY_SETTINGS_PATH)
initial_settings = storage.get_settings()

state_lock = threading.Lock()
app_state: dict[str, Any] = {
    "status": "idle",  # idle | listening | transcribing | polishing | done | error
    "cancel_token": 0,
    "last_error": None,
}


def set_status(status: str, error: Optional[str] = None) -> None:
    with state_lock:
        app_state["status"] = status
        app_state["last_error"] = error
    ws_manager.broadcast_threadsafe({"type": "status", "status": status, "error": error})


def on_audio_level(level: float, elapsed_ms: int) -> None:
    ws_manager.broadcast_threadsafe(
        {"type": "level", "level": level, "elapsed_ms": elapsed_ms}
    )


def on_model_status(status: str, error: Optional[str]) -> None:
    ws_manager.broadcast_threadsafe(
        {"type": "model_status", "status": status, "error": error}
    )


recorder = AudioRecorder(on_level=on_audio_level)
transcriber = Transcriber(
    model_size=str(initial_settings.get("whisper_model", "small.en")),
    on_status=on_model_status,
)
cleaner = Cleaner(
    provider=str(initial_settings.get("provider", "apple")),
    ollama_model=str(initial_settings.get("ollama_model", "qwen2.5:1.5b-instruct-q8_0")),
    ollama_url=str(initial_settings.get("ollama_url", "http://localhost:11434")),
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ws_manager.set_loop(asyncio.get_running_loop())
    # Preload Whisper in background so first dictation feels instant
    transcriber.preload_async(str(storage.get_settings().get("whisper_model", "small.en")))
    yield
    recorder.cancel_recording()
    storage.close()


app = FastAPI(title="Smart Dictation Backend", version="2.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def require_auth(authorization: Optional[str] = Header(default=None)) -> None:
    if not API_TOKEN:
        return
    expected = f"Bearer {API_TOKEN}"
    if authorization != expected:
        raise HTTPException(status_code=401, detail="Invalid or missing session token")


# ------------------------------------------------------------------ Schemas
class SettingsPatch(BaseModel):
    provider: Optional[str] = None
    ollama_model: Optional[str] = None
    ollama_url: Optional[str] = None
    whisper_model: Optional[str] = None
    language: Optional[str] = None
    auto_paste: Optional[bool] = None
    restore_clipboard: Optional[bool] = None
    hotkey_mode: Optional[str] = None
    active_mode_id: Optional[str] = None
    microphone_index: Optional[int] = None
    appearance: Optional[str] = None
    show_hud: Optional[bool] = None
    launch_in_tray: Optional[bool] = None


class ModeCreate(BaseModel):
    name: str
    description: str = ""
    system_prompt: str = ""
    use_ai: bool = True


class ModeUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    system_prompt: Optional[str] = None
    use_ai: Optional[bool] = None


class DictionaryCreate(BaseModel):
    term: str
    replacement: str = ""


class RecleanRequest(BaseModel):
    raw_text: str
    mode_id: Optional[str] = None


class StartRequest(BaseModel):
    mode_id: Optional[str] = None


# ---------------------------------------------------------------- WebSocket
@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket, token: Optional[str] = Query(default=None)):
    if API_TOKEN and token != API_TOKEN:
        await ws.close(code=1008)
        return
    await ws_manager.connect(ws)
    await ws.send_json(
        {
            "type": "snapshot",
            "status": app_state["status"],
            "model_status": transcriber.status,
            "model_size": transcriber.model_size,
            "model_error": transcriber.last_error,
        }
    )
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        ws_manager.disconnect(ws)
    except Exception:
        ws_manager.disconnect(ws)


# -------------------------------------------------------------- Health / Info
@app.get("/health")
def get_health():
    settings = storage.get_settings()
    ollama_info = list_ollama_models(
        str(settings.get("ollama_url", "http://localhost:11434")), timeout=1.2
    )
    return {
        "ok": True,
        "status": app_state["status"],
        "last_error": app_state["last_error"],
        "whisper": {
            "model": transcriber.model_size,
            "status": transcriber.status,
            "error": transcriber.last_error,
        },
        "apple_fm": get_apple_fm_status(),
        "ollama": ollama_info,
        "provider": settings.get("provider"),
    }


@app.get("/devices", dependencies=[Depends(require_auth)])
def get_devices():
    return {"devices": list_input_devices()}


@app.get("/apple-fm/status", dependencies=[Depends(require_auth)])
def apple_fm_status():
    return get_apple_fm_status()


@app.get("/ollama/models", dependencies=[Depends(require_auth)])
def get_ollama_models():
    url = str(storage.get_settings().get("ollama_url", "http://localhost:11434"))
    return list_ollama_models(url, timeout=2.5)


@app.post("/model/reload", dependencies=[Depends(require_auth)])
def reload_model():
    model_size = str(storage.get_settings().get("whisper_model", "small.en"))
    transcriber.preload_async(model_size)
    return {"status": "loading", "model": model_size}


# ----------------------------------------------------------------- Settings
@app.get("/settings", dependencies=[Depends(require_auth)])
def get_settings():
    return storage.get_settings()


@app.put("/settings", dependencies=[Depends(require_auth)])
def put_settings(patch: SettingsPatch):
    data = patch.model_dump(exclude_none=True)
    if "provider" in data and data["provider"] not in ("apple", "ollama", "none"):
        raise HTTPException(
            status_code=400,
            detail="Unsupported provider. Use 'apple', 'ollama', or 'none'.",
        )

    prev = storage.get_settings()
    updated = storage.update_settings(data)

    cleaner.update_settings(
        provider=str(updated.get("provider", "apple")),
        ollama_model=str(updated.get("ollama_model", "qwen2.5:1.5b-instruct-q8_0")),
        ollama_url=str(updated.get("ollama_url", "http://localhost:11434")),
    )

    if updated.get("whisper_model") != prev.get("whisper_model"):
        transcriber.preload_async(str(updated.get("whisper_model", "small.en")))

    ws_manager.broadcast_threadsafe(
        {"type": "settings_updated", "active_mode_id": updated.get("active_mode_id")}
    )
    return updated


# -------------------------------------------------------------------- Modes
@app.get("/modes", dependencies=[Depends(require_auth)])
def list_modes():
    return {"modes": storage.list_modes()}


@app.post("/modes", dependencies=[Depends(require_auth)])
def create_mode(payload: ModeCreate):
    if not payload.name.strip():
        raise HTTPException(status_code=400, detail="Mode name is required")
    return storage.create_mode(
        name=payload.name,
        description=payload.description,
        system_prompt=payload.system_prompt,
        use_ai=payload.use_ai,
    )


@app.put("/modes/{mode_id}", dependencies=[Depends(require_auth)])
def update_mode(mode_id: str, payload: ModeUpdate):
    updated = storage.update_mode(
        mode_id=mode_id,
        name=payload.name,
        description=payload.description,
        system_prompt=payload.system_prompt,
        use_ai=payload.use_ai,
    )
    if updated is None:
        raise HTTPException(status_code=404, detail="Mode not found")
    return updated


@app.delete("/modes/{mode_id}", dependencies=[Depends(require_auth)])
def delete_mode(mode_id: str):
    if not storage.delete_mode(mode_id):
        raise HTTPException(status_code=400, detail="Mode not found or built-in")
    return {"deleted": True}


# --------------------------------------------------------------- Dictionary
@app.get("/dictionary", dependencies=[Depends(require_auth)])
def list_dictionary():
    return {"entries": storage.list_dictionary()}


@app.post("/dictionary", dependencies=[Depends(require_auth)])
def add_dictionary(payload: DictionaryCreate):
    if not payload.term.strip():
        raise HTTPException(status_code=400, detail="Term is required")
    return storage.add_dictionary_entry(payload.term, payload.replacement)


@app.delete("/dictionary/{entry_id}", dependencies=[Depends(require_auth)])
def delete_dictionary(entry_id: str):
    if not storage.delete_dictionary_entry(entry_id):
        raise HTTPException(status_code=404, detail="Entry not found")
    return {"deleted": True}


# ------------------------------------------------------------------ History
@app.get("/history", dependencies=[Depends(require_auth)])
def list_history(
    q: str = Query(default=""),
    mode_id: str = Query(default=""),
    limit: int = Query(default=100, ge=1, le=500),
):
    return {"items": storage.list_history(query=q, mode_id=mode_id, limit=limit)}


@app.delete("/history/{record_id}", dependencies=[Depends(require_auth)])
def delete_history_item(record_id: str):
    if not storage.delete_history_item(record_id):
        raise HTTPException(status_code=404, detail="Record not found")
    return {"deleted": True}


@app.delete("/history", dependencies=[Depends(require_auth)])
def clear_history():
    removed = storage.clear_history()
    return {"cleared": removed}


# ------------------------------------------------------- Dictation Lifecycle
def _process_audio_pipeline(
    audio_path: str,
    duration_ms: int,
    token: int,
    mode_id: str,
) -> None:
    try:
        settings = storage.get_settings()
        dictionary = storage.list_dictionary()
        terms = [
            d["replacement"] or d["term"]
            for d in dictionary
            if d.get("term") or d.get("replacement")
        ]
        mode = storage.get_mode(mode_id) or storage.get_mode("clean")
        use_ai = bool(mode["use_ai"]) if mode else True
        system_prompt = mode["system_prompt"] if mode else ""

        with state_lock:
            if app_state["cancel_token"] != token:
                return

        set_status("transcribing")
        raw_text, whisper_ms, _lang = transcriber.transcribe(
            audio_path,
            language=str(settings.get("language", "en")),
            dictionary_terms=terms,
        )

        with state_lock:
            if app_state["cancel_token"] != token:
                return

        if not raw_text:
            set_status("idle")
            ws_manager.broadcast_threadsafe(
                {"type": "notice", "message": "No speech detected"}
            )
            return

        if use_ai and settings.get("provider", "apple") != "none":
            set_status("polishing")

        clean_result = cleaner.clean_text(
            raw_text,
            system_prompt=system_prompt,
            use_ai=use_ai,
            dictionary=dictionary,
        )

        with state_lock:
            if app_state["cancel_token"] != token:
                return

        cleaned_text = clean_result["cleaned_text"]
        record = storage.add_history(
            raw_text=raw_text,
            cleaned_text=cleaned_text,
            mode_id=mode["id"] if mode else mode_id,
            provider=clean_result["provider"],
            model=clean_result["model"],
            duration_ms=duration_ms,
            whisper_ms=whisper_ms,
            clean_ms=clean_result["elapsed_ms"],
            pasted=bool(settings.get("auto_paste", True)),
            warning=clean_result["warning"],
        )

        ws_manager.broadcast_threadsafe(
            {
                "type": "result",
                "record": record,
                "auto_paste": bool(settings.get("auto_paste", True)),
                "restore_clipboard": bool(settings.get("restore_clipboard", True)),
            }
        )
        set_status("done")

    except Exception as exc:
        set_status("error", str(exc))
    finally:
        if audio_path and os.path.exists(audio_path):
            try:
                os.remove(audio_path)
            except OSError:
                pass


@app.post("/start", dependencies=[Depends(require_auth)])
def start_recording(payload: Optional[StartRequest] = None):
    if recorder.is_recording:
        return {"status": "already_listening"}

    settings = storage.get_settings()
    mic_idx = settings.get("microphone_index")
    try:
        recorder.start_recording(device_index=mic_idx)
    except Exception as exc:
        set_status("error", f"Microphone error: {exc}")
        raise HTTPException(status_code=500, detail=f"Microphone error: {exc}")

    with state_lock:
        app_state["cancel_token"] += 1
        app_state["active_run_mode"] = (
            payload.mode_id
            if payload and payload.mode_id
            else settings.get("active_mode_id", "clean")
        )

    set_status("listening")
    return {"status": "listening"}


@app.post("/stop", dependencies=[Depends(require_auth)])
def stop_recording():
    if not recorder.is_recording:
        return {"status": "not_listening"}

    audio_path, duration_ms, skip_reason = recorder.stop_recording()
    if not audio_path:
        set_status("idle")
        ws_manager.broadcast_threadsafe(
            {"type": "notice", "message": skip_reason or "No audio recorded"}
        )
        return {"status": "skipped", "reason": skip_reason, "duration_ms": duration_ms}

    with state_lock:
        token = app_state["cancel_token"]
        mode_id = str(
            app_state.get("active_run_mode")
            or storage.get_settings().get("active_mode_id", "clean")
        )

    set_status("transcribing")
    worker = threading.Thread(
        target=_process_audio_pipeline,
        args=(audio_path, duration_ms, token, mode_id),
        daemon=True,
        name="dictation-pipeline",
    )
    worker.start()
    return {"status": "processing", "duration_ms": duration_ms}


@app.post("/cancel", dependencies=[Depends(require_auth)])
def cancel_recording():
    with state_lock:
        app_state["cancel_token"] += 1
    recorder.cancel_recording()
    set_status("idle")
    return {"status": "cancelled"}


@app.post("/reclean", dependencies=[Depends(require_auth)])
def reclean_text(payload: RecleanRequest):
    if not payload.raw_text.strip():
        raise HTTPException(status_code=400, detail="raw_text is empty")
    settings = storage.get_settings()
    mode_id = payload.mode_id or str(settings.get("active_mode_id", "clean"))
    mode = storage.get_mode(mode_id) or storage.get_mode("clean")
    dictionary = storage.list_dictionary()
    result = cleaner.clean_text(
        payload.raw_text,
        system_prompt=mode["system_prompt"] if mode else "",
        use_ai=bool(mode["use_ai"]) if mode else True,
        dictionary=dictionary,
    )
    return {
        "cleaned_text": result["cleaned_text"],
        "warning": result["warning"],
        "clean_ms": result["elapsed_ms"],
        "provider": result["provider"],
        "model": result["model"],
        "mode_id": mode["id"] if mode else mode_id,
    }


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
