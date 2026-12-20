"""Verified native ASR selection and cooperative, process-scoped GPU leases.

Never unload Ollama models: wait for their existing expiry or use explicit CPU
fallback. Native processes are synchronous and release VRAM before translation.
"""

import atexit
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
import traceback
import uuid
from abc import ABC, abstractmethod
from contextlib import ExitStack, contextmanager
from pathlib import Path

from . import gpu_budget

LOG = logging.getLogger(__name__)
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def public_reason(exc):
    """Native exceptions can contain private media/runtime paths."""
    if isinstance(exc, gpu_budget.GpuBudgetError):
        return str(exc)
    message = str(exc)
    for prefix in (
        "Insufficient free VRAM",
        "Another subtitle process owns",
        "Model differs from",
        "Native runtime did not confirm",
        "CUDA runtime checksum mismatch",
        "CUDA receipt is incomplete",
        "CUDA runtime has no validated receipt",
        "Unsafe CUDA receipt path",
    ):
        if message.startswith(prefix):
            return message
    return "CUDA runtime unavailable or inference failed; see private engine log"


def free_vram():
    result = subprocess.run(
        [
            "nvidia-smi",
            "--id=0",
            "--query-gpu=memory.free",
            "--format=csv,noheader,nounits",
        ],
        capture_output=True,
        text=True,
        timeout=5,
        creationflags=FLAGS,
        check=True,
    )
    return int(result.stdout.strip())


def verified_runtime(directory):
    root = Path(directory).resolve()
    receipt = json.loads((root / "nassav-cuda.json").read_text(encoding="utf-8"))
    if (
        not isinstance(receipt, dict)
        or receipt.get("schema") != 1
        or receipt.get("validated") is not True
    ):
        raise ValueError("CUDA runtime has no validated receipt")
    files = receipt.get("files", {})
    if not isinstance(files, dict) or not {"whisper-cli.exe", "ggml-cuda.dll"}.issubset(
        files
    ):
        raise ValueError("CUDA receipt is incomplete")
    native_files = {
        p.name
        for p in root.iterdir()
        if p.suffix.lower() == ".dll" or p.name == "whisper-cli.exe"
    }
    if native_files != set(files):
        raise ValueError("CUDA receipt is incomplete")
    for name, digest in files.items():
        path = root / name
        if path.parent != root or path.resolve().parent != root:
            raise ValueError("Unsafe CUDA receipt path")
        with path.open("rb") as stream:
            actual = hashlib.file_digest(stream, "sha256").hexdigest()
        if actual != digest:
            raise ValueError("CUDA runtime checksum mismatch: " + name)
    return root / "whisper-cli.exe", receipt


def valid_model_receipt(receipt, primary, digest):
    """Only accept a real speech probe for the very same verified native bundle."""
    if not isinstance(receipt, dict):
        return False
    seconds = receipt.get("sample_seconds")
    return (
        receipt.get("schema") == 1
        and receipt.get("validated") is True
        and receipt.get("model_sha256") == digest
        and receipt.get("files") == primary["files"]
        and bool(primary.get("version"))
        and receipt.get("version") == primary["version"]
        and bool(re.fullmatch("[0-9a-f]{64}", str(primary.get("archive_sha256"))))
        and receipt.get("archive_sha256") == primary["archive_sha256"]
        and receipt.get("evidence") == "using CUDA0 backend"
        and bool(re.fullmatch("[0-9a-f]{64}", str(receipt.get("sample_sha256"))))
        and (type(seconds) is int or type(seconds) is float)
        and 1 <= seconds <= 300
        and type(receipt.get("cues")) is int
        and receipt["cues"] > 0
    )


def validated_model(executable, primary, digest):
    if digest == primary["model_sha256"]:
        return True  # Original, single-model installations remain valid.
    path = executable.with_name(f"nassav-cuda-{digest}.json")
    try:
        if path.resolve().parent != executable.parent or path.stat().st_size > 65536:
            return False
        receipt = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return valid_model_receipt(receipt, primary, digest)


@contextmanager
def gpu_lease(
    data,
    cancelled,
    *,
    timeout=120,
    clock=time.monotonic,
    sleep=time.sleep,
    progress=None,
):
    """An OS lock is released on crashes; a stale file does not retain ownership."""
    path = Path(data) / "gpu-resource.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        handle.seek(0, 2)
        if not handle.tell():
            handle.write(b"0")
            handle.flush()
        began = clock()
        while True:
            if cancelled():
                raise InterruptedError("GPU resource wait cancelled")
            handle.seek(0)
            try:
                if os.name == "nt":
                    import msvcrt

                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if progress:
                    progress("waiting_gpu", None)
                    progress = None
                if clock() - began >= timeout:
                    raise TimeoutError("Another subtitle process owns the GPU lease")
                sleep(0.25)
        try:
            yield clock() - began
        finally:
            handle.seek(0)
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


class RecognitionBackend(ABC):
    @abstractmethod
    def install(self, engine):
        """Install native inference selection without changing model quality."""

    @abstractmethod
    def report(self) -> dict:
        """Return device evidence and explicit fallback reasons."""

    @abstractmethod
    def guard_translation(self, engine, cancelled, expected_calls=1):
        """Coordinate translation with native GPU inference ownership."""

    @abstractmethod
    def finish_translation(self):
        """Close the owned phase before publishing its final receipt."""

    @abstractmethod
    def translation_session(self, provider, cancelled):
        """Defer multilingual GPU use until a translation needs inference."""

    @abstractmethod
    def ollama_session(
        self, model, identity, cancelled, *, phase="entities", provider=None
    ):
        """Coordinate direct model requests with the same GPU admission policy."""


class ASRBackend(RecognitionBackend):
    def __init__(
        self,
        data,
        mode="auto",
        runtime="",
        *,
        memory=None,
        timeout=120,
        lifecycle="dynamic",
        progress=None,
    ):
        if lifecycle not in ("shared", "release", "dynamic"):
            raise ValueError("Model lifecycle must be shared, release or dynamic")
        self.lifecycle = lifecycle
        self.progress = progress
        if mode not in ("auto", "cpu", "cuda"):
            raise ValueError("ASR backend must be auto, cpu or cuda")
        self.data, self.mode, self.memory, self.timeout = (
            Path(data),
            mode,
            free_vram if memory is None else memory,
            timeout,
        )
        self.cuda = None
        self.reason = ""
        self.events = []
        self.model_digest = None
        self.primary_receipt = {}
        self.cache_identity = None
        self.cuda_asset_seconds = 0.0
        self.cuda_asset_checks = 0
        if mode != "cpu":
            asset_began = time.monotonic()
            self.cuda_asset_checks += 1
            try:
                self.cuda, receipt = verified_runtime(
                    runtime or self.data / "subtitle_tools/whisper-cuda/v1.9.1/Release"
                )
                if not re.fullmatch("[0-9a-f]{64}", str(receipt["model_sha256"])):
                    raise ValueError("CUDA receipt is incomplete")
                self.primary_receipt = receipt
                self.cache_identity = receipt["files"]
            except (OSError, ValueError, KeyError) as exc:
                self.cuda = None
                self.reason = public_reason(exc)
                if mode == "cuda":
                    raise ValueError(
                        "Verified CUDA runtime unavailable: " + self.reason
                    ) from exc
                LOG.warning("ASR Auto selected CPU: %s", self.reason, exc_info=True)
            finally:
                self.cuda_asset_seconds += time.monotonic() - asset_began
        # All local data directories cooperate, including isolated diagnostics.
        self.lock_root = Path(
            os.environ.get("NYXIA_SUBTITLE_GPU_LOCK_DIR")
            or os.environ.get("NASSAV_SUBTITLE_GPU_LOCK_DIR")
            or Path(tempfile.gettempdir()) / "nassav-subtitle-gpu"
        )

    def report(self):
        report: dict = {
            "requested": self.mode,
            "fallback_reason": self.reason
            if any(event.get("device") for event in self.events)
            else "",
            "events": self.events,
            "setup": {
                "cuda_asset_checks": self.cuda_asset_checks,
                "cuda_asset_seconds": round(self.cuda_asset_seconds, 6),
                "cuda_executable_sha256": (self.cache_identity or {}).get(
                    "whisper-cli.exe"
                ),
                "model_sha256": self.model_digest,
            },
        }
        performance = getattr(self, "performance", None)
        if performance:
            report["performance"] = performance.report()
        return report

    def _save_failure(self, exc, work_dir, index, attempted):
        """Retain full private diagnostics before CPU fallback overwrites native logs."""
        identifier = uuid.uuid4().hex
        try:
            directory = self.data / "asr-errors"
            directory.mkdir(parents=True, exist_ok=True)
            log = Path(work_dir) / f"batch-{index:05d}.log"
            if attempted and log.is_file():
                shutil.copyfile(log, directory / f"{identifier}.log")
            (directory / f"{identifier}.json").write_text(
                json.dumps(
                    {
                        "requested": self.mode,
                        "time": time.time(),
                        "native_attempted": attempted,
                        "traceback": "".join(traceback.format_exception(exc)),
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            return identifier
        except OSError:
            LOG.warning("Could not retain private ASR diagnostics", exc_info=True)
            return None

    def install(self, engine):
        original, arguments = (
            engine._run_whisper_cli_batch,
            engine._whisper_cli_batch_args,
        )
        executing_cuda = False
        engine._nassav_asr_identity = self.cache_identity
        engine._nassav_reuse_cpu_cache = self.mode == "auto"
        engine._nassav_checkpoint_events = self.events

        def native_receipt(command, log_path):
            if "-ng" in command:
                return {"device": "cpu", "reason": self.reason}
            if (
                self.cuda is not None
                and Path(command[0]).resolve() == self.cuda.resolve()
            ):
                try:
                    with Path(log_path).open("rb") as stream:
                        head = stream.read(16384)
                        if b"main: processing" in head:
                            engine._nassav_asr_decoding = True
                        if b"using CUDA0 backend" in head:
                            return {"device": "cuda"}
                except OSError:
                    pass
            return None

        engine._nassav_native_receipt = native_receipt

        def cached(payload):
            runtime = payload.get("nassav_asr_runtime", {"device": "cpu"})
            device = runtime.get("device") if isinstance(runtime, dict) else None
            if self.mode == "cuda" and device != "cuda":
                raise engine.SubtitleError(
                    "CUDA mode cannot reuse a CPU fallback checkpoint"
                )
            if (
                self.mode == "auto"
                and device == "cpu"
                and isinstance(runtime, dict)
                and runtime.get("reason")
            ):
                self.reason = public_reason(ValueError(str(runtime["reason"])))
            self.events.append(
                {
                    "phase": "checkpoint",
                    "device": device if device in ("cpu", "cuda") else "unknown",
                }
            )

        engine._nassav_cached_asr = cached

        def cpu(event, exe, model, work_dir, names, index, cancelled, **kwargs):
            self.events.append(event)
            started = time.monotonic()
            result = original(exe, model, work_dir, names, index, cancelled, **kwargs)
            event["native_seconds"] = round(time.monotonic() - started, 3)
            return [
                dict(
                    payload, nassav_asr_runtime={"device": "cpu", "reason": self.reason}
                )
                for payload in result
            ]

        def args(*values, **kwargs):
            command = arguments(*values, **kwargs)
            # Full startup diagnostics prove actual GPU buffers, not just DLL discovery.
            if executing_cuda:
                return [arg for arg in command if arg != "-np"]
            return command if "-ng" in command else command + ["-ng"]

        def batch(exe, model, work_dir, names, index, cancelled, **kwargs):
            nonlocal executing_cuda
            attempted = False
            began = None
            waited = 0.0
            callback = kwargs.get("progress_callback")
            engine._nassav_asr_decoding = self.cuda is None

            def check():
                return bool(cancelled and cancelled())

            from .assets import install_asset_digests

            # AssetDigests already caches only unchanged file identities. Never
            # report the primary receipt's hash as the active model's digest.
            self.model_digest = install_asset_digests(engine).digest(model, cancelled)
            if self.cuda is None:
                event = {"device": "cpu", "reason": self.reason}
                return cpu(
                    event, exe, model, work_dir, names, index, cancelled, **kwargs
                )
            try:
                if not validated_model(
                    self.cuda, self.primary_receipt, self.model_digest
                ):
                    raise ValueError("Model differs from the CUDA validation model")
                began = time.monotonic()
                if callback:
                    callback("waiting_gpu", None)
                with gpu_lease(
                    self.lock_root, check, timeout=self.timeout
                ) as lock_waited:
                    budget_event = {"gpu_lock_wait_seconds": round(lock_waited, 6)}
                    try:
                        gpu_budget.admit(
                            budget_event,
                            gpu_budget.WHISPER,
                            self.memory,
                            check,
                            max(0, self.timeout - (time.monotonic() - began)),
                            callback,
                        )
                    except (gpu_budget.GpuBudgetError, InterruptedError):
                        self.events.append({"phase": "asr_budget", **budget_event})
                        raise
                    waited = time.monotonic() - began
                    executing_cuda = True
                    attempted = True
                    if callback:
                        callback("asr_loading", None)
                    native_began = time.monotonic()
                    try:
                        result = original(
                            str(self.cuda),
                            model,
                            work_dir,
                            names,
                            index,
                            cancelled,
                            **kwargs,
                        )
                    finally:
                        executing_cuda = False
                    native_seconds = time.monotonic() - native_began
                    if callback:
                        callback("asr_validation", None)
                    log_path = Path(work_dir) / f"batch-{index:05d}.log"
                    with log_path.open("rb") as stream:
                        evidence = stream.read(16384).decode("utf-8", errors="replace")
                        stream.seek(max(0, stream.seek(0, 2) - 16384))
                        timings = stream.read().decode("utf-8", errors="replace")
                    if "using CUDA0 backend" not in evidence:
                        raise ValueError(
                            "Native runtime did not confirm CUDA0 execution"
                        )
                    device = re.search(r"Device 0:\s*([^,\r\n]{1,120})", evidence)
                    self.events.append(
                        {
                            "device": "cuda",
                            "gpu_name": device.group(1).strip() if device else None,
                            "wait_seconds": round(waited, 3),
                            **budget_event,
                            "evidence": "using CUDA0 backend",
                            "process_released": True,
                            "native_seconds": round(native_seconds, 3),
                            "reported_load_seconds": float(match.group(1)) / 1000
                            if (
                                match := re.search(
                                    r"load time\s*=\s*([\d.]+) ms", timings
                                )
                            )
                            else None,
                            "unload_seconds": None,
                        }
                    )
                    return [
                        dict(payload, nassav_asr_runtime={"device": "cuda"})
                        for payload in result
                    ]
            except (
                OSError,
                ValueError,
                TimeoutError,
                subprocess.SubprocessError,
                engine.SubtitleError,
            ) as exc:
                # Cancellation and timeouts must retain their task lifecycle semantics.
                if check() or isinstance(
                    exc,
                    (
                        InterruptedError,
                        engine.SubtitleCancelled,
                        engine.SubtitleProcessTimeout,
                        getattr(
                            engine, "SubtitleStorageError", engine.SubtitleCancelled
                        ),
                    ),
                ):
                    raise
                self.reason = public_reason(exc)
                diagnostic = self._save_failure(exc, work_dir, index, attempted)
                LOG.exception(
                    "CUDA ASR failed; requested backend=%s; diagnostic=%s",
                    self.mode,
                    diagnostic,
                )
                if self.mode == "cuda":
                    raise engine.SubtitleError(
                        "CUDA ASR failed: " + self.reason
                    ) from exc
                self.cuda = None  # One fallback per task; no repeated load/unload loop.
                event = {
                    "device": "cpu",
                    "reason": self.reason,
                    "diagnostic_id": diagnostic,
                    "wait_seconds": round(
                        waited
                        if attempted
                        else time.monotonic() - began
                        if began is not None
                        else 0,
                        3,
                    ),
                }
                # A failed native process may leave output JSON: never count it as new progress.
                for name in names:
                    (Path(work_dir) / (name + ".json")).unlink(missing_ok=True)
                return cpu(
                    event, exe, model, work_dir, names, index, cancelled, **kwargs
                )

        engine._whisper_cli_batch_args = args
        engine._run_whisper_cli_batch = batch

    def guard_translation(self, engine, cancelled, expected_calls=1):
        original = engine.translate_cues
        provider = getattr(engine, "_nassav_translation_provider", None)
        remaining = max(1, expected_calls)
        session = _TranslationSession(self, provider, cancelled)
        self._translation_close = session.close
        atexit.register(session.close)

        def translate(*args, **kwargs):
            nonlocal remaining
            try:
                with session.track():
                    result = original(*args, **kwargs)
                remaining -= 1
                if self.lifecycle != "dynamic" or remaining <= 0:
                    session.close()
                return result
            except BaseException:
                session.close()
                raise

        engine.translate_cues = translate

    @contextmanager
    def translation_session(self, provider, cancelled):
        """One multilingual pass can reuse the first real inference session."""
        session = _TranslationSession(self, provider, cancelled)
        try:
            with session.track():
                yield
        finally:
            session.close()

    @contextmanager
    def _gpu_session(self, cancelled, phase):
        began = time.monotonic()
        with gpu_lease(self.lock_root, cancelled, timeout=900, progress=self.progress):
            event = {"phase": phase, "wait_seconds": round(time.monotonic() - began, 3)}
            self.events.append(event)
            yield event

    def _open_model(self, resources, event, model, identity, cancelled, provider):
        from .model_runtime import SHARED_ENDPOINT, ScopedOllamaRuntime

        def allocation(endpoint, *, require_full=True):
            return gpu_budget.matching_allocation(
                gpu_budget.read_models(endpoint),
                model,
                identity,
                require_full=require_full,
            )

        gpu_budget.admit(
            event,
            gpu_budget.for_model(model),
            self.memory,
            cancelled,
            self.timeout,
            self.progress,
            resident=lambda: allocation(SHARED_ENDPOINT),
            allow_unmeasured=self.cuda is None and self.mode != "cuda",
        )
        runtime = None
        endpoint = SHARED_ENDPOINT
        outcome = event["vram_budget"]["outcome"]
        if outcome == "resident":
            # Admission credited a specific shared allocation. Never start an
            # additional private copy if that allocation expires in the meantime.
            self.events.append(
                {"phase": "model_runtime", "owned": False, "model": model}
            )
        elif self.lifecycle != "shared":
            runtime = ScopedOllamaRuntime(
                self.lock_root / "ollama-runtime", self.events
            )
            resources.callback(runtime.close)
            endpoint = runtime.open(model, identity, cancelled)

        if hasattr(provider, "verify_allocation"):

            def verify():
                event["vram_budget"]["outcome"] = "allocation_failed"
                current = allocation(endpoint, require_full=False)
                if current:
                    event["model_allocation"] = current
                if not current or (
                    outcome != "unmeasured"
                    and current["size_bytes"] != current["vram_bytes"]
                ):
                    raise gpu_budget.GpuBudgetError(
                        "未能確認模型完整載入 GPU 顯存及 4096 上下文，請釋放顯存後重試"
                    )
                event["vram_budget"]["outcome"] = outcome

            resources.callback(
                setattr, provider, "verify_allocation", provider.verify_allocation
            )
            provider.verify_allocation = verify
        return runtime, endpoint

    @contextmanager
    def ollama_session(
        self, model, identity, cancelled, *, phase="entities", provider=None
    ):
        """Hold the GPU lease and, unless shared, a scoped private Ollama runtime."""
        with self._gpu_session(cancelled, phase) as event, ExitStack() as resources:
            runtime, endpoint = self._open_model(
                resources, event, model, identity, cancelled, provider
            )
            if runtime:
                resources.enter_context(runtime.request_scope())
            yield endpoint

    def finish_translation(self):
        close = getattr(self, "_translation_close", None)
        if close:
            close()


class _TranslationSession:
    """Keep the lease across tracks only once a cache miss needs inference."""

    def __init__(self, backend, provider, cancelled):
        self.backend = backend
        self.provider = provider
        self.cancelled = cancelled
        self.phase = None
        self.runtime = None

    def close(self):
        if self.phase is not None:
            phase, self.phase = self.phase, None
            self.runtime = None
            phase.close()

    @contextmanager
    def track(self):
        provider = self.provider
        with ExitStack() as track:

            def begin(recheck=None):
                if self.phase is None:
                    with ExitStack() as resources:
                        event = resources.enter_context(
                            self.backend._gpu_session(self.cancelled, "translation")
                        )
                        # Another worker may have committed this stage during our wait.
                        if recheck is not None:
                            cached = recheck()
                            if cached is not None:
                                return cached
                        if provider is not None:
                            runtime, endpoint = self.backend._open_model(
                                resources,
                                event,
                                provider.model,
                                provider.identity,
                                self.cancelled,
                                provider,
                            )
                            resources.callback(
                                setattr, provider, "endpoint", provider.endpoint
                            )
                            provider.endpoint = endpoint
                            self.runtime = runtime
                        self.phase = resources.pop_all()
                if self.runtime is not None:
                    track.enter_context(self.runtime.request_scope())
                if recheck is not None:
                    provider.before_inference = None
                return None

            if hasattr(provider, "before_inference"):
                track.callback(
                    setattr, provider, "before_inference", provider.before_inference
                )
                provider.before_inference = begin
            else:
                # Older adapters and the local engine cannot signal cache misses.
                begin()
            yield
