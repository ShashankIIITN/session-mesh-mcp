export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>MCP Agent Orchestrator Dashboard — Multi-Context Session Mesh &amp; Telemetry</title>
  <style>
    :root {
      color-scheme: dark;
      accent-color: #38bdf8;
      scrollbar-color: rgba(148, 163, 184, 0.35) transparent;

      --bg-canvas: #09090b;
      --bg-surface: #111216;
      --bg-elevated: #171920;
      --bg-inset: #0c0d11;
      --bg-glass: rgba(17, 18, 22, 0.88);

      --border-subtle: rgba(255, 255, 255, 0.075);
      --border-default: rgba(255, 255, 255, 0.12);
      --border-strong: rgba(255, 255, 255, 0.2);
      --border-focus: #38bdf8;

      --text: #f4f4f5;
      --text-secondary: #a1a1aa;
      --text-muted: #8b8f9c;

      --primary: #38bdf8;
      --primary-hover: #0ea5e9;
      --primary-soft: rgba(56, 189, 248, 0.12);
      --primary-border: rgba(56, 189, 248, 0.32);

      --success: #34d399;
      --success-soft: rgba(52, 211, 153, 0.12);
      --success-border: rgba(52, 211, 153, 0.32);

      --warning: #fbbf24;
      --warning-soft: rgba(251, 191, 36, 0.12);
      --warning-border: rgba(251, 191, 36, 0.32);

      --danger: #f87171;
      --danger-soft: rgba(248, 113, 113, 0.12);
      --danger-border: rgba(248, 113, 113, 0.32);

      --purple: #c084fc;
      --purple-soft: rgba(192, 132, 252, 0.12);
      --purple-border: rgba(192, 132, 252, 0.32);

      --indigo: #818cf8;
      --indigo-soft: rgba(129, 140, 248, 0.12);
      --indigo-border: rgba(129, 140, 248, 0.32);

      --font-sans: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: "JetBrains Mono", "Fira Code", ui-monospace, SFMono-Regular, Consolas, monospace;
    }

    ::selection {
      background: rgba(56, 189, 248, 0.28);
      color: #f8fafc;
    }

    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }

    body {
      background-color: var(--bg-canvas);
      color: var(--text);
      font-family: var(--font-sans);
      height: 100dvh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      -webkit-font-smoothing: antialiased;
    }

    :is(button, a, input, select, textarea, summary, .table-wrapper):focus-visible {
      outline: 2px solid var(--border-focus);
      outline-offset: 2px;
    }

    .icon {
      width: 14px;
      height: 14px;
      flex-shrink: 0;
      display: inline-block;
    }

    .icon-md {
      width: 16px;
      height: 16px;
    }

    /* ── Top Navigation Bar ────────────────────────────────────────── */
    .topbar {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-subtle);
      padding: 0.55rem 1.25rem;
      min-height: 52px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.9rem;
      flex-shrink: 0;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 0.65rem;
      min-width: 0;
    }

    .brand-icon {
      width: 30px;
      height: 30px;
      border-radius: 7px;
      background: linear-gradient(135deg, rgba(56, 189, 248, 0.22), rgba(192, 132, 252, 0.22));
      border: 1px solid var(--primary-border);
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--primary);
      flex-shrink: 0;
    }

    .brand-text {
      min-width: 0;
    }

    .brand-title {
      font-size: 0.92rem;
      font-weight: 700;
      letter-spacing: -0.015em;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .brand-subtitle {
      font-size: 0.69rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .nav-tabs {
      display: flex;
      align-items: center;
      gap: 0.25rem;
      background: var(--bg-inset);
      padding: 0.2rem;
      border-radius: 8px;
      border: 1px solid var(--border-subtle);
      overflow-x: auto;
      max-width: 100%;
    }

    .nav-tab {
      position: relative;
      flex: none;
      background: transparent;
      color: var(--text-secondary);
      border: none;
      padding: 0.4rem 0.78rem;
      border-radius: 6px;
      font-size: 0.78rem;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 0.42rem;
      white-space: nowrap;
      transition: color 0.15s ease, background-color 0.15s ease;
    }

    .nav-tab:hover {
      color: var(--text);
      background: rgba(255, 255, 255, 0.04);
    }

    .nav-tab[aria-selected="true"] {
      background: var(--bg-elevated);
      color: var(--primary);
    }

    .nav-tab[aria-selected="true"]::after {
      content: "";
      position: absolute;
      inset: auto 0.55rem 0;
      border-block-end: 2px solid var(--primary);
    }

    .nav-count {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      font-size: 0.68rem;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.07);
      color: var(--text-secondary);
    }

    .nav-tab[aria-selected="true"] .nav-count {
      background: var(--primary-soft);
      color: var(--primary);
    }

    .topbar-right {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-shrink: 0;
    }

    /* ── KPI Strip ─────────────────────────────────────────────────── */
    .kpi-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 0.6rem;
      padding: 0.55rem 1.25rem;
      background: var(--bg-inset);
      border-bottom: 1px solid var(--border-subtle);
      flex-shrink: 0;
    }

    .kpi-card {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: 9px;
      padding: 0.6rem 0.85rem;
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
      min-width: 0;
    }

    .kpi-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      font-size: 0.68rem;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
      font-weight: 600;
    }

    .kpi-label {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .kpi-value {
      font-size: 1.22rem;
      font-weight: 700;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      display: flex;
      align-items: baseline;
      gap: 0.45rem;
      flex-wrap: wrap;
      color: var(--text);
    }

    .kpi-saved {
      font-size: 0.74rem;
      color: var(--success);
      font-weight: 600;
      white-space: nowrap;
    }

    .kpi-sub {
      font-size: 0.72rem;
      color: var(--text-secondary);
      display: flex;
      align-items: center;
      gap: 0.35rem;
      flex-wrap: wrap;
      font-variant-numeric: tabular-nums;
    }

    /* ── Workspace Shell & Views ───────────────────────────────────── */
    .workspace-shell {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }

    .workspace-view {
      flex: 1;
      min-height: 0;
      display: flex;
      overflow: hidden;
    }

    .workspace-view[hidden] {
      display: none !important;
    }

    .sidebar {
      width: 356px;
      background: var(--bg-surface);
      border-right: 1px solid var(--border-subtle);
      display: flex;
      flex-direction: column;
      flex-shrink: 0;
      min-height: 0;
    }

    .sidebar-controls {
      padding: 0.75rem;
      border-bottom: 1px solid var(--border-subtle);
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }

    .sidebar-filter-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.4rem;
    }

    .search-input {
      width: 100%;
      background: var(--bg-inset);
      border: 1px solid var(--border-default);
      color: var(--text);
      padding: 0.46rem 0.7rem;
      border-radius: 7px;
      font-size: 0.8rem;
      font-family: var(--font-sans);
    }

    .search-input::placeholder {
      color: var(--text-muted);
    }

    .search-input:focus {
      border-color: var(--border-focus);
    }

    .search-input:disabled {
      opacity: 0.55;
      cursor: not-allowed;
    }

    .filter-pills {
      display: flex;
      gap: 0.3rem;
      flex-wrap: wrap;
    }

    .filter-pill {
      background: var(--bg-inset);
      border: 1px solid var(--border-default);
      color: var(--text-secondary);
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 0.69rem;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
    }

    .filter-pill:hover {
      border-color: var(--border-strong);
      color: var(--text);
    }

    .filter-pill.active,
    .filter-pill[aria-pressed="true"] {
      background: var(--primary-soft);
      color: var(--primary);
      border-color: var(--primary-border);
    }

    .item-list {
      flex: 1;
      overflow-y: auto;
      padding: 0.65rem;
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
    }

    .item-card {
      width: 100%;
      text-align: left;
      font-family: inherit;
      color: inherit;
      background: rgba(255, 255, 255, 0.015);
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
      padding: 0.68rem 0.75rem;
      cursor: pointer;
      transition: border-color 0.15s ease, background-color 0.15s ease;
      position: relative;
      display: block;
    }

    .item-card:hover {
      border-color: var(--primary-border);
      background: rgba(56, 189, 248, 0.04);
    }

    .item-card.active {
      border-color: var(--primary-border);
      background: var(--primary-soft);
      box-shadow: inset 3px 0 0 var(--primary);
    }

    .item-card.depth-1 {
      margin-inline-start: 12px;
      width: calc(100% - 12px);
      border-left: 2px dashed rgba(56, 189, 248, 0.4);
    }

    .item-card.depth-2,
    .item-card.depth-3 {
      margin-inline-start: 24px;
      width: calc(100% - 24px);
      border-left: 2px dashed rgba(192, 132, 252, 0.5);
    }

    .item-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.45rem;
      margin-bottom: 0.3rem;
    }

    .item-title {
      font-size: 0.84rem;
      font-weight: 600;
      color: var(--text);
      display: flex;
      align-items: center;
      gap: 0.35rem;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .item-title > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .item-role {
      font-size: 0.74rem;
      color: var(--text-secondary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin-bottom: 0.4rem;
    }

    .item-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.4rem;
      flex-wrap: wrap;
      font-size: 0.69rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
    }

    /* ── Badges & Pills ────────────────────────────────────────────── */
    .badge {
      font-size: 0.66rem;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 999px;
      text-transform: uppercase;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.02em;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
      flex-shrink: 0;
      line-height: 1.35;
    }

    .badge-running { background: var(--primary-soft); color: var(--primary); border: 1px solid var(--primary-border); }
    .badge-idle, .badge-completed { background: var(--success-soft); color: var(--success); border: 1px solid var(--success-border); }
    .badge-error, .badge-failed { background: var(--danger-soft); color: var(--danger); border: 1px solid var(--danger-border); }
    .badge-warning, .badge-paused, .badge-waiting_approval, .badge-waiting_input {
      background: var(--warning-soft);
      color: var(--warning);
      border: 1px solid var(--warning-border);
    }
    .badge-terminated, .badge-queued {
      background: rgba(148, 163, 184, 0.1);
      color: var(--text-muted);
      border: 1px solid rgba(148, 163, 184, 0.24);
    }

    .tier-fast { background: var(--success-soft); color: var(--success); border: 1px solid var(--success-border); }
    .tier-balanced { background: var(--primary-soft); color: var(--primary); border: 1px solid var(--primary-border); }
    .tier-heavy { background: var(--purple-soft); color: var(--purple); border: 1px solid var(--purple-border); }
    .tier-host { background: var(--indigo-soft); color: var(--indigo); border: 1px solid var(--indigo-border); }

    .status-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: currentColor;
      display: inline-block;
      flex-shrink: 0;
    }

    /* ── Inspector Detail Area ─────────────────────────────────────── */
    .inspector {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      overflow-y: auto;
      padding: 1.1rem 1.4rem;
      gap: 1rem;
    }

    .config-inspector {
      max-width: 1320px;
      width: 100%;
      margin: 0 auto;
    }

    .card {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: 10px;
      padding: 1rem 1.15rem;
    }

    .card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      margin-bottom: 0.75rem;
      flex-wrap: wrap;
    }

    .card-title {
      font-size: 0.88rem;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 0.45rem;
      color: var(--text);
    }

    .metrics-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 0.65rem;
    }

    .metric-box {
      background: var(--bg-inset);
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
      padding: 0.68rem 0.8rem;
      min-width: 0;
    }

    .metric-label {
      font-size: 0.68rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      margin-bottom: 0.2rem;
      font-weight: 600;
    }

    .metric-val {
      font-size: 1.05rem;
      font-weight: 700;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .meta-strip {
      display: flex;
      gap: 0.9rem 1.25rem;
      flex-wrap: wrap;
      font-size: 0.75rem;
      color: var(--text-muted);
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      margin-top: 0.65rem;
      padding-top: 0.65rem;
      border-top: 1px solid var(--border-subtle);
    }

    .meta-strip strong {
      color: var(--text-secondary);
      font-weight: 600;
    }

    .meta-link {
      background: none;
      border: none;
      padding: 0;
      color: var(--primary);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
      text-decoration: underline;
      text-underline-offset: 2px;
    }

    .meta-link:hover {
      color: var(--primary-hover);
    }

    .prompt-details {
      margin-top: 0.65rem;
      font-size: 0.77rem;
      color: var(--text-secondary);
    }

    .prompt-details summary {
      cursor: pointer;
      font-weight: 600;
      color: var(--text-muted);
      user-select: none;
    }

    .prompt-details summary:hover {
      color: var(--text-secondary);
    }

    .prompt-pre {
      margin-top: 0.5rem;
      padding: 0.75rem;
      background: var(--bg-inset);
      border: 1px solid var(--border-subtle);
      border-radius: 7px;
      white-space: pre-wrap;
      font-family: var(--font-mono);
      font-size: 0.75rem;
      line-height: 1.5;
      color: var(--text-secondary);
      max-height: 280px;
      overflow-y: auto;
    }

    /* ── Collapsible Live Log Card ─────────────────────────────────── */
    .live-log-card summary {
      list-style: none;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      user-select: none;
    }

    .live-log-card summary::-webkit-details-marker {
      display: none;
    }

    .live-log-summary-left {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      flex-wrap: wrap;
      min-width: 0;
    }

    .live-chevron {
      color: var(--text-muted);
      transition: transform 0.15s ease;
    }

    .live-log-card[open] .live-chevron {
      transform: rotate(90deg);
    }

    .live-log-body {
      margin-top: 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.55rem;
    }

    .live-status-box {
      font-family: var(--font-mono);
      font-size: 0.78rem;
      color: var(--primary);
      padding: 0.5rem 0.75rem;
      background: var(--bg-inset);
      border: 1px solid var(--border-subtle);
      border-radius: 7px;
    }

    .live-log-feed {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      font-size: 0.74rem;
      line-height: 1.5;
      color: var(--text-secondary);
      background: var(--bg-inset);
      border: 1px solid var(--border-subtle);
      border-radius: 7px;
      padding: 0.6rem 0.75rem;
      max-height: 185px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }

    /* ── Buttons ───────────────────────────────────────────────────── */
    .btn {
      padding: 0.42rem 0.8rem;
      border-radius: 7px;
      font-size: 0.77rem;
      font-weight: 600;
      font-family: var(--font-sans);
      cursor: pointer;
      border: 1px solid transparent;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.38rem;
      white-space: nowrap;
      flex-shrink: 0;
      transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease, opacity 0.15s ease;
    }

    .btn:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .btn-sm {
      padding: 0.24rem 0.58rem;
      font-size: 0.71rem;
    }

    .btn-primary { background: var(--primary); color: #04101d; }
    .btn-primary:hover:not(:disabled) { background: var(--primary-hover); }
    .btn-danger { background: var(--danger-soft); color: var(--danger); border-color: var(--danger-border); }
    .btn-danger:hover:not(:disabled) { background: var(--danger); color: #fff; }
    .btn-warning { background: var(--warning-soft); color: var(--warning); border-color: var(--warning-border); }
    .btn-warning:hover:not(:disabled) { border-color: var(--warning); }
    .btn-outline { background: transparent; border-color: var(--border-default); color: var(--text-secondary); }
    .btn-outline:hover:not(:disabled) { border-color: var(--primary-border); color: var(--text); background: rgba(255, 255, 255, 0.03); }

    /* ── Progress Bar ──────────────────────────────────────────────── */
    .progress-track {
      width: 100%;
      height: 6px;
      background: rgba(255, 255, 255, 0.07);
      border-radius: 999px;
      overflow: hidden;
      margin: 0.45rem 0;
    }

    .progress-fill {
      height: 100%;
      background: linear-gradient(90deg, var(--primary), var(--purple));
      transition: width 0.3s ease;
    }

    /* ── Output Box & Transcript Feed ──────────────────────────────── */
    .output-surface {
      background: var(--bg-inset);
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
      padding: 1rem 1.15rem;
      font-size: 0.85rem;
      line-height: 1.65;
      max-height: 520px;
      overflow-y: auto;
      color: var(--text);
    }

    .quick-start-box {
      padding: 0.85rem 1rem;
      background: var(--bg-inset);
      border: 1px dashed var(--border-default);
      border-radius: 8px;
      margin-bottom: 0.65rem;
    }

    .transcript-feed {
      display: flex;
      flex-direction: column;
      gap: 0.6rem;
      max-height: 460px;
      overflow-y: auto;
      padding-right: 0.25rem;
    }

    .msg-bubble {
      background: var(--bg-inset);
      border: 1px solid var(--border-subtle);
      border-left: 3px solid var(--border-strong);
      border-radius: 8px;
      padding: 0.72rem 0.9rem;
    }

    .msg-bubble.user { border-left-color: var(--purple); }
    .msg-bubble.assistant { border-left-color: var(--primary); }
    .msg-bubble.tool { border-left-color: var(--warning); font-family: var(--font-mono); font-size: 0.77rem; }
    .msg-bubble.system { border-left-color: var(--indigo); opacity: 0.9; }

    .msg-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 0.7rem;
      color: var(--text-muted);
      margin-bottom: 0.35rem;
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
    }

    .msg-body {
      font-size: 0.83rem;
      line-height: 1.6;
      overflow-wrap: break-word;
      color: var(--text-secondary);
    }

    .msg-bubble.tool .msg-body {
      white-space: pre-wrap;
      font-family: var(--font-mono);
      font-size: 0.76rem;
    }

    /* ── Rich GitHub-Flavored Markdown Typography (.markdown-body) ── */
    .markdown-body {
      font-family: var(--font-sans);
      font-size: 0.86rem;
      line-height: 1.65;
      color: var(--text);
      overflow-wrap: break-word;
    }

    .markdown-body > *:first-child {
      margin-top: 0 !important;
    }

    .markdown-body > *:last-child {
      margin-bottom: 0 !important;
    }

    .markdown-body h1,
    .markdown-body h2,
    .markdown-body h3,
    .markdown-body h4,
    .markdown-body h5,
    .markdown-body h6 {
      color: var(--text);
      font-weight: 700;
      line-height: 1.3;
      margin-top: 1.1rem;
      margin-bottom: 0.45rem;
    }

    .markdown-body h1 { font-size: 1.2rem; border-bottom: 1px solid var(--border-subtle); padding-bottom: 0.35rem; }
    .markdown-body h2 { font-size: 1.06rem; border-bottom: 1px solid var(--border-subtle); padding-bottom: 0.28rem; }
    .markdown-body h3 { font-size: 0.96rem; color: var(--primary); }
    .markdown-body h4 { font-size: 0.88rem; color: var(--text-secondary); }

    .markdown-body p {
      margin: 0.5rem 0;
    }

    .markdown-body ul,
    .markdown-body ol {
      margin: 0.5rem 0;
      padding-left: 1.4rem;
    }

    .markdown-body li {
      margin: 0.25rem 0;
    }

    .markdown-body li > ul,
    .markdown-body li > ol {
      margin: 0.2rem 0;
    }

    .markdown-body strong {
      color: #ffffff;
      font-weight: 700;
    }

    .markdown-body em {
      color: var(--text-secondary);
      font-style: italic;
    }

    .markdown-body code {
      font-family: var(--font-mono);
      font-size: 0.78rem;
      background: rgba(56, 189, 248, 0.1);
      color: #7dd3fc;
      border: 1px solid rgba(56, 189, 248, 0.22);
      padding: 0.1rem 0.36rem;
      border-radius: 4px;
    }

    .markdown-body .md-code-block {
      margin: 0.75rem 0;
      border: 1px solid var(--border-default);
      border-radius: 8px;
      overflow: hidden;
      background: #07080c;
    }

    .markdown-body .md-code-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: var(--bg-elevated);
      border-bottom: 1px solid var(--border-subtle);
      padding: 0.28rem 0.75rem;
      font-family: var(--font-mono);
      font-size: 0.69rem;
      color: var(--text-muted);
    }

    .markdown-body .md-code-block pre {
      margin: 0;
      border: none;
      border-radius: 0;
      padding: 0.8rem 0.95rem;
      overflow-x: auto;
      font-family: var(--font-mono);
      font-size: 0.78rem;
      line-height: 1.55;
      color: #e4e4e7;
      background: transparent;
    }

    .markdown-body pre code {
      background: transparent;
      border: none;
      padding: 0;
      color: inherit;
      font-size: inherit;
    }

    .markdown-body blockquote {
      margin: 0.65rem 0;
      padding: 0.5rem 0.85rem;
      border-left: 3px solid var(--primary);
      background: rgba(56, 189, 248, 0.06);
      border-radius: 0 6px 6px 0;
      color: var(--text-secondary);
    }

    .markdown-body hr {
      border: none;
      border-top: 1px solid var(--border-subtle);
      margin: 0.9rem 0;
    }

    .markdown-body a {
      color: var(--primary);
      text-decoration: underline;
      text-underline-offset: 2px;
    }

    .markdown-body .md-file-ref {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      font-family: var(--font-mono);
      font-size: 0.76rem;
      background: var(--indigo-soft);
      color: #a5b4fc;
      border: 1px solid var(--indigo-border);
      padding: 0.06rem 0.38rem;
      border-radius: 4px;
      text-decoration: none;
    }

    /* Markdown GFM Tables (horizontally scrollable, never crushed into 4-char columns) */
    .markdown-body .md-table-wrap {
      overflow-x: auto;
      max-width: 100%;
      border: 1px solid var(--border-default);
      border-radius: 8px;
      margin: 0.75rem 0;
      background: var(--bg-surface);
    }

    .markdown-body .md-table-wrap table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.8rem;
    }

    .markdown-body .md-table-wrap thead {
      background: var(--bg-elevated);
    }

    .markdown-body .md-table-wrap th,
    .markdown-body .md-table-wrap td {
      padding: 0.55rem 0.8rem;
      text-align: left;
      vertical-align: top;
      border-bottom: 1px solid var(--border-subtle);
      min-width: 100px;
      word-break: normal;
      overflow-wrap: break-word;
    }

    .markdown-body .md-table-wrap tbody tr:last-child td {
      border-bottom: none;
    }

    .markdown-body .md-table-wrap thead th {
      font-size: 0.72rem;
      font-weight: 700;
      color: var(--text);
      text-transform: none;
      letter-spacing: 0.01em;
    }

    .markdown-body .md-table-wrap thead th code {
      text-transform: none;
    }

    .markdown-body table code,
    .markdown-body table .md-file-ref {
      white-space: nowrap;
      word-break: normal;
    }

    .composer-bar {
      display: flex;
      gap: 0.5rem;
      margin-top: 0.8rem;
      padding-top: 0.8rem;
      border-top: 1px solid var(--border-subtle);
    }

    /* ── Responsive Data Tables (.table-wrapper) ───────────────────── */
    .table-wrapper {
      overflow: auto;
      max-inline-size: 100%;
      max-block-size: min(460px, 70vh);
      container-type: inline-size;
      border: 1px solid var(--border-subtle);
      border-radius: 8px;
      background: var(--bg-inset);
    }

    .table-wrapper > table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 0.8rem;
    }

    .table-wrapper caption {
      text-align: left;
      padding: 0.6rem 0.85rem;
      font-weight: 600;
      font-size: 0.76rem;
      color: var(--text-muted);
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border-subtle);
    }

    .table-wrapper > table > thead {
      position: sticky;
      inset-block-start: 0;
      z-index: 1;
      background: var(--bg-elevated);
    }

    .table-wrapper th,
    .table-wrapper td {
      padding: 0.6rem 0.85rem;
      text-align: left;
      border-bottom: 1px solid var(--border-subtle);
      vertical-align: top;
    }

    .table-wrapper > table > thead th {
      font-size: 0.69rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-muted);
      font-weight: 700;
      white-space: nowrap;
    }

    .table-wrapper > table > tbody th {
      position: sticky;
      inset-inline-start: 0;
      background: var(--bg-inset);
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      font-weight: 600;
      color: var(--primary);
      white-space: nowrap;
    }

    .table-wrapper > table > tbody tr:hover td,
    .table-wrapper > table > tbody tr:hover th {
      background: rgba(56, 189, 248, 0.04);
    }

    .model-nowrap {
      white-space: nowrap;
      display: inline-block;
    }

    @container (width < 600px) {
      .table-wrapper > table,
      .table-wrapper > table > thead,
      .table-wrapper > table > tbody,
      .table-wrapper > table > tbody > tr,
      .table-wrapper > table > tbody > tr > th,
      .table-wrapper > table > tbody > tr > td {
        display: block;
      }

      .table-wrapper > table > thead {
        display: none;
      }

      .table-wrapper > table > tbody > tr {
        margin-block-end: 0.75rem;
        border: 1px solid var(--border-default);
        border-radius: 6px;
        overflow: hidden;
      }

      .table-wrapper > table > tbody > tr > th {
        position: sticky;
        inset-block-start: 0;
        z-index: 2;
        background: var(--bg-elevated);
      }

      .table-wrapper > table > tbody > tr > td:nth-child(2)::before { content: var(--label-2, "Detail") ": "; font-weight: 700; color: var(--text-muted); }
      .table-wrapper > table > tbody > tr > td:nth-child(3)::before { content: var(--label-3, "Type") ": "; font-weight: 700; color: var(--text-muted); }
      .table-wrapper > table > tbody > tr > td:nth-child(4)::before { content: var(--label-4, "Status") ": "; font-weight: 700; color: var(--text-muted); }
      .table-wrapper > table > tbody > tr > td:nth-child(5)::before { content: var(--label-5, "Time") ": "; font-weight: 700; color: var(--text-muted); }
    }

    /* ── Modal Dialogs with Smooth Top-Layer Transitions ───────────── */
    dialog {
      margin: auto;
      background: var(--bg-surface);
      color: var(--text);
      border: 1px solid var(--border-default);
      border-radius: 12px;
      padding: 1.35rem 1.5rem;
      max-width: 680px;
      width: 92vw;
      box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.78);
      opacity: 0;
      transition-property: opacity, transform, display, overlay;
      transition-duration: 0.14s;
      transition-timing-function: ease-out;
      transition-behavior: allow-discrete;
    }

    @media (prefers-reduced-motion: no-preference) {
      dialog {
        transform: translateY(8px) scale(0.97);
      }
    }

    dialog[open]:where(:not([data-closing])) {
      opacity: 1;
    }

    @starting-style {
      dialog[open]:where(:not([data-closing])) {
        opacity: 0;
      }
    }

    @media (prefers-reduced-motion: no-preference) {
      dialog[open]:where(:not([data-closing])) {
        transform: translateY(0) scale(1);
      }

      @starting-style {
        dialog[open]:where(:not([data-closing])) {
          transform: translateY(8px) scale(0.97);
        }
      }
    }

    dialog::backdrop {
      background-color: rgba(4, 6, 12, 0);
      backdrop-filter: blur(4px);
      transition-property: background-color, display, overlay;
      transition-duration: 0.14s;
      transition-timing-function: ease-out;
      transition-behavior: allow-discrete;
    }

    dialog[open]:where(:not([data-closing]))::backdrop {
      background-color: rgba(4, 6, 12, 0.72);
    }

    @starting-style {
      dialog[open]:where(:not([data-closing]))::backdrop {
        background-color: rgba(4, 6, 12, 0);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      dialog,
      dialog::backdrop {
        transition-duration: 0.08s;
      }
    }

    .form-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 0.85rem;
      margin-top: 0.9rem;
    }

    .form-field {
      display: flex;
      flex-direction: column;
      gap: 0.35rem;
    }

    .form-field.full {
      grid-column: 1 / -1;
    }

    .form-field label {
      font-size: 0.74rem;
      font-weight: 600;
      color: var(--text-secondary);
    }

    .form-input,
    .form-select,
    .form-textarea {
      background: var(--bg-inset);
      border: 1px solid var(--border-default);
      color: var(--text);
      padding: 0.5rem 0.72rem;
      border-radius: 7px;
      font-size: 0.82rem;
      font-family: var(--font-sans);
    }

    .form-input:user-invalid,
    .form-select:user-invalid,
    .form-textarea:user-invalid {
      border-color: var(--danger);
    }

    .form-textarea {
      min-height: 92px;
      resize: vertical;
      font-family: var(--font-mono);
    }

    .empty-state {
      margin: auto;
      text-align: center;
      padding: 2.5rem 1.5rem;
      color: var(--text-muted);
      max-width: 460px;
    }

    /* ── Non-blocking Toast Feedback ───────────────────────────────── */
    .toast-stack {
      position: fixed;
      bottom: 16px;
      right: 16px;
      z-index: 9999;
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      pointer-events: none;
    }

    .toast-item {
      pointer-events: auto;
      background: var(--bg-elevated);
      color: var(--text);
      border: 1px solid var(--border-default);
      border-left: 3px solid var(--primary);
      padding: 0.55rem 0.9rem;
      border-radius: 8px;
      font-size: 0.78rem;
      font-weight: 500;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
      max-width: 380px;
    }

    .toast-item.success { border-left-color: var(--success); }
    .toast-item.error { border-left-color: var(--danger); background: rgba(69, 10, 10, 0.95); color: #fecaca; border-color: var(--danger-border); }
    .toast-item.warning { border-left-color: var(--warning); }

    /* ── Responsive Breakpoints ────────────────────────────────────── */
    @media (max-width: 1320px) {
      .brand-subtitle {
        display: none;
      }
    }

    @media (max-width: 1180px) {
      .topbar {
        flex-wrap: wrap;
        padding: 0.6rem 1rem;
        gap: 0.55rem;
      }

      .nav-tabs {
        order: 3;
        width: 100%;
      }
    }

    @media (max-width: 1120px) {
      .kpi-strip {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .sidebar {
        width: 300px;
      }
    }

    @media (max-width: 820px) {
      body {
        height: auto;
        min-height: 100dvh;
        overflow-y: auto;
      }

      .workspace-shell {
        overflow: visible;
      }

      .workspace-view {
        flex-direction: column;
        overflow: visible;
      }

      .sidebar {
        width: 100%;
        max-height: 320px;
        border-right: none;
        border-bottom: 1px solid var(--border-subtle);
      }

      .inspector {
        overflow-y: visible;
        padding: 1rem;
      }

      .form-grid {
        grid-template-columns: 1fr;
      }
    }

    @media (max-width: 560px) {
      .kpi-strip {
        grid-template-columns: 1fr;
        padding: 0.55rem 0.85rem;
      }
    }
  </style>
</head>
<body>

  <!-- ── Top Header Bar ──────────────────────────────────────────── -->
  <header class="topbar">
    <div class="brand">
      <div class="brand-icon" aria-hidden="true">
        <svg class="icon icon-md" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
      </div>
      <div class="brand-text">
        <div class="brand-title">MCP Agent Orchestrator</div>
        <div class="brand-subtitle" id="systemSubHeader">Multi-Context Session Mesh &amp; Context Firewall</div>
      </div>
    </div>

    <div class="nav-tabs" role="tablist" aria-label="Dashboard sections">
      <button type="button" role="tab" aria-selected="true" tabindex="0" class="nav-tab" id="tabBtn-sessions" data-tab="sessions">
        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a13.5 13.5 0 0 0 0 18M12 3a13.5 13.5 0 0 1 0 18"/></svg>
        <span>Session Mesh</span>
        <span class="nav-count" id="tabCount-sessions">0</span>
      </button>
      <button type="button" role="tab" aria-selected="false" tabindex="-1" class="nav-tab" id="tabBtn-jobs" data-tab="jobs">
        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><path d="M10 6.5h4M17.5 10v4M6.5 10v7.5H14"/></svg>
        <span>Swarm &amp; Pipelines</span>
        <span class="nav-count" id="tabCount-jobs">0</span>
      </button>
      <button type="button" role="tab" aria-selected="false" tabindex="-1" class="nav-tab" id="tabBtn-config" data-tab="config">
        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        <span>Specialists &amp; Config</span>
        <span class="nav-count" id="tabCount-agents">0</span>
      </button>
    </div>

    <div class="topbar-right">
      <button type="button" class="btn btn-primary" id="topSpawnBtn">
        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
        <span>Spawn Session</span>
      </button>
      <button type="button" class="btn btn-outline" id="topSyncBtn">
        <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>
        <span>Sync</span>
      </button>
      <span id="sseStatusBadge" class="badge badge-running"><span class="status-dot" aria-hidden="true"></span><span>Live SSE</span></span>
    </div>
  </header>

  <!-- ── Real-Time KPI & Context Firewall Strip ──────────────────── -->
  <section class="kpi-strip" aria-label="Real-time orchestrator telemetry">
    <div class="kpi-card">
      <div class="kpi-top">
        <span class="kpi-label">
          <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
          <span>Context Firewall</span>
        </span>
        <span class="badge tier-fast" id="kpiFirewallBadge">Active</span>
      </div>
      <div class="kpi-value">
        <span id="kpiMultiplier">1.00x</span>
        <span class="kpi-saved" id="kpiSavedTokens">0 tok saved</span>
      </div>
      <div class="kpi-sub">
        <span>Isolated Mesh: <strong id="kpiTotalTokens">0</strong> tok</span>
      </div>
    </div>

    <div class="kpi-card">
      <div class="kpi-top">
        <span class="kpi-label">
          <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/></svg>
          <span>Agent Sessions</span>
        </span>
        <span id="kpiActiveSessionsBadge" class="badge badge-idle">0 Active</span>
      </div>
      <div class="kpi-value" id="kpiTotalSessions">0</div>
      <div class="kpi-sub">
        <span class="badge tier-fast" id="kpiTierFast">Fast: 0</span>
        <span class="badge tier-balanced" id="kpiTierBalanced">Bal: 0</span>
        <span class="badge tier-heavy" id="kpiTierHeavy">Heavy: 0</span>
      </div>
    </div>

    <div class="kpi-card">
      <div class="kpi-top">
        <span class="kpi-label">
          <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><path d="M10 6.5h7.5V14"/></svg>
          <span>Swarm &amp; Pipelines</span>
        </span>
        <span id="kpiPendingApprovals" class="badge badge-completed">0 Checkpoints</span>
      </div>
      <div class="kpi-value" id="kpiTotalJobs">0</div>
      <div class="kpi-sub" id="kpiJobBreakdown">0 running • 0 completed • 0 failed</div>
    </div>

    <div class="kpi-card">
      <div class="kpi-top">
        <span class="kpi-label">
          <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>
          <span>Engine &amp; Providers</span>
        </span>
        <span class="badge badge-running" id="kpiSafetyMode">semi-autonomous</span>
      </div>
      <div class="kpi-value" id="kpiProvidersList" style="font-size: 0.98rem;">agy</div>
      <div class="kpi-sub" id="kpiSystemStats">RAM: -- MB • Uptime: --</div>
    </div>
  </section>

  <!-- ── Single Main Workspace Shell ─────────────────────────────── -->
  <main class="workspace-shell">

    <!-- VIEW 1: SESSION MESH & CONTEXT FIREWALL INSPECTOR -->
    <section class="workspace-view" role="tabpanel" id="view-sessions" aria-labelledby="tabBtn-sessions">
      <aside class="sidebar" aria-label="Sessions list">
        <div class="sidebar-controls">
          <input
            type="search"
            id="sessionSearchInput"
            class="search-input"
            aria-label="Filter sessions"
            placeholder="Filter sessions by name, role, model, or ID..."
          />
          <div class="sidebar-filter-row">
            <div class="filter-pills" role="group" aria-label="Session filters">
              <button type="button" class="filter-pill active" aria-pressed="true" data-filter="all">All</button>
              <button type="button" class="filter-pill" aria-pressed="false" data-filter="active">Active</button>
              <button type="button" class="filter-pill" aria-pressed="false" data-filter="fast">Fast</button>
              <button type="button" class="filter-pill" aria-pressed="false" data-filter="balanced">Balanced</button>
              <button type="button" class="filter-pill" aria-pressed="false" data-filter="heavy">Heavy</button>
            </div>
            <button type="button" class="btn btn-danger btn-sm" id="killAllBtn" title="Terminate all active sessions">Kill All</button>
          </div>
        </div>
        <div class="item-list" id="sessionListContainer"></div>
      </aside>

      <div class="inspector" id="sessionInspector">
        <div class="empty-state" id="sessionEmptyState">
          <h3>Select an Isolated Agent Session</h3>
          <p style="margin-top: 0.5rem; font-size: 0.84rem; line-height: 1.55;">
            Inspect any specialist session's isolated context window, model tier, tool calls, bilateral inbox, or click <strong>+ Spawn Session</strong> to launch a new context window.
          </p>
        </div>

        <div id="sessionDetailPane" style="display: none; flex-direction: column; gap: 1rem;">
          <!-- Session Header Card -->
          <div class="card">
            <div class="card-header" style="margin-bottom: 0.4rem;">
              <div style="min-width: 0;">
                <div style="display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap;">
                  <h2 id="sessHeaderName" style="font-size: 1.15rem;"></h2>
                  <span id="sessHeaderStatus" class="badge"></span>
                  <span id="sessHeaderTier" class="badge"></span>
                  <span id="sessHeaderModel" class="badge badge-queued"></span>
                </div>
                <div id="sessHeaderRole" style="font-size: 0.83rem; color: var(--text-secondary); margin-top: 0.25rem;"></div>
              </div>
              <div style="display: flex; gap: 0.45rem; flex-wrap: wrap;" id="sessActionButtons"></div>
            </div>

            <div class="meta-strip">
              <span>ID: <strong id="sessMetaId"></strong></span>
              <span>Parent: <span id="sessMetaParentWrap"><strong id="sessMetaParent"></strong></span></span>
              <span>Provider: <strong id="sessMetaProvider"></strong></span>
              <span>Workspace: <strong id="sessMetaWorkspace"></strong></span>
              <span>Safety: <strong id="sessMetaSafety"></strong></span>
              <span>Updated: <strong id="sessMetaUpdated"></strong></span>
            </div>

            <details class="prompt-details">
              <summary>Inspect Specialist System Prompt</summary>
              <pre id="sessSystemPrompt" class="prompt-pre"></pre>
            </details>
          </div>

          <!-- Context Firewall & Execution Metrics -->
          <div class="metrics-grid">
            <div class="metric-box">
              <div class="metric-label">Isolated Context Tokens</div>
              <div class="metric-val" id="sessMetricUsed" style="color: var(--primary);">0</div>
            </div>
            <div class="metric-box">
              <div class="metric-label">Firewall Saved Tokens</div>
              <div class="metric-val" id="sessMetricSaved" style="color: var(--success);">0</div>
            </div>
            <div class="metric-box">
              <div class="metric-label">Firewall Absorption</div>
              <div class="metric-val" id="sessMetricEfficiency">0%</div>
            </div>
            <div class="metric-box">
              <div class="metric-label">Turns / Iterations</div>
              <div class="metric-val" id="sessMetricIterations">0</div>
            </div>
            <div class="metric-box">
              <div class="metric-label">Tool Invocations</div>
              <div class="metric-val" id="sessMetricTools">0</div>
            </div>
          </div>

          <!-- Collapsible Real-Time Execution Activity Log -->
          <details id="sessLiveLogDetails" class="card live-log-card">
            <summary>
              <div class="live-log-summary-left">
                <svg class="icon live-chevron" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
                <span class="card-title">Real-Time Execution Status &amp; Activity Log</span>
                <span id="sessLivePulseBadge" class="badge badge-queued">Standby</span>
              </div>
              <button type="button" class="btn btn-outline btn-sm" id="clearLiveLogBtn">Clear Log</button>
            </summary>
            <div class="live-log-body">
              <div id="sessLiveStatusText" class="live-status-box">Standing by for live events...</div>
              <div id="sessLiveLogFeed" class="live-log-feed"></div>
            </div>
          </details>

          <!-- Prominent Latest Session Output / Deliverable Card -->
          <div class="card" id="sessOutputCard">
            <div class="card-header">
              <div class="card-title">
                <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
                <span>Session Output / Latest Deliverable</span>
                <span id="sessOutputStateBadge" class="badge badge-completed">Output</span>
              </div>
              <div style="display: flex; gap: 0.45rem;" id="sessOutputActions"></div>
            </div>
            <div id="sessOutputQuickStart" class="quick-start-box" style="display: none;">
              <div style="font-size: 0.82rem; color: var(--text-secondary); margin-bottom: 0.55rem;">
                This isolated session was initialized without an initial task. Choose a quick-start task or send a custom prompt below:
              </div>
              <div style="display: flex; gap: 0.45rem; flex-wrap: wrap;">
                <button type="button" class="btn btn-primary btn-sm" data-quick-prompt="Review the mcp-agent-orchestrator codebase architecture, edge cases, and security guards, and return a concise prioritized report.">Review Codebase &amp; Security</button>
                <button type="button" class="btn btn-outline btn-sm" data-quick-prompt="Scan src/ and return a concise architectural map of entrypoints, providers, and key modules.">Map Architecture</button>
                <button type="button" class="btn btn-outline btn-sm" data-quick-prompt="Inspect tests/ and summarize test coverage and any untested edge cases.">Audit Test Suite</button>
              </div>
            </div>
            <div id="sessOutputContent" class="markdown-body output-surface">No output generated yet.</div>
          </div>

          <!-- Conversation Transcript & Live Turn Composer -->
          <div class="card">
            <div class="card-header">
              <div class="card-title">
                <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                <span>Isolated Context Window Transcript</span>
              </div>
              <span style="font-size: 0.72rem; color: var(--text-muted); font-family: var(--font-mono); font-variant-numeric: tabular-nums;" id="sessMsgCountLabel">0 messages</span>
            </div>
            <div class="transcript-feed" id="sessTranscriptFeed"></div>

            <form class="composer-bar" id="sessFollowUpForm">
              <input
                type="text"
                id="sessFollowUpInput"
                class="search-input"
                aria-label="Follow-up instruction"
                placeholder="Send a follow-up instruction or question to this isolated session..."
                required
              />
              <button type="submit" class="btn btn-primary" id="sessSendBtn">Send Turn</button>
            </form>
          </div>

          <!-- Bilateral Session Inbox Table -->
          <div class="card">
            <div class="card-header">
              <div class="card-title">
                <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>
                <span>Bilateral Session Inbox (<code>session_inbox</code>)</span>
              </div>
              <span style="font-size: 0.72rem; color: var(--text-muted); font-family: var(--font-mono); font-variant-numeric: tabular-nums;" id="sessInboxCountLabel">0 items</span>
            </div>
            <div tabindex="0" role="region" aria-labelledby="inbox-table-caption" class="table-wrapper">
              <table style="--label-2: 'Sender'; --label-3: 'Type'; --label-4: 'Status'; --label-5: 'Content';">
                <caption id="inbox-table-caption">Inter-session messages delivered to or from this session</caption>
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Sender → Recipient</th>
                    <th>Type</th>
                    <th>State</th>
                    <th>Message Content</th>
                  </tr>
                </thead>
                <tbody id="sessInboxTableBody"></tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- VIEW 2: SWARM & PIPELINE JOBS -->
    <section class="workspace-view" role="tabpanel" id="view-jobs" aria-labelledby="tabBtn-jobs" hidden>
      <aside class="sidebar" aria-label="Jobs list">
        <div class="sidebar-controls">
          <input
            type="search"
            id="jobSearchInput"
            class="search-input"
            aria-label="Filter jobs"
            placeholder="Filter jobs by goal, mode, or ID..."
          />
          <div class="filter-pills" role="group" aria-label="Job mode filters">
            <button type="button" class="filter-pill active" aria-pressed="true" data-jobfilter="all">All Jobs</button>
            <button type="button" class="filter-pill" aria-pressed="false" data-jobfilter="orchestrated">Swarm &amp; Pipelines</button>
            <button type="button" class="filter-pill" aria-pressed="false" data-jobfilter="interactive">Session Turns</button>
          </div>
        </div>
        <div class="item-list" id="jobListContainer"></div>
      </aside>

      <div class="inspector">
        <div class="empty-state" id="jobEmptyState">
          <h3>Select a Swarm or Pipeline Job</h3>
          <p style="margin-top: 0.5rem; font-size: 0.84rem; line-height: 1.55;">
            Inspect multi-stage DAG pipelines, human-in-the-loop checkpoints, generated artifacts, and consolidated outputs.
          </p>
        </div>

        <div id="jobDetailPane" style="display: none; flex-direction: column; gap: 1rem;">
          <div id="jobCheckpointBanner" style="display: none;"></div>

          <div class="card">
            <div class="card-header">
              <div style="min-width: 0;">
                <h2 id="jobHeaderGoal" style="font-size: 1.12rem;"></h2>
                <div id="jobHeaderSub" style="font-size: 0.76rem; color: var(--text-muted); font-family: var(--font-mono); margin-top: 0.25rem; word-break: break-all;"></div>
              </div>
              <span id="jobHeaderStatus" class="badge"></span>
            </div>

            <div style="display: flex; justify-content: space-between; font-size: 0.77rem; color: var(--text-secondary);">
              <span id="jobStepLabel">Step: Ready</span>
              <span id="jobProgressLabel" style="font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-weight: 700;">0%</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" id="jobProgressFill" style="width: 0%;"></div>
            </div>

            <div class="metrics-grid" style="margin-top: 0.75rem;">
              <div class="metric-box">
                <div class="metric-label">Orchestration Mode</div>
                <div class="metric-val" id="jobMetaMode" style="font-size: 0.92rem;"></div>
              </div>
              <div class="metric-box">
                <div class="metric-label">Safety Policy</div>
                <div class="metric-val" id="jobMetaSafety" style="font-size: 0.92rem;"></div>
              </div>
              <div class="metric-box">
                <div class="metric-label">Created</div>
                <div class="metric-val" id="jobMetaCreated" style="font-size: 0.84rem;"></div>
              </div>
              <div class="metric-box">
                <div class="metric-label">Last Updated</div>
                <div class="metric-val" id="jobMetaUpdated" style="font-size: 0.84rem;"></div>
              </div>
            </div>
          </div>

          <div class="card" id="jobOutputCard" style="display: none;">
            <div class="card-header">
              <div class="card-title">Consolidated Output</div>
              <button type="button" class="btn btn-outline btn-sm" id="copyJobOutputBtn">Copy Output</button>
            </div>
            <div id="jobOutputContent" class="markdown-body output-surface"></div>
          </div>

          <div class="card" id="jobArtifactsCard" style="display: none;">
            <div class="card-header">
              <div class="card-title">Generated Stage Artifacts</div>
            </div>
            <div id="jobArtifactsGrid" style="display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 0.65rem;"></div>
          </div>

          <div class="card">
            <div class="card-header">
              <div class="card-title">Execution Transcript</div>
            </div>
            <div class="transcript-feed" id="jobTranscriptFeed"></div>
          </div>
        </div>
      </div>
    </section>

    <!-- VIEW 3: SPECIALISTS, TIERS & SYSTEM CONFIGURATION -->
    <section class="workspace-view" role="tabpanel" id="view-config" aria-labelledby="tabBtn-config" hidden>
      <div class="inspector config-inspector">
        <div class="card">
          <div class="card-header">
            <div class="card-title">Model Cost &amp; Capability Tiers (<code>inference.tiers</code>)</div>
          </div>
          <div class="metrics-grid" id="configTiersGrid"></div>
        </div>

        <div class="card">
          <div class="card-header">
            <div class="card-title">Configured Specialist Agent Roster (<code>agent_preset</code>)</div>
            <button type="button" class="btn btn-primary" id="configSpawnBtn">+ Spawn Custom Specialist</button>
          </div>
          <div style="margin-bottom: 0.7rem;">
            <input
              type="search"
              id="agentSearchInput"
              class="search-input"
              aria-label="Filter specialist presets"
              placeholder="Filter specialists by ID, role, provider, model, or allowed tool..."
            />
          </div>
          <div tabindex="0" role="region" aria-labelledby="roster-table-caption" class="table-wrapper">
            <table style="--label-2: 'Role'; --label-3: 'Provider / Model'; --label-4: 'Tools'; --label-5: 'Action';">
              <caption id="roster-table-caption">Available specialist personas discovered from orchestrator.yaml and ~/.gemini/config/agents</caption>
              <thead>
                <tr>
                  <th>Preset ID</th>
                  <th>Specialist Role</th>
                  <th>Provider &amp; Default Model</th>
                  <th>Allowed Tools</th>
                  <th>Quick Launch</th>
                </tr>
              </thead>
              <tbody id="configAgentsTableBody"></tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <div class="card-title">Declarative DAG Pipelines &amp; Security Policy</div>
          </div>
          <div id="configPipelinesContainer" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 0.75rem;"></div>
        </div>
      </div>
    </section>

  </main>

  <!-- ── Live Toast Notifications ────────────────────────────────── -->
  <div id="toastStack" class="toast-stack" role="status" aria-live="polite" aria-atomic="true"></div>

  <!-- ══════════════════════════════════════════════════════════════ -->
  <!-- MODAL DIALOG 1: SPAWN NEW ISOLATED SESSION                     -->
  <!-- ══════════════════════════════════════════════════════════════ -->
  <dialog id="spawnSessionDialog" closedby="any" aria-modal="true" aria-labelledby="spawnDialogTitle">
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.45rem;">
      <h3 id="spawnDialogTitle">Spawn Isolated Agent Session</h3>
      <button type="button" class="btn btn-outline btn-sm" data-close-dialog="spawnSessionDialog" aria-label="Close dialog">Close</button>
    </div>
    <p style="font-size: 0.8rem; color: var(--text-secondary);">
      Launch a specialist in its own separate context window with custom model tiering and real-time SSE streaming.
    </p>
    <form id="spawnSessionForm">
      <div class="form-grid">
        <div class="form-field">
          <label for="spawnPreset">Specialist Preset (<code>agent_preset</code>)</label>
          <select id="spawnPreset" class="form-select">
            <option value="">Custom Specialist</option>
          </select>
        </div>
        <div class="form-field">
          <label for="spawnTier">Cost &amp; Capability Tier (<code>tier</code>)</label>
          <select id="spawnTier" class="form-select">
            <option value="fast">Fast · gemini-4-carbon-low</option>
            <option value="balanced" selected>Balanced · gemini-4-carbon-high</option>
            <option value="heavy">Heavy · claude-sonnet-5-5-high</option>
          </select>
        </div>
        <div class="form-field full">
          <label for="spawnTask">Initial Task / Prompt (<code>initial_message</code>) *</label>
          <div style="display: flex; gap: 0.35rem; flex-wrap: wrap; margin-bottom: 0.35rem;">
            <button type="button" class="filter-pill" data-template-prompt="Review the mcp-agent-orchestrator codebase architecture, edge cases, and security guards, and return a concise prioritized report.">Code &amp; Security Review</button>
            <button type="button" class="filter-pill" data-template-prompt="Scan src/ and return a concise architectural map of entrypoints, providers, and key modules.">Architecture Map</button>
            <button type="button" class="filter-pill" data-template-prompt="Inspect tests/ and summarize existing test suites and any untested edge cases.">Test Coverage Audit</button>
          </div>
          <textarea id="spawnTask" class="form-textarea" placeholder="Describe what this isolated session should analyze, review, or build..." required></textarea>
        </div>
        <div class="form-field">
          <label for="spawnName">Session Name (optional)</label>
          <input type="text" id="spawnName" class="form-input" placeholder="Auto-generated from preset if blank" />
        </div>
        <div class="form-field">
          <label for="spawnWorkspace">Workspace Path</label>
          <input type="text" id="spawnWorkspace" class="form-input" value="./" />
        </div>
      </div>
      <div style="display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1.2rem;">
        <button type="button" class="btn btn-outline" data-close-dialog="spawnSessionDialog">Cancel</button>
        <button type="submit" class="btn btn-primary" id="spawnSubmitBtn">Launch Session</button>
      </div>
    </form>
  </dialog>

  <!-- ══════════════════════════════════════════════════════════════ -->
  <!-- MODAL DIALOG 2: ARTIFACT PREVIEWER                             -->
  <!-- ══════════════════════════════════════════════════════════════ -->
  <dialog id="artifactPreviewDialog" closedby="any" aria-modal="true" aria-labelledby="artifactDialogTitle">
    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.7rem;">
      <h3 id="artifactDialogTitle">Artifact Preview</h3>
      <div style="display: flex; gap: 0.45rem;">
        <button type="button" class="btn btn-outline btn-sm" id="copyArtifactBtn">Copy</button>
        <button type="button" class="btn btn-outline btn-sm" data-close-dialog="artifactPreviewDialog">Close</button>
      </div>
    </div>
    <div id="artifactDialogContent" class="markdown-body output-surface" style="max-height: 68vh;"></div>
  </dialog>

  <!-- ══════════════════════════════════════════════════════════════ -->
  <!-- MODAL DIALOG 3: CONFIRM KILL ALL ACTIVE SESSIONS               -->
  <!-- ══════════════════════════════════════════════════════════════ -->
  <dialog id="confirmKillAllDialog" closedby="any" aria-modal="true" aria-labelledby="killAllDialogTitle" style="max-width: 440px;">
    <h3 id="killAllDialogTitle" style="margin-bottom: 0.45rem;">Terminate All Active Sessions?</h3>
    <p style="font-size: 0.82rem; color: var(--text-secondary); line-height: 1.55;">
      This will immediately terminate every active isolated agent session in the mesh and abort any running turns. Completed transcripts remain visible in history.
    </p>
    <div style="display: flex; justify-content: flex-end; gap: 0.5rem; margin-top: 1.15rem;">
      <button type="button" class="btn btn-outline" data-close-dialog="confirmKillAllDialog">Cancel</button>
      <button type="button" class="btn btn-danger" id="confirmKillAllBtn">Terminate All</button>
    </div>
  </dialog>

  <script>
    // ── Top-layer close transition helper + light-dismiss fallback ────
    let supportsDisplayTransition;
    function canTransitionDisplay() {
      if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
      if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
        return false;
      }
      const probe = document.createElement('div');
      probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
      document.body.appendChild(probe);
      getComputedStyle(probe).display;
      probe.style.display = 'none';
      supportsDisplayTransition = getComputedStyle(probe).display === 'block';
      probe.remove();
      return supportsDisplayTransition;
    }

    function supportsTopLayerExit() {
      return window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay();
    }

    async function closeTopLayer(dialog) {
      if (!dialog || !dialog.open) return;
      if (!supportsTopLayerExit()) {
        dialog.setAttribute('data-closing', '');
        const animations = typeof dialog.getAnimations === 'function' ? dialog.getAnimations({ subtree: true }) : [];
        if (animations.length > 0) {
          await Promise.race([
            Promise.allSettled(animations.map((a) => a.finished)),
            new Promise((r) => setTimeout(r, 400)),
          ]);
        }
        if (!dialog.hasAttribute('data-closing')) return;
        dialog.removeAttribute('data-closing');
      }
      dialog.close();
    }

    document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
      dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        void closeTopLayer(dialog);
      });
      if (!('closedBy' in HTMLDialogElement.prototype)) {
        dialog.addEventListener('click', (event) => {
          if (event.target !== dialog) return;
          const rect = dialog.getBoundingClientRect();
          const inside =
            rect.top <= event.clientY &&
            event.clientY <= rect.top + rect.height &&
            rect.left <= event.clientX &&
            event.clientX <= rect.left + rect.width;
          if (!inside) void closeTopLayer(dialog);
        });
      }
    });

    document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dialog = document.getElementById(btn.dataset.closeDialog);
        if (dialog) void closeTopLayer(dialog);
      });
    });

    // Optional token auth support (/?token=SECRET) — capture and strip from URL bar immediately
    const urlParams = new URLSearchParams(window.location.search);
    const DASHBOARD_TOKEN = urlParams.get('token');
    if (DASHBOARD_TOKEN) {
      urlParams.delete('token');
      const cleanedQuery = urlParams.toString();
      const cleanedUrl = window.location.pathname + (cleanedQuery ? '?' + cleanedQuery : '') + window.location.hash;
      try {
        window.history.replaceState(null, '', cleanedUrl);
      } catch {}
    }

    function showToast(message, variant = 'info', durationMs = 2800) {
      const stack = document.getElementById('toastStack');
      if (!stack) return;
      const toast = document.createElement('div');
      toast.className = 'toast-item ' + variant;
      toast.textContent = String(message);
      stack.appendChild(toast);
      setTimeout(() => {
        toast.remove();
      }, durationMs);
    }

    function showAuthOrErrorBanner(msg) {
      let banner = document.getElementById('dashErrorBanner');
      if (!banner) {
        banner = document.createElement('div');
        banner.id = 'dashErrorBanner';
        banner.style.cssText = 'position:fixed;bottom:14px;left:14px;z-index:9999;background:rgba(127,29,29,0.95);color:#fecaca;border:1px solid #f87171;padding:10px 14px;border-radius:8px;font-size:0.8rem;max-width:420px;box-shadow:0 8px 24px rgba(0,0,0,0.45);';
        document.body.appendChild(banner);
      }
      banner.textContent = msg;
      banner.style.display = 'block';
    }

    function clearErrorBanner() {
      const banner = document.getElementById('dashErrorBanner');
      if (banner) banner.style.display = 'none';
    }

    const nativeFetch = window.fetch.bind(window);
    window.fetch = async (input, init = {}) => {
      const headers = new Headers(init.headers || {});
      if (DASHBOARD_TOKEN) {
        headers.set('x-dashboard-token', DASHBOARD_TOKEN);
      }
      const res = await nativeFetch(input, { ...init, headers });
      if (res.status === 401) {
        showAuthOrErrorBanner('Unauthorized (401): Missing or invalid DASHBOARD_TOKEN. Open dashboard with ?token=YOUR_TOKEN.');
      } else if (res.ok) {
        clearErrorBanner();
      }
      return res;
    };

    async function readApiError(res, fallback) {
      try {
        const errBody = await res.json();
        if (errBody && typeof errBody.error === 'string') return errBody.error;
      } catch {}
      return \`\${fallback} (HTTP \${res.status})\`;
    }

    // ── State ────────────────────────────────────────────────────────
    let activeTab = 'sessions';
    let sessions = [];
    let meshStats = null;
    let selectedSessionId = null;
    let sessionFilter = 'all';
    let sessionDetailSeq = 0;
    let jobDetailSeq = 0;
    let sseConnected = false;

    const sessionLiveLogs = {};
    const sessionLiveStreams = {};
    const sessionLiveStatus = {};

    let jobs = [];
    let selectedJobId = null;
    let jobFilter = 'all';

    let appConfig = null;
    let cachedAgentEntries = [];

    function formatSessionStatusLabel(status, iterations) {
      if (status === 'running') return 'running';
      if (status === 'error') return 'error';
      if (status === 'paused') return 'paused';
      if (status === 'terminated') return 'terminated';
      if (status === 'idle' && (iterations || 0) > 0) return 'done';
      return 'standby';
    }

    function formatSessionBadgeClass(status, iterations) {
      if (status === 'idle' && (iterations || 0) > 0) return 'badge-completed';
      return 'badge-' + (status || 'idle');
    }

    function escapeHtml(text) {
      return String(text === null || text === undefined ? '' : text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function formatDuration(totalSeconds) {
      const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
      const days = Math.floor(sec / 86400);
      const hours = Math.floor((sec % 86400) / 3600);
      const mins = Math.floor((sec % 3600) / 60);
      const rem = sec % 60;
      if (days > 0) return \`\${days}d \${hours}h \${mins}m\`;
      if (hours > 0) return \`\${hours}h \${mins}m\`;
      if (mins > 0) return \`\${mins}m \${rem}s\`;
      return \`\${rem}s\`;
    }

    // ── Safe GFM Markdown Parser & Sanitizer ─────────────────────────
    const MD_SANITIZER_CONFIG = {
      elements: [
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'p', 'br', 'hr', 'blockquote',
        'ul', 'ol', 'li',
        'pre', 'code', 'div', 'span',
        'strong', 'em', 'del', 'a',
        'table', 'thead', 'tbody', 'tr', 'th', 'td'
      ],
      attributes: ['href', 'target', 'rel', 'class', 'title', 'value']
    };

    function formatInlineMarkdown(rawLine) {
      const codeSpans = [];
      let text = String(rawLine || '').replace(/\\x60([^\\x60\\n]+)\\x60/g, (_, code) => {
        const idx = codeSpans.length;
        codeSpans.push(\`<code>\${escapeHtml(code)}</code>\`);
        return \`\\x00CODE\${idx}\\x00\`;
      });

      text = escapeHtml(text);

      const linkSpans = [];
      text = text.replace(/\\[([^\\]]+)\\]\\(((?:[^()\\s]|\\([^()\\s]*\\))+)\\)/g, (_, label, rawHref) => {
        const href = rawHref.replace(/&amp;/g, '&');
        const idx = linkSpans.length;
        if (/^https?:\\/\\//i.test(href)) {
          linkSpans.push(\`<a href="\${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">\${label}</a>\`);
        } else if (/^file:\\/\\/\\//i.test(href)) {
          const rawPath = href.replace(/^file:\\/\\/\\//i, '');
          let decodedTitle = rawPath;
          try {
            decodedTitle = decodeURIComponent(rawPath);
          } catch {}
          linkSpans.push(\`<span class="md-file-ref" title="\${escapeHtml(decodedTitle)}">\${label}</span>\`);
        } else {
          linkSpans.push(\`<code>\${label}</code>\`);
        }
        return \`\\x00LINK\${idx}\\x00\`;
      });

      text = text
        .replace(/\\*\\*\\*([^*\\n]+)\\*\\*\\*/g, '<strong><em>$1</em></strong>')
        .replace(/\\*\\*([^*\\n]+)\\*\\*/g, '<strong>$1</strong>')
        .replace(/__([^_\\n]+)__/g, '<strong>$1</strong>')
        .replace(/(^|[\\s(])\\*([^*\\n]+)\\*(?=[\\s).,!?:;]|$)/g, '$1<em>$2</em>')
        .replace(/~~([^~\\n]+)~~/g, '<del>$1</del>');

      text = text.replace(/\\x00LINK(\\d+)\\x00/g, (_, idx) => linkSpans[Number(idx)] || '');
      text = text.replace(/\\x00CODE(\\d+)\\x00/g, (_, idx) => codeSpans[Number(idx)] || '');
      return text;
    }

    const MAX_BLOCKQUOTE_DEPTH = 10;

    function renderMarkdownToHtml(rawText, depth = 0) {
      if (!rawText) return '';
      const normalized = String(rawText).replace(/\\r\\n/g, '\\n');

      const codeBlocks = [];
      let working = normalized.replace(/\\x60{3}([a-zA-Z0-9_+.-]*)?[ \\t]*\\n([\\s\\S]*?)(?:\\x60{3}|$)/g, (_, lang, code) => {
        const idx = codeBlocks.length;
        const cleanLang = (lang || 'code').trim();
        const trimmedCode = code.replace(/\\n$/, '');
        codeBlocks.push(
          \`<div class="md-code-block"><div class="md-code-header"><span>\${escapeHtml(cleanLang)}</span></div><pre><code>\${escapeHtml(trimmedCode)}</code></pre></div>\`
        );
        return \`\\n@@MD_CODE_BLOCK_\${idx}@@\\n\`;
      });

      const lines = working.split('\\n');
      const out = [];
      let i = 0;

      while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!trimmed) {
          i++;
          continue;
        }

        const codeMatch = trimmed.match(/^@@MD_CODE_BLOCK_(\\d+)@@$/);
        if (codeMatch) {
          out.push(codeBlocks[Number(codeMatch[1])] || '');
          i++;
          continue;
        }

        if (/^(?:---+|\\*\\*\\*+|___+)$/.test(trimmed)) {
          out.push('<hr>');
          i++;
          continue;
        }

        const headingMatch = line.match(/^\\s*(#{1,6})\\s+(.+)$/);
        if (headingMatch) {
          const level = headingMatch[1].length;
          out.push(\`<h\${level}>\${formatInlineMarkdown(headingMatch[2].trim())}</h\${level}>\`);
          i++;
          continue;
        }

        if (depth < MAX_BLOCKQUOTE_DEPTH && /^\\s*>\\s?/.test(line)) {
          const quoteLines = [];
          while (i < lines.length && /^\\s*>\\s?/.test(lines[i])) {
            quoteLines.push(lines[i].replace(/^\\s*>\\s?/, ''));
            i++;
          }
          out.push(\`<blockquote>\${renderMarkdownToHtml(quoteLines.join('\\n'), depth + 1)}</blockquote>\`);
          continue;
        }

        // GFM Table wrapped in horizontal scroll container
        if (
          trimmed.startsWith('|') &&
          i + 1 < lines.length &&
          /^\\s*\\|[\\s:-]+\\|/.test(lines[i + 1])
        ) {
          const parseRow = (r) =>
            r
              .trim()
              .replace(/^\\|/, '')
              .replace(/\\|$/, '')
              .split('|')
              .map((c) => formatInlineMarkdown(c.trim()).replace(/&lt;br\\s*\\/?&gt;/gi, '<br>'));
          const headers = parseRow(lines[i]);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].trim().startsWith('|')) {
            rows.push(parseRow(lines[i]));
            i++;
          }
          out.push(
            '<div class="md-table-wrap"><table><thead><tr>' +
              headers.map((h) => \`<th>\${h}</th>\`).join('') +
              '</tr></thead><tbody>' +
              rows.map((r) => \`<tr>\${r.map((c) => \`<td>\${c}</td>\`).join('')}</tr>\`).join('') +
              '</tbody></table></div>'
          );
          continue;
        }

        const listMatch = line.match(/^(\\s*)(?:(\\d+)[.)]|([-*+]))\\s+(.*)$/);
        if (listMatch) {
          const isOrdered = Boolean(listMatch[2]);
          const listTag = isOrdered ? 'ol' : 'ul';
          const itemsHtml = [];

          while (i < lines.length) {
            const itemLine = lines[i];
            if (!itemLine.trim()) {
              if (i + 1 < lines.length && /^(\\s*)(?:(\\d+)[.)]|([-*+]))\\s+/.test(lines[i + 1])) {
                i++;
                continue;
              }
              break;
            }
            const m = itemLine.match(/^(\\s*)(?:(\\d+)[.)]|([-*+]))\\s+(.*)$/);
            if (!m) break;
            const indent = m[1].length;
            const itemOrdered = Boolean(m[2]);

            if (indent < 2 && itemOrdered !== isOrdered) break;

            if (indent >= 2 && itemsHtml.length > 0) {
              const subTag = itemOrdered ? 'ol' : 'ul';
              const subItems = [];
              while (i < lines.length) {
                const subLine = lines[i];
                const sm = subLine.match(/^(\\s*)(?:(\\d+)[.)]|([-*+]))\\s+(.*)$/);
                if (!sm || sm[1].length < 2) break;
                const valAttr = sm[2] ? \` value="\${Number(sm[2])}"\` : '';
                subItems.push(\`<li\${valAttr}>\${formatInlineMarkdown(sm[4])}</li>\`);
                i++;
              }
              itemsHtml[itemsHtml.length - 1] = itemsHtml[itemsHtml.length - 1].replace(
                /<\\/li>$/,
                \`<\${subTag}>\${subItems.join('')}</\${subTag}></li>\`
              );
              continue;
            }

            const valAttr = m[2] ? \` value="\${Number(m[2])}"\` : '';
            itemsHtml.push(\`<li\${valAttr}>\${formatInlineMarkdown(m[4])}</li>\`);
            i++;
          }

          out.push(\`<\${listTag}>\${itemsHtml.join('')}</\${listTag}>\`);
          continue;
        }

        const paraLines = [];
        while (
          i < lines.length &&
          lines[i].trim() &&
          !/^@@MD_CODE_BLOCK_(\\d+)@@$/.test(lines[i].trim()) &&
          !/^(?:---+|\\*\\*\\*+|___+)$/.test(lines[i].trim()) &&
          !/^\\s*(#{1,6})\\s+/.test(lines[i]) &&
          !/^\\s*>\\s?/.test(lines[i]) &&
          !/^(\\s*)(?:(\\d+)[.)]|([-*+]))\\s+/.test(lines[i])
        ) {
          paraLines.push(formatInlineMarkdown(lines[i]));
          i++;
        }
        if (paraLines.length > 0) {
          out.push(\`<p>\${paraLines.join('<br>')}</p>\`);
        } else {
          i++;
        }
      }

      return out.join('\\n');
    }

    function setSafeHtml(el, html) {
      if (!el) return;
      if ('setHTML' in Element.prototype) {
        el.setHTML(html, { sanitizer: MD_SANITIZER_CONFIG });
      } else {
        const tpl = document.createElement('template');
        tpl.innerHTML = html;
        const allowedTags = new Set(MD_SANITIZER_CONFIG.elements.map((t) => t.toUpperCase()));
        const allowedAttrs = new Set(MD_SANITIZER_CONFIG.attributes);
        const walk = (node) => {
          for (const child of Array.from(node.childNodes)) {
            if (child.nodeType === 1) {
              const tag = child.tagName.toUpperCase();
              if (!allowedTags.has(tag)) {
                child.remove();
                continue;
              }
              for (const attr of Array.from(child.attributes)) {
                if (!allowedAttrs.has(attr.name)) {
                  child.removeAttribute(attr.name);
                } else if (attr.name === 'href' && !/^https?:\\/\\//i.test(attr.value)) {
                  child.removeAttribute('href');
                }
              }
              walk(child);
            }
          }
        };
        walk(tpl.content);
        el.replaceChildren(tpl.content);
      }
    }

    function setMarkdownContent(el, rawText) {
      if (!el) return;
      const text = String(rawText === null || rawText === undefined ? '' : rawText);
      el.dataset.rawMarkdown = text;
      setSafeHtml(el, renderMarkdownToHtml(text));
    }

    function formatNumber(n) {
      return Number(n || 0).toLocaleString();
    }

    function formatRelativeTime(iso) {
      if (!iso) return '--';
      const d = new Date(iso);
      const diffSec = Math.round((Date.now() - d.getTime()) / 1000);
      if (diffSec < 5) return 'just now';
      if (diffSec < 60) return diffSec + 's ago';
      if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm ago';
      if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h ago';
      return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }

    const TAB_ORDER = ['sessions', 'jobs', 'config'];

    function switchTab(tab, focusTab = false) {
      if (!TAB_ORDER.includes(tab)) return;
      activeTab = tab;
      TAB_ORDER.forEach((t) => {
        const btn = document.getElementById('tabBtn-' + t);
        const panel = document.getElementById('view-' + t);
        const isSelected = t === tab;
        if (btn) {
          btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
          btn.setAttribute('tabindex', isSelected ? '0' : '-1');
          if (isSelected && focusTab) btn.focus();
        }
        if (panel) {
          panel.hidden = !isSelected;
        }
      });
    }

    // ── Master Data Sync ─────────────────────────────────────────────
    async function refreshAll() {
      await Promise.all([fetchOverview(), fetchSessions(), fetchJobs(), fetchConfig()]);
    }

    async function fetchOverview() {
      try {
        const res = await fetch('/api/overview');
        if (!res.ok) return;
        const data = await res.json();
        if (data.mesh_stats) {
          meshStats = data.mesh_stats;
          document.getElementById('kpiMultiplier').innerText = (meshStats.effective_context_multiplier || 1).toFixed(2) + 'x';
          document.getElementById('kpiSavedTokens').innerText = formatNumber(meshStats.context_firewall_saved_tokens) + ' tok saved';
          document.getElementById('kpiTotalTokens').innerText = formatNumber(meshStats.total_isolated_context_tokens);
          document.getElementById('kpiTotalSessions').innerText = formatNumber(meshStats.total_sessions);
          document.getElementById('kpiActiveSessionsBadge').innerText = meshStats.active_sessions + ' Active';
          const td = meshStats.tier_distribution || {};
          document.getElementById('kpiTierFast').innerText = 'Fast: ' + (td.fast || 0);
          document.getElementById('kpiTierBalanced').innerText = 'Bal: ' + (td.balanced || 0);
          document.getElementById('kpiTierHeavy').innerText = 'Heavy: ' + (td.heavy || 0);
        }
        if (data.job_stats) {
          const js = data.job_stats;
          document.getElementById('kpiTotalJobs').innerText = formatNumber(js.total);
          document.getElementById('kpiJobBreakdown').innerText =
            \`\${js.running} running • \${js.completed} completed • \${js.failed} failed\`;
          const cpBadge = document.getElementById('kpiPendingApprovals');
          cpBadge.innerText = js.waiting_approval + ' Checkpoints';
          cpBadge.className = 'badge ' + (js.waiting_approval > 0 ? 'badge-waiting_approval' : 'badge-completed');
        }
        if (data.system) {
          const sys = data.system;
          document.getElementById('kpiSafetyMode').innerText = sys.safety_mode;
          document.getElementById('kpiProvidersList').innerText = (sys.providers || []).join(', ') || 'none';
          document.getElementById('kpiSystemStats').innerText =
            \`RAM: \${sys.memory_rss_mb} MB • Up: \${formatDuration(sys.uptime_seconds)} • \${sys.platform}\`;
          document.getElementById('tabCount-agents').innerText = sys.agents_count || 0;
        }
      } catch (err) {
        console.error('Overview fetch failed:', err);
      }
    }

    // ── Session Mesh Logic ───────────────────────────────────────────
    async function fetchSessions() {
      try {
        const res = await fetch('/api/sessions');
        if (!res.ok) return;
        const data = await res.json();
        sessions = data.sessions || [];
        const activeIds = new Set(sessions.map((s) => s.id));
        for (const key of Object.keys(sessionLiveLogs)) {
          if (!activeIds.has(key)) delete sessionLiveLogs[key];
        }
        for (const key of Object.keys(sessionLiveStreams)) {
          if (!activeIds.has(key)) delete sessionLiveStreams[key];
        }
        for (const key of Object.keys(sessionLiveStatus)) {
          if (!activeIds.has(key)) delete sessionLiveStatus[key];
        }
        const specialistCount = sessions.filter((s) => s.provider !== 'host').length;
        document.getElementById('tabCount-sessions').innerText = specialistCount;
        renderSessionList();

        if (selectedSessionId) {
          await fetchSessionDetail(selectedSessionId);
        } else {
          const firstSpecialist = sessions.find((s) => s.provider !== 'host') || sessions[0];
          if (firstSpecialist) {
            await selectSession(firstSpecialist.id);
          }
        }
      } catch (err) {
        console.error('Sessions fetch failed:', err);
      }
    }

    function setSessionFilter(filter) {
      sessionFilter = filter;
      document.querySelectorAll('[data-filter]').forEach((btn) => {
        const isMatch = btn.getAttribute('data-filter') === filter;
        btn.classList.toggle('active', isMatch);
        btn.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
      });
      renderSessionList();
    }

    function renderSessionList() {
      const container = document.getElementById('sessionListContainer');
      const query = (document.getElementById('sessionSearchInput')?.value || '').toLowerCase().trim();

      const filtered = sessions.filter((s) => {
        if (s.provider === 'host' && !query) return false;
        if (sessionFilter === 'active' && !['running', 'idle', 'waiting_input'].includes(s.status)) return false;
        if (['fast', 'balanced', 'heavy'].includes(sessionFilter) && s.tier !== sessionFilter) return false;
        if (query) {
          const hay = \`\${s.name} \${s.role} \${s.model} \${s.id} \${s.parent_session_id || ''}\`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        container.innerHTML = '<div style="padding: 1.5rem; text-align: center; color: var(--text-muted); font-size: 0.8rem;">No matching sessions in the mesh.</div>';
        return;
      }

      container.innerHTML = filtered.map((s) => {
        const depth = Math.min(3, s.depth || 0);
        const tier = s.tier || 'balanced';
        const usedTok = s.context_tokens_used || 0;
        const badgeCls = formatSessionBadgeClass(s.status, s.iterations);
        const badgeLabel = formatSessionStatusLabel(s.status, s.iterations);
        return \`
          <button type="button" class="item-card depth-\${depth} \${s.id === selectedSessionId ? 'active' : ''}" data-session-id="\${escapeHtml(s.id)}">
            <div class="item-top">
              <div class="item-title">
                \${depth > 0 ? '<span style="color: var(--primary);">↳</span>' : ''}
                <span>\${escapeHtml(s.name)}</span>
              </div>
              <span class="badge \${escapeHtml(badgeCls)}">\${escapeHtml(badgeLabel)}</span>
            </div>
            <div class="item-role" title="\${escapeHtml(s.role)}">\${escapeHtml(s.role)}</div>
            <div class="item-meta">
              <span style="display: flex; gap: 4px; align-items: center;">
                <span class="badge tier-\${escapeHtml(tier)}">\${escapeHtml(tier)}</span>
                <span>\${escapeHtml(s.model)}</span>
              </span>
              <span>\${formatNumber(usedTok)} tok • \${s.iterations || 0}t • \${s.total_tool_calls || 0} tools</span>
            </div>
          </button>
        \`;
      }).join('');
    }

    async function selectSession(id) {
      selectedSessionId = id;
      renderSessionList();
      document.getElementById('sessionEmptyState').style.display = 'none';
      document.getElementById('sessionDetailPane').style.display = 'flex';
      await fetchSessionDetail(id);
    }

    function clearSessionLiveLog() {
      if (!selectedSessionId) return;
      sessionLiveLogs[selectedSessionId] = [];
      renderSessionLiveConsole(selectedSessionId, sessions.find((s) => s.id === selectedSessionId) || null, []);
    }

    function renderSessionLiveConsole(id, sess, messages) {
      const detailsEl = document.getElementById('sessLiveLogDetails');
      const statusTextEl = document.getElementById('sessLiveStatusText');
      const logFeedEl = document.getElementById('sessLiveLogFeed');
      const pulseBadge = document.getElementById('sessLivePulseBadge');

      const liveStatus = sessionLiveStatus[id];
      const liveLogs = sessionLiveLogs[id] || [];

      if (sess?.status === 'running') {
        pulseBadge.className = 'badge badge-running';
        pulseBadge.innerText = 'Streaming';
        statusTextEl.innerText = liveStatus || \`Executing turn in isolated context window (\${sess.model})...\`;
        if (detailsEl) detailsEl.open = true;
      } else if (sess?.status === 'terminated') {
        pulseBadge.className = 'badge badge-terminated';
        pulseBadge.innerText = 'Terminated';
        statusTextEl.innerText = liveStatus || \`Session terminated (\${sess.iterations || 0} turns, \${sess.total_tool_calls || 0} tool invocations).\`;
      } else if (sess?.status === 'error') {
        pulseBadge.className = 'badge badge-error';
        pulseBadge.innerText = 'Error';
        statusTextEl.innerText = liveStatus || sess.last_error || 'Last turn ended with an error.';
      } else if ((sess?.iterations || 0) > 0) {
        pulseBadge.className = 'badge badge-completed';
        pulseBadge.innerText = 'Complete';
        statusTextEl.innerText = liveStatus || \`Turn completed (\${sess.iterations || 0} iterations, \${sess.total_tool_calls || 0} tool invocations).\`;
      } else {
        pulseBadge.className = 'badge badge-queued';
        pulseBadge.innerText = 'Standby';
        statusTextEl.innerText = 'Session initialized and standing by for instructions.';
      }

      if (liveLogs.length > 0 && detailsEl) {
        detailsEl.open = true;
      }

      let combinedEntries = [...liveLogs];
      if (combinedEntries.length === 0 && Array.isArray(messages) && messages.length > 0) {
        combinedEntries = messages.map((m) => {
          const t = new Date(m.timestamp || Date.now()).toLocaleTimeString();
          if (m.role === 'user') return \`[\${t}] User Task: \${(m.content || '').slice(0, 140)}\`;
          if (m.role === 'tool') return \`[\${t}] Tool: \${(m.content || '').split('\\n')[0].slice(0, 140)}\`;
          if (m.role === 'assistant') {
            const isErr = (m.content || '').startsWith('Error invoking');
            return \`[\${t}] Assistant \${isErr ? 'Error' : 'Deliverable'}: \${(m.content || '').slice(0, 140)}\`;
          }
          return \`[\${t}] \${m.role}: \${(m.content || '').slice(0, 120)}\`;
        });
      }

      if (combinedEntries.length === 0) {
        logFeedEl.innerHTML = '<div style="color: var(--text-muted);">No execution steps logged yet. Launch or send a turn to watch live tool calls and streaming updates.</div>';
      } else {
        logFeedEl.innerHTML = combinedEntries
          .slice(-40)
          .map((line) => \`<div>\${escapeHtml(line)}</div>\`)
          .join('');
        logFeedEl.scrollTop = logFeedEl.scrollHeight;
      }
    }

    async function triggerQuickPrompt(promptText) {
      if (!selectedSessionId || !promptText) return;
      const input = document.getElementById('sessFollowUpInput');
      input.value = promptText;
      await sendFollowUpMessage(new Event('submit'));
    }

    async function fetchSessionDetail(id) {
      const reqSeq = ++sessionDetailSeq;
      try {
        const res = await fetch(\`/api/sessions/\${encodeURIComponent(id)}\`);
        if (!res.ok) return;
        const data = await res.json();
        if (reqSeq !== sessionDetailSeq || selectedSessionId !== id) return;
        const sess = data.session;
        if (!sess) return;

        const stats = data.context_stats || {};
        const tier = stats.tier || 'balanced';
        const used = stats.context_tokens_used || 0;
        const saved = stats.context_firewall_saved_tokens || 0;
        const efficiency = used > 0 ? Math.round((saved / used) * 100) : 0;
        const isTerminated = sess.status === 'terminated';

        document.getElementById('sessHeaderName').innerText = sess.name;
        document.getElementById('sessHeaderRole').innerText = sess.role;

        const statusBadge = document.getElementById('sessHeaderStatus');
        statusBadge.className = 'badge ' + formatSessionBadgeClass(sess.status, sess.iterations);
        statusBadge.innerText = formatSessionStatusLabel(sess.status, sess.iterations);

        const tierBadge = document.getElementById('sessHeaderTier');
        tierBadge.className = 'badge tier-' + tier;
        tierBadge.innerText = tier + ' tier';

        document.getElementById('sessHeaderModel').innerText = sess.model;
        document.getElementById('sessMetaId').innerText = sess.id;

        const parentWrap = document.getElementById('sessMetaParentWrap');
        const parentId = sess.parent_session_id || 'root';
        const parentExists = Boolean(sess.parent_session_id && sessions.some((s) => s.id === sess.parent_session_id));
        if (parentExists) {
          const parentBtn = document.createElement('button');
          parentBtn.type = 'button';
          parentBtn.className = 'meta-link';
          parentBtn.textContent = parentId;
          parentBtn.addEventListener('click', () => selectSession(sess.parent_session_id));
          parentWrap.replaceChildren(parentBtn);
        } else {
          const parentTxt = document.createElement('strong');
          parentTxt.textContent = parentId;
          parentWrap.replaceChildren(parentTxt);
        }

        document.getElementById('sessMetaProvider').innerText = sess.provider;
        document.getElementById('sessMetaWorkspace').innerText = sess.workspace_path || './';
        document.getElementById('sessMetaSafety').innerText = sess.safety_mode || 'semi-autonomous';
        document.getElementById('sessMetaUpdated').innerText = formatRelativeTime(sess.updated_at);
        document.getElementById('sessSystemPrompt').innerText = sess.system_prompt || '(No system prompt)';

        document.getElementById('sessMetricUsed').innerText = formatNumber(used);
        document.getElementById('sessMetricSaved').innerText = formatNumber(saved);
        document.getElementById('sessMetricEfficiency').innerText = efficiency + '%';
        document.getElementById('sessMetricIterations').innerText = formatNumber(sess.iterations || 0);
        document.getElementById('sessMetricTools').innerText = formatNumber(sess.total_tool_calls || 0);

        const actionsEl = document.getElementById('sessActionButtons');
        actionsEl.replaceChildren();
        if (isTerminated) {
          const span = document.createElement('span');
          span.className = 'badge badge-terminated';
          span.textContent = 'Terminated';
          actionsEl.appendChild(span);
        } else {
          const toggleBtn = document.createElement('button');
          toggleBtn.type = 'button';
          if (sess.status === 'paused') {
            toggleBtn.className = 'btn btn-primary btn-sm';
            toggleBtn.textContent = 'Resume';
            toggleBtn.dataset.action = 'resume';
          } else {
            toggleBtn.className = 'btn btn-warning btn-sm';
            toggleBtn.textContent = 'Pause';
            toggleBtn.dataset.action = 'pause';
          }
          toggleBtn.dataset.sessionId = sess.id;

          const termBtn = document.createElement('button');
          termBtn.type = 'button';
          termBtn.className = 'btn btn-danger btn-sm';
          termBtn.textContent = 'Terminate';
          termBtn.dataset.action = 'terminate';
          termBtn.dataset.sessionId = sess.id;

          actionsEl.appendChild(toggleBtn);
          actionsEl.appendChild(termBtn);
        }

        // Disable follow-up composer on terminated sessions
        const followUpInput = document.getElementById('sessFollowUpInput');
        const sendBtn = document.getElementById('sessSendBtn');
        followUpInput.disabled = isTerminated;
        sendBtn.disabled = isTerminated;
        followUpInput.placeholder = isTerminated
          ? 'Session is terminated — spawn a new session to continue'
          : 'Send a follow-up instruction or question to this isolated session...';

        const messages = data.messages || [];
        renderSessionLiveConsole(id, sess, messages);

        const assistantMsgs = messages.filter((m) => m.role === 'assistant');
        const userMsgs = messages.filter((m) => m.role === 'user');
        const latestAssistant = assistantMsgs[assistantMsgs.length - 1];
        const firstUserPrompt = userMsgs[0]?.content || 'Review the mcp-agent-orchestrator codebase architecture, edge cases, and security guards.';
        const liveStreamText = sessionLiveStreams[id];

        const outContentEl = document.getElementById('sessOutputContent');
        const outBadgeEl = document.getElementById('sessOutputStateBadge');
        const outQuickStartEl = document.getElementById('sessOutputQuickStart');
        const outActionsEl = document.getElementById('sessOutputActions');

        const makeCopyBtn = (label) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn btn-outline btn-sm';
          b.textContent = label;
          b.addEventListener('click', () => copyTextById('sessOutputContent', b));
          return b;
        };

        if (sess.status === 'running') {
          outQuickStartEl.style.display = 'none';
          outBadgeEl.className = 'badge badge-running';
          outBadgeEl.innerText = 'Streaming Live';
          outContentEl.style.borderColor = 'var(--primary-border)';
          setMarkdownContent(
            outContentEl,
            liveStreamText ||
              (latestAssistant ? latestAssistant.content : 'Specialist is inspecting workspace files and running tools in its isolated context window. Output will stream here live...')
          );
          outActionsEl.replaceChildren(makeCopyBtn('Copy Markdown'));
        } else if (latestAssistant) {
          outQuickStartEl.style.display = 'none';
          const isErrOutput =
            sess.status === 'error' ||
            Boolean(sess.last_error) ||
            /^error(?:\\s|:)/i.test((latestAssistant.content || '').trim());
          if (isErrOutput) {
            outBadgeEl.className = 'badge badge-error';
            outBadgeEl.innerText = 'Execution Error';
            outContentEl.style.borderColor = 'var(--danger-border)';
            setMarkdownContent(outContentEl, latestAssistant.content);
            if (!isTerminated) {
              const retryBtn = document.createElement('button');
              retryBtn.type = 'button';
              retryBtn.className = 'btn btn-primary btn-sm';
              retryBtn.textContent = 'Retry Task';
              retryBtn.addEventListener('click', () => triggerQuickPrompt(firstUserPrompt));
              outActionsEl.replaceChildren(retryBtn, makeCopyBtn('Copy'));
            } else {
              outActionsEl.replaceChildren(makeCopyBtn('Copy'));
            }
          } else {
            outBadgeEl.className = 'badge badge-completed';
            outBadgeEl.innerText = 'Completed Deliverable';
            outContentEl.style.borderColor = 'var(--success-border)';
            setMarkdownContent(outContentEl, latestAssistant.content);
            outActionsEl.replaceChildren(makeCopyBtn('Copy Markdown'));
          }
        } else if (isTerminated) {
          outQuickStartEl.style.display = 'none';
          outBadgeEl.className = 'badge badge-terminated';
          outBadgeEl.innerText = 'Terminated';
          outContentEl.style.borderColor = 'var(--border-subtle)';
          setMarkdownContent(outContentEl, 'No output was recorded before this session was terminated.');
          const spawnNewBtn = document.createElement('button');
          spawnNewBtn.type = 'button';
          spawnNewBtn.className = 'btn btn-primary btn-sm';
          spawnNewBtn.textContent = 'Spawn New Session';
          spawnNewBtn.addEventListener('click', () => openSpawnDialog());
          outActionsEl.replaceChildren(spawnNewBtn);
        } else {
          outQuickStartEl.style.display = 'block';
          outBadgeEl.className = 'badge badge-queued';
          outBadgeEl.innerText = 'Awaiting First Task';
          outContentEl.style.borderColor = 'var(--border-subtle)';
          setMarkdownContent(outContentEl, 'No deliverable yet — click one of the quick-start tasks above or send an instruction below.');
          outActionsEl.replaceChildren();
        }

        // Transcript
        document.getElementById('sessMsgCountLabel').innerText = messages.length + ' messages';
        const feed = document.getElementById('sessTranscriptFeed');
        if (messages.length === 0) {
          feed.innerHTML = '<div style="padding: 1rem; color: var(--text-muted); font-size: 0.81rem;">No conversation turns recorded yet.</div>';
        } else {
          const frag = document.createDocumentFragment();
          for (const m of messages) {
            const bubble = document.createElement('div');
            bubble.className = 'msg-bubble ' + String(m.role || '');
            const meta = document.createElement('div');
            meta.className = 'msg-meta';
            const strong = document.createElement('strong');
            strong.textContent = m.role === 'tool' ? 'TOOL EXECUTION' : String(m.role || '').toUpperCase();
            const ts = document.createElement('span');
            ts.textContent = formatRelativeTime(m.timestamp);
            meta.appendChild(strong);
            meta.appendChild(ts);

            const body = document.createElement('div');
            if (m.role === 'tool') {
              body.className = 'msg-body';
              body.textContent = m.content || '';
            } else {
              body.className = 'msg-body markdown-body';
              setMarkdownContent(body, m.content || '');
            }
            bubble.appendChild(meta);
            bubble.appendChild(body);
            frag.appendChild(bubble);
          }
          feed.replaceChildren(frag);
        }

        // Inbox table
        const inbox = data.inbox || [];
        document.getElementById('sessInboxCountLabel').innerText = inbox.length + ' items';
        const tbody = document.getElementById('sessInboxTableBody');
        if (inbox.length === 0) {
          tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; color: var(--text-muted);">No inbox messages yet.</td></tr>';
        } else {
          const frag = document.createDocumentFragment();
          for (const msg of inbox) {
            const tr = document.createElement('tr');
            const th = document.createElement('th');
            th.textContent = formatRelativeTime(msg.created_at);

            const tdRoute = document.createElement('td');
            tdRoute.style.cssText = 'font-family: var(--font-mono); font-size: 0.74rem;';
            tdRoute.textContent = \`\${msg.sender_session_id} → \${msg.recipient_session_id}\`;

            const tdType = document.createElement('td');
            const typeBadge = document.createElement('span');
            typeBadge.className = 'badge badge-queued';
            typeBadge.textContent = msg.message_type;
            tdType.appendChild(typeBadge);

            const tdRead = document.createElement('td');
            const readBadge = document.createElement('span');
            readBadge.className = \`badge \${msg.read ? 'badge-completed' : 'badge-running'}\`;
            readBadge.textContent = msg.read ? 'Read' : 'Unread';
            tdRead.appendChild(readBadge);

            const tdBody = document.createElement('td');
            tdBody.className = 'markdown-body';
            tdBody.style.maxWidth = '520px';
            setMarkdownContent(tdBody, msg.content || '');

            tr.appendChild(th);
            tr.appendChild(tdRoute);
            tr.appendChild(tdType);
            tr.appendChild(tdRead);
            tr.appendChild(tdBody);
            frag.appendChild(tr);
          }
          tbody.replaceChildren(frag);
        }
      } catch (err) {
        console.error('Session detail fetch failed:', err);
      }
    }

    async function sessionAction(sessionId, action) {
      try {
        const res = await fetch(\`/api/sessions/\${encodeURIComponent(sessionId)}/action\`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action }),
        });
        if (!res.ok) {
          showToast(await readApiError(res, \`Failed to \${action} session\`), 'error');
          return;
        }
        showToast(\`Session \${action} requested\`, 'success');
        await refreshAll();
      } catch (err) {
        showToast('Session action failed: ' + (err?.message || err), 'error');
      }
    }

    async function executeKillAllSessions() {
      try {
        const res = await fetch('/api/sessions/kill-all', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        const dialog = document.getElementById('confirmKillAllDialog');
        if (dialog) await closeTopLayer(dialog);
        if (!res.ok) {
          showToast(await readApiError(res, 'Failed to terminate all sessions'), 'error');
          return;
        }
        showToast('All active sessions terminated', 'success');
        await refreshAll();
      } catch (err) {
        showToast('Failed to terminate sessions: ' + (err?.message || err), 'error');
      }
    }

    async function sendFollowUpMessage(event) {
      if (event && event.preventDefault) event.preventDefault();
      if (!selectedSessionId) return;
      const input = document.getElementById('sessFollowUpInput');
      const btn = document.getElementById('sessSendBtn');
      const content = input.value.trim();
      if (!content || input.disabled) return;

      input.value = '';
      btn.disabled = true;
      btn.innerText = 'Dispatching...';
      sessionLiveStreams[selectedSessionId] = '';
      sessionLiveStatus[selectedSessionId] = 'Dispatching turn to isolated session...';

      try {
        const res = await fetch(\`/api/sessions/\${encodeURIComponent(selectedSessionId)}/message\`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content, await_response: false }),
        });
        if (!res.ok) {
          input.value = content;
          showToast(await readApiError(res, 'Failed to send message'), 'error');
          return;
        }
        await refreshAll();
      } catch (err) {
        input.value = content;
        showToast('Failed to send message: ' + (err?.message || err), 'error');
      } finally {
        btn.disabled = false;
        btn.innerText = 'Send Turn';
      }
    }

    // ── Spawn Session Modal ──────────────────────────────────────────
    function openSpawnDialog(presetId = '') {
      const dialog = document.getElementById('spawnSessionDialog');
      const presetSelect = document.getElementById('spawnPreset');
      if (presetId) {
        presetSelect.value = presetId;
        onPresetChange();
      }
      dialog.showModal();
    }

    function onPresetChange() {
      const presetId = document.getElementById('spawnPreset').value;
      if (!presetId || !appConfig?.agents?.[presetId]) {
        document.getElementById('spawnName').placeholder = 'Auto-generated from preset if blank';
        return;
      }
      const agent = appConfig.agents[presetId];
      document.getElementById('spawnName').placeholder = presetId;
      const m = (agent.model || '').toLowerCase();
      if (m.includes('claude') || m.includes('argon') || m.includes('pro')) {
        document.getElementById('spawnTier').value = 'heavy';
      } else if (m.includes('low') || m.includes('lite')) {
        document.getElementById('spawnTier').value = 'fast';
      } else {
        document.getElementById('spawnTier').value = 'balanced';
      }
    }

    async function submitSpawnSession(event) {
      event.preventDefault();
      const btn = document.getElementById('spawnSubmitBtn');
      btn.disabled = true;
      btn.innerText = 'Spawning...';

      const payload = {
        agent_preset: document.getElementById('spawnPreset').value || undefined,
        tier: document.getElementById('spawnTier').value || 'balanced',
        name: document.getElementById('spawnName').value.trim() || undefined,
        workspace_path: document.getElementById('spawnWorkspace').value.trim() || './',
        initial_message: document.getElementById('spawnTask').value.trim() || undefined,
        await_response: false,
      };

      try {
        const res = await fetch('/api/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          showToast(await readApiError(res, 'Failed to spawn session'), 'error');
          return;
        }
        const data = await res.json();
        await closeTopLayer(document.getElementById('spawnSessionDialog'));
        document.getElementById('spawnTask').value = '';
        switchTab('sessions');
        await refreshAll();
        if (data.session_id) {
          await selectSession(data.session_id);
        }
        showToast('Isolated session spawned', 'success');
      } catch (err) {
        showToast('Failed to spawn session: ' + (err?.message || err), 'error');
      } finally {
        btn.disabled = false;
        btn.innerText = 'Launch Session';
      }
    }

    // ── Swarm & Pipeline Jobs Logic ──────────────────────────────────
    async function fetchJobs() {
      try {
        const res = await fetch('/api/jobs?limit=60');
        if (!res.ok) return;
        const data = await res.json();
        jobs = data.jobs || [];
        document.getElementById('tabCount-jobs').innerText = jobs.length;
        renderJobList();
        if (selectedJobId) {
          await fetchJobDetail(selectedJobId);
        } else if (jobs.length > 0) {
          await selectJob(jobs[0].id);
        }
      } catch (err) {
        console.error('Jobs fetch failed:', err);
      }
    }

    function setJobFilter(filter) {
      jobFilter = filter;
      document.querySelectorAll('[data-jobfilter]').forEach((btn) => {
        const isMatch = btn.getAttribute('data-jobfilter') === filter;
        btn.classList.toggle('active', isMatch);
        btn.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
      });
      renderJobList();
    }

    function renderJobList() {
      const container = document.getElementById('jobListContainer');
      const query = (document.getElementById('jobSearchInput')?.value || '').toLowerCase().trim();

      const filtered = jobs.filter((j) => {
        if (jobFilter === 'orchestrated' && j.mode === 'interactive') return false;
        if (jobFilter === 'interactive' && j.mode !== 'interactive') return false;
        if (query) {
          const hay = \`\${j.goal} \${j.mode} \${j.id} \${j.status}\`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      if (filtered.length === 0) {
        container.innerHTML = '<div style="padding: 1.5rem; text-align: center; color: var(--text-muted); font-size: 0.8rem;">No matching jobs found.</div>';
        return;
      }

      container.innerHTML = filtered.map((j) => \`
        <button type="button" class="item-card \${j.id === selectedJobId ? 'active' : ''}" data-job-id="\${escapeHtml(j.id)}">
          <div class="item-top">
            <span class="badge tier-\${j.mode === 'swarm' ? 'heavy' : j.mode === 'pipeline' ? 'balanced' : 'fast'}">\${escapeHtml(j.mode)}</span>
            <span class="badge badge-\${escapeHtml(j.status)}">\${escapeHtml(j.status)}</span>
          </div>
          <div class="item-title" style="margin: 0.25rem 0;" title="\${escapeHtml(j.goal)}"><span>\${escapeHtml(j.goal)}</span></div>
          <div class="item-meta">
            <span>\${Math.round(j.progress || 0)}%</span>
            <span>\${formatRelativeTime(j.updated_at || j.created_at)}</span>
          </div>
        </button>
      \`).join('');
    }

    async function selectJob(id) {
      selectedJobId = id;
      renderJobList();
      document.getElementById('jobEmptyState').style.display = 'none';
      document.getElementById('jobDetailPane').style.display = 'flex';
      await fetchJobDetail(id);
    }

    async function fetchJobDetail(id) {
      const reqSeq = ++jobDetailSeq;
      try {
        const [jobRes, msgsRes, artsRes, cpsRes] = await Promise.all([
          fetch(\`/api/jobs/\${encodeURIComponent(id)}\`),
          fetch(\`/api/jobs/\${encodeURIComponent(id)}/messages\`),
          fetch(\`/api/jobs/\${encodeURIComponent(id)}/artifacts\`),
          fetch(\`/api/jobs/\${encodeURIComponent(id)}/checkpoints\`),
        ]);
        if (!jobRes.ok) return;
        const { job } = await jobRes.json();
        if (!job || reqSeq !== jobDetailSeq || selectedJobId !== id) return;

        document.getElementById('jobHeaderGoal').innerText = job.goal;
        document.getElementById('jobHeaderSub').innerText = \`Job ID: \${job.id} • Workspace: \${job.workspace_path || './'}\`;

        const badge = document.getElementById('jobHeaderStatus');
        badge.className = 'badge badge-' + job.status;
        badge.innerText = job.status;

        document.getElementById('jobStepLabel').innerText = job.current_step ? \`Step: \${job.current_step}\` : 'Completed';
        document.getElementById('jobProgressLabel').innerText = \`\${Math.round(job.progress || 0)}%\`;
        document.getElementById('jobProgressFill').style.width = \`\${job.progress || 0}%\`;

        document.getElementById('jobMetaMode').innerText = job.mode;
        document.getElementById('jobMetaSafety').innerText = job.safety_mode;
        document.getElementById('jobMetaCreated').innerText = formatRelativeTime(job.created_at);
        document.getElementById('jobMetaUpdated').innerText = formatRelativeTime(job.updated_at);

        const outCard = document.getElementById('jobOutputCard');
        if (job.output) {
          outCard.style.display = 'block';
          setMarkdownContent(document.getElementById('jobOutputContent'), job.output);
        } else {
          outCard.style.display = 'none';
        }

        const cpsData = await cpsRes.json();
        const pending = (cpsData.checkpoints || []).filter((c) => c.status === 'pending');
        const cpBanner = document.getElementById('jobCheckpointBanner');
        if (pending.length > 0) {
          const cp = pending[0];
          const existingCpId = cpBanner.dataset.checkpointId;
          const prevInput = document.getElementById('cpFeedbackInput');
          const savedFeedback = existingCpId === cp.id && prevInput ? prevInput.value : '';
          cpBanner.style.display = 'block';
          if (existingCpId !== cp.id) {
            cpBanner.dataset.checkpointId = cp.id;
            cpBanner.innerHTML = \`
              <div class="card" style="border-color: var(--warning-border); background: var(--warning-soft);">
                <div class="card-header">
                  <strong style="color: var(--warning);">Checkpoint Approval Required: \${escapeHtml(cp.stage_name)}</strong>
                  <span class="badge badge-waiting_approval">Pending</span>
                </div>
                <p style="font-size: 0.84rem; margin-bottom: 0.75rem;">\${escapeHtml(cp.action_description)}</p>
                <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
                  <input type="text" id="cpFeedbackInput" class="search-input" style="flex: 1; min-width: 180px;" placeholder="Optional reviewer feedback..." />
                  <button type="button" class="btn btn-primary btn-sm" data-cp-id="\${escapeHtml(cp.id)}" data-decision="approve">Approve</button>
                  <button type="button" class="btn btn-danger btn-sm" data-cp-id="\${escapeHtml(cp.id)}" data-decision="reject">Reject</button>
                </div>
              </div>
            \`;
          } else if (prevInput) {
            prevInput.value = savedFeedback;
          }
        } else {
          delete cpBanner.dataset.checkpointId;
          cpBanner.style.display = 'none';
        }

        const artsData = await artsRes.json();
        const arts = artsData.artifacts || [];
        const artsCard = document.getElementById('jobArtifactsCard');
        if (arts.length > 0) {
          artsCard.style.display = 'block';
          document.getElementById('jobArtifactsGrid').innerHTML = arts.map((a) => \`
            <button type="button" class="item-card" data-job-id="\${escapeHtml(id)}" data-name="\${escapeHtml(a.name)}">
              <div style="font-weight: 600; font-size: 0.84rem; color: var(--text);">\${escapeHtml(a.name)}</div>
              <div style="font-size: 0.72rem; color: var(--text-muted); margin-top: 0.25rem; font-family: var(--font-mono);">\${formatRelativeTime(a.created_at)}</div>
            </button>
          \`).join('');
        } else {
          artsCard.style.display = 'none';
        }

        const msgsData = await msgsRes.json();
        const msgs = msgsData.messages || [];
        const feed = document.getElementById('jobTranscriptFeed');
        if (msgs.length === 0) {
          feed.innerHTML = '<div style="padding: 1rem; color: var(--text-muted); font-size: 0.81rem;">No transcript messages recorded for this job.</div>';
        } else {
          const frag = document.createDocumentFragment();
          for (const m of msgs) {
            const bubble = document.createElement('div');
            bubble.className = 'msg-bubble ' + String(m.role || '');
            const meta = document.createElement('div');
            meta.className = 'msg-meta';
            const strong = document.createElement('strong');
            strong.textContent = String(m.role || '').toUpperCase();
            const ts = document.createElement('span');
            ts.textContent = formatRelativeTime(m.timestamp);
            meta.appendChild(strong);
            meta.appendChild(ts);

            const body = document.createElement('div');
            if (m.role === 'tool') {
              body.className = 'msg-body';
              body.textContent = m.content || '';
            } else {
              body.className = 'msg-body markdown-body';
              setMarkdownContent(body, m.content || '');
            }
            bubble.appendChild(meta);
            bubble.appendChild(body);
            frag.appendChild(bubble);
          }
          feed.replaceChildren(frag);
        }
      } catch (err) {
        console.error('Job detail fetch failed:', err);
      }
    }

    async function resolveCheckpoint(checkpointId, decision) {
      try {
        const feedback = document.getElementById('cpFeedbackInput')?.value;
        const res = await fetch(\`/api/checkpoints/\${encodeURIComponent(checkpointId)}/resolve\`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision, feedback }),
        });
        if (!res.ok) {
          showToast(await readApiError(res, 'Failed to resolve checkpoint'), 'error');
          return;
        }
        showToast(\`Checkpoint \${decision}d\`, 'success');
        await refreshAll();
      } catch (err) {
        showToast('Failed to resolve checkpoint: ' + (err?.message || err), 'error');
      }
    }

    async function openArtifactModal(jobId, name) {
      try {
        const res = await fetch(\`/api/jobs/\${encodeURIComponent(jobId)}/artifacts/\${encodeURIComponent(name)}\`);
        if (!res.ok) {
          showToast(await readApiError(res, 'Failed to load artifact'), 'error');
          return;
        }
        const data = await res.json();
        document.getElementById('artifactDialogTitle').innerText = name;
        setMarkdownContent(document.getElementById('artifactDialogContent'), data.content || '');
        document.getElementById('artifactPreviewDialog').showModal();
      } catch (err) {
        showToast('Failed to open artifact: ' + (err?.message || err), 'error');
      }
    }

    // ── Config & Specialist Roster View ──────────────────────────────
    function renderSpecialistTable() {
      const tbody = document.getElementById('configAgentsTableBody');
      if (!tbody) return;
      const query = (document.getElementById('agentSearchInput')?.value || '').toLowerCase().trim();
      const filtered = cachedAgentEntries.filter(([id, a]) => {
        if (!query) return true;
        const hay = \`\${id} \${a.role || ''} \${a.provider || ''} \${a.model || ''} \${(a.tools || []).join(' ')}\`.toLowerCase();
        return hay.includes(query);
      });

      if (filtered.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; color: var(--text-muted);">No matching specialists found.</td></tr>';
        return;
      }

      tbody.innerHTML = filtered.map(([id, a]) => \`
        <tr>
          <th>\${escapeHtml(id)}</th>
          <td>\${escapeHtml(a.role)}</td>
          <td style="font-family: var(--font-mono); font-size: 0.75rem;">
            <span class="badge badge-queued">\${escapeHtml(a.provider)}</span>
            <span class="model-nowrap" style="margin-left: 4px;">\${escapeHtml(a.model || 'default')}</span>
          </td>
          <td style="font-family: var(--font-mono); font-size: 0.73rem; color: var(--text-secondary);">
            \${escapeHtml((a.tools || []).join(', ') || 'all workspace tools')}
          </td>
          <td>
            <button type="button" class="btn btn-outline btn-sm" data-spawn-preset="\${escapeHtml(id)}">Spawn</button>
          </td>
        </tr>
      \`).join('');
    }

    async function fetchConfig() {
      try {
        const res = await fetch('/api/config');
        if (!res.ok) return;
        const data = await res.json();
        appConfig = data.config;
        if (!appConfig) return;

        const presetSelect = document.getElementById('spawnPreset');
        const currentVal = presetSelect.value;
        cachedAgentEntries = Object.entries(appConfig.agents || {});
        presetSelect.innerHTML = '<option value="">Custom Specialist</option>' +
          cachedAgentEntries.map(([id, a]) => \`<option value="\${escapeHtml(id)}">\${escapeHtml(id)} — \${escapeHtml(a.role)}</option>\`).join('');
        presetSelect.value = currentVal;

        const tiers = appConfig.inference?.tiers || {
          fast: { provider: 'agy', model: 'gemini-4-carbon-low' },
          balanced: { provider: 'agy', model: 'gemini-4-carbon-high' },
          heavy: { provider: 'agy_claude', model: 'claude-sonnet-5-5-high' },
        };

        // Keep Spawn modal tier dropdown aligned with active config
        const tierSelect = document.getElementById('spawnTier');
        if (tierSelect) {
          const prevTier = tierSelect.value || 'balanced';
          const tierLabels = { fast: 'Fast', balanced: 'Balanced', heavy: 'Heavy' };
          tierSelect.innerHTML = ['fast', 'balanced', 'heavy']
            .map((t) => {
              const modelName = tiers[t]?.model || 'default';
              return \`<option value="\${t}">\${tierLabels[t]} · \${escapeHtml(modelName)}</option>\`;
            })
            .join('');
          tierSelect.value = prevTier;
        }

        document.getElementById('configTiersGrid').innerHTML = Object.entries(tiers).map(([tierName, cfg]) => \`
          <div class="metric-box">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.35rem; gap: 0.4rem;">
              <span class="badge tier-\${escapeHtml(tierName)}">\${escapeHtml(tierName)} tier</span>
              <span style="font-size: 0.71rem; color: var(--text-muted); font-family: var(--font-mono);">\${escapeHtml(cfg.provider)}</span>
            </div>
            <div class="metric-val" style="font-size: 0.92rem;">\${escapeHtml(cfg.model)}</div>
          </div>
        \`).join('');

        renderSpecialistTable();

        const pipelines = Object.entries(appConfig.pipelines || {});
        document.getElementById('configPipelinesContainer').innerHTML = pipelines.map(([name, p]) => \`
          <div class="metric-box">
            <div style="font-weight: 700; color: var(--primary); margin-bottom: 0.35rem; font-size: 0.86rem;">\${escapeHtml(name)}</div>
            <div style="font-size: 0.75rem; color: var(--text-secondary); line-height: 1.5;">
              \${(p.stages || []).map((s) => \`\${escapeHtml(s.name)} (\${escapeHtml(s.agent)})\`).join(' → ')}
            </div>
          </div>
        \`).join('');
      } catch (err) {
        console.error('Config fetch failed:', err);
      }
    }

    async function copyTextById(id, triggerBtn) {
      const el = document.getElementById(id);
      const text = el?.dataset?.rawMarkdown || el?.innerText || '';
      if (!text) return;

      let copied = false;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(text);
          copied = true;
        } catch {}
      }
      if (!copied) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
        document.body.appendChild(ta);
        ta.select();
        try {
          copied = document.execCommand('copy');
        } catch {}
        ta.remove();
      }

      if (copied) {
        showToast('Copied to clipboard', 'success');
        if (triggerBtn) {
          const prevText = triggerBtn.textContent;
          triggerBtn.textContent = 'Copied';
          setTimeout(() => {
            if (triggerBtn.isConnected) triggerBtn.textContent = prevText;
          }, 1800);
        }
      } else {
        showToast('Unable to access clipboard', 'error');
      }
    }

    // ── Event Wiring (zero inline handlers) ──────────────────────────
    document.querySelectorAll('.nav-tab[data-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => switchTab(tabBtn.dataset.tab));
    });

    document.querySelector('[role="tablist"]')?.addEventListener('keydown', (e) => {
      const idx = TAB_ORDER.indexOf(activeTab);
      if (idx < 0) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        switchTab(TAB_ORDER[(idx + 1) % TAB_ORDER.length], true);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        switchTab(TAB_ORDER[(idx - 1 + TAB_ORDER.length) % TAB_ORDER.length], true);
      } else if (e.key === 'Home') {
        e.preventDefault();
        switchTab(TAB_ORDER[0], true);
      } else if (e.key === 'End') {
        e.preventDefault();
        switchTab(TAB_ORDER[TAB_ORDER.length - 1], true);
      }
    });

    document.getElementById('topSpawnBtn')?.addEventListener('click', () => openSpawnDialog());
    document.getElementById('configSpawnBtn')?.addEventListener('click', () => openSpawnDialog());
    document.getElementById('topSyncBtn')?.addEventListener('click', () => refreshAll());
    document.getElementById('clearLiveLogBtn')?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearSessionLiveLog();
    });
    document.getElementById('killAllBtn')?.addEventListener('click', () => {
      document.getElementById('confirmKillAllDialog')?.showModal();
    });
    document.getElementById('confirmKillAllBtn')?.addEventListener('click', () => executeKillAllSessions());

    document.getElementById('sessionSearchInput')?.addEventListener('input', () => renderSessionList());
    document.querySelectorAll('[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => setSessionFilter(btn.dataset.filter));
    });

    document.getElementById('jobSearchInput')?.addEventListener('input', () => renderJobList());
    document.querySelectorAll('[data-jobfilter]').forEach((btn) => {
      btn.addEventListener('click', () => setJobFilter(btn.dataset.jobfilter));
    });

    document.getElementById('agentSearchInput')?.addEventListener('input', () => renderSpecialistTable());

    document.getElementById('sessOutputQuickStart')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-quick-prompt]');
      if (btn) triggerQuickPrompt(btn.dataset.quickPrompt);
    });
    document.getElementById('sessFollowUpForm')?.addEventListener('submit', (e) => sendFollowUpMessage(e));

    document.getElementById('spawnPreset')?.addEventListener('change', () => onPresetChange());
    document.getElementById('spawnSessionForm')?.addEventListener('submit', (e) => submitSpawnSession(e));
    document.querySelectorAll('[data-template-prompt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const taskEl = document.getElementById('spawnTask');
        if (taskEl) {
          taskEl.value = btn.dataset.templatePrompt || '';
          taskEl.focus();
        }
      });
    });

    document.getElementById('copyJobOutputBtn')?.addEventListener('click', (e) => {
      copyTextById('jobOutputContent', e.currentTarget);
    });
    document.getElementById('copyArtifactBtn')?.addEventListener('click', (e) => {
      copyTextById('artifactDialogContent', e.currentTarget);
    });

    document.getElementById('sessionListContainer')?.addEventListener('click', (e) => {
      const card = e.target.closest('[data-session-id]');
      if (card?.dataset.sessionId) selectSession(card.dataset.sessionId);
    });
    document.getElementById('sessActionButtons')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action][data-session-id]');
      if (btn) sessionAction(btn.dataset.sessionId, btn.dataset.action);
    });
    document.getElementById('jobListContainer')?.addEventListener('click', (e) => {
      const card = e.target.closest('[data-job-id]');
      if (card?.dataset.jobId) selectJob(card.dataset.jobId);
    });
    document.getElementById('jobCheckpointBanner')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-cp-id][data-decision]');
      if (btn) resolveCheckpoint(btn.dataset.cpId, btn.dataset.decision);
    });
    document.getElementById('jobArtifactsGrid')?.addEventListener('click', (e) => {
      const card = e.target.closest('[data-job-id][data-name]');
      if (card) openArtifactModal(card.dataset.jobId, card.dataset.name);
    });
    document.getElementById('configAgentsTableBody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-spawn-preset]');
      if (btn) openSpawnDialog(btn.dataset.spawnPreset);
    });

    // ── Real-Time SSE Connection ─────────────────────────────────────
    const sseBadge = document.getElementById('sseStatusBadge');
    const sseUrl = '/api/events' + (DASHBOARD_TOKEN ? '?token=' + encodeURIComponent(DASHBOARD_TOKEN) : '');
    const sse = new EventSource(sseUrl);

    sse.onopen = () => {
      sseConnected = true;
      sseBadge.className = 'badge badge-idle';
      sseBadge.innerHTML = '<span class="status-dot" aria-hidden="true"></span><span>Live SSE</span>';
    };

    sse.onerror = () => {
      sseConnected = false;
      sseBadge.className = 'badge badge-warning';
      sseBadge.innerHTML = '<span class="status-dot" aria-hidden="true"></span><span>Reconnecting</span>';
    };

    let sseRefreshTimer = null;
    function scheduleDebouncedRefresh(delayMs = 350) {
      if (sseRefreshTimer) return;
      sseRefreshTimer = setTimeout(async () => {
        sseRefreshTimer = null;
        await refreshAll();
      }, delayMs);
    }

    let pendingStreamRaf = null;
    let pendingSidebarRender = false;
    let pendingMarkdownSid = null;

    function scheduleStreamDomFlush(sid, updateSidebar, updateMarkdown) {
      if (updateSidebar) pendingSidebarRender = true;
      if (updateMarkdown) pendingMarkdownSid = sid;
      if (pendingStreamRaf) return;
      const runFlush = () => {
        pendingStreamRaf = null;
        if (pendingSidebarRender) {
          pendingSidebarRender = false;
          renderSessionList();
        }
        if (pendingMarkdownSid && pendingMarkdownSid === selectedSessionId) {
          const text = sessionLiveStreams[pendingMarkdownSid];
          if (typeof text === 'string' && text.length > 0) {
            setMarkdownContent(document.getElementById('sessOutputContent'), text);
          }
        }
        pendingMarkdownSid = null;
      };
      if (typeof window.requestAnimationFrame === 'function') {
        pendingStreamRaf = window.requestAnimationFrame(runFlush);
      } else {
        pendingStreamRaf = setTimeout(runFlush, 60);
      }
    }

    sse.onmessage = (e) => {
      try {
        const ev = JSON.parse(e.data);
        if (!ev.type || ev.type === 'connected') return;

        if (ev.type === 'session_stream') {
          const sid = ev.data?.sessionId || ev.jobId;
          if (!sid) return;

          const timeStr = new Date(ev.timestamp || Date.now()).toLocaleTimeString();
          const statusText = ev.data?.statusText || ev.data?.stepType || 'Active step';
          sessionLiveStatus[sid] = statusText;

          if (!sessionLiveLogs[sid]) sessionLiveLogs[sid] = [];
          if (ev.data?.stepType !== 'text_delta') {
            sessionLiveLogs[sid].push(\`[\${timeStr}] \${statusText}\`);
            if (sessionLiveLogs[sid].length > 80) sessionLiveLogs[sid].shift();
          }

          if (typeof ev.data?.accumulatedText === 'string' && ev.data.accumulatedText.length > 0) {
            sessionLiveStreams[sid] = ev.data.accumulatedText;
          }

          const sessItem = sessions.find((s) => s.id === sid);
          let sidebarDirty = false;
          if (sessItem) {
            if (ev.data?.stepType === 'turn_complete') {
              sessItem.status = 'idle';
            } else if (ev.data?.stepType === 'error') {
              sessItem.status = 'error';
            } else {
              sessItem.status = 'running';
            }
            if (typeof ev.data?.iterations === 'number') sessItem.iterations = ev.data.iterations;
            if (typeof ev.data?.totalToolCalls === 'number') sessItem.total_tool_calls = ev.data.totalToolCalls;
            if (typeof ev.data?.contextTokensUsed === 'number') sessItem.context_tokens_used = ev.data.contextTokensUsed;
            sidebarDirty = true;
          }

          let mdDirty = false;
          if (selectedSessionId === sid) {
            const detailsEl = document.getElementById('sessLiveLogDetails');
            if (detailsEl && !detailsEl.open) detailsEl.open = true;
            document.getElementById('sessLiveStatusText').innerText = statusText;
            if (ev.data?.stepType !== 'text_delta') {
              const logFeedEl = document.getElementById('sessLiveLogFeed');
              logFeedEl.innerHTML = sessionLiveLogs[sid]
                .slice(-40)
                .map((line) => \`<div>\${escapeHtml(line)}</div>\`)
                .join('');
              logFeedEl.scrollTop = logFeedEl.scrollHeight;
            }

            if (typeof ev.data?.iterations === 'number') {
              document.getElementById('sessMetricIterations').innerText = formatNumber(ev.data.iterations);
            }
            if (typeof ev.data?.totalToolCalls === 'number') {
              document.getElementById('sessMetricTools').innerText = formatNumber(ev.data.totalToolCalls);
            }
            if (typeof ev.data?.contextTokensUsed === 'number' && ev.data.contextTokensUsed > 0) {
              document.getElementById('sessMetricUsed').innerText = formatNumber(ev.data.contextTokensUsed);
            }

            if (typeof ev.data?.accumulatedText === 'string' && ev.data.accumulatedText.length > 0) {
              document.getElementById('sessOutputQuickStart').style.display = 'none';
              mdDirty = true;
              const outBadgeEl = document.getElementById('sessOutputStateBadge');
              if (ev.data?.stepType === 'turn_complete') {
                outBadgeEl.className = 'badge badge-completed';
                outBadgeEl.innerText = 'Completed Deliverable';
              } else {
                outBadgeEl.className = 'badge badge-running';
                outBadgeEl.innerText = 'Streaming Live';
              }
            }
          }

          if (sidebarDirty || mdDirty) {
            scheduleStreamDomFlush(sid, sidebarDirty, mdDirty);
          }

          if (ev.data?.stepType === 'turn_complete' || ev.data?.stepType === 'error' || ev.data?.stepType === 'tool_done') {
            scheduleDebouncedRefresh(200);
          }
          return;
        }

        scheduleDebouncedRefresh(200);
      } catch {}
    };

    refreshAll();
    setInterval(() => {
      if (document.hidden) return;
      refreshAll();
    }, 5000);
  </script>
</body>
</html>`;
}
