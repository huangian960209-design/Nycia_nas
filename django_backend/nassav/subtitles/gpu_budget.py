"""Phase 6C. Dedicated GPU0 memory admission under the existing OS lease."""

from dataclasses import asdict, dataclass
import subprocess
import time

import requests


class GpuBudgetError(ValueError):
    """A bounded, public failure. Never include paths or the response body."""


@dataclass(frozen=True)
class Budget:
    weights_mib: int
    kv_mib: int
    work_mib: int
    reserve_mib: int = 1024

    @property
    def required_mib(self):
        return self.weights_mib + self.kv_mib + self.work_mib + self.reserve_mib


# Upper envelope for the verified Q5 models, including CUDA runtime overhead.
WHISPER = Budget(1088, 352, 608)


def for_model(model):
    from .translation import LARGE_MODEL, MODEL

    # P1, 4096 tokens. 7B uses observed CUDA buffers; 1.8B is a conservative
    # allowance until separately profiled. Never infer free VRAM from GGUF size.
    if model == LARGE_MODEL:
        return Budget(4900, 512, 120)
    if model == MODEL:
        return Budget(1286, 512, 250)
    raise GpuBudgetError("無法確認字幕模型的顯存需求")


def read_models(endpoint):
    try:
        with requests.Session() as session:
            session.trust_env = False
            response = session.get(
                endpoint + "/api/ps", timeout=3, allow_redirects=False
            )
            response.raise_for_status()
            payload = response.json()
            models = payload.get("models") if isinstance(payload, dict) else None
            if isinstance(models, list) and all(isinstance(m, dict) for m in models):
                return models
    except (requests.RequestException, ValueError):
        pass
    raise GpuBudgetError("無法確認本機模型的顯存配置，請檢查 Ollama 後重試")


def matching_allocation(models, model, identity, *, require_full=True):
    """Only a full GPU allocation with matching context can be credited on admission."""
    for row in models:
        size = row.get("size")
        vram = row.get("size_vram")
        if (
            row.get("name") == model
            and row.get("digest") == identity
            and row.get("context_length") == 4096
            and type(size) is int
            and type(vram) is int
            and size > 0
            and 0 <= vram <= size
            and (not require_full or vram == size)
        ):
            return {"size_bytes": size, "vram_bytes": vram, "context_length": 4096}
    return None


def admit(
    event,
    plan,
    memory,
    cancelled,
    timeout,
    progress=None,
    *,
    resident=None,
    allow_unmeasured=False,
):
    """Wait for capacity, not a process name. Never evict another owner's model."""
    began = time.monotonic()
    info = dict(asdict(plan), required_mib=plan.required_mib, samples=0)
    event["vram_budget"] = info

    def check():
        if cancelled():
            info["outcome"] = "cancelled"
            raise InterruptedError("GPU resource wait cancelled")

    try:
        while True:
            check()
            try:
                free = memory()
                if type(free) is not int or free < 0:
                    raise ValueError("Invalid dedicated memory reading")
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                check()
                if isinstance(exc, FileNotFoundError) and allow_unmeasured:
                    info["outcome"] = "unmeasured"
                    return
                info["outcome"] = "probe_failed"
                raise GpuBudgetError(
                    "無法取得 GPU 可用顯存，請檢查 NVIDIA 驅動程式後重試"
                ) from exc
            info["samples"] += 1
            info.setdefault("initial_free_mib", free)
            event["vram_available_mib"] = free
            check()
            if free >= plan.required_mib:
                info["outcome"] = "ready"
                return
            if resident and free >= plan.reserve_mib:
                info["outcome"] = "probe_failed"
                try:
                    allocation = resident()
                finally:
                    check()
                if allocation:
                    event["model_allocation"] = allocation
                    info["outcome"] = "resident"
                    return
            if progress:
                progress("waiting_gpu", None)
            check()
            remaining = timeout - (time.monotonic() - began)
            if remaining <= 0:
                info["outcome"] = "timeout"
                raise GpuBudgetError(
                    f"Insufficient free VRAM (requires {plan.required_mib} MiB). "
                    f"可用顯存不足，目前 {free} MiB，請釋放顯存後重試"
                )
            time.sleep(min(1, remaining))
    finally:
        event["vram_probe_wait_seconds"] = round(time.monotonic() - began, 6)
