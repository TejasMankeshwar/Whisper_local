"""Low-latency audio recorder with live RMS telemetry and silence guards."""

from __future__ import annotations

import os
import queue
import tempfile
import threading
import time
from typing import Callable, Optional

import numpy as np
import scipy.io.wavfile as wav
import sounddevice as sd

MIN_DURATION_MS = 220
SILENCE_RMS_THRESHOLD = 0.0025


def compute_normalized_rms(chunk: np.ndarray) -> float:
    """Return a smooth 0..1 normalized loudness value for UI waveform bars."""
    if chunk.size == 0:
        return 0.0
    rms = float(np.sqrt(np.mean(np.square(chunk, dtype=np.float32))))
    # Map typical speech RMS (~0.005 .. 0.18) nicely onto 0..1
    scaled = (rms - 0.0015) / 0.12
    return float(max(0.0, min(1.0, scaled)))


def is_silent_audio(samples: np.ndarray, threshold: float = SILENCE_RMS_THRESHOLD) -> bool:
    """Return True if the captured signal is effectively silent."""
    if samples.size == 0:
        return True
    rms = float(np.sqrt(np.mean(np.square(samples, dtype=np.float32))))
    return rms < threshold


def list_input_devices() -> list[dict]:
    """Enumerate available macOS audio input devices."""
    devices: list[dict] = []
    try:
        default_in = sd.default.device[0] if isinstance(sd.default.device, (list, tuple)) else None
        for idx, info in enumerate(sd.query_devices()):
            if info.get("max_input_channels", 0) > 0:
                devices.append(
                    {
                        "index": idx,
                        "name": str(info.get("name", f"Input {idx}")),
                        "channels": int(info.get("max_input_channels", 1)),
                        "sample_rate": int(info.get("default_samplerate", 16000)),
                        "is_default": idx == default_in,
                    }
                )
    except Exception as exc:
        print(f"Failed to list audio input devices: {exc}")
    return devices


class AudioRecorder:
    """Thread-safe microphone capture with RMS callbacks."""

    def __init__(
        self,
        sample_rate: int = 16000,
        on_level: Optional[Callable[[float, int], None]] = None,
    ) -> None:
        self.sample_rate = sample_rate
        self.channels = 1
        self.on_level = on_level
        self._lock = threading.Lock()
        self._queue: queue.Queue[np.ndarray] = queue.Queue()
        self._recording = False
        self._stream: Optional[sd.InputStream] = None
        self._started_at: float = 0.0
        self._last_level_emit: float = 0.0

    @property
    def is_recording(self) -> bool:
        with self._lock:
            return self._recording

    def _callback(self, indata, frames, time_info, status) -> None:
        if status:
            print(f"Audio stream status: {status}")
        chunk = indata.copy()
        self._queue.put(chunk)

        if self.on_level is not None:
            now = time.monotonic()
            if now - self._last_level_emit >= 0.033:  # ~30 Hz
                self._last_level_emit = now
                level = compute_normalized_rms(chunk)
                elapsed_ms = int((now - self._started_at) * 1000)
                try:
                    self.on_level(level, elapsed_ms)
                except Exception:
                    pass

    def start_recording(self, device_index: Optional[int] = None) -> None:
        with self._lock:
            if self._recording:
                return
            self._queue = queue.Queue()
            self._started_at = time.monotonic()
            self._last_level_emit = 0.0
            self._stream = sd.InputStream(
                samplerate=self.sample_rate,
                channels=self.channels,
                dtype="float32",
                device=device_index,
                callback=self._callback,
            )
            self._stream.start()
            self._recording = True

    def cancel_recording(self) -> None:
        with self._lock:
            self._recording = False
            stream = self._stream
            self._stream = None
        if stream is not None:
            try:
                stream.stop()
                stream.close()
            except Exception:
                pass
        while not self._queue.empty():
            try:
                self._queue.get_nowait()
            except queue.Empty:
                break

    def stop_recording(self) -> tuple[Optional[str], int, Optional[str]]:
        """Stop recording and write a unique temporary WAV file.

        Returns (wav_path, duration_ms, skip_reason).
        """
        with self._lock:
            if not self._recording:
                return None, 0, "Not currently recording"
            self._recording = False
            stream = self._stream
            self._stream = None
            duration_ms = int((time.monotonic() - self._started_at) * 1000)

        if stream is not None:
            try:
                stream.stop()
                stream.close()
            except Exception as exc:
                print(f"Error closing audio stream: {exc}")

        chunks: list[np.ndarray] = []
        while not self._queue.empty():
            try:
                chunks.append(self._queue.get_nowait())
            except queue.Empty:
                break

        if not chunks:
            return None, duration_ms, "No audio samples captured"

        audio_concat = np.concatenate(chunks, axis=0)
        if duration_ms < MIN_DURATION_MS:
            return None, duration_ms, "Recording too short"

        if is_silent_audio(audio_concat):
            return None, duration_ms, "No speech detected"

        fd, file_path = tempfile.mkstemp(prefix="smart_dictation_", suffix=".wav")
        os.close(fd)
        wav.write(file_path, self.sample_rate, audio_concat)
        return file_path, duration_ms, None
