"""Unit tests for Smart Dictation on-device Python backend core modules."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

PYTHON_DIR = Path(__file__).resolve().parent.parent / "python"
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

from cleaner import Cleaner, build_dictionary_hint, get_apple_fm_status, strip_thinking
from storage import Storage


class TestStorage(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test.db"
        self.storage = Storage(db_path=self.db_path)

    def tearDown(self):
        self.storage.close()
        self.tmp.cleanup()

    def test_builtin_modes_seeded(self):
        modes = self.storage.list_modes()
        ids = {m["id"] for m in modes}
        self.assertTrue({"raw", "clean", "email", "concise", "technical"}.issubset(ids))

    def test_default_provider_is_local_apple_fm(self):
        settings = self.storage.get_settings()
        self.assertEqual(settings["provider"], "apple")
        self.assertNotIn("api_key", settings)

    def test_migrates_legacy_cloud_provider_to_apple(self):
        legacy = Path(self.tmp.name) / "settings.json"
        legacy.write_text(json.dumps({"provider": "gemini", "ollama_model": "llama3", "auto_paste": False}))
        db2 = Path(self.tmp.name) / "migrated.db"
        s2 = Storage(db_path=db2, legacy_settings_path=legacy)
        try:
            cfg = s2.get_settings()
            self.assertEqual(cfg["provider"], "apple")
            self.assertEqual(cfg["ollama_model"], "llama3")
            self.assertFalse(cfg["auto_paste"])
            self.assertNotIn("api_key", cfg)
        finally:
            s2.close()

    def test_custom_mode_crud(self):
        created = self.storage.create_mode("Slack", "Casual chat", "Keep concise", True)
        self.assertEqual(created["name"], "Slack")
        self.assertFalse(created["is_builtin"])
        self.assertTrue(self.storage.delete_mode(created["id"]))
        self.assertFalse(self.storage.delete_mode("clean"))

    def test_dictionary_crud(self):
        entry = self.storage.add_dictionary_entry("whisper local", "WhisperLocal")
        self.assertEqual(len(self.storage.list_dictionary()), 1)
        self.assertTrue(self.storage.delete_dictionary_entry(entry["id"]))
        self.assertEqual(len(self.storage.list_dictionary()), 0)

    def test_history_search_and_clear(self):
        self.storage.add_history("um hello world", "Hello world.", "clean", "apple", "apple-foundation-model", 1200, 300, 200, True)
        self.storage.add_history("uh send invoice", "Send the invoice.", "email", "ollama", "gemma3:1b", 900, 250, 180, True)
        self.assertEqual(len(self.storage.list_history(query="invoice")), 1)
        self.assertEqual(len(self.storage.list_history(mode_id="clean")), 1)
        self.assertEqual(self.storage.clear_history(), 2)
        self.assertEqual(len(self.storage.list_history()), 0)


class TestCleanerHelpers(unittest.TestCase):
    def test_strip_thinking_and_quotes(self):
        self.assertEqual(strip_thinking('<think>hmm let me think</think>\n"Hello world."'), "Hello world.")
        self.assertEqual(strip_thinking("“Clean text.”"), "Clean text.")

    def test_dictionary_hint(self):
        hint = build_dictionary_hint([
            {"term": "whisper local", "replacement": "WhisperLocal"},
            {"term": "Tauri", "replacement": ""},
        ])
        self.assertIn('Write "WhisperLocal" instead of "whisper local"', hint)
        self.assertIn('Preserve exact spelling: "Tauri"', hint)

    def test_raw_mode_passthrough(self):
        cleaner = Cleaner(provider="apple")
        res = cleaner.clean_text("um hello there", use_ai=False)
        self.assertEqual(res["cleaned_text"], "um hello there")
        self.assertIsNone(res["warning"])
        self.assertEqual(res["provider"], "none")

    def test_apple_fm_missing_helper_reports_fallback(self):
        status = get_apple_fm_status(helper_path=Path("/nonexistent/apple_fm_helper"))
        self.assertFalse(status["available"])
        self.assertFalse(status["compiled"])
        cleaner = Cleaner(provider="apple")
        res = cleaner.clean_text("hello world", use_ai=True)
        # When helper is not compiled, raw text is safely returned with a clear warning
        self.assertEqual(res["cleaned_text"], "hello world")
        self.assertIsNotNone(res["warning"])


if __name__ == "__main__":
    unittest.main()
