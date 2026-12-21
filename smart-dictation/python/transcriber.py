"""Local Whisper transcriber with background preloading and VAD filtering."""

from __future__ import annotations

import os
import threading
import time
from typing import Callable, Optional

from faster_whisper import WhisperModel


class Transcriber:
    """Manages a faster-whisper model with thread-safe lazy/background loading."""

    def __init__(
        self,
        model_size: str = "small.en",
        on_status: Optional[Callable[[str, Optional[str]], None]] = None,
    ) -> None:
        self.model_size = model_size
        self.on_status = on_status
        self.status: str = "unloaded"  # unloaded | loading | ready | error
        self.last_error: Optional[str] = None
        self._model: Optional[WhisperModel] = None
        self._lock = threading.Lock()

    def _emit_status(self, status: str, error: Optional[str] = None) -> None:
        self.status = status
        self.last_error = error
        if self.on_status is not None:
            try:
                self.on_status(status, error)
            except Exception:
                pass

    def load(self, model_size: Optional[str] = None) -> None:
        """Load (or reload) the configured Whisper model."""
        target = model_size or self.model_size
        with self._lock:
            if self._model is not None and self.model_size == target and self.status == "ready":
                return
            self.model_size = target
            self._emit_status("loading", None)
            try:
                model = WhisperModel(target, device="cpu", compute_type="int8")
                self._model = model
                self._emit_status("ready", None)
            except Exception as exc:
                self._model = None
                self._emit_status("error", str(exc))
                raise

    def preload_async(self, model_size: Optional[str] = None) -> None:
        """Start loading the Whisper model in a daemon background thread."""
        target = model_size or self.model_size

        def _worker() -> None:
            try:
                self.load(target)
            except Exception as exc:
                print(f"Whisper preload failed ({target}): {exc}")

        threading.Thread(target=_worker, daemon=True, name="whisper-preload").start()

    def transcribe(
        self,
        audio_path: str,
        language: str = "en",
        dictionary_terms: Optional[list[str]] = None,
    ) -> tuple[str, int, str]:
        """Transcribe an audio file.

        Returns (text, elapsed_ms, detected_language).
        """
        if not audio_path or not os.path.exists(audio_path):
            return "", 0, language

        if self._model is None or self.status != "ready":
            self.load(self.model_size)

        with self._lock:
            model = self._model
        if model is None:
            raise RuntimeError("Whisper model is not loaded")

        lang_arg = None if not language or language == "auto" else language
        # For English-only checkpoints, always pass None or 'en'
        if self.model_size.endswith(".en"):
            lang_arg = "en"

        initial_prompt = None
        if dictionary_terms:
            clean_terms = [t.strip() for t in dictionary_terms if t.strip()]
            if clean_terms:
                initial_prompt = "Vocabulary: " + ", ".join(clean_terms[:50])

        start = time.monotonic()
        segments, info = model.transcribe(
            audio_path,
            beam_size=5,
            language=lang_arg,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 400},
            initial_prompt=initial_prompt,
        )
        text = " ".join(segment.text.strip() for segment in segments if segment.text.strip())
        elapsed_ms = int((time.monotonic() - start) * 1000)
        detected_lang = getattr(info, "language", lang_arg or "en") or "en"
        return text.strip(), elapsed_ms, detected_lang
