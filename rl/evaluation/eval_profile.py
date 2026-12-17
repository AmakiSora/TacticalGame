"""评估口径档案（evalProfile）：round_robin 计数与 evaluate_cross 写记录共用。

审计第 72 条：断点续跑此前只按（地图, 参与者对）计数，规则/引擎升版后旧口径
对局仍占新名额、与新局同池累积。每局记录自此写入完整 ``evalProfile``
（mode / rulesVersion / engineVersion / playerCount），计数键纳入档案：
只有档案与当前口径完全一致的记录才占名额；缺档案的旧记录（双人局
rulesVersion 为空、更早的连 mode 都没有）一律视为不兼容、不占新名额，
但仍留在 JSONL 里供榜单脚本按其既有口径处理（榜单分池不在本模块范围）。

engineVersion 取仓库根 package.json 的 version（与 ``npm run version``
同步的发布版本）；读不到时记 ``unknown``，同样只与同为 unknown 的记录互认。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent

# 档案键：(mode, rulesVersion, engineVersion, playerCount)。
ProfileKey = tuple[str, str, str, int]


def engine_version(root: Path | None = None) -> str:
    """当前引擎（发布）版本：package.json 的 version 字段。"""
    try:
        data = json.loads(((root or _PROJECT_ROOT) / "package.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return "unknown"
    version = data.get("version") if isinstance(data, dict) else None
    return version if isinstance(version, str) and version else "unknown"


def rules_version_for(mode: str, player_count: int, explicit: str | None = None) -> str:
    """规则版本 id：显式值优先（三人 manifest 的历史 id），否则按模式×人数派生。

    双人此前写 ``null``；派生 ``<mode>-2p-v1`` 后记录自带口径，榜单脚本只在
    三人归一化时读 rulesVersion，双人填值不改变其分榜。
    """
    if isinstance(explicit, str) and explicit:
        return explicit
    return f"{mode}-{player_count}p-v1"


def build_eval_profile(mode: str, player_count: int = 2,
                       rules_version: str | None = None,
                       engine: str | None = None) -> dict[str, Any]:
    """当前口径的完整档案，写入每局记录的 ``evalProfile`` 字段。"""
    return {
        "schema": 1,
        "mode": mode,
        "rulesVersion": rules_version_for(mode, player_count, rules_version),
        "engineVersion": engine if isinstance(engine, str) and engine else engine_version(),
        "playerCount": int(player_count),
    }


def profile_key(profile: Any) -> ProfileKey | None:
    """档案 dict → 可哈希计数键；字段缺失/类型非法返回 None（不兼容任何口径）。"""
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
    return (mode, rules, engine, count)


def record_profile_key(record: dict[str, Any]) -> ProfileKey | None:
    """一条 matches.jsonl 记录的档案键；旧记录无 evalProfile → None（不占新名额）。"""
    return profile_key(record.get("evalProfile"))


def current_profile_key(mode: str, player_count: int = 2,
                        rules_version: str | None = None) -> ProfileKey:
    """当前代码口径的档案键，供计数/续跑与记录比对。"""
    key = profile_key(build_eval_profile(mode, player_count, rules_version))
    assert key is not None  # build_eval_profile 恒产出完整档案
    return key
