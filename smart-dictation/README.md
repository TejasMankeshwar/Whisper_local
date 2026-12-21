# Smart Dictation

A 100% local, private macOS voice dictation utility built with **Tauri v2**, **React + TypeScript**, and a **managed Python backend** (`faster-whisper` + **Apple Foundation Models** / **Ollama**). Zero cloud AI APIs and zero API keys required.

## Highlights
- **100% On-Device AI Cleanup**:
  - **Apple Foundation Models** (macOS 26+ Apple Intelligence on-device model via native Swift helper)
  - **Ollama** (local models like `gemma3:1b`, `llama3`, auto-discovered from `localhost:11434`)
  - **Local Raw** (direct Whisper transcription with no rewriting)
- **Floating Dictation Pill HUD**: Non-activating translucent overlay with a live 24-bar audio waveform, elapsed timer, morphing states (*Listening → Transcribing → Polishing → Pasted*), and `Esc` cancel.
- **Deterministic Global Hotkeys**: Configurable macOS `CGEventTap` supporting **Right Option (Hold to talk / Double-tap hands-free)**, **Double-Tap Either Option**, and **Option + Space Toggle**.
- **Native Auto-Paste + Clipboard Restore**: Fast `CGEvent` `Cmd+V` paste that preserves your previous clipboard contents.
- **Menu Bar Utility**: Lives quietly in the macOS menu bar when the main window is closed.
- **Dictation Modes & Custom Dictionary**: Built-in **Raw**, **Clean**, **Email**, **Concise**, and **Technical** modes plus custom modes and vocabulary hints.
- **Searchable History & Word Diff**: Local SQLite store in `~/Library/Application Support/SmartDictation/dictation.db`.
- **Live Diagnostics**: Checks macOS permissions, Python sidecar status, Whisper model preload state, Apple Foundation Models availability, Ollama reachability, and backend logs.

## Setup

### 1. Python Environment
```bash
cd smart-dictation
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
```

### 2. Frontend Dependencies
```bash
npm install
```

### 3. (Optional) Compile Apple Foundation Models Helper
On macOS 26+ with Xcode Command Line Tools installed:
```bash
npm run build:apple-fm
```
If you prefer Ollama or haven't compiled the helper yet, switch the engine to **Ollama** or **Local Raw** in **Settings** (`⌘4`).

### 4. Run in Development
```bash
npm run tauri dev
```

## Testing & Verification
```bash
python3 -m unittest discover -s tests
npx tsc --noEmit && npm run build
cd src-tauri && cargo check
```
