"""审计第 69/70 条回归：评估失败局不得删分母/选 best，评估触发不依赖整除。

Run with:  rl/.venv/Scripts/python.exe -m pytest tests/rl -q

69：eval_worker 单局异常旧实现只计 failures、胜率分母只算成功局，
selection_score 不读 failures——在困难局崩溃的 checkpoint 反而胜率更高、
可能被选为 best。修复后失败局按未胜计入分母，选择场景有失败局时
selection_score 返回哨兵键（赢不了现任 best）。

70：异步/内联评估旧实现用 ``num_timesteps % eval_freq == 0`` 触发，
RL_NUM_ENVS 不整除 eval_freq（如 3 环境、间隔 100000）时永远不评估。
修复后用 eval_due 记录上次触发步数、>= last+freq 触发。
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

RL_DIR = Path(__file__).resolve().parents[2] / "rl"
for _sub in ("envs", "runners", "training", "evaluation"):
    sys.path.insert(0, str(RL_DIR / _sub))

from eval_worker import play_scenario, selection_failures, selection_score, wilson_lower_bound  # noqa: E402
from train import eval_due  # noqa: E402


class _FakeModel:
    def predict(self, observation, deterministic=True, action_masks=None):
        return 0, None


class _FakeEnv:
    """最小评估环境：owner 坐 player_b 的局（后手座）按 fail_second 抛错。"""

    def __init__(self, fail_second: bool = False, fail_all: bool = False):
        self.fail_second = fail_second
        self.fail_all = fail_all
        self.owner = "player_a"
        self.state: dict = {}
        self.deploy_counts: dict = {}

    def reset(self, seed=None, options=None):
        self.owner = (options or {}).get("owner", "player_a")
        if self.fail_all or (self.fail_second and self.owner == "player_b"):
            raise RuntimeError("boom in hard game")
        # 先手座全胜：若失败局被删分母，胜率会被刷成 100%。
        self.state = {
            "winner": self.owner,
            "controlPoints": [],
            "adjudication": {"scores": {self.owner: {"headquartersDamage": 0.0}}},
            "headquarters": {self.owner: {"hp": 100.0}},
            "units": [],
        }
        return None, {}

    def action_masks(self):
        return None

    def step(self, action):
        return None, 1.0, True, False, {}


def test_failed_episodes_stay_in_denominator():
    entry = play_scenario(_FakeModel(), _FakeEnv(fail_second=True), episodes=4, seed_prefix=100)
    assert entry["planned_games"] == 4
    assert entry["completed_games"] == 2
    assert entry["games"] == 2
    assert entry["failures"] == 2
    # 2 胜 / 计划 4 局，而不是删分母后的 2/2。
    assert entry["win_rate"] == pytest.approx(0.5)
    assert entry["wilson_lb"] == pytest.approx(wilson_lower_bound(2, 4))
    assert entry["seat_first"]["win_rate"] == pytest.approx(1.0)
    assert entry["seat_second"]["planned_games"] == 2
    assert entry["seat_second"]["failures"] == 2
    assert entry["seat_second"]["win_rate"] == 0.0
    assert entry["seat_second"]["wilson_lb"] == 0.0


class _FinalReadFailsOnSecond(_FakeEnv):
    """终局已分胜负，但第二座位读取终局统计时抛错：这一局只能记失败，不能同时记胜局。"""

    def step(self, action):
        super().step(action)
        if self.owner == "player_b":
            self.state["controlPoints"] = None
        return None, 1.0, True, False, {}


def test_terminal_read_failure_is_not_double_counted_as_win():
    entry = play_scenario(_FakeModel(), _FinalReadFailsOnSecond(), episodes=4, seed_prefix=100)
    assert entry["planned_games"] == 4
    assert entry["completed_games"] == 2
    assert entry["failures"] == 2
    assert entry["wins"] == 2
    assert entry["win_rate"] == pytest.approx(0.5)
    assert entry["seat_first"]["planned_games"] == 2
    assert entry["seat_second"]["planned_games"] == 2
    assert entry["seat_first"]["planned_games"] + entry["seat_second"]["planned_games"] == entry["planned_games"]
    assert entry["seat_second"]["failures"] == 2
    # 旧实现会先记 wins/games，再在 controlPoints 读取处抛错：4 胜 2 失败但 planned 只有 4。
    assert entry["wins"] + entry["failures"] == entry["planned_games"]


def test_all_episodes_failing_is_reported_not_hidden():
    entry = play_scenario(_FakeModel(), _FakeEnv(fail_all=True), episodes=4, seed_prefix=100)
    assert entry["planned_games"] == 4
    assert entry["completed_games"] == 0
    assert entry["failures"] == 4
    assert entry["win_rate"] == 0.0
    assert entry["wilson_lb"] == 0.0


def _results(entry: dict, **scenario_overrides) -> dict:
    scenario = {"map": "random", "in_selection": True, **entry, **scenario_overrides}
    return {"scenarios": {"random_rule": scenario}}


def test_selection_score_refuses_checkpoint_with_failures():
    clean = play_scenario(_FakeModel(), _FakeEnv(), episodes=4, seed_prefix=100)
    crashing = play_scenario(_FakeModel(), _FakeEnv(fail_second=True), episodes=4, seed_prefix=100)
    assert selection_failures(_results(clean)) == 0
    assert selection_score(_results(clean))[0] > 0
    assert selection_failures(_results(crashing)) == 2
    # 哨兵键与 best 初值相同：调用方要求严格大于，永远成不了 best。
    assert selection_score(_results(crashing)) == (-1.0, -1.0, -1.0, -float("inf"), -float("inf"))


def test_record_only_scenario_failures_do_not_block_best():
    clean = play_scenario(_FakeModel(), _FakeEnv(), episodes=4, seed_prefix=100)
    crashing = play_scenario(_FakeModel(), _FakeEnv(fail_second=True), episodes=4, seed_prefix=100)
    results = {"scenarios": {
        "random_rule": {"map": "random", "in_selection": True, **clean},
        "random_algo_threat": {"map": "random", "in_selection": False, **crashing},
    }}
    assert selection_failures(results) == 0
    assert selection_score(results)[0] > 0


def _trigger_steps(num_envs: int, eval_freq: int, total_steps: int, start: int = 0) -> list[int]:
    """模拟回调：每向量步 num_timesteps += num_envs，到期即触发并记录。"""
    last = None
    fired = []
    step = start
    while step < start + total_steps:
        step += num_envs
        due, last = eval_due(step, eval_freq, last)
        if due:
            fired.append(step)
            last = step
    return fired


def test_eval_due_fires_when_num_envs_does_not_divide_freq():
    # 审计原例：3 环境、间隔 100000，旧取模实现永远不触发。
    fired = _trigger_steps(num_envs=3, eval_freq=100_000, total_steps=350_000)
    assert len(fired) == 3
    assert fired[0] == 100_002  # 跨过 100000 的第一步
    for num_envs in (1, 3, 6, 7, 8, 16):
        assert _trigger_steps(num_envs, 10_000, 100_000), num_envs


def test_eval_due_keeps_grid_alignment_on_resume():
    # 续训从 8,900,003 步开始：基线向下对齐网格，下一次触发落在 9,000,000 附近。
    fired = _trigger_steps(num_envs=8, eval_freq=100_000, total_steps=200_000, start=8_900_003)
    assert fired[0] >= 9_000_000
    assert fired[0] < 9_000_000 + 8


def test_eval_due_deferred_trigger_is_not_lost():
    # 上一轮未结束而推迟时不更新 last：结束后下一步立即补触发。
    due, last = eval_due(100_002, 100_000, 0)
    assert due and last == 0
    due, last = eval_due(100_005, 100_000, last)
    assert due  # 仍到期，等待上一轮结束
    last = 100_005  # 真正启动后才更新
    due, _ = eval_due(100_008, 100_000, last)
    assert not due
