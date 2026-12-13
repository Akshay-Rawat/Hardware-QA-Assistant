# Local Linux Hardware Q&A Assistant

A full-stack natural-language hardware Q&A assistant that inspects a Linux laptop's real hardware via allow-listed CLI utilities and answers questions using **Gemini Function Calling**.

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Frontend** | React + TypeScript + Tailwind CSS (Vite) |
| **Backend** | Node.js + Express.js + TypeScript |
| **AI Integration** | Google **Gemini API** (`gemini-3.5-flash-lite`) + Offline Demo Router fallback |
| **Tool Calling** | Gemini Function Calling (`functionDeclarations` / `functionResponse`) |
| **Hardware Inspection** | Linux CLI utilities (`lscpu`, `lsblk`, `free`, `lspci`, `dmidecode`, `nvidia-smi`) + `/proc` & `/sys` fallbacks |
| **Output Parsing** | TypeScript + normalized JSON |

## Directory Structure

```text
hardware-ai-assistant/
├── deploy/
│   └── hw-assistant.sudoers       # Scoped NOPASSWD sudoers template for dmidecode
├── frontend/                      # React + Tailwind CSS chat & tool-audit UI
│   ├── src/
│   │   ├── api/client.ts
│   │   ├── components/
│   │   │   ├── CapabilitySidebar.tsx
│   │   │   └── ToolCallCard.tsx
│   │   ├── App.tsx
│   │   └── types.ts
│   └── package.json
└── backend/
    ├── src/
    │   ├── config/
    │   │   ├── gemini.ts          # Gemini REST Function Calling client + grounding prompt
    │   │   └── demo-router.ts     # Deterministic fallback when GEMINI_API_KEY is empty
    │   ├── controllers/chat.controller.ts
    │   ├── routes/chat.routes.ts
    │   ├── services/ai.service.ts # Multi-turn session state, hardware cache & Gemini loop
    │   ├── tools/
    │   │   ├── executor.ts        # Allow-list, execFile (shell=false), scalar arg validator
    │   │   ├── cpu.ts             # lscpu -J / lscpu / /proc/cpuinfo parser
    │   │   ├── memory.ts          # dmidecode -t memory / free -b / /proc/meminfo parser
    │   │   ├── storage.ts         # lsblk -J -b parser (NVMe/SATA/HDD classification)
    │   │   ├── gpu.ts             # lspci -nnk + nvidia-smi parser
    │   │   └── index.ts           # Dynamic tool registry + safe tool dispatcher
    │   └── server.ts
    ├── tests/
    └── package.json
```

## Security & Safety Architecture

1. **No Subshell Execution (`shell=false`)**: All commands execute via `node:child_process` `execFile`, bypassing `/bin/sh` so `;`, `&&`, `|`, and backticks cannot be interpreted.
2. **Strict Binary Allow-List**: Only `lscpu`, `lsblk`, `free`, `lspci`, `dmidecode`, `nvidia-smi`, and scoped `sudo -n /usr/sbin/dmidecode` are permitted.
3. **Scalar & Regex Argument Validation**: Optional arguments (such as `device_name` on `get_storage_devices`) must match `^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,31}$` and cannot contain `/`, `..`, `\`, or leading `-`.
4. **Privilege Isolation & Fallbacks**:
   - Never run the Node.js server or LLM agent as `root`.
   - Use [deploy/hw-assistant.sudoers](deploy/hw-assistant.sudoers) to permit non-interactive `sudo -n /usr/sbin/dmidecode -t memory`.
   - If `dmidecode` fails without privileges, `get_memory_topology` automatically falls back to `/proc/meminfo`, marks `status: "partial"`, and sets `maximumCapacityGB` / `totalSlots` to `null` so Gemini reports the limitation instead of guessing.
5. **Dynamic Tool Filtering & Deterministic Locale**: Missing tools without fallbacks are omitted from Gemini's `functionDeclarations`, and child processes run with `LC_ALL=C` and `LANG=C` with a 5-second timeout.

## Setup & Running Locally

### 1. Backend

```bash
cd hardware-ai-assistant/backend
cp .env.example .env
# Paste GEMINI_API_KEY=... in .env (when empty, AI_PROVIDER=auto falls back to the Offline Demo Router)
npm install
npm run dev
```

On non-Linux machines (Windows/macOS), `DEMO_MODE` automatically defaults to `true` so you can test the full Gemini Function Calling + parser + React UI flow using realistic Linux hardware fixtures. On Linux, it automatically executes real local inspection commands (`DEMO_MODE=false`).

### 2. Frontend

```bash
cd hardware-ai-assistant/frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser.

### 3. Running Backend Tests

```bash
cd hardware-ai-assistant/backend
npm test
```

### 4. Deploying a Live Demo on Render (Single Web Service)

This repository includes [render.yaml](render.yaml), which builds the React frontend (`frontend/dist`) and serves both the UI and `/api/*` from Express on a single URL.

- Connect your GitHub repo on Render as a **Blueprint** (or **Web Service** using the build/start commands in `render.yaml`).
- Set `GEMINI_API_KEY` in the Render dashboard.
- `DEMO_MODE=true` is enabled in `render.yaml` so cloud visitors test against realistic Linux laptop fixtures (a hosted website cannot inspect a visitor's personal hardware due to browser sandboxing; clone and run locally to inspect your own machine).
