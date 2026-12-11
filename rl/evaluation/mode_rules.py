"""玩法模式 → 规则轴；与 src/types.ts、algorithms/lib/mode-rules.mjs 同表。

Python 跑批与单局评估共用这一份，避免计划回合判定、三人规则版本和算法发现各自
维护模式列表。历史 ``mode`` 字符串保持不变，规则键只用于内部归组与能力匹配。
"""

from __future__ import annotations

MODE_RULESETS = {
    "standard": {"turn": "sequential", "elim": "headquarters", "fog": False},
    "annihilation": {"turn": "sequential", "elim": "annihilation", "fog": False},
    "simultaneous": {"turn": "simultaneous", "elim": "headquarters", "fog": False},
    "royale": {"turn": "simultaneous", "elim": "annihilation", "fog": False},
    "fog": {"turn": "simultaneous", "elim": "headquarters", "fog": True},
}


def normalize_mode_rules(value):
    """RuleSet / 模式名 → RuleSet；非法输入返回 None，不静默回退 standard。"""
    if isinstance(value, str):
        rules = MODE_RULESETS.get(value)
        return dict(rules) if rules else None
    if not isinstance(value, dict):
        return None
    if value.get("turn") not in ("sequential", "simultaneous"):
        return None
    if value.get("elim") not in ("headquarters", "annihilation"):
        return None
    if not isinstance(value.get("fog"), bool):
        return None
    return {"turn": value["turn"], "elim": value["elim"], "fog": value["fog"]}


def rules_key(value) -> str | None:
    rules = normalize_mode_rules(value)
    if rules is None:
        return None
    suffix = "+fog" if rules["fog"] else ""
    return f"{rules['turn']}+{rules['elim']}{suffix}"


def is_plan_mode(mode: str) -> bool:
    """同时回合轴 = 计划入队、全员提交后统一结算。"""
    rules = normalize_mode_rules(mode)
    return rules is not None and rules["turn"] == "simultaneous"
