"""集中配置：读取项目根 .env，不引入 pydantic-settings 的复杂度。"""
import os
from pathlib import Path


def _load_env() -> None:
    env_path = Path(__file__).resolve().parent.parent / ".env"
    if not env_path.exists():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip())


_load_env()


def _get(name: str, default: str = "") -> str:
    return os.environ.get(name, default)


LLM_BASE_URL = _get("LLM_BASE_URL", "https://api.deepseek.com/v1")
LLM_API_KEY = _get("LLM_API_KEY", "")
LLM_MODEL = _get("LLM_MODEL", "deepseek-chat")
LLM_MODE = _get("LLM_MODE", "auto")          # auto | live | mock
# 故障注入：让 mock 故意产出非法参数，用于测量第 0 层校验 / 幂等 / 重试的价值
FAULT_INJECT = _get("FAULT_INJECT", "0") == "1"
# E2 故障注入：按概率在「请求已发出、响应还没读」的位置抛超时，模拟"写库成功、响应丢失"。
# 它精确打在幂等键的软肋上：如果重试换了键（或没键），这里一定会出现重复任务。
FAULT_RATE = float(_get("FAULT_RATE", "0") or 0)
LLM_TIMEOUT = float(_get("LLM_TIMEOUT", "20"))

JAVA_BASE = _get("JAVA_BASE", "http://127.0.0.1:8080")
INTERNAL_SECRET = _get("INTERNAL_SECRET", "dev-internal-shared-secret-change-me")
# Agent 需要验前端带来的 user JWT，才能确定「我是谁」，所以与 Java 共用 S1
USER_JWT_SECRET = _get("USER_JWT_SECRET", "dev-user-secret-change-me-0123456789abcdef0123456789")

REDIS_HOST = _get("REDIS_HOST", "127.0.0.1")
REDIS_PORT = int(_get("REDIS_PORT", "6380"))

# 设计值是 10 次/分钟；本地联调与验收脚本会连发十几条，默认放宽到 100，
# 生产请用环境变量改回 10（脚本 d6 会单独起一个 10 的实例验证限流逻辑）
RATE_LIMIT_PER_MIN = int(_get("RATE_LIMIT_PER_MIN", "100"))
MAX_ITER = int(_get("MAX_ITER", "6"))
MAX_TOOL_CALLS = int(_get("MAX_TOOL_CALLS", "12"))
TURN_DEADLINE = float(_get("TURN_DEADLINE", "45"))
SESSION_TTL = int(_get("SESSION_TTL", "1800"))

TOOL_TIMEOUT = float(_get("TOOL_TIMEOUT", "3.0"))
RESULT_MAX_BYTES = int(_get("RESULT_MAX_BYTES", "2048"))


def real_llm_configured() -> bool:
    """占位符 key（sk-replace-me 之类）不当作已配置，避免上线就 401。"""
    key = LLM_API_KEY.strip()
    if len(key) < 20:
        return False
    return not any(tag in key.lower() for tag in ("replace", "your-key", "xxx", "placeholder"))


def llm_mode() -> str:
    if LLM_MODE in ("live", "mock"):
        return LLM_MODE
    return "live" if real_llm_configured() else "mock"

# ---------- 消融实验开关（D8）：每组只改一个变量，其余保持一致 ----------
# E1 关掉第 0 层校验  E2 关掉幂等键  E3 关掉会话记忆  E4 由 MAX_ITER=1 模拟"不让多步"
VALIDATOR_ENABLED = _get("ABLATION_VALIDATOR", "on") != "off"
IDEM_ENABLED = _get("ABLATION_IDEM", "on") != "off"
MEMORY_ENABLED = _get("ABLATION_MEMORY", "on") != "off"
