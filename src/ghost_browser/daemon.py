"""Persistent Ghost WebSocket holder and raw CDP relay."""

from __future__ import annotations

import asyncio
import fcntl
import json
import os
import signal
import time
from contextlib import suppress
from typing import Any

from websockets.asyncio.client import connect

from .cdp import CDPConnection
from .gateway import (
    Allocation,
    allocate_browser,
    country_from_env,
    gateway_url_from_env,
    release_browser,
)
from .ipc import MAX_MESSAGE_BYTES, write_shutdown_result
from .paths import SessionPaths, session_paths
from .redaction import redact
from .settings import (
    allocation_timeout,
    idle_timeout,
    release_retry_timeout,
    websocket_timeout,
)


class BrowserDaemon:
    def __init__(
        self,
        paths: SessionPaths,
        allocation: Allocation,
        cdp: CDPConnection,
        stop: asyncio.Event,
        ready: asyncio.Event,
        claimed: asyncio.Event,
    ) -> None:
        self.paths = paths
        self.allocation = allocation
        self.cdp = cdp
        self.stop = stop
        self.ready = ready
        self.claimed = claimed
        self.last_activity = time.monotonic()
        self.inflight = 0
        self.active_session: str | None = None
        self.active_target: str | None = None
        self.attach_lock = asyncio.Lock()
        self.server: asyncio.AbstractServer | None = None

    async def ensure_page(self) -> dict[str, str]:
        async with self.attach_lock:
            if self.active_session and self.active_target:
                return {
                    "session_id": self.active_session,
                    "target_id": self.active_target,
                }
            targets = await self.cdp.send("Target.getTargets", session_id=None)
            pages = [
                target
                for target in targets.get("targetInfos", [])
                if target.get("type") == "page"
                and not str(target.get("url", "")).startswith("devtools://")
            ]
            if pages:
                target_id = pages[0]["targetId"]
            else:
                created = await self.cdp.send(
                    "Target.createTarget", {"url": "about:blank"}, session_id=None
                )
                target_id = created["targetId"]
            attached = await self.cdp.send(
                "Target.attachToTarget",
                {"targetId": target_id, "flatten": True},
                session_id=None,
            )
            self.active_target = target_id
            self.active_session = attached["sessionId"]
            return {
                "session_id": self.active_session,
                "target_id": self.active_target,
            }

    async def dispatch(self, request: dict[str, Any]) -> Any:
        operation = request.get("op")
        if operation == "ping":
            return {
                "state": "connected",
                "gateway": self.allocation.gateway_host,
                "pid": os.getpid(),
            }
        if operation == "cdp":
            self.claimed.set()
            self.inflight += 1
            try:
                return await self.cdp.send(
                    request["method"],
                    request.get("params"),
                    session_id=request.get("session_id"),
                    timeout=float(request.get("timeout", 30)),
                )
            finally:
                self.inflight -= 1
                self.last_activity = time.monotonic()
        if operation == "drain_events":
            self.claimed.set()
            self.last_activity = time.monotonic()
            return self.cdp.drain_events()
        if operation == "ensure_page":
            self.claimed.set()
            self.inflight += 1
            try:
                return await self.ensure_page()
            finally:
                self.inflight -= 1
                self.last_activity = time.monotonic()
        if operation == "stop":
            asyncio.get_running_loop().call_soon(self.stop.set)
            return {"stopping": True}
        raise RuntimeError("unknown browser daemon operation")

    async def handle(
        self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter
    ) -> None:
        response: dict[str, Any]
        try:
            raw = await reader.readline()
            if not raw or len(raw) > MAX_MESSAGE_BYTES:
                raise RuntimeError("invalid browser daemon request")
            request = json.loads(raw)
            result = await self.dispatch(request)
            response = {"ok": True, "result": result}
        except Exception as error:
            response = {
                "ok": False,
                "error": redact(
                    error,
                    self.allocation.gateway_url,
                    self.allocation.websocket_url,
                    self.allocation.browser_id,
                ),
            }
        encoded = json.dumps(response, separators=(",", ":")).encode() + b"\n"
        if len(encoded) > MAX_MESSAGE_BYTES:
            encoded = b'{"ok":false,"error":"browser daemon response is too large"}\n'
        writer.write(encoded)
        with suppress(Exception):
            await writer.drain()
        writer.close()
        with suppress(Exception):
            await writer.wait_closed()

    async def idle_watch(self) -> None:
        idle_seconds = idle_timeout()
        while not self.stop.is_set():
            if self.inflight:
                try:
                    await asyncio.wait_for(self.stop.wait(), timeout=0.1)
                except TimeoutError:
                    pass
                continue
            remaining = idle_seconds - (time.monotonic() - self.last_activity)
            if remaining <= 0:
                self.stop.set()
                return
            try:
                await asyncio.wait_for(self.stop.wait(), timeout=min(remaining, 1.0))
            except TimeoutError:
                pass

    async def serve(self) -> None:
        try:
            self.paths.socket.unlink()
        except FileNotFoundError:
            pass
        self.server = await asyncio.start_unix_server(
            self.handle,
            path=os.fspath(self.paths.socket),
            limit=MAX_MESSAGE_BYTES,
        )
        self.paths.socket.chmod(0o600)
        self.ready.set()
        idle = asyncio.create_task(self.idle_watch(), name="ghost-idle-release")
        closed = asyncio.create_task(self.cdp.closed.wait(), name="ghost-cdp-closed")
        stopped = asyncio.create_task(self.stop.wait(), name="ghost-stop")
        done, pending = await asyncio.wait(
            {idle, closed, stopped}, return_when=asyncio.FIRST_COMPLETED
        )
        for task in pending:
            task.cancel()
        for task in done | pending:
            with suppress(asyncio.CancelledError, Exception):
                await task
        self.server.close()
        await self.server.wait_closed()


class StartupCancelled(RuntimeError):
    """The launching agent exited or requested cancellation."""


def _parent_alive(parent_pid: int) -> bool:
    if parent_pid <= 0:
        return True
    try:
        os.kill(parent_pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


async def _watch_startup(
    paths: SessionPaths,
    shutdown: asyncio.Event,
    claimed: asyncio.Event,
) -> None:
    parent_pid = int(os.environ.get("GHOST_BROWSER_PARENT_PID", "0"))
    while not shutdown.is_set():
        if paths.stop_requested.exists():
            shutdown.set()
            return
        if not claimed.is_set() and not _parent_alive(parent_pid):
            shutdown.set()
            return
        await asyncio.sleep(0.05)


async def _allocate_until_stopped(
    shutdown: asyncio.Event,
    on_unreleased,
) -> Allocation:
    timeout = allocation_timeout()
    allocation_task = asyncio.create_task(
        asyncio.to_thread(
            allocate_browser,
            gateway_url_from_env(),
            country=country_from_env(),
            timeout=timeout,
            _on_unreleased=on_unreleased,
        )
    )
    stopped = asyncio.create_task(shutdown.wait())
    done, _pending = await asyncio.wait(
        {allocation_task, stopped}, return_when=asyncio.FIRST_COMPLETED
    )
    if allocation_task in done:
        stopped.cancel()
        with suppress(asyncio.CancelledError):
            await stopped
        return await allocation_task
    return await allocation_task


async def _connect_until_stopped(
    allocation: Allocation, shutdown: asyncio.Event
) -> Any:
    connection = asyncio.ensure_future(
        connect(
            allocation.websocket_url,
            open_timeout=websocket_timeout(),
            close_timeout=10,
            ping_interval=30,
            ping_timeout=30,
            max_size=32 * 1024 * 1024,
            proxy=None,
        )
    )
    stopped = asyncio.create_task(shutdown.wait())
    done, _pending = await asyncio.wait(
        {connection, stopped}, return_when=asyncio.FIRST_COMPLETED
    )
    if connection in done:
        stopped.cancel()
        with suppress(asyncio.CancelledError):
            await stopped
        return await connection
    connection.cancel()
    with suppress(asyncio.CancelledError, Exception):
        await connection
    raise StartupCancelled("browser startup cancelled before connection")


async def _retry_release(
    paths: SessionPaths,
    allocation: Allocation,
    cleanup_error: Exception | str,
) -> bool:
    """Keep the secret capability in memory until release is confirmed.

    Returns whether the release was eventually confirmed. Retrying is bounded:
    the gateway expires idle browsers on its own, so once the retry budget is
    spent the daemon gives up instead of lingering forever.
    """

    delay = 1.0
    give_up_at = time.monotonic() + release_retry_timeout()
    error: Exception | str = cleanup_error
    while True:
        write_shutdown_result(
            paths,
            {
                "released": False,
                "error": redact(
                    error,
                    allocation.gateway_url,
                    allocation.websocket_url,
                    allocation.browser_id,
                ),
            },
        )
        if time.monotonic() >= give_up_at:
            return False
        deadline = time.monotonic() + delay
        while time.monotonic() < deadline:
            if paths.stop_requested.exists():
                with suppress(FileNotFoundError):
                    paths.stop_requested.unlink()
                break
            await asyncio.sleep(0.05)
        try:
            await _release_once(allocation)
        except Exception as release_error:
            error = release_error
            delay = min(delay * 2, 30)
            continue
        return True


async def _release_once(allocation: Allocation) -> None:
    await asyncio.to_thread(release_browser, allocation)


async def run() -> bool:
    paths = session_paths()
    allocation: Allocation | None = None
    cdp: CDPConnection | None = None
    shutdown = asyncio.Event()
    ready = asyncio.Event()
    claimed = asyncio.Event()
    websocket_released = False
    delete_released = False
    cleanup_error: Exception | None = None
    release_uncertain = False
    unreleased: list[Allocation | None] = []
    paths.pid.write_text(str(os.getpid()), encoding="ascii")
    paths.pid.chmod(0o600)
    loop = asyncio.get_running_loop()
    for signum in (signal.SIGINT, signal.SIGTERM):
        with suppress(NotImplementedError):
            loop.add_signal_handler(signum, shutdown.set)
    watcher = asyncio.create_task(
        _watch_startup(paths, shutdown, claimed), name="ghost-startup-watch"
    )
    try:
        allocation = await _allocate_until_stopped(shutdown, unreleased.append)
        if shutdown.is_set():
            raise StartupCancelled("browser startup cancelled after allocation")
        websocket = await _connect_until_stopped(allocation, shutdown)
        cdp = CDPConnection(websocket)
        cdp.start()
        daemon = BrowserDaemon(paths, allocation, cdp, shutdown, ready, claimed)
        await daemon.serve()
    except Exception as error:
        if unreleased:
            release_uncertain = True
            cleanup_error = error
            allocation = unreleased[-1]
        if not ready.is_set():
            paths.startup_error.write_text(
                redact(
                    error,
                    allocation.gateway_url if allocation else None,
                    allocation.websocket_url if allocation else None,
                    allocation.browser_id if allocation else None,
                ),
                encoding="utf-8",
            )
            paths.startup_error.chmod(0o600)
    finally:
        shutdown.set()
        watcher.cancel()
        with suppress(asyncio.CancelledError, Exception):
            await watcher
        if cdp:
            try:
                websocket_released = await cdp.close()
            except Exception as error:
                cleanup_error = error
        if allocation:
            try:
                await _release_once(allocation)
                delete_released = True
            except Exception as error:
                cleanup_error = cleanup_error or error
        released = (
            allocation is None and not release_uncertain
        ) or websocket_released or delete_released
        if not released:
            write_shutdown_result(
                paths,
                {
                    "released": False,
                    "error": redact(
                        cleanup_error or "browser release outcome is unknown",
                        allocation.gateway_url if allocation else None,
                        allocation.websocket_url if allocation else None,
                        allocation.browser_id if allocation else None,
                    ),
                },
            )
            if allocation and allocation.exact_owner:
                released = await _retry_release(
                    paths,
                    allocation,
                    cleanup_error or "browser release outcome is unknown",
                )
        cleanup = [paths.socket, paths.pid, paths.stop_requested]
        if released:
            # A confirmed release leaves nothing to report; keep only failed
            # outcomes on disk so `stop` can surface them.
            cleanup.append(paths.shutdown_result)
        for path in cleanup:
            with suppress(FileNotFoundError):
                path.unlink()
    return released


def _lifetime_lock(paths: SessionPaths):
    inherited = os.environ.get("GHOST_BROWSER_LOCK_FD")
    if inherited is not None:
        return os.fdopen(int(inherited), "r+")
    while True:
        paths.lock.touch(mode=0o600, exist_ok=True)
        lock = paths.lock.open("r+")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
            raise RuntimeError(
                "another Ghost Browser daemon owns this session"
            ) from None
        try:
            current = paths.lock.stat()
        except FileNotFoundError:
            lock.close()
            continue
        if current.st_ino == os.fstat(lock.fileno()).st_ino:
            return lock
        # The lock file was replaced while acquiring; retry on the new one.
        lock.close()


def main() -> None:
    if os.name != "posix":
        raise SystemExit("Ghost Browser v0.1 requires a POSIX system")
    paths = session_paths()
    with _lifetime_lock(paths):
        released = asyncio.run(run())
        if released:
            # Unlinking while still holding the flock is safe: acquirers
            # re-check the lock inode after locking and retry on a fresh file.
            with suppress(FileNotFoundError):
                paths.lock.unlink()


if __name__ == "__main__":
    main()
