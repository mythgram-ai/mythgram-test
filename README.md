# Mythgram — Autonomous General-Purpose AI Agent

Mythgram is an autonomous, general-purpose AI software engineering and operations agent that runs directly on your local computer with 35 native function-calling tools, multi-session background execution, sub-agent orchestration, artifacts & skills management, interactive slide decks, high-throughput SQLite + RAM buffered streaming, and a responsive developer workspace UI.

## Live Service URLs
- **Frontend WebUI (Port 3000)**: `https://3000-i24wekv4e7vmid1rn4vl4-02b9cc79.sandbox.novita.ai` (or `http://localhost:3000`)
- **Backend API & SSE/WS Server (Port 3001)**: `http://127.0.0.1:3001` (proxied automatically via `/api` on Port 3000)

## Context Management Systems (`src/context`)
1. **Context Compaction (`src/context/compact` — Selected by Default)**:
   - Triggers when active LLM context reaches **90%** of the model's context window (configurable in **Settings → Context**).
   - Pauses the executing Main Agent or Sub-Agent, sends all prior conversation & tool execution history (excluding the **System Prompt** and **Latest User Input**, which remain untouched) to the Compaction Summary Agent (`src/context/compact/agent.ts`).
   - Uses the exact same LLM provider, base URL, API key, headers, and model as the user's active agent, with **no token budget limit**.
   - Streams reasoning/thinking into a dedicated separate block while emitting **only the pure continuation summary** as final output.
   - Replaces the active LLM context with `[System Prompt + Compacted Summary + Latest User Input]`, then resumes the paused agent.
2. **Sliding Window (`src/context/sliding`)**:
   - Triggers when active LLM context reaches **99%** of the model's context window and removes **30%** of the oldest eligible context.
   - Strictly protects and leaves untouched: **System Prompt**, **Memory** (`memory_search` & `.mythgram/memory` reads), **Knowledge** (`knowledge_search` & `.mythgram/knowledge` reads), and **Latest User Input** (old user inputs are eligible for removal).
3. **Shared Main + Sub-Agent Engine & Live UI Controls**:
   - Shared across both `src/agents/agent.ts` and `src/agents/sub-agent.ts`.
   - Lazy/on-demand loaded **Settings → Context** section (`webui/src/components/settings/ContextSettings.tsx`).
   - Top-bar **Summary Agent** button on the Chat page (`webui/src/components/SummaryAgentModal.tsx`) showing live SSE streaming of reasoning blocks, pure summary output, pause/resume banners, token savings, and manual trigger controls.

## Memory Agent (`src/memory/agent`)
A background agent that makes the main agent **self-evolve** by turning finished conversation context into curated long-term memory.

- **Configurable wake-up (default 15 minutes)**: every user message starts (or resets) the configured countdown for that chat. When it fires, the Memory Agent reads the main agent's context — **system prompt always excluded**, whether the main agent is running or idle — and updates the files in `.mythgram/memory`.
- **One build per input**: after a build finishes it stays idle until the user sends a new message; a new message resets the countdown. A build never pauses the main agent because it runs as an independent background stream.
- **Same model as the main agent**: it reuses the session's provider, model, API key, headers, and reasoning effort. Its toolset is restricted to memory-directory file tools plus `memory_search`, and every file path is validated against `.mythgram/memory`.
- **Persistent + live**: runs, messages, reasoning, and tool activities are stored in the `memory_agent_runs` / `messages` / `tool_activities` SQLite tables through the same 2-second RAM buffer as sub-agents, so a browser refresh never loses the live stream.
- **Survives restarts**: pending countdowns are re-armed on startup (an overdue countdown runs immediately); runs interrupted by a restart are marked `aborted` instead of hanging in `running`.
- **Deleted chats stay deleted**: deleting a chat cancels its pending countdown and aborts any in-flight build. A queued timer cannot start a build for a chat that no longer exists, and the delete response tells the WebUI when a running build was stopped so it can show a notice.
- **Dashboard**: the top-bar **Memory** button on the Chat page opens a comprehensive dashboard (`webui/src/components/MemoryAgentModal.tsx`) with the live countdown, run history, streaming reasoning, final report, and tool activity. The countdown is only shown in this popup. **Stop timer** cancels a pending countdown without aborting a running build; the countdown starts again only after the next user message.
- **Settings → Memory**: lazy/on-demand loaded controls (`webui/src/components/settings/MemorySettings.tsx`) to turn the Memory Agent on or off and set the countdown length (1–1440 minutes). Changing the interval re-arms pending countdowns. Disabling it aborts active builds and clears pending countdowns.
- **API**: `GET/POST /api/memory-agent/settings`, `GET /api/sessions/:id/memory-agent`, `POST /api/sessions/:id/memory-agent/run`, `POST /api/sessions/:id/memory-agent/stop-timing`, `POST /api/sessions/:id/memory-agent/abort`, `GET /api/memory-agent/runs/:runId`, and `GET /api/sessions/:id/memory-agent/stream` (SSE).

## Completed Features & Systems
1. **35 Native Function-Calling Tools (Zod Schemas)**:
   - Core Workspace Tools (15): `file_write`, `file_read`, `file_list`, `read_directory`, `grep`, `astgrep`, `glob`, `str_replace`, `apply_patch`, `read_image`, `scan_qr_code`, `fetch_text_from_image`, `archive_files`, `extract_archive`, `shall_tool`.
   - New Extended Tools (20): `wait`, `save_artifacts`, `list_artifacts`, `show_artifact_to_user`, `attach_files`, `ask_for_something`, `ask_question_to_user`, `embed_url`, `read_todos`, `todo_write`, `submit_plan`, `create_sub_agent`, `call_sub_agent`, `list_sub_agents`, `create_skill`, `list_skills`, `manage_slides`, `present_slides`, `organize_slides`, `lsp`.
2. **Artifacts System (`src/artifacts`, `.mythgram/artifacts/artifacts.json`)**:
   - Saves reusable artifacts on disk inside `.mythgram/artifacts` with automatic recreation if deleted.
   - Dedicated lazy-loaded **Artifacts Page** (`/artifacts`) and **Artifact Tab** inside Chat Page (showing rendered content).
3. **Sub-Agent System (`src/agents/sub-agent.ts`, `src/sub-agents`, `.mythgram/sub-agents/sub-agents.json`)**:
   - 10 built-in default sub-agents (`code-architect`, `frontend-specialist`, `backend-engineer`, `bug-hunter`, `test-runner`, `security-auditor`, `docs-writer`, `data-analyst`, `refactoring-expert`, `slide-designer`) protected from deletion.
   - Supports single or parallel multi-sub-agent execution (`wait_for_output: true | false`) using the user's active LLM settings, 2-second RAM-to-SQLite buffering, automatic abort propagation, and restricted tool filtering.
   - Dedicated lazy-loaded **Sub-Agents Page** (`/sub-agents`) supporting single or batch creation, plus a live streaming **Sub-Agent Tab** in Chat Page.
4. **Custom Agents System (`src/custom-agents`, `.mythgram/custom-agents`)**:
   - Custom agents are the main agent runtime with modifications: they reuse the same autonomous ReAct loop and full tool system (no sub-agent tool restrictions).
   - Each custom agent has a name, logo (uploaded image or default logo), description, system prompt (written or uploaded from a file), and a user-selected toolset.
   - Activate any custom agent or the default agent at any time; the change applies to the next run without a server restart.
   - Dedicated lazy-loaded **Custom Agents Page** (`/custom-agents`) plus a sidebar entry and active-agent indicator on the Home Page.
5. **Skills System (`src/skills`, `.mythgram/skills/skills.json`)**:
   - 2 built-in default skills (`fullstack-web-architect`, `automated-code-auditor`) plus custom skills created manually or via `create_skill`.
   - Dedicated lazy-loaded **Skills Page** (`/skills`) with `SKILL.md` editor and subfolder creation.
6. **Slides System (`slide_projects` in SQLite)**:
   - Organizes, manages, and presents 16:9 HTML slide decks with export/download support for **PNG, JPEG, SVG, PDF, PPTX, and HTML**; each deck downloads as a single ZIP archive in the selected format.
   - Dedicated lazy-loaded **Slides Page** (`/slides`) and **Slides Tab** in Chat Page.

7. **Automation / Cron Schedules (`src/cron`, `.mythgram/cron`)**:
   - **Normal schedules**: one-time, recurring interval (every X minutes/hours/days), custom cron expressions (5 or 6 fields), daily, weekly with weekday selection, monthly with day-of-month selection, timezone, start date, end date, missed-run grace, and skip/catch-up behaviour.
   - **Webhook schedules**: a unique signed endpoint per schedule with HMAC-SHA256 or token auth, event-type matching (`issues.opened`, `pull_request.*`), payload filters (equals, contains, regex, numeric comparisons, exists, comma lists), dedupe, debounce, cooldown, hourly/daily rate limits, payload-size limits, IP allowlists (CIDR), replay protection, prompt templates, and new-chat or continue-chat modes.
   - Every run creates a normal chat session (shown in the sidebar) using the default or a selected custom agent.
   - REST API: `GET/POST /api/automation`, `PATCH/DELETE /api/automation/:id`, `POST /api/automation/:id/{run,stop,duplicate,pause,resume,test,rotate-secret}`, `GET /api/automation/:id/runs`, `GET /api/automation/runs/:runId`, `GET /api/automation/timezones`, `POST /api/automation/validate`, `POST|GET /api/cron/webhook/:token`.
   - Dedicated lazy-loaded **Automation Page** (`/automation`) with cards, run-now, stop, edit, duplicate, pause/resume, execution history, next/previous run times, status, webhook URL copy, secret rotation, and test events.

8. **Self-Healing Daemon (`src/deamon`)**:
   - Supervises the backend and WebUI with health checks, exponential backoff, restart-storm protection, stale-listener recovery, log rotation, atomic state/heartbeat files, crash guards, and an optional outer watchdog.
   - Installs as a systemd service, launchd agent, or cron `@reboot` + per-minute watchdog so Mythgram survives terminal close, SSH disconnect, logout, crashes, hangs, power loss, and reboot.

9. **LSP Code Intelligence (`src/lsp`, `lsp` tool)**:
   - Native JSON-RPC 2.0 Language Server Protocol engine over stdio with `Content-Length` framing, per-project server lifecycle, document synchronization, request cancellation, and idle shutdown.
   - Supports `goToDefinition`, `findReferences`, `hover`, `documentSymbol`, `workspaceSymbol`, `goToImplementation`, `prepareCallHierarchy`, `incomingCalls`, and `outgoingCalls`.
   - Ships a built-in registry for TypeScript, Python, Go, Rust, C/C++, Ruby, Lua, PHP, shell, YAML, JSON, HTML, CSS, Kotlin, Swift, Zig, and C# servers. Add or override servers in `.mythgram/lsp.json` or via `MYTHGRAM_LSP_SERVERS`.
   - `lsp` is available to the main agent and to sub-agents.

## Multi-Agent Teams (`src/multi-agent`)

Users can build reusable **multi-agent teams** and hand work off between the team leader and its members. Every leader and member is a **full agent** (never a sub-agent or a temporary agent): the same runtime, the same LLM provider/model as the main agent, and **every native tool, MCP tool, and connector tool**.

### Engine (`src/multi-agent`)
- `leader-agent.ts` — runs the team leader turn and owns the chat-level orchestration.
- `member-agent.ts` — runs a single team member in its own persistent stream.
- `engine.ts` — shared ReAct loop for leader + members (2-second RAM → SQLite buffering, streaming, tool execution, context agent).
- `prompt.ts` — builds the system prompt from the **same base main-agent prompt** plus the team roster and persona instructions.
- `store.ts` — team/persona persistence, logo storage, and session ↔ team mapping.

### Team tools (injected only for team agents)
`hand_off_to_team_member`, `hand_off_to_team_leader`, `list_team_members`, `read_team_member_output`.
A hand-off runs synchronously by default and returns the member's final answer; `wait_for_output: false` runs it in the background and writes a report file read later with `read_team_member_output`.

### Context and memory
- **No Memory Agent** is used for team chats. `noteUserInput`, the scheduler, manual runs, and the session view all skip multi-agent sessions.
- **Only the context agent** runs for the leader and each member, so each participant's context compacts independently.
- A team can pin its own **conversation method** (Service Settings default → Context Compaction / Sliding Window / Off). By default it follows the user's currently selected context method.

### Persistence
- Teams live in the SQLite `multi_agent_teams` table (name, description, optional logo, leader JSON, members JSON, context mode, active flag).
- Team chats live in the normal `sessions` table with `origin = "multi-agent:<teamId>"`; each participant's transcript uses the stream id `<sessionId>::<personaId>` so leader and members keep separate histories.
- Messages, tool activities and context state all flow through the same 2-second RAM buffer → SQLite flush as sub-agents, so a browser refresh never loses the in-flight stream.

### UI
- **Multi-Agent page** (`/multi-agents`, lazy-loaded): cards with an **Open Chat** button and a **three-dot menu** (Open Chat, Activate/Deactivate, Edit Team, Chat History, Delete Team). Create a team with a name, description, optional logo, leader (name, description, system prompt, logo) and **unlimited members** (name, description, system prompt, logo).
- **Chat page** (`webui/src/pages/ChatPage.tsx`): team sessions reuse the existing chat page. It renders the same chat interface plus a left panel that lists the **Team Leader first, then every member**. Selecting a participant swaps to that participant's transcript (loaded lazily on first open) and sending a message talks to that participant.
- The first leader request becomes the chat name in the sidebar (team chats show a small team icon) and every team chat keeps its own session id.

### API
`GET/POST /api/multi-agent/teams`, `POST /api/multi-agent/teams/:id/activate`, `POST /api/multi-agent/deactivate`, `DELETE /api/multi-agent/teams/:id`, `GET /api/multi-agent/teams/:id/logo`, `GET /api/multi-agent/teams/:id/personas/:personaId/logo`, `GET/POST /api/multi-agent/sessions`, `GET /api/multi-agent/sessions/:id`, `GET /api/multi-agent/sessions/:id/participants/:personaId/messages`, `POST /api/multi-agent/sessions/:id/prompt`, `POST /api/multi-agent/sessions/:id/abort`, `GET /api/multi-agent/sessions/:id/stream` (SSE).

## Architecture & Directory Structure

```
/home/user/webapp/
├── .mythgram/                     # Automatically created & self-healing data directory
│   ├── mythgram.sqlite            # High-throughput SQLite WAL database (sessions, messages, slides, todos, sub_agent_runs, memory_agent_runs)
│   ├── artifacts/                 # Stored artifact files + artifacts.json
│   ├── sub-agents/                # Custom sub-agent JSON files + sub-agents.json + outputs/
│   ├── custom-agents/             # Custom agent JSON store + logos/ for uploaded agent logos
│   ├── skills/                    # Skill directories (SKILL.md + subfolders) + skills.json
│   ├── uploads/                   # User file & folder attachments
│   ├── cache/                     # Cached metadata
│   ├── cron/                      # Automation schedules + run history (schedules.json, runs.json)
│   ├── deamon/                    # Daemon pid/lock/state/heartbeat files
│   └── logs/                      # Service logs
├── src/
│   ├── index.ts                   # Backend HTTP + SSE + WebSocket PTY server (Port 1000)
│   ├── datadir/index.ts           # .mythgram initialization & self-healing integrity checks
│   ├── db/index.ts                # Native node:sqlite engine + 2-second RAM buffer flush loop
│   ├── artifacts/index.ts         # Artifacts store manager (.mythgram/artifacts)
│   ├── sub-agents/index.ts        # 10 default sub-agents + custom sub-agent store (.mythgram/sub-agents)
│   ├── custom-agents/index.ts     # Custom main-runtime agent store (.mythgram/custom-agents) + active agent
│   ├── skills/index.ts            # 2 default skills + custom skill store (.mythgram/skills)
│   ├── agents/
│   │   ├── agent.ts               # Main autonomous ReAct loop & resilient streaming engine
│   │   ├── sub-agent.ts           # Sub-agent execution engine with live streaming & abort cascade
│   │   └── prompt/
│   │       └── system-prompt.md   # System prompt with instructions for all 35 tools & systems
│   ├── memory/
│   │   ├── index.ts               # .mythgram/memory store (MEMORY.md, USER.md, …)
│   │   └── agent/                 # Background Memory Agent: scheduler, runner, prompt, tests
│   ├── lsp/                       # Language Server Protocol engine (JSON-RPC, clients, server registry)
│   ├── cron/                      # Schedules, cron math, webhook verification, execution engine
│   ├── deamon/                    # Self-healing process supervisor, watchdog, service installer
│   └── tools/                     # 35 Zod-schema native function-calling tools + unit tests
└── webui/                         # React 19 + Vite 6 + TypeScript Frontend (Port 2000)
    └── src/
        ├── pages/                 # Lazy-loaded pages (HomePage, ChatPage, ArtifactsPage, SubAgentsPage, CustomAgentsPage, SkillsPage, SlidesPage, AutomationPage)
        └── components/            # Right-panel tabs (ComputerTab, BrowserTab, ArtifactTab, SubAgentTab, SlidesTab, FilesTab, TerminalTab)
```

## Starting & Stopping
```bash
# Start both backend (port 1000) and frontend (port 2000).
# Hosted runtimes that expose WORKER_1/WORKER_2 use those ports instead.
./start.sh

# Stop both services
./stop.sh
```

---

## Automation / Cron Schedules

Open **Automation** in the sidebar or visit `/automation`.

1. Click **New schedule**.
2. Enter a name, description, and the prompt that the agent should run.
3. Choose the default agent or any custom agent, an optional workspace, and an optional timeout.
4. Pick a method:
   - **Normal schedule** — one-time, interval, cron, daily, weekly, or monthly. Set timezone, start/end dates, weekdays or month days, and whether missed runs should be skipped or caught up.
   - **Webhook trigger** — copy the generated endpoint into GitHub, Stripe, Linear, Slack, Jira, or any service. Choose HMAC signature, token, or open auth, then add event types and payload filters. Advanced controls include dedupe, debounce, cooldown, hourly/daily caps, IP allowlists, replay tolerance, and prompt templates.
5. Save. Webhook schedules show the URL and signing secret once; rotate the secret if it is lost.

Each run creates a normal chat session, so scheduled chats appear in the sidebar and can be reopened at any time. The card menu provides **Run now**, **Stop**, **Edit**, **Duplicate**, **Pause/Resume**, **History**, **Copy webhook URL**, **Send test event**, **Rotate secret**, and **Delete**.

The agent can also schedule its own work. Ask it to "run this every Monday at 9" and it calls `schedule_create`; `schedule_list`, `schedule_get`, `schedule_run_now`, and `schedule_delete` let it manage what it created. New runs inherit the current workspace, model, and agent persona, and appear on the same Automation page.

### Webhook API

Every webhook schedule exposes one endpoint:

```
POST /api/cron/webhook/<token>
```

The token is generated when the schedule is created and can be rotated from the card menu. Choose one auth mode:

| Mode | How to authenticate |
| --- | --- |
| `signature` (default) | `X-Signature-256: sha256=<hex HMAC-SHA256 of the raw body>` |
| `token` | `X-Webhook-Token: <token>` or `Authorization: Bearer <token>` |
| `none` | No header. Pair it with an IP allowlist. |

Example with a token:

```bash
curl -X POST "http://localhost:1000/api/cron/webhook/<token>" \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Token: <token>" \
  -d '{"type":"issues.opened","issue":{"number":42,"labels":[{"name":"bug"}]}}'
```

The event type is read from `event_type_path` (default `type`). Event patterns support exact names and wildcards such as `issues.*` or `pull_request.opened`. Payload filters use a path plus an operator: `equals`, `not_equals`, `contains`, `not_contains`, `starts_with`, `ends_with`, `in`, `regex`, `gt`, `gte`, `lt`, `lte`, `exists`, `not_exists`. Combine filters with all/any logic.

Responses:

| Status | Meaning |
| --- | --- |
| `202` | Accepted. The body says `queued` or `ignored` when debounce/dedupe/event filters skip a run. |
| `401` | Missing or invalid signature/token. |
| `403` | Source IP is outside the allowlist. |
| `409` | The schedule is paused. |
| `429` | Cooldown or hourly/daily rate limit reached. |

Advanced controls include dedupe by payload path, debounce batching, cooldown, hourly/daily run caps, payload size limits, CIDR allowlists, replay-window timestamps, prompt templates, and new-chat or continue-chat session modes.

---

## Self-Healing Daemon

The daemon in `src/deamon` keeps Mythgram running without a terminal attached. It supervises both the backend (`src/index.ts`, port 1000) and the WebUI (`webui`, port 2000), checks their health, and restarts them when they crash, hang, or stop responding.

The installed service is what brings Mythgram back after a reboot or power loss. No user-space process can keep running while the machine is powered off; the service starts it again as soon as the operating system boots.

If `daemon:install` reports that no supported service manager is available, run `npm run daemon:start -- --watchdog` and register `npm run daemon:ensure` with your own supervisor or cron. `ensure` is idempotent: it starts the daemon only when it is not already healthy.

### Quick start

```bash
# Install dependencies once
npm install
npm install --prefix webui

# Start the daemon in the background (backend + WebUI)
npm run daemon:start

# Check status and health
npm run daemon:status

# Follow logs
npm run daemon:logs -- --follow

# Stop everything
npm run daemon:stop
```

Open the WebUI at `http://localhost:2000` and the API at `http://localhost:1000`.

### Run it at boot (survives terminal close, logout, crash, power loss, reboot)

Install Mythgram as a real service. The installer picks systemd on Linux, launchd on macOS, and falls back to cron:

```bash
# Linux: systemd system service (run with sudo) or user service
sudo npm run daemon:install
npm run daemon:install -- --user

# macOS: launchd LaunchAgent
npm run daemon:install

# Force a manager, or supervise only the backend
npm run daemon:install -- --manager cron
npm run daemon:install -- --no-frontend
```

Remove the service with:

```bash
npm run daemon:uninstall
```

The generated unit is self-healing by itself:

- `Restart=always` + `RestartSec=3` (systemd) or `KeepAlive=true` (launchd).
- `StartLimitIntervalSec=0` so systemd never gives up on repeated failures.
- `KillMode=control-group` so child processes are cleaned up with the service.
- `loginctl enable-linger` for user services so they start at boot without a login.
- The cron fallback installs `@reboot` plus a per-minute `ensure` entry.

### Commands

| Command | Purpose |
| --- | --- |
| `npm run daemon:start` | Start in the background (detached). |
| `npm run daemon:start -- --watchdog` | Start with an outer watchdog that restarts the daemon itself. |
| `npm run daemon:start -- --no-frontend` | Supervise only the backend. |
| `npm run daemon:stop` | Stop the daemon and every supervised process. |
| `npm run daemon:restart` | Stop, then start again. |
| `npm run daemon:status` | Show daemon, watchdog, service, process, health, and recent events. Add `-- --json` for JSON. |
| `npm run daemon:logs -- --follow` | Tail the daemon log. Use `-- --file backend` or `-- --file frontend`. |
| `npm run daemon:ensure` | Start only if not already running (used by cron). |
| `npm run daemon:doctor` | Diagnose Node, dependencies, ports, health, pid files, service manager, disk space. |
| `npm run daemon:install` | Install systemd / launchd / cron service. |
| `npm run daemon:uninstall` | Remove the installed service. |

You can also use the binary directly:

```bash
npx mythgram-daemon status
npx mythgram-daemon start --watchdog
npx mythgram-daemon logs --follow
```

### What it heals

The supervisor is deliberately layered so one failure does not take the agent down:

| Failure | Recovery |
| --- | --- |
| Backend or WebUI exits | Restarted with exponential backoff (1s → 30s). |
| Process hangs / event loop stalls | HTTP health checks fail 3 times → process is restarted. |
| Port left behind by a stale process | The stale PID from `.mythgram/backend.pid` or `frontend.pid` is stopped, then the port is re-checked. |
| Restart loop / crash storm | After 12 restarts in 60s the delay escalates to a 60s cooldown. |
| Log file grows without limit | Rotated at 5 MB, 5 files kept. |
| Daemon itself crashes | systemd `Restart=always`, launchd `KeepAlive`, cron per-minute `ensure`, or the optional `--watchdog` outer process. |
| Daemon hangs | Watchdog compares the heartbeat file timestamp and restarts the child when it is stale. |
| Terminal closed / SSH disconnected / logout | Service manager or detached background process keeps running. |
| Reboot / power loss | systemd/launchd `RunAtLoad`/`WantedBy`, or cron `@reboot`. |
| Uncaught exception / unhandled rejection | Logged, supervised processes restarted; after 10 exceptions in 60s the daemon exits so the service manager restarts it cleanly. |
| WebUI missing dependencies | `daemon:doctor` reports it; `start` warns; use `--no-frontend` if the WebUI is not needed. |
| Disk or data directory problems | Atomic state/heartbeat writes, log rotation, and `daemon:doctor` disk checks. |

### Files and state

```text
.mythgram/
├── deamon/
│   ├── daemon.pid          # daemon process id
│   ├── watchdog.pid        # watchdog process id (when enabled)
│   ├── daemon.lock         # single-instance lock
│   ├── state.json          # process state, restart counts, recent events
│   └── heartbeat.json      # heartbeat used by the watchdog
└── logs/
    ├── deamon.log          # daemon log
    ├── backend.log         # backend child log
    └── frontend.log        # WebUI child log
```

### Configuration

All settings are environment variables, so they work with systemd, launchd, cron, or a plain shell:

| Variable | Default | Meaning |
| --- | --- | --- |
| `MYTHGRAM_PROJECT_ROOT` / `MYTHGRAM_START_DIR` | auto-detected | Project root. |
| `PORT` / `MYTHGRAM_DEAMON_BACKEND_PORT` | `1000` | Backend port. |
| `MYTHGRAM_DEAMON_FRONTEND_PORT` | `2000` | WebUI port. |
| `MYTHGRAM_BACKEND_PORT` | `WORKER_2` or `1000` | Port used by `start.sh`/`stop.sh` for the backend. |
| `MYTHGRAM_FRONTEND_PORT` | `WORKER_1` or `2000` | Port used by `start.sh`/`stop.sh` for the WebUI. |
| `MYTHGRAM_DEAMON_FRONTEND` | `1` | Set to `0` to supervise only the backend. |
| `MYTHGRAM_DEAMON_WATCHDOG` | `0` | Set to `1` to run the outer watchdog. |
| `MYTHGRAM_DEAMON_HEALTH_INTERVAL_MS` | `15000` | Health-check interval. |
| `MYTHGRAM_DEAMON_HEALTH_TIMEOUT_MS` | `6000` | Health-check timeout. |
| `MYTHGRAM_DEAMON_HEALTH_FAILURES` | `3` | Failures before restart. |
| `MYTHGRAM_DEAMON_RESTART_BASE_MS` | `1000` | First restart delay. |
| `MYTHGRAM_DEAMON_RESTART_MAX_MS` | `30000` | Maximum restart delay. |
| `MYTHGRAM_DEAMON_MAX_RESTARTS` | `12` | Restarts allowed per window before cooldown. |
| `MYTHGRAM_DEAMON_RESTART_WINDOW_MS` | `60000` | Restart-storm window. |
| `MYTHGRAM_DEAMON_STARTUP_GRACE_MS` | `20000` | Grace period before health checks count. |
| `MYTHGRAM_DEAMON_HEARTBEAT_STALE_MS` | `60000` | Watchdog stale-heartbeat threshold. |
| `MYTHGRAM_DEAMON_WATCHDOG_INTERVAL_MS` | `10000` | Watchdog check interval. |
| `MYTHGRAM_DEAMON_LOG_MAX_BYTES` | `5242880` | Log rotation size. |
| `MYTHGRAM_DEAMON_LOG_MAX_FILES` | `5` | Rotated log files kept. |
| `MYTHGRAM_DEAMON_TICK_MS` | `5000` | State/heartbeat write interval. |

### Troubleshooting

```bash
npm run daemon:status
npm run daemon:doctor
npm run daemon:logs -- --lines 200
tail -n 100 .mythgram/logs/backend.log
```

- **"Daemon did not report a live pid"** — run `npm run daemon:doctor` and read `.mythgram/logs/deamon.log`.
- **Port already in use** — the daemon stops the stale PID recorded in `.mythgram/*.pid`. If another program owns the port, change `PORT` or `MYTHGRAM_DEAMON_FRONTEND_PORT`.
- **WebUI missing** — run `npm install --prefix webui`, or start with `--no-frontend`.
- **systemd user service does not start at boot** — run `loginctl enable-linger "$USER"` (the installer attempts this automatically).
- **Service install needs privileges** — use `sudo npm run daemon:install` for a system service, or `npm run daemon:install -- --user`.
