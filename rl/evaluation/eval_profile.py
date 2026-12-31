"""评估口径档案（evalProfile）：round_robin 计数与 evaluate_cross 写记录共用。

审计第 72 条：断点续跑此前只按（地图, 参与者对）计数，规则/引擎/评估参数或
种子变化后旧口径对局仍占新名额、与新局同池累积。每局记录写入完整
``evalProfile``（mode / rulesVersion / engineVersion / 引擎与地图内容指纹 /
playerCount / 盐 / 策略统计开关 / 回合与动作上限 / 随机策略开关 / 并发数），
计数键就是档案的完整规范 JSON：任何一项不同都不占当前名额。

缺档案的存量记录不占新名额。榜单脚本**不**按档案归池（4.1.10 起）：档案里的种子盐
（留空会沿用同模式同人数上次种子盐，显式换盐才会变）、并发数与覆盖全部源码/地图的内容指纹，任何一项变化都会让此前
的对局整榜退出，所以榜单与玩法统计只看规则版本（同模式最高 rulesVersion），档案只决定
续跑名额。engineFingerprint 覆盖实际决定的引擎/地图/算法源码，同版本内改规则也会让旧
记录失效；engineVersion 读 package.json，读不到时记 unknown。
"""

from __future__ import annotations

import hashlib
import json
from functools import lru_cache
from pathlib import Path
from typing import Any

_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent

# 档案键：档案规范化 JSON（字段齐全、键序固定）。旧记录返回 None（不兼容当前口径）。
ProfileKey = str

_FINGERPRINT_GLOBS = (
    "src/**/*.ts",
    "algorithms/**/*.mjs",
    "maps/*.json",
    "rl/evaluation/*.py",
)


def engine_version(root: Path | None = None) -> str:
    """当前引擎（发布）版本：package.json 的 version 字段。"""
    try:
        data = json.loads(((root or _PROJECT_ROOT) / "package.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return "unknown"
    version = data.get("version") if isinstance(data, dict) else None
    return version if isinstance(version, str) and version else "unknown"


@lru_cache(maxsize=8)
def engine_fingerprint(root: str | None = None) -> str:
    """实际影响对局结果的源码/地图内容摘要（同版本内改规则也会使档案变化）。"""
    base = Path(root) if root else _PROJECT_ROOT
    files: set[Path] = set()
    for pattern in _FINGERPRINT_GLOBS:
        files.update(path for path in base.glob(pattern) if path.is_file() and "__pycache__" not in path.parts)
    digest = hashlib.sha256()
    for path in sorted(files, key=lambda item: item.relative_to(base).as_posix()):
        digest.update(path.relative_to(base).as_posix().encode("utf-8"))
        digest.update(b"\0")
        try:
            digest.update(path.read_bytes())
        except OSError:
            digest.update(b"<unreadable>")
        digest.update(b"\0")
    return digest.hexdigest()


def rules_version_for(mode: str, player_count: int, explicit: str | None = None) -> str:
    """规则版本 id：显式值优先（三人 manifest 的历史 id），否则按模式×人数派生。"""
    if isinstance(explicit, str) and explicit:
        return explicit
    return f"{mode}-{player_count}p-v1"


def build_eval_profile(mode: str, player_count: int = 2,
                       rules_version: str | None = None,
                       engine: str | None = None, *,
                       seed_salt: str | None = None,
                       policy_stats: bool = False,
                       max_rounds: int = 100,
                       max_actions: int = 5000,
                       stochastic: bool = False,
                       jobs: int = 1,
                       fingerprint: str | None = None) -> dict[str, Any]:
    """当前口径的完整档案，写入每局记录的 ``evalProfile`` 字段。"""
    return {
        "schema": 2,
        "mode": mode,
        "rulesVersion": rules_version_for(mode, player_count, rules_version),
        "engineVersion": engine if isinstance(engine, str) and engine else engine_version(),
        "engineFingerprint": (fingerprint if isinstance(fingerprint, str) and fingerprint
                              else engine_fingerprint()),
        "playerCount": int(player_count),
        "seedSalt": seed_salt if isinstance(seed_salt, str) and seed_salt else None,
        "policyStats": bool(policy_stats),
        "maxRounds": int(max_rounds),
        "maxActions": int(max_actions),
        "stochastic": bool(stochastic),
        "jobs": int(jobs),
    }


def profile_key(profile: Any) -> ProfileKey | None:
    """档案 dict → 可哈希的规范 JSON 键；基础字段缺失/类型非法返回 None。"""
    if not isinstance(profile, dict):
        return None
    mode = profile.get("mode")
    rules = profile.get("rulesVersion")
    engine = profile.get("engineVersion")
    count = profile.get("playerCount")
    if not (isinstance(mode, str) and mode
            and isinstance(rules, str) and rules
            and isinstance(engine, str) and engine
            and isinstance(count, int) and not isinstance(count, bool)):
        return None
    try:
        return json.dumps(profile, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    except (TypeError, ValueError):
        return None


def record_profile_key(record: dict[str, Any]) -> ProfileKey | None:
    """一条 matches.jsonl 记录的档案键；旧记录无 evalProfile → None（不占新名额）。"""
    return profile_key(record.get("evalProfile"))


def current_profile_key(mode: str, player_count: int = 2,
                        rules_version: str | None = None, **options: Any) -> ProfileKey:
    """当前代码口径的档案键，供计数/续跑与记录比对。"""
    key = profile_key(build_eval_profile(mode, player_count, rules_version, **options))
    assert key is not None  # build_eval_profile 恒产出完整档案
    return key
