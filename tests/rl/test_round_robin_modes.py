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


def test_supported_modes_cover_all_five_and_split_plan_modes():
    assert set(round_robin.SUPPORTED_EVAL_MODES) == {
        "standard", "simultaneous", "annihilation", "royale", "fog"}
    # 计划队列模式（入队 + 全员提交后统一结算）由规则表的 turn 轴推出，与 PLAN_RULE_KEYS 同源；
    # fog 自 4.2.0 起接入跑批，与 simultaneous / royale 同属计划回合，不再有排除表。
    assert set(round_robin.PLAN_MODES) == {"simultaneous", "royale", "fog"}
    assert set(round_robin.PLAN_MODES) <= set(round_robin.SUPPORTED_EVAL_MODES)
    assert round_robin.PLAN_RULE_KEYS == {round_robin.rules_key(m) for m in round_robin.PLAN_MODES}


def test_resolve_mode_accepts_fog_maps_and_variants():
    """迷雾静态图按自身 mode 推断为 fog；多模式图的 fog 变体显式 --mode fog 取到。"""
    assert round_robin.resolve_mode(ROOT, ["fog-harbor"], "auto") == "fog"
    assert round_robin.resolve_mode(ROOT, ["fog-harbor", "fog-paths", "fog-crossing"], "auto") == "fog"
    assert round_robin.resolve_mode(ROOT, ["fog-harbor", "trench-run"], "fog") == "fog"
    assert round_robin.variant_maps(ROOT, ["fog-harbor", "trench-run"], "fog") == {"trench-run"}
    # 4.2.1 起同时图 standoff 也开迷雾变体：显式 fog 取变体，auto 仍按默认的 simultaneous 归池。
    assert round_robin.resolve_mode(ROOT, ["fog-harbor", "standoff"], "fog") == "fog"
    assert round_robin.variant_maps(ROOT, ["fog-harbor", "standoff"], "fog") == {"standoff"}
    assert round_robin.resolve_mode(ROOT, ["standoff"], "auto") == "simultaneous"
    # 迷雾图不能混进其他模式，也不能用别的模式显式指定。
    with pytest.raises(ValueError, match="不能混合"):
        round_robin.resolve_mode(ROOT, ["fog-harbor", "standoff"], "auto")
    with pytest.raises(ValueError, match="--mode simultaneous 与地图模式不一致：fog-harbor（支持 fog）"):
        round_robin.resolve_mode(ROOT, ["fog-harbor"], "simultaneous")
    # 布局按人数区分：fog-crossing 只有三人布局，fog-harbor 只有两人布局。
    assert round_robin.map_supports_player_count(ROOT, "fog-crossing", 3) is True
    assert round_robin.map_supports_player_count(ROOT, "fog-crossing", 2) is False
    assert round_robin.map_supports_player_count(ROOT, "fog-harbor", 3) is False
    assert round_robin.map_supports_player_count(ROOT, "fog-harbor", 2) is True
    # standoff 的迷雾变体沿用地图的三种布局（2 / 3 / 6 人）。
    assert round_robin.map_supports_player_count(ROOT, "standoff", 2) is True
    assert round_robin.map_supports_player_count(ROOT, "standoff", 3) is True
    assert round_robin.map_supports_player_count(ROOT, "standoff", 6) is True
    # 旧格式地图没有 layouts 字段，按 loader 归一化口径仍视为仅 2 人支持。
    assert round_robin.map_supports_player_count(ROOT, "default", 2) is True
    assert round_robin.map_supports_player_count(ROOT, "default", 3) is False


def test_two_player_batch_rejects_maps_without_two_player_layout():
    """2 人 fog 批不能收只有 3 人布局的 fog-crossing：CLI 要在开跑前拒绝，不能等 worker reset 崩。"""
    result = subprocess.run(
        [sys.executable, str(ROOT / "rl" / "evaluation" / "round_robin.py"),
         "--mode", "fog", "--maps", "fog-crossing", "--games", "2", "--dry-run"],
        cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    assert result.returncode == 1
    assert "没有两人布局" in result.stderr


def test_fog_mode_discovers_only_fog_algorithms():
    """fog 批次经 node 读注册表，只发现声明 fog 规则轴的算法；现有 8 个 fog 算法，2/3 人批均可组批。"""
    import shutil

    if shutil.which("node") is None:
        pytest.skip("node 不在 PATH，跳过注册表发现")
    pairs = dict(round_robin.discover_algorithms(ROOT, "fog", 2))
    assert {"random-fog", "fog-scout", "fog-weaver", "fog-lattice", "veiled-objective", "sonar", "mistgambit", "penumbra"} <= set(pairs)
    assert "random-sim" not in pairs and "random-royale" not in pairs
    three = dict(round_robin.discover_algorithms(ROOT, "fog", 3))
    assert {"random-fog", "fog-scout", "fog-weaver", "fog-lattice", "veiled-objective", "sonar", "mistgambit", "penumbra"} <= set(three)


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


def test_map_mode_matrix_lists_declared_variants():
    """多模式图的可评估模式取 supportedModes；单模式图与虚拟随机图只有自身模式。"""
    matrix = round_robin.load_map_mode_matrix(ROOT)
    assert matrix["trench-run"] == {"annihilation", "royale", "fog"}
    assert matrix["dual-lanes"] == {"standard", "simultaneous", "fog"}
    # 4.2.1 起 standoff 开迷雾变体：默认仍是同时回合。
    assert matrix["standoff"] == {"simultaneous", "fog"}
    assert matrix["snowflake"] == {"royale"}
    assert matrix["artillery-zone"] == {"annihilation"}
    assert matrix["random-royale"] == {"royale"}


def test_explicit_mode_selects_map_variants():
    """显式 --mode 时整批按该模式跑：多模式图取对应变体，默认模式不同的图可以同批。"""
    assert round_robin.resolve_mode(ROOT, ["trench-run"], "royale") == "royale"
    assert round_robin.resolve_mode(ROOT, ["dual-lanes"], "simultaneous") == "simultaneous"
    # 显式模式等于默认模式时与 auto 等价。
    auto = round_robin.resolve_mode(ROOT, ["trench-run"], "auto")
    assert round_robin.resolve_mode(ROOT, ["trench-run"], "annihilation") == auto == "annihilation"
    assert round_robin.resolve_mode(ROOT, ["trench-run", "snowflake", "random-royale"], "royale") == "royale"
    assert round_robin.resolve_mode(ROOT, ["dual-lanes", "standoff"], "simultaneous") == "simultaneous"
    # 不带 --mode 时 auto 仍只认默认模式：变体与原生同模式的图会被判成混模式。
    with pytest.raises(ValueError, match="不能混合"):
        round_robin.resolve_mode(ROOT, ["trench-run", "snowflake"], "auto")


def test_variant_maps_marks_only_non_default_modes():
    """只有「批次模式 ≠ 地图默认模式」的图需要给 evaluate_cross 带 --mode。"""
    assert round_robin.variant_maps(ROOT, ["trench-run", "snowflake", "random-royale"], "royale") == {"trench-run"}
    assert round_robin.variant_maps(ROOT, ["dual-lanes", "standoff"], "simultaneous") == {"dual-lanes"}
    assert round_robin.variant_maps(
        ROOT, ["trench-run", "artillery-zone", "random-annihilation"], "annihilation") == set()
    assert round_robin.variant_maps(ROOT, ["dual-lanes"], "standard") == set()
    # standoff 的迷雾变体：显式 fog 时要给 evaluate_cross 带 --mode，默认的 simultaneous 则不用。
    assert round_robin.variant_maps(ROOT, ["fog-harbor", "standoff"], "fog") == {"standoff"}
    assert round_robin.variant_maps(ROOT, ["standoff"], "simultaneous") == set()


def test_explicit_mode_rejects_maps_that_do_not_support_it():
    # 单模式图不支持别的模式：明确拒绝，不回落到默认模式（迷雾变体自 4.2.0 起可参评，见下）。
    # standoff 自 4.2.1 起声明 simultaneous / fog 两个模式，顺序模式仍不在其中。
    with pytest.raises(ValueError, match=r"--mode standard 与地图模式不一致：standoff（支持 simultaneous / fog）"):
        round_robin.resolve_mode(ROOT, ["standoff"], "standard")
    with pytest.raises(ValueError, match="snowflake（支持 royale）"):
        round_robin.resolve_mode(ROOT, ["snowflake", "trench-run"], "annihilation")
    with pytest.raises(ValueError, match="mistpine（支持 simultaneous）"):
        round_robin.resolve_mode(ROOT, ["mistpine"], "fog")


def test_variant_batches_forward_the_mode_to_evaluate_cross(tmp_path):
    script = tmp_path / "evaluate_cross.py"
    stats = tmp_path / "matches.jsonl"
    variant = round_robin.build_command(
        "python", script, "algo:echelon@v1", "algo:apex@v1", "trench-run", 4, stats, "rr-s-0-1", "cpu",
        eval_salt="salt", mode="royale", skip_games=2,
    )
    assert variant[variant.index("--map") + 1] == "trench-run"
    assert variant[variant.index("--mode") + 1] == "royale"
    # 续跑：前 2 局已入档，evaluate_cross 从第 3 局接着编号。
    assert variant[variant.index("--skip-games") + 1] == "2"
    # 默认模式不传 --mode：单模式图与默认模式的命令行保持历史原样；全新批次也不传 --skip-games。
    default = round_robin.build_command(
        "python", script, "algo:vortex@v1", "algo:sovereign@v1", "trench-run", 4, stats, "rr-s-0-1", "cpu",
        eval_salt="salt",
    )
    assert "--mode" not in default
    assert "--skip-games" not in default
    task = {
        "specs": ["algo:a@v1", "algo:b@v1", "algo:c@v1"], "names": ["a@v1", "b@v1", "c@v1"],
        "map": "trench-run", "games": 6, "schedule_file": str(tmp_path / "s.json"),
        "manifestHash": "h", "seed_prefix": "rr-s-0-1",
    }
    three = round_robin.build_three_player_command("python", script, task, stats, "cpu", mode="royale")
    assert three[three.index("--mode") + 1] == "royale"
    assert "--mode" not in round_robin.build_three_player_command("python", script, task, stats, "cpu")


def test_profile_mode_reads_the_batch_mode_out_of_a_profile_key():
    """同图均速按批次模式取样：档案键是规范 JSON；旧记录无档案或键损坏时返回 None。"""
    import eval_profile

    royale = eval_profile.build_eval_profile("royale", 2)
    assert round_robin.profile_mode(eval_profile.profile_key(royale)) == "royale"
    assert round_robin.profile_mode(None) is None
    assert round_robin.profile_mode("not-json") is None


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
        "simultaneous+headquarters+fog": "fog-3p-v1",
    }
    # fog 自 4.2.0 起有三人的 fog-crossing，manifest 按自己的规则版本冻结；未登记的模式仍明确拒绝。
    fog_manifest = round_robin.build_three_player_manifest(
        [("algo:a", "a@v1"), ("algo:b", "b@v1"), ("algo:c", "c@v1")],
        "fog-crossing", "seed", 6, mode="fog",
    )
    assert fog_manifest["mode"] == "fog"
    assert fog_manifest["rulesVersion"] == "fog-3p-v1"
    with pytest.raises(ValueError, match="不支持"):
        round_robin.build_three_player_manifest(
            [("algo:a", "a@v1"), ("algo:b", "b@v1"), ("algo:c", "c@v1")],
            "default", "seed", 6, mode="kriegspiel",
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
