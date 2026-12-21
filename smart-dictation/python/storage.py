"""SQLite persistence for Smart Dictation settings, history, modes, and dictionary."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional


DEFAULT_APP_DIR = (
    Path.home() / "Library" / "Application Support" / "SmartDictation"
)

DEFAULT_SETTINGS: dict[str, Any] = {
    "provider": "apple",  # apple | ollama | none
    "ollama_model": "qwen2.5:1.5b-instruct-q8_0",
    "ollama_url": "http://localhost:11434",
    "whisper_model": "small.en",
    "language": "en",
    "auto_paste": True,
    "restore_clipboard": True,
    "hotkey_mode": "right_option_hybrid",  # right_option_hybrid | double_option | option_space | disabled
    "active_mode_id": "clean",
    "microphone_index": None,
    "appearance": "system",  # system | light | dark
    "show_hud": True,
    "launch_in_tray": False,
}

BUILTIN_MODES: list[dict[str, Any]] = [
    {
        "id": "raw",
        "name": "Raw",
        "description": "Direct Whisper transcript with no AI rewriting.",
        "system_prompt": "",
        "use_ai": False,
        "is_builtin": True,
        "sort_order": 0,
    },
    {
        "id": "clean",
        "name": "Clean",
        "description": "Removes fillers, repetitions, and self-corrections while preserving voice.",
        "system_prompt": (
            "Convert raw speech-to-text transcripts into clean, polished written text "
            "while preserving the speaker's intended meaning and tone exactly. "
            "Remove filler words (um, uh, er, ah, hmm, like, you know, I mean), "
            "repeated words, and false starts. Resolve self-corrections (keeping only "
            "the final intended value). Add natural punctuation, capitalization, and "
            "number/currency/date formatting. Do not add new facts. Return ONLY the "
            "cleaned text with no quotes, markdown, or commentary."
        ),
        "use_ai": True,
        "is_builtin": True,
        "sort_order": 1,
    },
    {
        "id": "email",
        "name": "Email",
        "description": "Polished, professional phrasing ready to send.",
        "system_prompt": (
            "Rewrite the raw speech-to-text transcript as a clear, concise, professional "
            "message or email body. Remove fillers, fix self-corrections, organize into "
            "crisp sentences and natural paragraphs when helpful, and preserve every "
            "fact, date, and request. Return ONLY the rewritten text with no subject line "
            "unless spoken, and no quotes, markdown, or commentary."
        ),
        "use_ai": True,
        "is_builtin": True,
        "sort_order": 2,
    },
    {
        "id": "concise",
        "name": "Concise",
        "description": "Tight, crisp wording with zero fluff.",
        "system_prompt": (
            "Clean up the raw speech-to-text transcript and tighten it so it is as brief "
            "and direct as possible without losing any factual detail or intent. Remove "
            "all fillers, hedging, repetition, and self-corrections. Return ONLY the "
            "concise text with no quotes, markdown, or commentary."
        ),
        "use_ai": True,
        "is_builtin": True,
        "sort_order": 3,
    },
    {
        "id": "technical",
        "name": "Technical",
        "description": "Accurate punctuation for code, APIs, commands, and specs.",
        "system_prompt": (
            "Clean up the raw speech-to-text transcript for engineering/technical writing. "
            "Remove fillers and resolve self-corrections. Preserve technical terms, "
            "identifiers, flags, paths, acronyms, and numbers with exact spelling. Use "
            "clean sentence punctuation without wrapping output in markdown fences or "
            "commentary. Return ONLY the cleaned text."
        ),
        "use_ai": True,
        "is_builtin": True,
        "sort_order": 4,
    },
]


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Storage:
    """Thread-safe SQLite store for app state."""

    def __init__(
        self,
        db_path: Optional[Path | str] = None,
        legacy_settings_path: Optional[Path | str] = None,
    ) -> None:
        if db_path is None:
            env_dir = os.environ.get("SMART_DICTATION_DATA_DIR")
            app_dir = Path(env_dir) if env_dir else DEFAULT_APP_DIR
            app_dir.mkdir(parents=True, exist_ok=True)
            self.db_path = app_dir / "dictation.db"
        else:
            self.db_path = Path(db_path)
            self.db_path.parent.mkdir(parents=True, exist_ok=True)

        self._lock = threading.Lock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()
        self._seed_builtin_modes()

        if legacy_settings_path is not None:
            self._migrate_legacy_settings(Path(legacy_settings_path))

        # Automatically migrate any previously stored cloud provider value to local Apple FM
        current = self.get_settings()
        if current.get("provider") not in ("apple", "ollama", "none"):
            self.update_settings({"provider": "apple"})

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS modes (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    system_prompt TEXT NOT NULL DEFAULT '',
                    use_ai INTEGER NOT NULL DEFAULT 1,
                    is_builtin INTEGER NOT NULL DEFAULT 0,
                    sort_order INTEGER NOT NULL DEFAULT 100
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS dictionary (
                    id TEXT PRIMARY KEY,
                    term TEXT NOT NULL,
                    replacement TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL
                )
                """
            )
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS history (
                    id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    raw_text TEXT NOT NULL,
                    cleaned_text TEXT NOT NULL,
                    mode_id TEXT NOT NULL,
                    provider TEXT NOT NULL,
                    model TEXT NOT NULL,
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    whisper_ms INTEGER NOT NULL DEFAULT 0,
                    clean_ms INTEGER NOT NULL DEFAULT 0,
                    pasted INTEGER NOT NULL DEFAULT 0,
                    warning TEXT
                )
                """
            )
            cur.execute(
                "CREATE INDEX IF NOT EXISTS idx_history_created ON history(created_at DESC)"
            )
            self._conn.commit()

    def _seed_builtin_modes(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            for mode in BUILTIN_MODES:
                cur.execute(
                    """
                    INSERT OR IGNORE INTO modes
                        (id, name, description, system_prompt, use_ai, is_builtin, sort_order)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        mode["id"],
                        mode["name"],
                        mode["description"],
                        mode["system_prompt"],
                        1 if mode["use_ai"] else 0,
                        1 if mode["is_builtin"] else 0,
                        mode["sort_order"],
                    ),
                )
            self._conn.commit()

    def _migrate_legacy_settings(self, legacy_path: Path) -> None:
        if not legacy_path.exists():
            return
        with self._lock:
            existing = self._conn.execute("SELECT COUNT(*) FROM settings").fetchone()[0]
        if existing > 0:
            return
        try:
            data = json.loads(legacy_path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                allowed = {
                    k: v for k, v in data.items() if k in DEFAULT_SETTINGS
                }
                if allowed.get("provider") not in ("apple", "ollama", "none"):
                    allowed["provider"] = "apple"
                if allowed:
                    self.update_settings(allowed)
        except Exception as exc:
            print(f"Legacy settings migration skipped: {exc}")

    # ------------------------------------------------------------------ Settings
    def get_settings(self) -> dict[str, Any]:
        merged = dict(DEFAULT_SETTINGS)
        with self._lock:
            rows = self._conn.execute("SELECT key, value_json FROM settings").fetchall()
        for row in rows:
            if row["key"] not in DEFAULT_SETTINGS:
                continue
            try:
                merged[row["key"]] = json.loads(row["value_json"])
            except json.JSONDecodeError:
                continue
        if merged.get("provider") not in ("apple", "ollama", "none"):
            merged["provider"] = "apple"
        return merged

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            cur = self._conn.cursor()
            for key, value in patch.items():
                if key not in DEFAULT_SETTINGS:
                    continue
                cur.execute(
                    """
                    INSERT INTO settings (key, value_json) VALUES (?, ?)
                    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
                    """,
                    (key, json.dumps(value)),
                )
            self._conn.commit()
        return self.get_settings()

    # --------------------------------------------------------------------- Modes
    def list_modes(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM modes ORDER BY sort_order ASC, name ASC"
            ).fetchall()
        return [
            {
                "id": r["id"],
                "name": r["name"],
                "description": r["description"],
                "system_prompt": r["system_prompt"],
                "use_ai": bool(r["use_ai"]),
                "is_builtin": bool(r["is_builtin"]),
                "sort_order": r["sort_order"],
            }
            for r in rows
        ]

    def get_mode(self, mode_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            r = self._conn.execute(
                "SELECT * FROM modes WHERE id = ?", (mode_id,)
            ).fetchone()
        if not r:
            return None
        return {
            "id": r["id"],
            "name": r["name"],
            "description": r["description"],
            "system_prompt": r["system_prompt"],
            "use_ai": bool(r["use_ai"]),
            "is_builtin": bool(r["is_builtin"]),
            "sort_order": r["sort_order"],
        }

    def create_mode(
        self,
        name: str,
        description: str = "",
        system_prompt: str = "",
        use_ai: bool = True,
    ) -> dict[str, Any]:
        mode_id = f"custom-{uuid.uuid4().hex[:8]}"
        with self._lock:
            max_order = self._conn.execute(
                "SELECT COALESCE(MAX(sort_order), 10) FROM modes"
            ).fetchone()[0]
            self._conn.execute(
                """
                INSERT INTO modes (id, name, description, system_prompt, use_ai, is_builtin, sort_order)
                VALUES (?, ?, ?, ?, ?, 0, ?)
                """,
                (mode_id, name.strip(), description.strip(), system_prompt.strip(), 1 if use_ai else 0, max_order + 1),
            )
            self._conn.commit()
        return self.get_mode(mode_id)  # type: ignore[return-value]

    def update_mode(
        self,
        mode_id: str,
        name: Optional[str] = None,
        description: Optional[str] = None,
        system_prompt: Optional[str] = None,
        use_ai: Optional[bool] = None,
    ) -> Optional[dict[str, Any]]:
        existing = self.get_mode(mode_id)
        if not existing:
            return None
        with self._lock:
            self._conn.execute(
                """
                UPDATE modes
                SET name = ?, description = ?, system_prompt = ?, use_ai = ?
                WHERE id = ?
                """,
                (
                    existing["name"] if name is None else name.strip(),
                    existing["description"] if description is None else description.strip(),
                    existing["system_prompt"] if system_prompt is None else system_prompt.strip(),
                    existing["use_ai"] if use_ai is None else (1 if use_ai else 0),
                    mode_id,
                ),
            )
            self._conn.commit()
        return self.get_mode(mode_id)

    def delete_mode(self, mode_id: str) -> bool:
        existing = self.get_mode(mode_id)
        if not existing or existing["is_builtin"]:
            return False
        with self._lock:
            self._conn.execute("DELETE FROM modes WHERE id = ?", (mode_id,))
            self._conn.commit()
        if self.get_settings().get("active_mode_id") == mode_id:
            self.update_settings({"active_mode_id": "clean"})
        return True

    # ---------------------------------------------------------------- Dictionary
    def list_dictionary(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM dictionary ORDER BY LOWER(term) ASC"
            ).fetchall()
        return [
            {
                "id": r["id"],
                "term": r["term"],
                "replacement": r["replacement"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]

    def add_dictionary_entry(self, term: str, replacement: str = "") -> dict[str, Any]:
        entry_id = uuid.uuid4().hex[:12]
        now = _utc_now_iso()
        clean_term = term.strip()
        clean_replacement = replacement.strip()
        with self._lock:
            self._conn.execute(
                "INSERT INTO dictionary (id, term, replacement, created_at) VALUES (?, ?, ?, ?)",
                (entry_id, clean_term, clean_replacement, now),
            )
            self._conn.commit()
        return {
            "id": entry_id,
            "term": clean_term,
            "replacement": clean_replacement,
            "created_at": now,
        }

    def delete_dictionary_entry(self, entry_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM dictionary WHERE id = ?", (entry_id,))
            self._conn.commit()
            return cur.rowcount > 0

    # ------------------------------------------------------------------- History
    def add_history(
        self,
        raw_text: str,
        cleaned_text: str,
        mode_id: str,
        provider: str,
        model: str,
        duration_ms: int = 0,
        whisper_ms: int = 0,
        clean_ms: int = 0,
        pasted: bool = False,
        warning: Optional[str] = None,
    ) -> dict[str, Any]:
        record_id = uuid.uuid4().hex[:12]
        now = _utc_now_iso()
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO history (
                    id, created_at, raw_text, cleaned_text, mode_id,
                    provider, model, duration_ms, whisper_ms, clean_ms, pasted, warning
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    record_id,
                    now,
                    raw_text,
                    cleaned_text,
                    mode_id,
                    provider,
                    model,
                    int(duration_ms),
                    int(whisper_ms),
                    int(clean_ms),
                    1 if pasted else 0,
                    warning,
                ),
            )
            self._conn.commit()
        return {
            "id": record_id,
            "created_at": now,
            "raw_text": raw_text,
            "cleaned_text": cleaned_text,
            "mode_id": mode_id,
            "provider": provider,
            "model": model,
            "duration_ms": int(duration_ms),
            "whisper_ms": int(whisper_ms),
            "clean_ms": int(clean_ms),
            "pasted": bool(pasted),
            "warning": warning,
        }

    def list_history(
        self,
        query: str = "",
        mode_id: str = "",
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        sql = "SELECT * FROM history WHERE 1=1"
        params: list[Any] = []
        if query.strip():
            like = f"%{query.strip()}%"
            sql += " AND (raw_text LIKE ? OR cleaned_text LIKE ?)"
            params.extend([like, like])
        if mode_id.strip():
            sql += " AND mode_id = ?"
            params.append(mode_id.strip())
        sql += " ORDER BY created_at DESC LIMIT ?"
        params.append(max(1, min(limit, 500)))

        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
        return [
            {
                "id": r["id"],
                "created_at": r["created_at"],
                "raw_text": r["raw_text"],
                "cleaned_text": r["cleaned_text"],
                "mode_id": r["mode_id"],
                "provider": r["provider"],
                "model": r["model"],
                "duration_ms": r["duration_ms"],
                "whisper_ms": r["whisper_ms"],
                "clean_ms": r["clean_ms"],
                "pasted": bool(r["pasted"]),
                "warning": r["warning"],
            }
            for r in rows
        ]

    def get_history_item(self, record_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            r = self._conn.execute(
                "SELECT * FROM history WHERE id = ?", (record_id,)
            ).fetchone()
        if not r:
            return None
        return {
            "id": r["id"],
            "created_at": r["created_at"],
            "raw_text": r["raw_text"],
            "cleaned_text": r["cleaned_text"],
            "mode_id": r["mode_id"],
            "provider": r["provider"],
            "model": r["model"],
            "duration_ms": r["duration_ms"],
            "whisper_ms": r["whisper_ms"],
            "clean_ms": r["clean_ms"],
            "pasted": bool(r["pasted"]),
            "warning": r["warning"],
        }

    def delete_history_item(self, record_id: str) -> bool:
        with self._lock:
            cur = self._conn.execute("DELETE FROM history WHERE id = ?", (record_id,))
            self._conn.commit()
            return cur.rowcount > 0

    def clear_history(self) -> int:
        with self._lock:
            cur = self._conn.execute("DELETE FROM history")
            self._conn.commit()
            return cur.rowcount

    def close(self) -> None:
        with self._lock:
            self._conn.close()
