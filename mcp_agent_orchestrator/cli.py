"""CLI launcher for session-mesh-mcp (mcp-agent-orchestrator) when installed via pip / uvx."""

from __future__ import annotations

import os
import platform
import shutil
import signal
import subprocess
import sys
import uuid
from pathlib import Path

from . import __version__


def _get_cache_root() -> Path:
    if platform.system() == "Windows":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
        return base / "session-mesh-mcp" / "runtime-cache" / f"v{__version__}"
    xdg = os.environ.get("XDG_CACHE_HOME")
    base = Path(xdg) if xdg else (Path.home() / ".cache")
    return base / "session-mesh-mcp" / "runtime-cache" / f"v{__version__}"


def _parse_node_version(node_bin: str) -> tuple[int, int, int]:
    try:
        res = subprocess.run(
            [node_bin, "-p", "process.versions.node"],
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        )
        raw = res.stdout.strip().lstrip("v")
        parts = raw.split(".")
        return (int(parts[0]), int(parts[1]), int(parts[2]))
    except Exception as exc:
        sys.stderr.write(f"Error: failed to inspect Node.js version: {exc}\n")
        sys.exit(1)


def _node_runtime_flags(version: tuple[int, int, int]) -> list[str]:
    major, minor, _ = version
    if major < 22 or (major == 22 and minor < 5):
        sys.stderr.write(
            f"Error: Node.js >=22.5.0 is required (found {major}.{minor}.{version[2]}).\n"
        )
        sys.exit(1)

    flags = ["--no-warnings"]
    if major == 22 and minor < 13:
        flags.append("--experimental-sqlite")
    return flags


def _resolve_runtime_entrypoint() -> Path:
    pkg_dir = Path(__file__).resolve().parent

    # 1. Local repository checkout (editable install / dev mode)
    repo_root = pkg_dir.parent
    repo_entry = repo_root / "dist" / "index.js"
    if repo_entry.is_file() and (repo_root / "node_modules").is_dir():
        return repo_entry

    # 2. Packaged wheel/sdist bundle inside mcp_agent_orchestrator/_runtime
    bundled_runtime = pkg_dir / "_runtime"
    bundled_entry = bundled_runtime / "dist" / "index.js"
    if not bundled_entry.is_file():
        sys.stderr.write(
            "Error: session-mesh-mcp runtime bundle not found. "
            "If running from source, run 'npm install && npm run build' first.\n"
        )
        sys.exit(1)

    cache_dir = _get_cache_root()
    cached_entry = cache_dir / "dist" / "index.js"
    cached_modules = cache_dir / "node_modules"
    ready_sentinel = cache_dir / ".ready"

    if not (ready_sentinel.is_file() and cached_entry.is_file() and cached_modules.is_dir()):
        cache_dir.parent.mkdir(parents=True, exist_ok=True)
        staging_dir = cache_dir.parent / f".staging-{os.getpid()}-{uuid.uuid4().hex[:8]}"
        staging_dir.mkdir(parents=True, exist_ok=True)

        try:
            for item in ("dist", "package.json", "package-lock.json", "orchestrator.example.yaml"):
                src = bundled_runtime / item
                dst = staging_dir / item
                if src.is_dir():
                    shutil.copytree(src, dst)
                elif src.is_file():
                    shutil.copy2(src, dst)

            npm_bin = shutil.which("npm.cmd" if platform.system() == "Windows" else "npm") or shutil.which("npm")
            if not npm_bin:
                sys.stderr.write(
                    "Error: 'npm' is required to initialize session-mesh-mcp runtime dependencies. "
                    "Please install Node.js (>=22.5.0).\n"
                )
                sys.exit(1)

            # Redirect stdout to stderr during one-time dependency install so stdio MCP JSON-RPC is never polluted
            try:
                subprocess.run(
                    [npm_bin, "ci", "--omit=dev", "--no-audit", "--no-fund", "--silent"]
                    if (staging_dir / "package-lock.json").is_file()
                    else [npm_bin, "install", "--omit=dev", "--no-audit", "--no-fund", "--silent"],
                    cwd=str(staging_dir),
                    stdout=sys.stderr,
                    stderr=sys.stderr,
                    check=True,
                )
            except subprocess.CalledProcessError as exc:
                sys.stderr.write(
                    f"Error: failed to install Node runtime dependencies (exit code {exc.returncode}).\n"
                )
                sys.exit(1)

            (staging_dir / ".ready").write_text(__version__, encoding="utf-8")

            try:
                if cache_dir.exists() and not ready_sentinel.is_file():
                    shutil.rmtree(cache_dir, ignore_errors=True)
                if not cache_dir.exists():
                    staging_dir.rename(cache_dir)
            except OSError:
                # Another concurrent launcher may have won the rename race
                if not (ready_sentinel.is_file() and cached_entry.is_file()):
                    raise
        finally:
            if staging_dir.exists():
                shutil.rmtree(staging_dir, ignore_errors=True)

    return cached_entry


def main() -> None:
    node_bin = shutil.which("node.exe" if platform.system() == "Windows" else "node") or shutil.which("node")
    if not node_bin:
        sys.stderr.write(
            "Error: Node.js (>=22.5.0) is required to run session-mesh-mcp, but 'node' was not found on PATH.\n"
        )
        sys.exit(1)

    node_version = _parse_node_version(node_bin)
    node_flags = _node_runtime_flags(node_version)
    entrypoint = _resolve_runtime_entrypoint()
    cmd = [node_bin, *node_flags, str(entrypoint), *sys.argv[1:]]

    if os.name == "posix":
        os.execv(node_bin, cmd)

    proc = subprocess.Popen(cmd)

    def _forward_signal(signum: int, _frame: object) -> None:
        try:
            proc.terminate()
        except Exception:
            pass

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, _forward_signal)
        except Exception:
            pass

    try:
        sys.exit(proc.wait())
    except KeyboardInterrupt:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        sys.exit(130)


if __name__ == "__main__":
    main()
