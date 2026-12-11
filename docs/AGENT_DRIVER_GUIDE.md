# Agent Driver Bridge (`Fixes #54`)

Drive any character in **LangCore Live2D Studio** (Web Studio, OBS browser source, or Electron Desktop Pet) programmatically from an AI Agent — whether a Neuro-sama-style streaming VTuber brain or a Coding Agent companion (Claude Code, Codex, Cursor, OpenClaw).

The bridge is **TTS-agnostic** and **character-pack-agnostic**: bring any TTS provider (Edge-TTS, CosyVoice, GPT-SoVITS, ElevenLabs, OpenAI) or drive text-only AIUEO visemes, and discover the active character's expressions and declarative props dynamically at runtime.

---

## Architecture

- **Server Core**: `server/agentDriverCore.ts` + thin Vite dev plugin `server/agentDriverPlugin.ts`
- **WebSocket**: `ws://127.0.0.1:5173/ws/agent-driver?role=studio|pet`
- **HTTP Control API**: `http://127.0.0.1:5173/api/agent/*`
- **Frontend Runtime**: `src/engine/agentDriver.ts` + pure timeline math `src/engine/agentTimeline.ts`
- **Zero-Dependency MCP Wrapper**: `scripts/agent-mcp-server.mjs` (`npm run mcp:agent`)

### Security Model (Local-First)

Because Vite dev binds `host: true` by default, the Agent Driver bridge **strictly enforces loopback access** (`127.0.0.1`, `::1`, `localhost` + `Host` + `Origin` validation) and returns `403` for non-local requests.
- To explicitly allow LAN clients on a trusted private network, launch dev with `AGENT_DRIVER_ALLOW_LAN=1 npm run dev`.
- Export uploads (`POST /api/agent/upload-export`) are confined inside `exports/` with a `.webm` allowlist, symlink escape checks, and a 128 MB cap.
- Local audio streaming (`GET /api/agent/audio/*`) is confined inside `exports/audio/` with a `.wav`/`.mp3`/`.ogg`/`.webm` allowlist and supports HTTP `Range` requests.

---

## HTTP API Quick Start

Start the dev server (`npm run dev`) and open `http://127.0.0.1:5173/` (or launch Desktop Pet).

### 1. Discover Connected Clients & Capabilities

```bash
curl -s http://127.0.0.1:5173/api/agent/status | jq
```

Returns connected `studio` / `pet` clients, which client is `primary`, current `characterId`, `availableCharacters`, `expressions`, and declarative `props` (with live `visible` flags).

### 2. Set Semantic State, Expression & Props (Coding Agent Hooks)

```bash
curl -s -X POST http://127.0.0.1:5173/api/agent/state \
  -H 'Content-Type: application/json' \
  -d '{
    "state": "thinking",
    "expression": "focused",
    "props": {}
  }'
```

Supported `state` values: `idle`, `listening`, `thinking`, `speaking`, `working`, `error`.

### 3. Stream Speech & Keyframe Performances (FIFO Queue)

```bash
curl -s -X POST http://127.0.0.1:5173/api/agent/perform \
  -H 'Content-Type: application/json' \
  -d '{
    "mode": "queue",
    "expression": "happy",
    "speech": {
      "text": "Hello! I am running live as an AI Live2D companion.",
      "rate": 1.05
    },
    "keyframes": [
      { "t": 0.0, "params": { "ParamAngleX": 0, "ParamAngleZ": 0 } },
      { "t": 0.6, "ease": "easeInOut", "params": { "ParamAngleX": 14, "ParamAngleZ": -6 } },
      { "t": 1.4, "ease": "easeOut", "params": { "ParamAngleX": -10, "ParamAngleZ": 5 } }
    ]
  }'
```

- **External TTS Audio**: pass either `speech.audioBase64` (+ `speech.audioMime`, e.g. `audio/wav`) or `speech.audioUrl` (e.g. `/api/agent/audio/line1.wav` placed under `exports/audio/`). Web Audio `AnalyserNode` RMS automatically fuses with the `viseme.ts` AIUEO mouth timeline.
- **Multi-Client Audio Safety**: when both Web Studio and Desktop Pet are open, `target: "primary"` (the default) routes audio and recording to a single primary owner (`pet` if open, else `studio`) to prevent audio echo or export file collisions.
- **Optional Transparent WebM Export**: include `"record": { "outputPath": "exports/demo.webm", "fps": 30 }` to record the WebGL2 canvas and save directly into `exports/`.

### 4. Instant Barge-In / Interrupt

```bash
curl -s -X POST http://127.0.0.1:5173/api/agent/interrupt \
  -H 'Content-Type: application/json' \
  -d '{ "resetState": true }'
```

Flushes queued clips, stops active audio immediately, and smoothly blends parameters back to idle over ~0.35 s (no harsh snap-back).

---

## MCP Integration (Claude Code / Codex / Cursor / OpenClaw)

Add the zero-dependency stdio MCP server to your agent config:

```json
{
  "mcpServers": {
    "live2d-avatar": {
      "command": "node",
      "args": ["scripts/agent-mcp-server.mjs"],
      "env": {
        "AGENT_DRIVER_URL": "http://127.0.0.1:5173"
      }
    }
  }
}
```

Exposed MCP tools:
- `avatar_get_capabilities` — inspect active character, expressions, and props
- `avatar_perform` — queue or interrupt speech + keyframe clips
- `avatar_set_state` — update semantic state (`idle`/`listening`/`thinking`/`speaking`/`working`/`error`), expression, or character
- `avatar_toggle_props` — toggle character props discovered via `avatar_get_capabilities`
- `avatar_interrupt` — immediate barge-in and queue flush
