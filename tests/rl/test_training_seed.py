"""审计第 68 条回归：PPO 训练种子统一入口与 checkpoint RNG 契约。

Run with:  rl/.venv/Scripts/python.exe -m pytest tests/rl -q

此前 train.py 从不播种，同一配置两次训练不可复现。现在 RL_SEED 为统一
入口（未设用固定默认种子），创建向量环境/模型前统一播种 python random /
NumPy / PyTorch（含 CUDA），各并行环境按 base+rank 派生，模型构造传
seed、续训 model.set_random_seed 重播种，seed 与版本信息写入日志与
checkpoint 目录 run_manifest.json。SB3 断点不含 RNG 状态，续训是可复现
的重启而非逐位延续（契约见 train.py 种子节注释）。
"""

from __future__ import annotations

import json
import random
import sys
from pathlib import Path

import numpy as np
import pytest

RL_DIR = Path(__file__).resolve().parents[2] / "rl"
for _sub in ("envs", "runners", "training", "evaluation"):
    sys.path.insert(0, str(RL_DIR / _sub))

import local_env  # noqa: E402
import train  # noqa: E402


def test_resolve_rl_seed_defaults_to_fixed_seed():
    assert train.resolve_rl_seed({}) == (train.DEFAULT_RL_SEED, "default")
    assert train.resolve_rl_seed({"RL_SEED": "  "}) == (train.DEFAULT_RL_SEED, "default")


def test_resolve_rl_seed_reads_explicit_value():
    assert train.resolve_rl_seed({"RL_SEED": "123"}) == (123, "RL_SEED")
    assert train.resolve_rl_seed({"RL_SEED": "0"}) == (0, "RL_SEED")
    assert train.resolve_rl_seed({"RL_SEED": str(train.MAX_RL_SEED)}) == (train.MAX_RL_SEED, "RL_SEED")


@pytest.mark.parametrize("raw", ["abc", "1.5", "-1", str(train.MAX_RL_SEED + 1)])
def test_resolve_rl_seed_rejects_invalid_values(raw):
    with pytest.raises(ValueError, match="RL_SEED"):
        train.resolve_rl_seed({"RL_SEED": raw})


def test_derive_env_seed_is_distinct_per_rank_and_matches_vecenv():
    # SB3 VecEnv.seed(base) 首次 reset 下发 base+rank，工厂预播种必须同源。
    assert [train.derive_env_seed(42, rank) for rank in range(4)] == [42, 43, 44, 45]
    with pytest.raises(ValueError):
        train.derive_env_seed(42, -1)


class _FakeCuda:
    def __init__(self, available: bool):
        self._available = available
        self.seeded_with: list[int] = []

    def is_available(self) -> bool:
        return self._available

    def manual_seed_all(self, seed: int) -> None:
        self.seeded_with.append(seed)


class _FakeTorch:
    def __init__(self, cuda_available: bool):
        self.cuda = _FakeCuda(cuda_available)
        self.seeded_with: list[int] = []

    def manual_seed(self, seed: int) -> None:
        self.seeded_with.append(seed)


def test_seed_everything_seeds_all_rngs_including_cuda():
    fake_torch = _FakeTorch(cuda_available=True)
    applied = train.seed_everything(7, torch_module=fake_torch)
    assert applied == {"python": True, "numpy": True, "torch": True, "cuda": True}
    assert fake_torch.seeded_with == [7]
    assert fake_torch.cuda.seeded_with == [7]


def test_seed_everything_skips_cuda_when_unavailable():
    fake_torch = _FakeTorch(cuda_available=False)
    applied = train.seed_everything(7, torch_module=fake_torch)
    assert applied["cuda"] is False
    assert fake_torch.cuda.seeded_with == []


def test_seed_everything_reproduces_python_and_numpy_streams():
    fake_torch = _FakeTorch(cuda_available=False)
    train.seed_everything(99, torch_module=fake_torch)
    first = ([random.random() for _ in range(3)], np.random.rand(3).tolist())
    train.seed_everything(99, torch_module=fake_torch)
    second = ([random.random() for _ in range(3)], np.random.rand(3).tolist())
    assert first == second
    train.seed_everything(100, torch_module=fake_torch)
    assert [random.random() for _ in range(3)] != first[0]


class _FakeSpace:
    def __init__(self):
        self.seeded_with: list[int] = []

    def seed(self, seed: int) -> None:
        self.seeded_with.append(seed)


def test_seed_env_spaces_seeds_action_and_observation_spaces():
    env = type("Env", (), {"action_space": _FakeSpace(), "observation_space": _FakeSpace()})()
    train.seed_env_spaces(env, 1234)
    assert env.action_space.seeded_with == [1234]
    assert env.observation_space.seeded_with == [1234]
    # 缺空间/空间无 seed 方法时不报错（包装器差异兜底）。
    train.seed_env_spaces(object(), 1)


def test_seed_manifest_records_seed_env_seeds_and_versions(tmp_path):
    manifest = train.build_seed_manifest(
        seed=42, seed_source="default", num_envs=3, model_version="v3.0.0",
        map_id="random", resume=True, load_path="rl/models/x.zip",
        device="cuda", run_stamp="20261217-120000",
    )
    assert manifest["seed"] == 42
    assert manifest["seed_source"] == "default"
    assert manifest["env_seeds"] == [42, 43, 44]
    assert manifest["resume"] is True
    assert set(manifest["versions"]) == {
        "python", "numpy", "torch", "gymnasium", "stable_baselines3", "sb3_contrib",
    }
    assert "not a bit-exact" in manifest["rng_contract"]

    path = train.write_seed_manifest(str(tmp_path), manifest)
    assert path.name == "run_manifest.json"
    assert json.loads(path.read_text(encoding="utf-8"))["seed"] == 42
    # 复用同一 checkpoint 目录续训时不覆盖旧清单。
    second = train.write_seed_manifest(str(tmp_path), {**manifest, "seed": 7})
    assert second.name == "run_manifest_20261217-120000.json"
    assert json.loads(path.read_text(encoding="utf-8"))["seed"] == 42
    assert json.loads(second.read_text(encoding="utf-8"))["seed"] == 7


class _CombatSeedHost:
    """只持有 _combat_game_seed 需要的 np_random，避免真的拉起 worker。"""

    _combat_game_seed = local_env.LocalHexGameEnv._combat_game_seed

    def __init__(self, seed: int) -> None:
        self.np_random = np.random.default_rng(seed)


def test_combat_game_seed_is_derived_from_env_np_random():
    first, second = _CombatSeedHost(11), _CombatSeedHost(11)
    sequence_first = [first._combat_game_seed() for _ in range(3)]
    assert sequence_first == [second._combat_game_seed() for _ in range(3)]
    assert all(value.startswith("train-") for value in sequence_first)
    # 逐局派生新种子，战斗掷骰不再逐局同源。
    assert len(set(sequence_first)) == 3
    assert _CombatSeedHost(12)._combat_game_seed() != sequence_first[0]


class _DecideSeedHost:
    """只持有 decide 需要的环境字段，避免真的拉起 worker。"""

    decide = local_env.LocalHexGameEnv.decide

    def __init__(self) -> None:
        self._cached_state = {"turn": {"roundNumber": 3}}
        self._episode_seed = "train-123"
        self._decision_serial = 0
        self.commands: list[dict] = []

    def _rpc(self, command):
        self.commands.append(command)
        return {"action": {"type": "wait", "payload": {}}}


def test_algorithm_opponent_decide_carries_deterministic_decision_seed():
    first, second = _DecideSeedHost(), _DecideSeedHost()
    for host in (first, second):
        host.decide("player_b", "mcts")
        host.decide("player_b", "mcts")
    seeds_a = [command["decisionSeed"] for command in first.commands]
    seeds_b = [command["decisionSeed"] for command in second.commands]
    assert seeds_a == seeds_b
    assert len(set(seeds_a)) == 2  # 同一轮多次 decide 用序号区分
    assert seeds_a[0].startswith("train|train-123|player_b|mcts|r3|d0")
    assert first._decision_serial == 2
