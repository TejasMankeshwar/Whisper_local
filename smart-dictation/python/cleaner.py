"""On-device AI transcript cleanup using Apple Foundation Models or local Ollama.

Zero cloud AI APIs, zero API keys — everything stays local on your Mac.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

DEFAULT_SYSTEM_PROMPT = (
    "Convert raw speech-to-text transcripts into clean, polished written text while "
    "preserving the speaker's intended meaning exactly. Remove filler words, "
    "repetitions, and false starts. Resolve self-corrections. Add proper punctuation "
    "and capitalization. Return ONLY the cleaned text."
)

APPLE_FM_BINARY_NAME = "apple_fm_helper"


def find_apple_fm_helper() -> Optional[Path]:
    """Locate the compiled Swift Apple Foundation Models helper binary."""
    env_path = os.environ.get("APPLE_FM_HELPER_PATH", "").strip()
    if env_path:
        candidate = Path(env_path)
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate

    project_root = Path(__file__).resolve().parent.parent
    local_candidates = [
        project_root / "src-tauri" / "bin" / APPLE_FM_BINARY_NAME,
        project_root / "python" / "bin" / APPLE_FM_BINARY_NAME,
    ]
    for candidate in local_candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return candidate

    found = shutil.which(APPLE_FM_BINARY_NAME)
    return Path(found) if found else None


def get_apple_fm_status(helper_path: Optional[Path] = None) -> dict[str, Any]:
    """Inspect whether on-device Apple Foundation Models are ready to use."""
    binary = helper_path if helper_path is not None else find_apple_fm_helper()
    if binary is None or not binary.is_file():
        return {
            "available": False,
            "compiled": False,
            "reason": (
                "Apple Foundation Models helper is not compiled yet. "
                "Run `npm run build:apple-fm` with Xcode Command Line Tools installed."
            ),
            "binary_path": None,
        }

    try:
        proc = subprocess.run(
            [str(binary), "--check"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        stdout = (proc.stdout or "").strip()
        if stdout:
            data = json.loads(stdout)
            return {
                "available": bool(data.get("available", False)),
                "compiled": True,
                "reason": data.get("reason"),
                "binary_path": str(binary),
            }
        return {
            "available": proc.returncode == 0,
            "compiled": True,
            "reason": (proc.stderr or "").strip() or None,
            "binary_path": str(binary),
        }
    except Exception as exc:
        return {
            "available": False,
            "compiled": True,
            "reason": str(exc),
            "binary_path": str(binary),
        }


def strip_thinking(text: str) -> str:
    """Remove reasoning tags and wrapper quotes produced by local LLMs."""
    if not text:
        return ""
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL)
    cleaned = re.sub(
        r"^(Thinking|Steps:|Okay, the user).*?\n\n",
        "",
        cleaned,
        flags=re.IGNORECASE | re.DOTALL,
    )
    cleaned = cleaned.strip()
    if len(cleaned) >= 2 and (
        (cleaned.startswith('"') and cleaned.endswith('"'))
        or (cleaned.startswith("“") and cleaned.endswith("”"))
    ):
        cleaned = cleaned[1:-1].strip()
    return cleaned


def build_dictionary_hint(dictionary: Optional[list[dict[str, Any]]]) -> str:
    """Format custom vocabulary/replacement entries as concise prompt instructions."""
    if not dictionary:
        return ""
    lines: list[str] = []
    for entry in dictionary:
        term = str(entry.get("term", "")).strip()
        replacement = str(entry.get("replacement", "")).strip()
        if not term:
            continue
        if replacement:
            lines.append(f'- Write "{replacement}" instead of "{term}"')
        else:
            lines.append(f'- Preserve exact spelling: "{term}"')
    if not lines:
        return ""
    return "CUSTOM VOCABULARY:\n" + "\n".join(lines[:60])


def list_ollama_models(
    base_url: str = "http://localhost:11434", timeout: float = 2.5
) -> dict[str, Any]:
    """Query local Ollama server for availability and installed models."""
    url = base_url.rstrip("/") + "/api/tags"
    try:
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        models = [
            str(m.get("name", ""))
            for m in payload.get("models", [])
            if m.get("name")
        ]
        return {"reachable": True, "models": models, "error": None}
    except Exception as exc:
        return {"reachable": False, "models": [], "error": str(exc)}


class Cleaner:
    """Cleans raw transcripts using Apple Foundation Models, local Ollama, or passthrough."""

    def __init__(
        self,
        provider: str = "apple",
        ollama_model: str = "qwen2.5:1.5b-instruct-q8_0",
        ollama_url: str = "http://localhost:11434",
    ) -> None:
        self.provider = provider if provider in ("apple", "ollama", "none") else "apple"
        self.ollama_model = ollama_model or "qwen2.5:1.5b-instruct-q8_0"
        self.ollama_url = ollama_url or "http://localhost:11434"

    def update_settings(
        self,
        provider: str,
        ollama_model: str = "qwen2.5:1.5b-instruct-q8_0",
        ollama_url: str = "http://localhost:11434",
    ) -> None:
        self.provider = provider if provider in ("apple", "ollama", "none") else "apple"
        self.ollama_model = ollama_model or "qwen2.5:1.5b-instruct-q8_0"
        self.ollama_url = ollama_url or "http://localhost:11434"

    def clean_text(
        self,
        raw_text: str,
        system_prompt: Optional[str] = None,
        use_ai: bool = True,
        dictionary: Optional[list[dict[str, Any]]] = None,
    ) -> dict[str, Any]:
        """Clean raw_text locally and return structured metadata including any fallback warning."""
        if not raw_text or not raw_text.strip():
            return {
                "cleaned_text": "",
                "warning": None,
                "elapsed_ms": 0,
                "provider": "none",
                "model": "raw",
            }

        if not use_ai or self.provider == "none":
            return {
                "cleaned_text": raw_text.strip(),
                "warning": None,
                "elapsed_ms": 0,
                "provider": "none",
                "model": "raw",
            }

        instructions = (system_prompt or DEFAULT_SYSTEM_PROMPT).strip()
        vocab_hint = build_dictionary_hint(dictionary)
        if vocab_hint:
            instructions = f"{instructions}\n\n{vocab_hint}"

        start = time.monotonic()
        if self.provider == "ollama":
            cleaned, warning = self._clean_with_ollama(raw_text, instructions)
            return {
                "cleaned_text": cleaned,
                "warning": warning,
                "elapsed_ms": int((time.monotonic() - start) * 1000),
                "provider": "ollama",
                "model": self.ollama_model,
            }

        cleaned, warning = self._clean_with_apple_fm(raw_text, instructions)
        return {
            "cleaned_text": cleaned,
            "warning": warning,
            "elapsed_ms": int((time.monotonic() - start) * 1000),
            "provider": "apple",
            "model": "apple-foundation-model",
        }

    def _clean_with_apple_fm(
        self, raw_text: str, instructions: str
    ) -> tuple[str, Optional[str]]:
        binary = find_apple_fm_helper()
        if binary is None:
            return (
                raw_text,
                "Apple Foundation Models helper is not compiled yet (run `npm run build:apple-fm`). Kept raw transcript.",
            )

        payload = json.dumps({"instructions": instructions, "text": raw_text})
        try:
            proc = subprocess.run(
                [str(binary)],
                input=payload,
                capture_output=True,
                text=True,
                timeout=30,
                check=False,
            )
            stdout = (proc.stdout or "").strip()
            if stdout:
                data = json.loads(stdout)
                if data.get("ok") and data.get("text"):
                    cleaned = strip_thinking(str(data["text"]))
                    if cleaned:
                        return cleaned, None
                reason = data.get("error") or "Apple Foundation Model returned no text."
                return raw_text, f"Apple FM fallback: {reason}"

            err = (proc.stderr or "").strip() or f"exit code {proc.returncode}"
            return raw_text, f"Apple FM failed: {err}"
        except subprocess.TimeoutExpired:
            return raw_text, "Apple Foundation Model timed out; kept raw transcript."
        except Exception as exc:
            return raw_text, f"Apple FM failed: {exc}"

    def _clean_with_ollama(
        self, raw_text: str, instructions: str
    ) -> tuple[str, Optional[str]]:
        url = self.ollama_url.rstrip("/") + "/api/chat"
        messages = [
            {"role": "system", "content": instructions},
            {
                "role": "user",
                "content": "um I bought a watermelon for 20 rupees, uh no, actually 21 rupees.",
            },
            {"role": "assistant", "content": "I bought a watermelon for 21 rupees."},
            {
                "role": "user",
                "content": "Hey Sarah, um could you send the invoice on Thursday, no sorry, Friday morning?",
            },
            {"role": "assistant", "content": "Hey Sarah, could you send the invoice on Friday morning?"},
            {"role": "user", "content": raw_text},
        ]
        payload = {
            "model": self.ollama_model,
            "messages": messages,
            "stream": False,
            "think": False,
            "options": {"temperature": 0.1},
        }
        try:
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=45) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            raw_reply = data.get("message", {}).get("content", "")
            cleaned = strip_thinking(raw_reply)
            if cleaned:
                return cleaned, None
            return raw_text, "Ollama returned empty text; kept raw transcript."
        except urllib.error.URLError as exc:
            return raw_text, f"Ollama unreachable ({self.ollama_url}): {exc.reason}"
        except Exception as exc:
            return raw_text, f"Ollama cleanup failed: {exc}"
