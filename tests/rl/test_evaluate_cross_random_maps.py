"""evaluate_cross 虚拟随机图：按地图 id 给 reset 带上玩法模式（pytest）。

Run with:  rl/.venv/Scripts/python.exe -m pytest tests/rl -q

一张随机图只能属于一种规则，所以四种模式各有一个虚拟地图 id：
``random``（standard，历史口径）/ ``random-annihilation`` / ``random-simultaneous`` /
``random-royale``。本文件锁定两件事：

1. reset 命令只对随机图 id 附加 ``random`` 选项，顺序模式不带 ``mode``（同盐同图可复现），
   非顺序模式必须带 ``mode``，歼灭+同时另带 ``noTurnLimit``（静态歼灭+同时图都没有回合上限）；
2. worker 按该命令生成的配置确实是命名模式（含歼灭规则的炮火块）。
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

RL_DIR = Path(__file__).resolve().parents[2] / "rl"
sys.path.insert(0, str(RL_DIR / "evaluation"))

import evaluate_cross  # noqa: E402
import round_robin  # noqa: E402


def make_args(**overrides) -> SimpleNamespace:
    """只保留 reset_command 用到的字段。"""
    base = dict(map_id="random", seed_prefix="rr-random", swap_sides=False)
    base.update(overrides)
    return SimpleNamespace(**base)


def test_random_map_ids_cover_all_four_modes():
    assert evaluate_cross.RANDOM_MAP_MODES == {
        "standard": "random",
        "annihilation": "random-annihilation",
        "simultaneous": "random-simultaneous",
        "royale": "random-royale",
    }


def test_tables_match_the_orchestrator_exactly():
    """两份 Python 副表必须同方向同内容。

    只更新 round_robin 漏掉这里时，批次仍能从 id 解析出模式、照常开跑，但 reset
    命令不带 ``random``（更没有种子）：worker 用未播种随机源生成图，``mapSeed`` 为
    null，评估不可复现且没有任何报错。这条断言把静默降级变成红灯。
    """
    assert evaluate_cross.RANDOM_MAP_MODES == round_robin.RANDOM_MAP_MODES
    for map_id, mode in [(id_, mode) for mode, id_ in round_robin.RANDOM_MAP_MODES.items()]:
        assert evaluate_cross.random_mode_for_map(map_id) == mode
    assert evaluate_cross.random_mode_for_map("default") is None


def test_standard_random_command_stays_mode_free():
    """顺序模式不写 mode（同盐同图可复现）；gameSeed 是战斗 RNG 种子（审计第 73 条）。"""
    command = evaluate_cross.reset_command(make_args(), 1)
    assert command == {
        "cmd": "reset",
        "mapId": "random",
        "gameSeed": "rr-random-combat-1",
        "random": {"seed": "rr-random-1", "symmetric": True},
    }


@pytest.mark.parametrize("map_id, mode", [
    ("random-annihilation", "annihilation"),
    ("random-simultaneous", "simultaneous"),
])
def test_mode_specific_random_command_carries_mode(map_id, mode):
    command = evaluate_cross.reset_command(make_args(map_id=map_id), 2)
    assert command["mapId"] == map_id
    assert command["random"] == {
        "seed": "rr-random-2", "symmetric": True, "mode": mode,
    }


def test_royale_random_command_also_drops_the_turn_limit():
    command = evaluate_cross.reset_command(make_args(map_id="random-royale"), 2)
    assert command["random"] == {
        "seed": "rr-random-2", "symmetric": True, "mode": "royale", "noTurnLimit": True,
    }


def test_static_maps_send_no_random_options():
    # 静态图不带 random 布局选项，但双人局仍带战斗种子 gameSeed（审计第 73 条）：
    # 此前静态图双人评估的掷骰序列全部同源。
    for map_id in ("default", "artillery-zone", "standoff", "snowflake"):
        assert evaluate_cross.reset_command(make_args(map_id=map_id), 1) == {
            "cmd": "reset", "mapId": map_id, "gameSeed": "rr-random-combat-1",
        }


def test_static_variant_command_carries_mode_only_when_requested():
    """多模式图的变体靠 reset 的 mode 选择；不传时命令与历史逐字一致（worker 用地图默认模式）。"""
    command = evaluate_cross.reset_command(make_args(map_id="trench-run", mode="royale"), 3)
    assert command == {
        "cmd": "reset", "mapId": "trench-run", "gameSeed": "rr-random-combat-3", "mode": "royale",
    }
    assert "mode" not in evaluate_cross.reset_command(make_args(map_id="trench-run"), 3)


def test_cli_rejects_a_mode_that_contradicts_a_random_map_id(monkeypatch, capsys):
    """随机图的模式由虚拟 id 决定：--mode 与之冲突时在启动 worker 之前就拒绝。"""
    monkeypatch.setattr(sys, "argv", [
        "evaluate_cross.py", "--player-a", "algo:random-royale@v1", "--player-b", "algo:apex@v1",
        "--map", "random-royale", "--mode", "annihilation",
    ])
    assert evaluate_cross.main() == 2
    assert "模式由 id 决定" in capsys.readouterr().err


def test_planned_game_indexes_continue_after_recorded_games():
    """缺省 1..games；续跑从已入档的局之后接着编号——对局种子按局号派生，从 1 号重放会逐局复现。"""
    assert evaluate_cross.planned_game_indexes(4) == [1, 2, 3, 4]
    assert evaluate_cross.planned_game_indexes(2, skip=2) == [3, 4]
    assert evaluate_cross.planned_game_indexes(1, skip=3) == [4]
    with pytest.raises(ValueError):
        evaluate_cross.planned_game_indexes(2, skip=-1)


def test_cli_rejects_negative_skip_games(monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", [
        "evaluate_cross.py", "--player-a", "algo:greedy@v1", "--player-b", "algo:threat@v1",
        "--map", "default", "--skip-games", "-1",
    ])
    assert evaluate_cross.main() == 2
    assert "--skip-games" in capsys.readouterr().err


def run_main_with_fake_games(monkeypatch, tmp_path, *extra: str) -> list[dict]:
    """用替身跑 main()：不起 worker，逐局返回最小明细，只保留局号与座次。"""
    stats_file = tmp_path / "matches.jsonl"

    class IdleWorker:
        def close(self) -> None:
            pass

    def fake_play(worker, seat_map, args, game_index):
        return "player_a", 1, 5, {
            "meta": {
                "evalProfile": {"mode": "standard"}, "rulesVersion": "standard-2p-v1", "mode": "standard",
                "jobs": 1, "durationSec": 0.01, "mapSeed": None, "gameIndex": game_index,
            },
            "summary": {
                "endReason": "test", "actions": {}, "decisionTruncated": {},
                "decisionTimeSec": {}, "decisionCount": {},
            },
            "final": {
                "scores": {"player_a": {"total": 1}, "player_b": {"total": 0}},
                "rankGroups": [["player_a"], ["player_b"]],
            },
            "derived": {},
        }

    monkeypatch.setattr(evaluate_cross, "EngineWorker", IdleWorker)
    monkeypatch.setattr(evaluate_cross, "play_one_game", fake_play)
    monkeypatch.setattr(sys, "argv", [
        "evaluate_cross.py", "--player-a", "algo:greedy@v1", "--player-b", "algo:threat@v1",
        "--map", "default", "--swap-sides", "--no-details", "--stats-file", str(stats_file), *extra,
    ])
    evaluate_cross.main()
    return [json.loads(line) for line in stats_file.read_text(encoding="utf-8").splitlines()]


def test_main_numbers_a_fresh_batch_from_the_first_game(monkeypatch, tmp_path):
    """不续跑时局号从 1 开始，偶数局交换座次（历史口径不变）。"""
    records = run_main_with_fake_games(monkeypatch, tmp_path, "--games", "3")
    assert [record["gameIndex"] for record in records] == [1, 2, 3]
    assert [record["players"]["player_a"] for record in records] == [
        "algo_greedy@v1", "algo_threat@v1", "algo_greedy@v1",
    ]


def test_main_resumes_after_recorded_games_without_replaying_them(monkeypatch, tmp_path):
    """--skip-games N：本批从第 N+1 局编号，换座仍按局号奇偶，与不中断的整批逐局一致。

    此前续跑从第 1 局重放，而同盐下同一局号逐局复现——已入档的对局会被原样再写一遍。
    """
    records = run_main_with_fake_games(monkeypatch, tmp_path, "--games", "3", "--skip-games", "2")
    assert [record["gameIndex"] for record in records] == [3, 4, 5]
    # 第 3、5 局是开局座次，第 4 局换座：不随本批从第几局开始而翻转。
    assert [record["players"]["player_a"] for record in records] == [
        "algo_greedy@v1", "algo_threat@v1", "algo_greedy@v1",
    ]


def test_combat_seed_varies_per_game_and_differs_from_map_seed():
    """战斗种子逐局不同（含换座配对的两局）、同参数可复现，且与布局种子分开派生。"""
    args = make_args(swap_sides=True)
    commands = [evaluate_cross.reset_command(args, index) for index in range(1, 5)]
    combat = [command["gameSeed"] for command in commands]
    assert len(set(combat)) == 4
    assert combat == [evaluate_cross.reset_command(args, index)["gameSeed"] for index in range(1, 5)]
    for command in commands:
        assert command["gameSeed"] != command["random"]["seed"]
    # 换 salt 战斗种子随之变化（旧实现 salt 只影响布局）。
    other = evaluate_cross.reset_command(make_args(seed_prefix="other", swap_sides=True), 1)
    assert other["gameSeed"] != combat[0]


def test_swapped_pairs_share_one_seed_per_pair():
    """--swap-sides 的相邻两局必须同图（种子只随「对」变化）。"""
    args = make_args(swap_sides=True)
    seeds = [evaluate_cross.reset_command(args, index)["random"]["seed"] for index in range(1, 5)]
    assert seeds[0] == seeds[1] != seeds[2]
    assert seeds[2] == seeds[3]


@pytest.fixture(scope="module")
def worker():
    engine = evaluate_cross.EngineWorker()
    try:
        yield engine
    finally:
        engine.close()


@pytest.mark.parametrize("map_id, mode", [
    (map_id, mode) for mode, map_id in evaluate_cross.RANDOM_MAP_MODES.items()
])
def test_worker_generates_the_named_mode(worker, map_id, mode):
    """worker 的 reset 必须按 id 生成对应模式的配置，而不是一律标准图。"""
    args = make_args(map_id=map_id)
    state = worker.call(evaluate_cross.reset_command(args, 1))

    assert state["mapId"] == map_id
    assert (state["config"] or {}).get("mode") == mode
    assert state["phase"] == "active"
    assert len(state["config"]["spawnSlots"]) == 2
    if mode in ("annihilation", "royale"):
        assert state["config"].get("annihilation", {}).get("artillery")
        assert not state.get("headquarters")
    else:
        assert len(state["headquarters"]) == 2


def test_worker_royale_random_map_has_no_turn_limit(worker):
    args = make_args(map_id="random-royale")
    state = worker.call(evaluate_cross.reset_command(args, 1))
    assert state["config"]["balance"]["maxTurns"] is None


def test_worker_builds_declared_variants_and_rejects_undeclared_ones(worker):
    """worker 按加载期校验过的变体配置开局；未声明的组合报错，而不是回落到默认模式。"""
    state = worker.call(evaluate_cross.reset_command(make_args(map_id="trench-run", mode="royale"), 1))
    assert state["mapId"] == "trench-run"
    assert state["config"]["mode"] == "royale"
    assert state["rules"] == {"turn": "simultaneous", "elim": "annihilation", "fog": False}
    assert not state.get("headquarters")
    assert state["config"]["units"]["infantry"]["attackRange"] == 2
    assert "komi" not in state["config"]["balance"]

    state = worker.call(evaluate_cross.reset_command(make_args(map_id="dual-lanes", mode="simultaneous"), 1))
    assert state["config"]["mode"] == "simultaneous"
    assert len(state["headquarters"]) == 2

    with pytest.raises(RuntimeError, match='does not support mode "simultaneous"'):
        worker.call({"cmd": "reset", "mapId": "trench-run", "mode": "simultaneous"})
    # 报错不破坏 worker：之后的合法 reset 照常，且不带 mode 时仍是地图默认模式。
    state = worker.call(evaluate_cross.reset_command(make_args(map_id="trench-run"), 1))
    assert state["config"]["mode"] == "annihilation"
