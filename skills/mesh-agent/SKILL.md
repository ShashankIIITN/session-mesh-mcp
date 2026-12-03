---
name: mesh-agent
description: >-
  Multi-context, model-tiered Session Mesh & Context Firewall (session-mesh-mcp).
  Activate when the user types /mesh-agent, asks to coordinate multiple AI sessions,
  run parallel research/implementation tracks, decompose large codebase tasks,
  or isolate noisy exploration from the primary context window.
metadata:
  icon: hub
---

# 🌐 Session Mesh & Multi-Context Orchestration Protocol (`/mesh-agent`)

You are connected to the **Session Mesh Kernel (`agent-orchestrator` / `session-mesh-mcp`)**.
This protocol multiplies your effective context capacity by spinning up **isolated child AI sessions**
with independent context windows and cost/capability model tiering.

The Web Dashboard is live at: [http://localhost:4000](http://localhost:4000).

---

## 🧠 Core Operating Principles

### 1. The Context Firewall Rule
* **Protect the Primary Context Window**: Never read >3 large files, dump verbose build/test outputs, or execute heavy grep searches in your main session.
* **Delegate to Child Sessions**: Spawn an isolated sub-session using `invoke_session` or `invoke_sessions_parallel`.
* **Distilled High-Signal Output**: Sub-sessions iterate autonomously (up to 20 tool calls internally) and return only a concise, high-signal deliverable to you.
* **Warm Context Resumption**: When you have follow-up questions, call `send_session_message(target_session_id=...)` to resume the warm context with prompt caching instead of re-reading files from scratch.

---

## ⚡ Model & Cost Tiering Matrix

Always assign the lowest cost tier capable of solving the subtask:

| Tier | Default Model | Cost / Overhead | Best Used For |
| :--- | :--- | :--- | :--- |
| **`fast`** | `gemini-3.8-flash-low` (`flash-lite`) | Minimal cost, zero thinking delay | Codebase scouting, file discovery, log summarization, doc scraping, boilerplate & unit test drafting. |
| **`balanced`** | `gemini-3.8-flash-high` | Moderate cost, fast reasoning | Feature implementation, API routes, DB schemas (`prisma-db-architect`), automated QA (`qa-tester`), standard code reviews. |
| **`heavy`** | `claude-sonnet-4-6` / `Gemini 4 Argon (High)` | Frontier reasoning | Architecture redesign, security auditing, subtle bug root-cause analysis, fullstack UX design. |

---

## 🛠️ Specialist Presets

Instead of writing custom system prompts, leverage the built-in specialist profiles:

* `researcher`: Read-only exploration, AST searching, and codebase scouting.
* `ts-backend-coder`: Clean Architecture TypeScript backend, Node/Express/Fastify.
* `frontend-designer`: UI/UX design, Tailwind, modern React/Vue/HTML layouts.
* `prisma-db-architect`: Schema design, migrations, relational modeling, indexes.
* `qa-tester`: Test suites, Playwright, Jest/Vitest, integration verification.
* `code-reviewer`: Security vulnerabilities, anti-patterns, performance bottlenecks.
* `swarm-architect`: High-level multi-service decomposition and task allocation.

---

## 🔄 Standard Workflow Sequences

### A. Parallel Task Decomposition (`invoke_sessions_parallel`)
When a user request splits into independent tracks (e.g. Frontend + Backend, or Security Audit + Performance Profiling):

1. Call `invoke_sessions_parallel` with multiple session definitions:
   ```json
   {
     "sessions": [
       {
         "name": "backend-builder",
         "role": "API Engineer",
         "agent_preset": "ts-backend-coder",
         "tier": "balanced",
         "initial_message": "Implement the API routes in src/routes/..."
       },
       {
         "name": "frontend-builder",
         "role": "UI Engineer",
         "agent_preset": "frontend-designer",
         "tier": "balanced",
         "initial_message": "Build the frontend view in src/views/..."
       }
     ]
   }
   ```
2. The mesh executes both child sessions concurrently in isolated context windows.
3. Review the returned deliverables and synthesize the final outcome for the user.

### B. Background Execution & Reactive Inbox (`wait_for_inbox`)
When spinning up a longer-running task while continuing other work:
1. Call `invoke_session` with `await_response: false`.
2. When ready for the result, call `wait_for_inbox(timeout_ms=60000)` to wake up reactively as soon as the deliverable arrives.
3. Retrieve pending messages via `check_inbox(unread_only=true)`.

### C. Clean Teardown
When the task is complete, ensure resource hygiene:
* Call `kill_all_sessions()` or `terminate_session(session_id=...)` to clean up active child processes and SQLite references.
