"""Clipboard utilities for copy and non-destructive paste fallback."""

from __future__ import annotations

import subprocess
import time
from typing import Optional

import pyperclip


def get_clipboard() -> Optional[str]:
    """Read current clipboard text safely, returning None on failure."""
    try:
        return pyperclip.paste()
    except Exception:
        return None


def set_clipboard(text: str) -> bool:
    """Write text to the macOS clipboard."""
    try:
        pyperclip.copy(text)
        return True
    except Exception as exc:
        print(f"Clipboard copy failed: {exc}")
        return False


def paste_text(text: str, restore_previous: bool = True) -> bool:
    """Fallback AppleScript paste with optional clipboard restoration.

    The Tauri Rust shell prefers native CGEvent paste (paste.rs) for lower latency;
    this helper remains available when running the Python backend standalone.
    """
    previous = get_clipboard() if restore_previous else None
    if not set_clipboard(text):
        return False

    time.sleep(0.06)
    applescript = (
        'tell application "System Events" to keystroke "v" using command down'
    )
    ok = False
    try:
        subprocess.run(["osascript", "-e", applescript], check=True)
        ok = True
    except subprocess.CalledProcessError as exc:
        print(f"Error simulating paste: {exc}")
    finally:
        if restore_previous and previous is not None:
            time.sleep(0.18)
            set_clipboard(previous)
    return ok
