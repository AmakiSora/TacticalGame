"""审计第 72/74 条回归：evalProfile 计数隔离与 decisionSeed 派生/透传（pytest）。

72：round_robin 计数键纳入 evalProfile（mode/rulesVersion/engineVersion/
playerCount），同图同对但口径不同的旧记录不占新名额；无档案旧记录永不认领。
74：decisionSeed 由 seedPrefix+参与者对+局号+座位派生（act 时拼轮号），
经 AlgorithmController 透传 worker，截断/耗时诊断随 info 回流。

Run with:  rl/.venv/Scripts/python.exe -m pytest tests/rl/test_eval_profile_counting.py -q
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

RL_DIR = Path(__file__).resolve().parents[2] / "rl"
sys.path.insert(0, str(RL_DIR / "evaluation"))

import eval_profile  # noqa: E402
import evaluate_cross  # noqa: E402
import round_robin  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
PAIR = [("algo:greedy@v1", "algo_greedy@v1"), ("algo:threat@v1", "algo_threat@v1")]
PLAYERS = {"player_a": "algo_greedy@v1", "player_b": "algo_threat@v1"}


def _record(profile=None, mode="standard", rules=None, duration=2.0):
    record = {"map": "default", "players": dict(PLAYERS), "mode": mode,
              "rulesVersion": rules, "durationSec": duration}
    if profile is not None:
        record["evalProfile"] = profile
    return record


def _write(tmp_path, records):
    path = tmp_path / "matches.jsonl"
    path.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")
    return path


def test_build_eval_profile_fills_rules_and_engine_version():
    profile = eval_profile.build_eval_profile("standard", 2)
    assert profile["rulesVersion"] == "standard-2p-v1"  # 双人不再为空
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    assert profile["engineVersion"] == package["version"]
    assert profile["mode"] == "standard" and profile["playerCount"] == 2
    # 三人显式历史 id 优先，不被派生值覆盖。
    three = eval_profile.build_eval_profile("royale", 3, "royale-3p-v1")
    assert three["rulesVersion"] == "royale-3p-v1"


def test_eval_profile_key_changes_with_salt_stats_limits_and_jobs():
    """审计 #72 补充：影响结果的评估参数必须全部进档案键，换一门配置不能复用旧名额。"""
    base = eval_profile.build_eval_profile("standard", 2)
    assert len(base["engineFingerprint"]) == 64
    variants = [
        eval_profile.build_eval_profile("standard", 2, seed_salt="salt-a"),
        eval_profile.build_eval_profile("standard", 2, policy_stats=True),
        eval_profile.build_eval_profile("standard", 2, max_rounds=80),
        eval_profile.build_eval_profile("standard", 2, max_actions=3000),
        eval_profile.build_eval_profile("standard", 2, stochastic=True),
        eval_profile.build_eval_profile("standard", 2, jobs=4),
    ]
    keys = {eval_profile.profile_key(base), *[eval_profile.profile_key(v) for v in variants]}
    assert len(keys) == len(variants) + 1


def test_round_robin_command_carries_batch_salt(tmp_path):
    command = round_robin.build_command(
        "python", tmp_path / "evaluate_cross.py", "algo:greedy@v1", "algo:threat@v1",
        "default", 2, tmp_path / "matches.jsonl", "rr-salt-0-1", "cpu", jobs=3,
        eval_salt="salt-2026")
    assert command[command.index("--eval-salt") + 1] == "salt-2026"
    assert command[command.index("--jobs") + 1] == "3"
    three = round_robin.build_three_player_command(
        "python", tmp_path / "evaluate_cross.py",
        {"specs": ["algo:a@v1", "algo:b@v1", "algo:c@v1"],
         "names": ["algo_a@v1", "algo_b@v1", "algo_c@v1"], "map": "default",
         "games": 6, "schedule_file": str(tmp_path / "schedule.json"),
         "manifestHash": "h", "seed_prefix": "rr-salt-0-1"}, tmp_path / "matches.jsonl",
        "cpu", jobs=2, eval_salt="salt-2026")
    assert three[three.index("--eval-salt") + 1] == "salt-2026"


def test_count_existing_isolates_mode_rules_and_engine(tmp_path):
    current = eval_profile.build_eval_profile("standard", 2)
    other_mode = eval_profile.build_eval_profile("annihilation", 2)
    other_rules = {**current, "rulesVersion": "standard-2p-v2"}
    other_engine = {**current, "engineVersion": "0.0.0-old"}
    path = _write(tmp_path, [
        _record(current), _record(current),          # 当前口径 2 局
        _record(other_mode, mode="annihilation"),    # 同图同对、不同 mode
        _record(other_rules, rules="standard-2p-v2"),
        _record(other_engine),
        _record(None),                               # 旧记录：无档案
        _record(None, mode="annihilation"),
    ])
    counts, durations = round_robin.count_existing(path)
    key = ("default", "algo_greedy@v1", "algo_threat@v1")
    assert counts[key + (eval_profile.profile_key(current),)] == 2
    assert counts[key + (eval_profile.profile_key(other_mode),)] == 1
    assert counts[key + (eval_profile.profile_key(other_rules),)] == 1
    assert counts[key + (eval_profile.profile_key(other_engine),)] == 1
    assert counts[key + (None,)] == 2  # 旧记录自成一桶
    assert durations[key + (eval_profile.profile_key(current),)] == 4.0


def test_last_seed_salt_reuses_latest_same_mode_and_player_count(tmp_path):
    std2_old = eval_profile.build_eval_profile("standard", 2, seed_salt="salt-old")
    std2_new = eval_profile.build_eval_profile("standard", 2, seed_salt="salt-new")
    std3 = eval_profile.build_eval_profile(
        "standard", 3, "standard-3p-v1", seed_salt="salt-3p")
    ann2 = eval_profile.build_eval_profile("annihilation", 2, seed_salt="salt-ann")
    no_salt = eval_profile.build_eval_profile("standard", 2)
    path = _write(tmp_path, [
        _record(std2_old),
        _record(ann2, mode="annihilation"),
        _record(std3, mode="standard"),
        _record(None),                 # 无档案旧记录
        _record(no_salt),              # seedSalt 缺失，不覆盖已有
        _record(std2_new),
    ])
    assert round_robin.last_seed_salt(path, "standard", 2) == "salt-new"
    assert round_robin.last_seed_salt(path, "standard", 3) == "salt-3p"
    assert round_robin.last_seed_salt(path, "annihilation", 2) == "salt-ann"
    assert round_robin.last_seed_salt(path, "fog", 2) is None
    assert round_robin.last_seed_salt(tmp_path / "missing.jsonl", "standard", 2) is None


def test_resolve_seed_salt_prefers_explicit_then_reuses_last_and_generates_fallback():
    assert round_robin.resolve_seed_salt("explicit", "last") == ("explicit", "explicit")
    assert round_robin.resolve_seed_salt(None, "last") == ("last", "reused")
    assert round_robin.resolve_seed_salt("", "last") == ("last", "reused")
    salt, source = round_robin.resolve_seed_salt(None, None)
    assert source == "generated"
    assert re.fullmatch(r"\d{8}-\d{6}-[0-9a-f]{4}", salt)
    assert round_robin.seed_salt_note("reused").startswith("未指定，沿用")


def test_plan_tasks_only_counts_compatible_profile(tmp_path):
    current = eval_profile.build_eval_profile("standard", 2)
    legacy = [_record(None) for _ in range(24)]      # 旧口径已满 24 局
    path = _write(tmp_path, [_record(current), _record(current), *legacy])
    counts, _ = round_robin.count_existing(path)

    tasks, skipped, _ = round_robin.plan_tasks(
        PAIR, ["default"], "salt", counts, 24, {},
        eval_profile.profile_key(current))
    assert skipped == 0
    assert len(tasks) == 1 and tasks[0]["games"] == 22  # 只认当前口径 2 局
    # 续跑接着已入档的 2 局往后编号，不从第 1 局重放。
    assert tasks[0]["skip"] == 2

    # 换 mode 口径：当前 standard 的 2 局同样不占 annihilation 名额。
    tasks, _, _ = round_robin.plan_tasks(
        PAIR, ["default"], "salt", counts, 24, {},
        eval_profile.current_profile_key("annihilation", 2))
    assert tasks[0]["games"] == 24

    # profile=None（未指定口径）fail-closed：不认任何已有记录。
    tasks, _, _ = round_robin.plan_tasks(PAIR, ["default"], "salt", counts, 24, {})
    assert tasks[0]["games"] == 24


def test_variant_games_count_toward_their_own_mode_quota(tmp_path):
    """同一张图的变体与默认模式对局各占各的名额：档案里的 mode 不同，互不相认。"""
    royale = eval_profile.build_eval_profile("royale", 2)
    annihilation = eval_profile.build_eval_profile("annihilation", 2)
    path = _write(tmp_path, [
        *[{**_record(royale, mode="royale"), "map": "trench-run"} for _ in range(2)],
        *[{**_record(annihilation, mode="annihilation"), "map": "trench-run"} for _ in range(2)],
    ])
    counts, _ = round_robin.count_existing(path)
    key = ("trench-run", "algo_greedy@v1", "algo_threat@v1")
    assert counts[key + (eval_profile.profile_key(royale),)] == 2
    assert counts[key + (eval_profile.profile_key(annihilation),)] == 2

    # 歼灭+同时变体只补自己的差额，默认歼灭对局不占它的名额（反之亦然）；各自接着已入档的局编号。
    for profile in (royale, annihilation):
        tasks, _, _ = round_robin.plan_tasks(
            PAIR, ["trench-run"], "salt", counts, 24, {}, eval_profile.profile_key(profile))
        assert [(task["games"], task["skip"]) for task in tasks] == [(22, 2)]


def test_count_three_player_existing_filters_profile(tmp_path):
    profile = eval_profile.build_eval_profile("standard", 3, "standard-3p-v1")
    players = {"player_a": "algo_a@v1", "player_b": "algo_b@v1", "player_c": "algo_c@v1"}
    path = _write(tmp_path, [
        {"map": "default", "players": players, "playerCount": 3, "evalProfile": profile},
        {"map": "default", "players": players, "playerCount": 3},  # 旧记录
    ])
    key = ("default", "algo_a@v1", "algo_b@v1", "algo_c@v1")
    assert len(round_robin.count_three_player_existing(path)[key]) == 2
    filtered = round_robin.count_three_player_existing(
        path, eval_profile.profile_key(profile))
    assert len(filtered[key]) == 1


def test_decision_seed_base_derivation():
    base = evaluate_cross.decision_seed_base("rr-salt-0-1", ["b@v1", "a@v1"], 3, "player_a")
    # 参与者对排序：换座（labels 顺序互换）种子基不变，座位/局号不同则不同。
    assert base == evaluate_cross.decision_seed_base("rr-salt-0-1", ["a@v1", "b@v1"], 3, "player_a")
    assert base != evaluate_cross.decision_seed_base("rr-salt-0-1", ["a@v1", "b@v1"], 3, "player_b")
    assert base != evaluate_cross.decision_seed_base("rr-salt-0-1", ["a@v1", "b@v1"], 4, "player_a")
    assert base != evaluate_cross.decision_seed_base("rr-other", ["a@v1", "b@v1"], 3, "player_a")


class _FakeWorker:
    def __init__(self, result):
        self.result = result
        self.commands = []

    def call(self, command):
        self.commands.append(command)
        return self.result


def test_algorithm_controller_passes_seed_and_diagnostics():
    worker = _FakeWorker({"action": {"type": "wait", "payload": {}},
                          "decisionMs": 12.5, "truncated": True})
    controller = evaluate_cross.AlgorithmController(
        "algo_mcts@v1", "mcts", "v1", "player_a", worker)
    controller.decision_seed_base = "rr-salt|a vs b|g1|player_a"
    action_type, _payload, info = controller.act_with_info(
        {"turn": {"roundNumber": 3}}, False)
    assert action_type == "wait"
    assert worker.commands[0]["decisionSeed"] == "rr-salt|a vs b|g1|player_a|r3"
    assert info["decisionSeed"].endswith("|r3")
    assert info["decisionMs"] == 12.5 and info["truncated"] is True

    # 无种子基（旧调用路径）不传 decisionSeed，worker/算法保持旧行为。
    controller.decision_seed_base = None
    controller.act_with_info({"turn": {"roundNumber": 3}}, False)
    assert "decisionSeed" not in worker.commands[1]
