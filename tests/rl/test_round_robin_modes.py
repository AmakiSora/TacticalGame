"""round_robin 地图模式推断：同时回合跑批与混模式拒绝（pytest）。

Run with:  rl/.venv/Scripts/python.exe -m pytest tests/rl -q
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

RL_DIR = Path(__file__).resolve().parents[2] / "rl"
sys.path.insert(0, str(RL_DIR / "evaluation"))

import round_robin  # noqa: E402
import mode_rules  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]


def test_load_map_modes_reads_map_files_and_defaults_random_to_standard():
    modes = round_robin.load_map_modes(ROOT)
    assert modes["random"] == "standard"
    assert modes["default"] == "standard"
    assert modes["artillery-zone"] == "annihilation"
    assert modes["standoff"] == "simultaneous"
    assert modes["molten-throne"] == "simultaneous"
    assert modes["snowflake"] == "royale"
    assert modes["narrow-road"] == "royale"


def test_virtual_random_map_ids_map_to_their_own_mode():
    """四种模式各有一个虚拟随机图 id；顺序模式沿用历史的 random。"""
    assert round_robin.RANDOM_MAP_MODES == {
        "standard": "random",
        "annihilation": "random-annihilation",
        "simultaneous": "random-simultaneous",
        "royale": "random-royale",
    }
    modes = round_robin.load_map_modes(ROOT)
    for mode, map_id in round_robin.RANDOM_MAP_MODES.items():
        assert modes[map_id] == mode


def test_resolve_mode_accepts_mode_specific_random_maps():
    for mode, map_id in round_robin.RANDOM_MAP_MODES.items():
        assert round_robin.resolve_mode(ROOT, [map_id], "auto") == mode
        assert round_robin.resolve_mode(ROOT, [map_id], mode) == mode
    # 随机图可与同模式的静态图混在同一批。
    assert round_robin.resolve_mode(ROOT, ["random-annihilation", "artillery-zone"], "auto") == "annihilation"
    assert round_robin.resolve_mode(ROOT, ["random-royale", "snowflake"], "royale") == "royale"
    with pytest.raises(ValueError, match="不一致"):
        round_robin.resolve_mode(ROOT, ["random-annihilation"], "standard")
    with pytest.raises(ValueError, match="不能混合"):
        round_robin.resolve_mode(ROOT, ["random-annihilation", "random-royale"], "auto")


def test_supported_modes_cover_all_four_and_split_plan_modes():
    assert set(round_robin.SUPPORTED_EVAL_MODES) == {
        "standard", "simultaneous", "annihilation", "royale"}
    # 计划队列模式（入队 + 全员提交后统一结算）由规则表的 turn 轴推出，与 PLAN_RULE_KEYS 同源；
    # fog 同属计划回合，只是被 EXCLUDED_EVAL_MODES 排除在跑批之外。
    assert set(round_robin.PLAN_MODES) == {"simultaneous", "royale", "fog"}
    assert round_robin.PLAN_RULE_KEYS == {round_robin.rules_key(m) for m in round_robin.PLAN_MODES}


def test_resolve_mode_infers_and_validates_requested_mode():
    assert round_robin.resolve_mode(ROOT, ["standoff", "molten-throne"], "auto") == "simultaneous"
    assert round_robin.resolve_mode(ROOT, ["standoff"], "simultaneous") == "simultaneous"
    assert round_robin.resolve_mode(ROOT, ["random", "default"], "auto") == "standard"
    assert round_robin.resolve_mode(ROOT, ["artillery-zone"], "auto") == "annihilation"
    assert round_robin.resolve_mode(ROOT, ["snowflake", "narrow-road"], "auto") == "royale"
    assert round_robin.resolve_mode(ROOT, ["snowflake"], "royale") == "royale"


def test_resolve_mode_rejects_mixed_and_mismatched_pools():
    with pytest.raises(ValueError, match="不能混合"):
        round_robin.resolve_mode(ROOT, ["random", "standoff"], "auto")
    with pytest.raises(ValueError, match="不能混合"):
        round_robin.resolve_mode(ROOT, ["artillery-zone", "snowflake"], "auto")
    with pytest.raises(ValueError, match="不一致"):
        round_robin.resolve_mode(ROOT, ["standoff"], "standard")
    with pytest.raises(ValueError, match="未知地图"):
        round_robin.resolve_mode(ROOT, ["nope"], "auto")
    with pytest.raises(ValueError, match="不能为空"):
        round_robin.resolve_mode(ROOT, [], "auto")


def test_mode_rules_table_matches_typescript_registry():
    """4.1.2 起跑批按规则轴判断计划模式与三人规则版本；表必须与 TS 侧同源。"""
    import json
    import shutil
    import subprocess

    import mode_rules

    script = (
        "import('./src/types.js').then(m => console.log(JSON.stringify({"
        "  table: m.MODE_RULESETS,"
        "  keys: Object.fromEntries(m.GAME_MODES.map(x => [x, m.rulesKeyForMode(x)])),"
        "})))"
    )
    # Windows 下 npx 是 .cmd；用显式 node + tsx cli 入口，node 不在 PATH 时跳过。
    node = shutil.which("node")
    if node is None:
        pytest.skip("node 不在 PATH，跳过跨语言表对拍")
    result = subprocess.run(
        [node, str(ROOT / "node_modules" / "tsx" / "dist" / "cli.mjs"), "-e", script],
        cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    assert result.returncode == 0, result.stderr
    data = json.loads(result.stdout.strip().splitlines()[-1])
    assert mode_rules.MODE_RULESETS == data["table"]
    for mode, key in data["keys"].items():
        assert mode_rules.rules_key(mode) == key


def test_plan_mode_follows_the_turn_axis():
    for mode in mode_rules_modes():
        assert round_robin.is_plan_mode(mode) is (mode in ("simultaneous", "royale", "fog"))
    assert set(round_robin.PLAN_RULE_KEYS) == {round_robin.rules_key(m) for m in round_robin.PLAN_MODES}


def test_three_player_rules_versions_stay_by_axis():
    assert round_robin.THREE_PLAYER_RULES_VERSIONS_BY_KEY == {
        "sequential+headquarters": "standard-3p-v1",
        "sequential+annihilation": "annihilation-3p-v1",
        "simultaneous+headquarters": "simultaneous-3p-v1",
        "simultaneous+annihilation": "royale-3p-v1",
    }
    # fog 有规则轴组合但没有三人分榜：manifest 必须继续明确拒绝。
    with pytest.raises(ValueError, match="不支持"):
        round_robin.build_three_player_manifest(
            [("algo:a", "a@v1"), ("algo:b", "b@v1"), ("algo:c", "c@v1")],
            "fog-harbor", "seed", 6, mode="fog",
        )


def mode_rules_modes():
    import mode_rules
    return list(mode_rules.MODE_RULESETS)


def test_module_entrypoints_import_mode_rules_after_sys_path_bootstrap():
    """`python -m rl.evaluation.*` 在 sys.path[0] 为项目根时也必须能导入 mode_rules。"""
    for module in ("rl.evaluation.round_robin", "rl.evaluation.evaluate_cross"):
        result = subprocess.run(
            [sys.executable, "-m", module, "--help"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )
        assert result.returncode == 0, result.stderr
