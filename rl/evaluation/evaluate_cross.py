"""跨世代参与者对战：模型 × 模型 / 模型 × 算法 / 算法 × 算法。

参与者规格（--player-a/--player-b）：zip 路径（RL 模型）或 ``algo:<name>[@<version>]``
（algorithms/registry.mjs 注册的内置算法，经 local-worker 的 decide 通道进程内走子；
带 @版本时该版本进入参与者 id 与对局明细，round_robin 编排器总是带版本，如
``algo:threat@v1``——算法升版后历史对局仍归属旧版本 id）。--model-a/--model-b 为
等价的模型规格别名。

两个模型的动作空间不同，无法在同一套编码下运行：
- v2.0.0：8 个单位槽 / 38 动作；观测按固定 player_a 视角编码（当时的实现）。
- v2.1.x/v2.2：12 个单位槽 / 54 动作；观测按所选座位视角编码。
- v2.7：54 动作 / 6205 维（槽位和规则特征）；v2.6 及更早版本走冻结快照。

本脚本通过 rl/training/local-worker.ts 在进程内跑引擎（无需启动游戏服务器），
对每个座位使用其训练版本的编码与合法动作生成逻辑；算法座位复用线上 runner 的
decide(state, utils) 接口，动作经引擎 apply 校验，非法动作按线上语义结束回合并记录。

    rl/.venv/Scripts/python.exe rl/evaluation/evaluate_cross.py \
        --player-a rl/models/hex_ppo_v2.0.0_20260824_500K.zip \
        --player-b algo:threat@v1 \
        --games 4

注意：v2.0.0 的编码固定以 player_a 为己方视角，因此旧模型默认固定坐
player_a；如确需交换座位请加 --swap-sides（旧模型表现会失真）。
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

# torch / sb3 与各世代编码 helper 只在真正加载模型时导入（见 _load_ml）：
# 纯算法对局不碰推理栈，省下每次子进程启动的数秒 import 开销。
_ML: dict[str, Any] | None = None

# 每局完成后的进度行前缀：round_robin.py 按此前缀把逐局进度实时透传到评估
# 控制台，其余输出仍只在批次失败时回显尾部（多路并发下避免刷屏）。
GAME_PROGRESS_PREFIX = "进度|"

# 虚拟随机图 id：模式 → id（与 round_robin.RANDOM_MAP_MODES、
# src/config/randomMap.ts 的 RANDOM_MAP_MODES 同方向同内容）。一张随机图只能属于
# 一种规则，故四种模式各有一个 id；standard 沿用历史的 ``random``（存量对局与默认
# 地图池都是它）。四份副本跨语言/跨进程各一份，表内容必须逐字一致——只改
# round_robin 漏改这里时，批次仍能解析出模式，但 reset 不带种子，worker 会生成一张
# 不可复现的图且 mapSeed 为 null（静默降级）。tests/rl 有交叉断言守这两份 Python 表。
RANDOM_MAP_MODES = {
    "standard": "random",
    "annihilation": "random-annihilation",
    "simultaneous": "random-simultaneous",
    "royale": "random-royale",
}


def random_mode_for_map(map_id: str) -> str | None:
    """虚拟随机图 id → 玩法模式；静态地图返回 None。"""
    for mode, random_id in RANDOM_MAP_MODES.items():
        if random_id == map_id:
            return mode
    return None


def format_duration(seconds: float) -> str:
    """秒 → h/m/s 紧凑格式（进度行用，与 round_robin.format_eta 同风格）。"""
    seconds = max(0, int(seconds))
    hours, rem = divmod(seconds, 3600)
    minutes, secs = divmod(rem, 60)
    if hours:
        return f"{hours}h{minutes:02d}m{secs:02d}s"
    if minutes:
        return f"{minutes}m{secs:02d}s"
    return f"{secs}s"


def _load_ml() -> dict[str, Any]:
    global _ML
    if _ML is None:
        import numpy as np
        import torch
        from sb3_contrib import MaskablePPO
        try:
            from env import MAX_ACTIONS as CURRENT_MAX_ACTIONS
            from env import HexGameEnv as CurrentHexGameEnv
            from env import classify_action as classify_current_action
            from env_v200 import MAX_ACTIONS as LEGACY_MAX_ACTIONS
            from env_v200 import HexGameEnv as LegacyHexGameEnv
            from env_v22 import HexGameEnv as V22HexGameEnv
            from env_v24 import HexGameEnv as V24HexGameEnv
            from env_v25 import HexGameEnv as V25HexGameEnv
            from env_v26 import HexGameEnv as V26HexGameEnv
            from env_v27 import HexGameEnv as V27HexGameEnv
        except ImportError:  # 兼容 ``python -m rl.evaluation.evaluate_cross`` 等调用方式。
            from rl.envs.env import MAX_ACTIONS as CURRENT_MAX_ACTIONS
            from rl.envs.env import HexGameEnv as CurrentHexGameEnv
            from rl.envs.env import classify_action as classify_current_action
            from rl.envs.env_v200 import MAX_ACTIONS as LEGACY_MAX_ACTIONS
            from rl.envs.env_v200 import HexGameEnv as LegacyHexGameEnv
            from rl.envs.env_v22 import HexGameEnv as V22HexGameEnv
            from rl.envs.env_v24 import HexGameEnv as V24HexGameEnv
            from rl.envs.env_v25 import HexGameEnv as V25HexGameEnv
            from rl.envs.env_v26 import HexGameEnv as V26HexGameEnv
            from rl.envs.env_v27 import HexGameEnv as V27HexGameEnv
        _ML = {
            "np": np, "torch": torch, "MaskablePPO": MaskablePPO,
            "CURRENT_MAX_ACTIONS": CURRENT_MAX_ACTIONS,
            "LEGACY_MAX_ACTIONS": LEGACY_MAX_ACTIONS,
            "CurrentHexGameEnv": CurrentHexGameEnv,
            "LegacyHexGameEnv": LegacyHexGameEnv,
            "V22HexGameEnv": V22HexGameEnv,
            "V24HexGameEnv": V24HexGameEnv,
            "V25HexGameEnv": V25HexGameEnv,
            "V26HexGameEnv": V26HexGameEnv,
            "V27HexGameEnv": V27HexGameEnv,
            "classify_current_action": classify_current_action,
        }
    return _ML

# rl/ 已重组为 envs/runners/training/evaluation 子目录；把各代码目录挂上 sys.path，
# 让既有的扁平模块名（如 ``import env``）在脚本模式下继续可用。
_RL_ROOT = Path(__file__).resolve().parent.parent
for _sub in ("envs", "runners", "training", "evaluation"):
    _p = str(_RL_ROOT / _sub)
    if _p not in sys.path:
        sys.path.insert(0, _p)

from eval_profile import build_eval_profile, profile_key, record_profile_key
from mode_rules import MODE_RULESETS, is_plan_mode, normalize_mode_rules

# 明细数据默认目录：arena/details/<批次>.jsonl，一局一行。
_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
_DEFAULT_DETAILS_DIR = _PROJECT_ROOT / "arena" / "details"
_SEATS = ("player_a", "player_b")


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--player-a", default=None,
                        help="player_a 座位参与者规格：模型 zip 路径或 algo:<算法名>[@<版本>]")
    parser.add_argument("--player-b", default=None,
                        help="player_b 座位参与者规格：模型 zip 路径或 algo:<算法名>[@<版本>]")
    parser.add_argument("--player-c", default=None,
                        help="player_c 座位算法规格；提供后启用三人模式（顺序/歼灭/同时/歼灭+同时，仅内置算法）")
    parser.add_argument("--schedule-file", default=None,
                        help="三人轮换 manifest/待跑片段 JSON；座位、种子和 superblock 元数据以其为准")
    parser.add_argument("--model-a", default=None, help="等价 --player-a（仅模型规格），兼容保留")
    parser.add_argument("--model-b", default=None, help="等价 --player-b（仅模型规格），兼容保留")
    parser.add_argument("--name-a", default=None,
                        help="player_a 参与者的显示名（默认：模型取文件名，算法取 algo_<name>[@<版本>]）")
    parser.add_argument("--name-b", default=None, help="player_b 参与者的显示名（默认同上）")
    parser.add_argument("--name-c", default=None, help="player_c 参与者的显示名（默认同上）")
    parser.add_argument("--games", type=int, default=2, help="总对局数（--swap-sides 时按相同种子成对换座）")
    parser.add_argument("--skip-games", dest="skip_games", type=int, default=0,
                        help="断点续跑：前 N 局已入档，本批从第 N+1 局开始编号（默认 0）。"
                             "对局种子按局号派生，同盐下从 1 号重放会逐局复现已入档的对局")
    parser.add_argument("--map", dest="map_id", default="default",
                        help="地图 id（默认 default）。随机图为每局一张对称随机地图：random（标准）/ "
                             "random-annihilation / random-simultaneous / random-royale")
    parser.add_argument("--mode", dest="mode", default=None,
                        choices=tuple(MODE_RULESETS),
                        help="静态地图的对局模式：多模式图（如 trench-run 的 royale / fog、dual-lanes 的 "
                             "simultaneous）用它选择变体；省略 = 地图默认模式。随机图的模式由 id 决定，不能另指定")
    parser.add_argument("--max-rounds", type=int, default=100, help="单局回合数上限，超过记为 draw")
    parser.add_argument("--max-actions", type=int, default=5000, help="单局动作数上限，超过记为 draw")
    parser.add_argument("--stochastic", action="store_true", help="按策略采样而非确定性取最优动作")
    parser.add_argument("--device", default="auto", help="torch 设备：auto / cuda / cpu")
    parser.add_argument("--swap-sides", action="store_true",
                        help="每局交换座位。注意 v2.0.0 编码固定 player_a 视角，交换后旧模型会失真")
    parser.add_argument("--stats-file", default=None,
                        help="每局结果追加到该 JSONL 文件，结束时输出与历史运行累计合并的统计（大样本验收用）")
    parser.add_argument("--details-dir", default=str(_DEFAULT_DETAILS_DIR),
                        help=f"每局明细（事件流回放/战略曲线/动作日志）写入目录，每批次一个 JSONL 文件（默认 {_DEFAULT_DETAILS_DIR}）")
    parser.add_argument("--no-details", action="store_true", help="不写每局明细文件")
    parser.add_argument("--policy-stats", action="store_true",
                        help="每步额外记录模型内部信号（价值估计/策略熵）；需对每个动作多做一次策略前向，跑批耗时约翻倍")
    parser.add_argument("--verbose", action="store_true", help="打印每个动作")
    parser.add_argument("--seed-prefix", default="cross", help="随机图评估种子前缀；配对换边局共享同一种子")
    parser.add_argument("--eval-salt", default=None,
                        help="批次级种子盐（round_robin 传入，写入 evalProfile 供续跑计数）")
    parser.add_argument("--jobs", type=int, default=1,
                        help="编排器并行批次数（round_robin --jobs 透传）；写入每局记录，"
                             "供墙钟截止算法的截断率归因（审计第 74 条）")
    return parser.parse_args()


def seat_breakdown(records: list[dict[str, Any]]) -> list[str]:
    """按模型 × 座位统计胜局；确定性策略互打方差极高，分座位是拆穿先手效应的必要维度。"""
    games: dict[str, dict[str, int]] = {}
    wins: dict[str, dict[str, int]] = {}
    for record in records:
        for seat, name in record["players"].items():
            games.setdefault(name, {})[seat] = games.get(name, {}).get(seat, 0) + 1
            if record["winner"] == name:
                wins.setdefault(name, {})[seat] = wins.get(name, {}).get(seat, 0) + 1
    lines = []
    for name, by_seat in games.items():
        parts, total_w, total_g, draws = [], 0, 0, 0
        for seat in _SEATS:
            g = by_seat.get(seat, 0)
            if not g:
                continue
            w = wins.get(name, {}).get(seat, 0)
            parts.append(f"{seat} 座 {w} 胜/{g} 局")
            total_w += w
            total_g += g
        draws = sum(1 for r in records if r["winner"] == "draw" and name in r["players"].values())
        suffix = f"，平 {draws}" if draws else ""
        lines.append(f"  {name}: 共 {total_w}/{total_g}{suffix}（{'；'.join(parts)}）")
    return lines


def load_stats(stats_file: Path, pair: set[str], map_id: str,
               profile: tuple | None = None) -> list[dict[str, Any]]:
    """读累计文件，只保留同一参与者对、同一地图（且同 evalProfile）的记录。

    传 profile 时旧口径记录不进累计汇总，与 round_robin 计数同口径（审计第 72 条）。
    """
    records: list[dict[str, Any]] = []
    if not stats_file.exists():
        return records
    for line in stats_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if record.get("map") != map_id:
            continue
        if set(record.get("players", {}).values()) != pair:
            continue
        if profile is not None and record_profile_key(record) != profile:
            continue
        records.append(record)
    return records


class EngineWorker:
    """rl/training/local-worker.ts 的 JSON-lines 客户端（与 rl/training/local_env.py 相同协议）。"""

    def __init__(self):
        npx = shutil.which("npx.cmd") or shutil.which("npx")
        if not npx:
            raise RuntimeError("npx was not found; run npm install first")
        # 本文件位于 rl/evaluation/，项目根需上溯三级。
        root = Path(__file__).resolve().parent.parent.parent
        self.proc = subprocess.Popen(
            [npx, "tsx", "rl/training/local-worker.ts"],
            cwd=root,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )

    def call(self, command: dict[str, Any]) -> dict[str, Any]:
        if self.proc.poll() is not None or self.proc.stdin is None or self.proc.stdout is None:
            raise RuntimeError("local engine worker exited")
        self.proc.stdin.write(json.dumps(command) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError("local engine worker returned no response")
        response = json.loads(line)
        if not response.get("ok"):
            raise RuntimeError(response.get("error", "local engine error"))
        return response["state"]

    def apply(self, side: str, action_type: str, payload: dict[str, Any]) -> dict[str, Any]:
        action = {"type": action_type, **payload}
        return self.call({"cmd": "apply", "owner": side, "action": action})

    def close(self):
        if getattr(self, "proc", None) and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()


class SideController:
    """一个座位的模型选手：加载模型并使用其训练版本的编码/合法动作逻辑。"""

    kind = "model"

    def __init__(self, label: str, model_path: str, side: str, device: str,
                 record_policy_stats: bool = False):
        _load_ml()
        self.label = label
        self.spec = model_path
        self.model_path = model_path
        self.side = side
        self.opponent = "player_b" if side == "player_a" else "player_a"
        self.record_policy_stats = record_policy_stats
        self.model = _ML["MaskablePPO"].load(model_path, device=device)

        n_actions = int(getattr(self.model.action_space, "n", -1))
        self.n_actions = n_actions
        obs_dim = int(self.model.observation_space.shape[0]) if getattr(self.model.observation_space, "shape", ()) else 0
        if n_actions == _ML["LEGACY_MAX_ACTIONS"]:
            helper_cls, self.version = _ML["LegacyHexGameEnv"], f"v2.0.0 ({n_actions} 动作)"
        elif n_actions == _ML["CURRENT_MAX_ACTIONS"]:
            helper_cls, self.version = _ML["CurrentHexGameEnv"], f"v3.0 ({n_actions} 动作)"
        elif n_actions == 54:
            # 同为 54 动作但观测语义按版本分化：按观测维度选编码器，
            # 6205 维 → 冻结的 v2.7 快照；5974 维 → 冻结的 v2.6 兼容环境；
            # 6024 维 → v2.5 快照；3922 维 → v2.1/v2.2 快照。
            if obs_dim == 6205:
                helper_cls, self.version = _ML["V27HexGameEnv"], f"v2.7/v2.8 ({n_actions} 动作)"
            elif obs_dim == 5974:
                helper_cls, self.version = _ML["V26HexGameEnv"], f"v2.3-v2.4/v2.6 ({n_actions} 动作)"
            elif obs_dim == 6024:
                helper_cls, self.version = _ML["V25HexGameEnv"], f"v2.5 ({n_actions} 动作)"
            elif obs_dim == 3922:
                helper_cls, self.version = _ML["V22HexGameEnv"], f"v2.2 ({n_actions} 动作)"
            else:
                raise ValueError(f"{label}: 54 动作模型的观测维度 {obs_dim} 无法识别（支持 6205 / 6024 / 5974 / 3922）")
        else:
            raise ValueError(
                f"{label}: 动作空间 {n_actions} 无法识别（支持 "
                f"{_ML['LEGACY_MAX_ACTIONS']}=v2.0.0、54=v2.1-v2.8 或 {_ML['CURRENT_MAX_ACTIONS']}=v3.0+）"
            )
        # helper 仅用于纯计算（合法动作/编码），不做任何网络或子进程操作。
        # 注意：v2.2 helper 在随机地图上属分布外（编码只覆盖半径 8 的 217 格、
        # 归一化常数为静态图数值），观察到的正是旧模型面对未知地图的退化量。
        self.helper = helper_cls()
        self.helper.owner = side
        self.helper.opponent = self.opponent
        if helper_cls is _ML["LegacyHexGameEnv"] and side != "player_a":
            print(f"[警告] {label}: v2.0.0 观测按固定 player_a 视角编码，"
                  f"坐在 {side} 时表现为训练分布之外，结果可能失真。")

    def reset_for_game(self):
        # 清空 v2.1 的稳定槽位记录，使其与新对局的部署状态一致。
        self.helper.unit_slots = {"player_a": {}, "player_b": {}}

    def act_with_info(self, state: dict[str, Any], stochastic: bool) -> tuple[str, dict[str, Any], dict[str, Any]]:
        """与 act 相同的决策，额外返回本步诊断信息（供明细动作日志使用）。"""
        np = _ML["np"]
        actions = self.helper._legal_actions(state, self.side)
        if not any(action[0] for action in actions):
            return "end_turn", {}, {"forced": True, "legalActions": 0}
        observation = self.helper._encode_state(state)
        mask = np.asarray([bool(action[0]) for action in actions], dtype=bool)
        action_index, _ = self.model.predict(observation, deterministic=not stochastic, action_masks=mask)
        index = int(action_index)
        if index >= len(actions) or not actions[index][0]:
            return "end_turn", {}, {"forced": True, "legalActions": len(actions), "actionIndex": index}
        info: dict[str, Any] = {"forced": False, "legalActions": len(actions), "actionIndex": index}
        if self.n_actions == _ML["CURRENT_MAX_ACTIONS"]:
            # v3.0 专属：候选序号是 155 动作空间的新决策维度，记录其选用情况。
            intent, candidate = _ML["classify_current_action"](index)
            info["intent"] = intent
            info["candidate"] = candidate
        if self.record_policy_stats:
            torch = _ML["torch"]
            obs_tensor = self.model.policy.obs_to_tensor(np.asarray(observation)[None])[0]
            with torch.no_grad():
                value = self.model.policy.predict_values(obs_tensor)
                dist = self.model.policy.get_distribution(obs_tensor, action_masks=mask)
                info["value"] = float(value.detach().cpu().reshape(-1)[0])
                info["entropy"] = float(dist.entropy().detach().cpu().reshape(-1)[0])
        return actions[index][0], actions[index][1], info

    def act(self, state: dict[str, Any], stochastic: bool) -> tuple[str, dict[str, Any]]:
        action_type, payload, _ = self.act_with_info(state, stochastic)
        return action_type, payload

    @property
    def short(self) -> str:
        return f"{self.label}[{self.side}, {self.version}]"


class AlgorithmController:
    """一个座位的规则算法选手：决策在 local-worker 进程内完成（decide 通道）。

    与 SideController 同接口；stochastic / record_policy_stats 对算法无意义，忽略。
    """

    kind = "algorithm"

    def __init__(self, label: str, algorithm_name: str, version: str | None,
                 side: str, worker: "EngineWorker"):
        self.label = label
        self.spec = f"algo:{algorithm_name}" + (f"@{version}" if version else "")
        self.algorithm = algorithm_name
        self.side = side
        self.worker = worker
        # 版本随规格传入（round_robin 从 registry.mjs 读当前版本后拼进规格）；
        # 裸 algo:<name> 规格不带版本，明细里如实记"未标版本"。
        self.version = f"算法 {algorithm_name}" + (f"@{version}" if version else "（未标版本）")
        # 本局决策种子基（play_one_game 按局注入）；None 时不传 decisionSeed，
        # worker/算法保持旧行为。派生见 decision_seed_base。
        self.decision_seed_base: str | None = None

    def reset_for_game(self):
        # 算法无跨局状态。
        pass

    def act_with_info(self, state: dict[str, Any], stochastic: bool) -> tuple[str, dict[str, Any], dict[str, Any]]:
        command: dict[str, Any] = {"cmd": "decide", "owner": self.side,
                                   "algorithm": self.algorithm}
        seed = None
        if self.decision_seed_base:
            # 种子按轮稳定：计划缓存型算法（matrix-eq/kriegspiel/tempo-weave）
            # 同一轮多次 decide 必须命中同一计划，逐动作换种子会每步重求解；
            # 轮号进种子保证跨轮随机源不同（审计第 74 条）。
            round_number = int((state.get("turn") or {}).get("roundNumber") or 1)
            seed = f"{self.decision_seed_base}|r{round_number}"
            command["decisionSeed"] = seed
        result = self.worker.call(command)
        # 决策诊断（审计第 74 条）：worker 实测 decide 耗时与算法自报的墙钟
        # 截断标志随动作日志落明细，局级汇总进 matches.jsonl 摘要行。
        info: dict[str, Any] = {"kind": "algorithm"}
        if seed:
            info["decisionSeed"] = seed
        if isinstance(result.get("decisionMs"), (int, float)):
            info["decisionMs"] = result["decisionMs"]
        if result.get("truncated"):
            info["truncated"] = True
        if result.get("endTurn"):
            info["decision"] = "end_turn"
            return "end_turn", {}, info
        action = result.get("action") or {}
        action_type = action.get("type")
        if not isinstance(action_type, str):
            raise RuntimeError(f"worker decide 返回缺少 type 的动作: {action!r}")
        payload = action.get("payload") if isinstance(action.get("payload"), dict) else {}
        return action_type, payload, info

    @property
    def short(self) -> str:
        return f"{self.label}[{self.side}, {self.version}]"


def default_display_name(spec: str) -> str:
    """参与者显示名（也是 matches.jsonl 里的玩家 id）：模型取文件名，算法取 algo_<name>[@<版本>]。"""
    if spec.startswith("algo:"):
        return f"algo_{spec[len('algo:'):]}"
    return Path(spec).name


def make_controller(label: str, spec: str, side: str, args, worker: "EngineWorker"):
    if spec.startswith("algo:"):
        rest = spec[len("algo:"):].strip()
        # 规格支持 algo:<name>[@<version>]：版本仅用于参与者 id 与展示，
        # worker 的 decide 通道永远按注册名加载当前实现。
        name, _, version = rest.partition("@")
        name = name.strip()
        if not name:
            raise ValueError(f"{side}: 无效的算法规格 {spec!r}")
        return AlgorithmController(label, name, version.strip() or None, side, worker)
    return SideController(label, spec, side, args.device,
                          record_policy_stats=args.policy_stats)


def decision_seed_base(seed_prefix: str, labels: list[str], game_index: int, seat: str) -> str:
    """算法决策种子基：seedPrefix + 参与者对（排序，换座不变）+ 局号 + 座位。

    审计第 74 条：此前 mcts 用全局 Math.random、matrix-eq 用随机 game.id 播种，
    同参数重跑不可复现。种子基逐局逐座不同、同参数可复现；act 时再拼轮号
    （同轮稳定，保计划缓存）。换座配对的两局局号与座位都不同，随机源不串扰。
    """
    pair = "vs".join(sorted(labels))
    return f"{seed_prefix}|{pair}|g{game_index}|{seat}"


def planned_game_indexes(games: int, skip: int = 0) -> list[int]:
    """本批要跑的局号：缺省 ``1..games``；断点续跑（``--skip-games N``）时从 ``N+1`` 接着编号。

    随机图布局、战斗掷骰与算法决策的种子都按局号派生，同盐下同一局号逐局复现。
    续跑若仍从 1 号重放，已入档的局会被原样再写一遍——断点续跑就变成了重复计数。
    """
    if games < 0 or skip < 0:
        raise ValueError("games 与 skip-games 必须是非负整数")
    return list(range(skip + 1, skip + games + 1))


def reset_command(args, game_index: int) -> dict[str, Any]:
    command: dict[str, Any] = {"cmd": "reset", "mapId": args.map_id}
    schedule = getattr(args, "schedule_by_index", {}).get(game_index)
    if schedule:
        command.update({
            "playerCount": 3,
            "seatOrder": ["player_a", "player_b", "player_c"][:len(schedule["seatOrder"])],
            "firstSeat": 0,
            "gameSeed": schedule["gameSeed"],
        })
    else:
        # 审计第 73 条：双人局此前不传 gameSeed，worker 双人构造器又不播种
        # 战斗 RNG，所有双人评估局伤害/治疗掷骰序列同源（salt 只影响随机图
        # 布局），bootstrap 把同源样本当独立样本、置信区间系统性偏窄。
        # 战斗种子由 seed_prefix + game_index 派生：同参数可复现、逐局不同
        # （换座配对的两局 game_index 不同，掷骰序列也不同）；与布局种子
        # （random.seed，按 pair 派生）在 worker 内再分命名空间，互不串扰。
        command["gameSeed"] = f"{args.seed_prefix}-combat-{game_index}"
    random_mode = random_mode_for_map(args.map_id)
    if random_mode:
        # 每局一张对称随机地图；种子由局序派生，同参数评估可复现。
        pair_index = (game_index + 1) // 2 if args.swap_sides else game_index
        map_seed = schedule.get("mapSeed") if schedule else f"{args.seed_prefix}-{pair_index}"
        options: dict[str, Any] = {"seed": map_seed, "symmetric": True}
        # 顺序模式的 random 不带 mode：与历史随机图评估逐位一致（同盐同图可复现）。
        # 其余模式必须显式带 mode，否则 worker 会按缺省 standard 生成一张规则不同的图。
        if random_mode != "standard":
            options["mode"] = random_mode
        # `snowflake` 与 `narrow-road` 这两张静态歼灭+同时图都没有回合上限（只靠淘汰/缩圈收场），
        # 随机歼灭+同时图沿用同一口径；否则 10-30 回合的军队价值裁决会混进歼灭+同时榜。
        # 注意 `mirror-lake` 自带 30 轮上限，随机图口径与它并不完全一致。
        if random_mode == "royale":
            options["noTurnLimit"] = True
        command["random"] = options
    else:
        # 多模式图的变体（4.1.10 起）：静态图按 --mode 取该模式配置（worker 侧校验 supportedModes）。
        # 不传时 worker 用地图默认模式，单模式图与历史评估的 reset 命令逐字不变。
        mode = getattr(args, "mode", None)
        if mode:
            command["mode"] = mode
    return command


class EventCollector:
    """按 seq 增量合并 worker 快照的事件尾巴，拼出完整事件流。

    worker 快照默认只携带最近 80 条事件（编码只需最近一回合），但事件带
    单调递增的 seq——每次响应里 seq 大于已见最大值的部分即为本步新增。
    逐步合并即可在零协议改动、近零开销下拿到全量回放。

    尾巴装不下单步全部新增事件时，窗口外的事件已永久丢失。引擎 seq 严格
    连续（src/engine/events.ts：events.length + 1），因此以 seq 断档检测
    窗口滑落：gaps 记录缺失区间，非空即 events 拼不出全量回放，调用方
    应在明细中标记 eventsIncomplete，而不是静默输出残缺数据。

    注意：worker 的 reset 不触发 game_start/round_start 事件（首条动作事件
    seq 即为 1），初始单位与 HQ 的归属从 reset 状态快照播种（seed_ownership）。
    """

    def __init__(self) -> None:
        self.events: list[dict[str, Any]] = []
        self._max_seq = 0
        self.gaps: list[tuple[int, int]] = []
        self.unit_owner: dict[str, str] = {}
        self.hq_owner: dict[str, str] = {}

    def seed_ownership(self, state: dict[str, Any]) -> None:
        for unit in state.get("units") or []:
            if unit.get("id"):
                self.unit_owner[unit["id"]] = unit.get("owner")
        for seat, hq in (state.get("headquarters") or {}).items():
            if isinstance(hq, dict) and hq.get("id"):
                self.hq_owner[hq["id"]] = seat

    def absorb(self, state: dict[str, Any]) -> None:
        new_events = sorted(
            (event for event in state.get("events") or []
             if isinstance(event.get("seq"), int) and event["seq"] > self._max_seq),
            key=lambda event: event["seq"],
        )
        if not new_events:
            return
        prev = self._max_seq
        for event in new_events:
            seq = event["seq"]
            if seq != prev + 1:
                self.gaps.append((prev + 1, seq - 1))
            self.events.append(event)
            prev = seq
        self._max_seq = prev


def _round_by_seq(events: list[dict[str, Any]]) -> dict[int, int]:
    """事件 seq → 回合号。

    顺序模式的回合并无 round_start 事件，玩家切换时每步都会发 turn_end
    （roundNumber = 发出时的当前回合），是唯一可靠的回合推进标记；
    同时结算模式的 round_start（roundNumber = 新回合）优先采用。
    终局事件跟随最后一个 turn_end 归入结束时的回合，不会被多记一轮。
    """
    rounds: dict[int, int] = {}
    current = 1
    for event in events:
        seq = event.get("seq")
        if isinstance(seq, int):
            rounds[seq] = current
        event_type = event.get("type")
        round_number = (event.get("payload") or {}).get("roundNumber")
        if not isinstance(round_number, int) or round_number <= 0:
            continue
        if event_type == "round_start":
            current = round_number
        elif event_type == "turn_end":
            current = round_number
    return rounds


def _tally_add(tally: dict[str, int], key: Any, amount: int = 1) -> None:
    name = str(key if key is not None else "?")
    tally[name] = tally.get(name, 0) + amount


def _score_view(state: dict[str, Any], seat: str) -> dict[str, Any]:
    return (state.get("adjudication") or {}).get("scores", {}).get(seat) or {}


def _hq_status(state: dict[str, Any], seat: str) -> dict[str, Any]:
    hq = (state.get("headquarters") or {}).get(seat) or {}
    return {"hp": hq.get("hp"), "maxHp": hq.get("maxHp"), "alive": hq.get("alive")}


def _alive_units(state: dict[str, Any]) -> dict[str, dict[str, int]]:
    alive: dict[str, dict[str, int]] = {seat: {} for seat in _SEATS}
    for unit in state.get("units") or []:
        owner = unit.get("owner")
        if unit.get("alive") and owner in alive:
            _tally_add(alive[owner], unit.get("type"))
    return alive


def _owned_control_points(state: dict[str, Any]) -> dict[str, int]:
    counts: dict[str, int] = {seat: 0 for seat in _SEATS}
    for point in state.get("controlPoints") or []:
        if point.get("owner") in counts:
            counts[point["owner"]] += 1
    return counts


def _state_snapshot(state: dict[str, Any]) -> dict[str, Any]:
    """一帧战略快照：双方裁决分 7 分项、补给、HQ、控制点、存活单位构成。"""
    return {
        "round": (state.get("turn") or {}).get("roundNumber"),
        "scores": {seat: _score_view(state, seat) for seat in _SEATS},
        "supplies": {seat: ((state.get("resources") or {}).get(seat) or {}).get("supplies")
                     for seat in _SEATS},
        "headquarters": {seat: _hq_status(state, seat) for seat in _SEATS},
        "controlPoints": _owned_control_points(state),
        "aliveUnits": _alive_units(state),
    }


def _final_summary(state: dict[str, Any]) -> dict[str, Any]:
    """终局完整摘要：引擎结算结果 + 引擎记分板 + 阵亡元信息。"""
    players: dict[str, Any] = {}
    for seat in _SEATS:
        raw = (state.get("players") or {}).get(seat) or {}
        players[seat] = {
            "status": raw.get("status"),
            "eliminatedAt": raw.get("eliminatedAt"),
            "eliminatedBy": raw.get("eliminatedBy"),
            "stats": raw.get("stats") or {},
            "adjudicationScore": raw.get("adjudicationScore"),
        }
    snapshot = _state_snapshot(state)
    return {
        "winner": state.get("winner"),
        "roundNumber": snapshot["round"],
        "result": state.get("result"),
        "players": players,
        "scores": snapshot["scores"],
        "supplies": snapshot["supplies"],
        "headquarters": snapshot["headquarters"],
        "controlPoints": snapshot["controlPoints"],
        "aliveUnits": snapshot["aliveUnits"],
    }


def rank_groups(state: dict[str, Any], seats: dict[str, str]) -> list[list[str]]:
    """按存活状态与裁决分重建并列组；引擎数组下标不代表严格名次。"""
    result = state.get("result") or {}
    rankings = result.get("rankings") or (state.get("adjudication") or {}).get("rankings") or []
    groups: list[list[str]] = []
    previous: tuple[Any, Any] | None = None
    for ranking in rankings:
        seat = ranking.get("playerId")
        key = (ranking.get("status"), (ranking.get("score") or {}).get("total"))
        if key != previous:
            groups.append([])
            previous = key
        groups[-1].append(seats.get(seat, seat))
    if len(groups) == 1:
        return groups
    return [group for group in groups if group]


def _empty_side_stats() -> dict[str, Any]:
    return {
        "deploysByType": {}, "deployCost": 0,
        "lossesByType": {}, "killsByType": {},
        "damageDealt": 0, "damageDealtToHq": 0, "damageTaken": 0,
        "incomeTotal": 0, "incomeControlTotal": 0,
        "captures": 0, "steals": 0, "firstCaptureRound": None,
        "comebackSupplies": 0,
    }


def _derive_event_stats(collector: EventCollector) -> dict[str, Any]:
    """从完整事件流聚合双方战术统计。

    unit_death 事件只带阵亡方归属不带击杀方，故 killsByType 取对手
    lossesByType（战斗击杀恒来自对手；炮击死亡不含在内，由 damageTaken 体现）。
    受击方归属靠 unitId/HQ id → 座位 的映射（reset 快照播种，deploy/game_start 补充）。
    """
    events = collector.events
    stats = {seat: _empty_side_stats() for seat in _SEATS}
    unit_owner = collector.unit_owner
    hq_owner = collector.hq_owner
    round_by_seq = _round_by_seq(events)
    for event in events:
        event_type = event.get("type")
        payload = event.get("payload") or {}
        if event_type == "game_start":
            # game_start 嵌入完整开局回放；worker 对局不会触发，仅作兼容兜底。
            for unit in payload.get("units") or []:
                if unit.get("id"):
                    unit_owner[unit["id"]] = unit.get("owner")
            for seat, hq in (payload.get("headquarters") or {}).items():
                if isinstance(hq, dict) and hq.get("id"):
                    hq_owner[hq["id"]] = seat
        elif event_type == "deploy":
            owner = payload.get("owner")
            if owner in stats:
                _tally_add(stats[owner]["deploysByType"], payload.get("unitType"))
                stats[owner]["deployCost"] += payload.get("cost") or 0
            if payload.get("unitId"):
                unit_owner[payload["unitId"]] = owner
        elif event_type == "attack":
            owner = payload.get("owner")
            actual = payload.get("actualDamage") or 0
            if owner in stats:
                stats[owner]["damageDealt"] += actual
                if payload.get("targetKind") == "headquarters":
                    stats[owner]["damageDealtToHq"] += actual
            target_id = payload.get("targetId")
            if payload.get("targetKind") == "headquarters":
                target_owner = hq_owner.get(target_id)
            else:
                target_owner = unit_owner.get(target_id)
            if target_owner in stats:
                stats[target_owner]["damageTaken"] += actual
        elif event_type == "artillery_damage":
            victim = payload.get("owner")
            if victim in stats:
                stats[victim]["damageTaken"] += payload.get("damage") or 0
        elif event_type == "unit_death":
            victim = payload.get("owner")
            if victim in stats:
                _tally_add(stats[victim]["lossesByType"], payload.get("type"))
            unit_owner.pop(payload.get("unitId"), None)
        elif event_type == "control_point_captured":
            owner = payload.get("owner")
            if owner in stats:
                stats[owner]["captures"] += 1
                previous = payload.get("previousOwner")
                if previous and previous != owner:
                    stats[owner]["steals"] += 1
                if stats[owner]["firstCaptureRound"] is None:
                    stats[owner]["firstCaptureRound"] = round_by_seq.get(event.get("seq"))
        elif event_type == "income":
            owner = payload.get("owner")
            if owner in stats:
                stats[owner]["incomeTotal"] += payload.get("amount") or 0
                stats[owner]["incomeControlTotal"] += payload.get("control") or 0
        elif event_type == "comeback_supply":
            owner = payload.get("owner")
            if owner in stats:
                stats[owner]["comebackSupplies"] += payload.get("amount") or 0
    if set(stats) == {"player_a", "player_b"}:
        other = {"player_a": "player_b", "player_b": "player_a"}
        for seat, seat_stats in stats.items():
            seat_stats["killsByType"] = dict(stats[other[seat]]["lossesByType"])
    return stats


def _lock_handle(handle) -> None:
    """阻塞式独占锁：Windows 用 msvcrt 逐字节锁，其它平台用 flock。"""
    if os.name == "nt":
        import msvcrt
        handle.seek(0)
        while True:
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                return
            except OSError:
                time.sleep(0.01)
    else:
        import fcntl
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)


def _unlock_handle(handle) -> None:
    if os.name == "nt":
        import msvcrt
        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        except OSError:
            pass
    else:
        import fcntl
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def append_jsonl(path: Path, record: dict[str, Any]) -> None:
    """把一条记录整行追加进 JSONL，跨进程互斥。

    round_robin --jobs N 会同时跑 N 个 evaluate_cross 写同一个累积文件；本机实测（8 进程
    各 300 行）裸 append 会丢 600+ 行、写坏 70+ 行——Windows 上并发 append 不是原子的。
    这里用同目录 ``*.lock`` 文件做互斥，保证每次落盘是一整行合法 JSON。
    """
    payload = (json.dumps(record, ensure_ascii=False) + "\n").encode("utf-8")
    lock_path = path.with_name(path.name + ".lock")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a+b") as lock:
        if lock.tell() == 0:
            lock.write(b"\0")
            lock.flush()
        _lock_handle(lock)
        try:
            with path.open("ab") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
        finally:
            _unlock_handle(lock)


class DetailWriter:
    """每批次一个明细 JSONL；每局结束立即落盘，跑批中断时已完成对局不丢。"""

    def __init__(self, details_dir: Path | None, batch_id: str):
        self.path = details_dir / f"{batch_id}.jsonl" if details_dir else None
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)

    def append(self, record: dict[str, Any]) -> None:
        if not self.path:
            return
        append_jsonl(self.path, record)

    def display_path(self) -> str | None:
        """供 matches.jsonl 摘要引用：项目根内用相对路径，否则绝对路径（posix 风格）。"""
        if not self.path:
            return None
        resolved = self.path.resolve()
        try:
            return resolved.relative_to(_PROJECT_ROOT).as_posix()
        except ValueError:
            return resolved.as_posix()


def _is_plan_mode(state: dict[str, Any]) -> bool:
    """按 turn=simultaneous 轴选择计划队列循环；fog 与 simultaneous / royale 走同一路径。

    迷雾的保密不在这里：算法座位经 local-worker 的 decide 通道拿本人座位的投影视角，
    本脚本读的 apply/state 快照是服务端同权的全量视角（结算、终局判定与明细统计都用它）。
    优先读 ``state.rules``，缺失或格式非法时回退 ``config.mode``——不能把非法的 rules
    当成「非计划模式」静默走顺序循环，那会让同时局满盘非法动作。
    """
    config = state.get("config") or {}
    rules = state.get("rules")
    if normalize_mode_rules(rules) is None:
        rules = config.get("mode")
    return is_plan_mode(rules)


def _build_detail(args, seat_map: dict[str, SideController], state: dict[str, Any],
                  action_log: list[dict[str, Any]], timeline_by_round: dict[int, dict[str, Any]],
                  collector: EventCollector, started_at: float, game_index: int,
                  map_seed: str | None, rounds_timeout: bool,
                  decision_time: dict[str, float], decision_count: dict[str, int],
                  combat_seed: Any = None) -> dict[str, Any]:
    duration = time.perf_counter() - started_at
    if state.get("phase") == "game_over":
        result = state.get("result") or {}
        end_reason = result.get("reason") or "unknown"
    elif rounds_timeout:
        end_reason = "max_rounds_exceeded"
    else:
        end_reason = "max_actions_exceeded"

    if collector.gaps:
        # 单步新增超过快照尾巴（80 条）才会发生；derived 同样取自事件流，一并失真。
        missing = sum(end - start + 1 for start, end in collector.gaps)
        ranges = "、".join(f"{start}-{end}" if start != end else str(start)
                           for start, end in collector.gaps)
        print(f"  警告：事件流缺失 {missing} 条（seq {ranges}），该局明细 events/derived 不完整"
              f"（timeline/final 不受影响）")

    profile = build_eval_profile(
        (state.get("config") or {}).get("mode", "standard"),
        len(seat_map), getattr(args, "rules_version", None),
        seed_salt=getattr(args, "eval_salt", None),
        policy_stats=bool(getattr(args, "policy_stats", False)),
        max_rounds=int(getattr(args, "max_rounds", 100)),
        max_actions=int(getattr(args, "max_actions", 5000)),
        stochastic=bool(getattr(args, "stochastic", False)),
        jobs=int(getattr(args, "jobs", 1) or 1),
    )
    final = _final_summary(state)
    final["rankGroups"] = rank_groups(
        state, {seat: controller.label for seat, controller in seat_map.items()})
    detail = {
        "schema": 1,
        "meta": {
            "gameIndex": game_index,
            "map": args.map_id,
            # 4.1.1 起地图可声明多模式：明细与摘要行都记录实际对局模式，归榜不再只靠 mapId 推导。
            "mode": (state.get("config") or {}).get("mode", "standard"),
            "mapSeed": map_seed,
            # 战斗 RNG 种子（审计第 73 条）：与 mapSeed 分开记录，复现一局需两者。
            "combatSeed": combat_seed,
            "playerCount": len(seat_map),
            # 评估口径档案（审计第 72 条）：计数只认同档案记录；双人 rulesVersion
            # 自此填派生值（<mode>-2p-v1），不再为空。
            "evalProfile": profile,
            "rulesVersion": profile["rulesVersion"],
            # 并发批次数与决策种子基（审计第 74 条）：截断归因与逐局复现入口。
            "jobs": int(getattr(args, "jobs", 1) or 1),
            "decisionSeedBase": {
                seat: getattr(controller, "decision_seed_base", None)
                for seat, controller in seat_map.items()
            },
            "schedule": getattr(args, "schedule_by_index", {}).get(game_index),
            "models": {seat: {"name": controller.label, "kind": getattr(controller, "kind", "model"),
                              "version": controller.version,
                              "path": getattr(controller, "model_path", None),
                              "algorithm": getattr(controller, "algorithm", None)}
                       for seat, controller in seat_map.items()},
            "params": {
                "swapSides": bool(args.swap_sides),
                "stochastic": bool(args.stochastic),
                "maxRounds": args.max_rounds,
                "maxActions": args.max_actions,
                "device": args.device,
                "seedPrefix": args.seed_prefix,
                "policyStats": bool(args.policy_stats),
                "jobs": int(getattr(args, "jobs", 1) or 1),
            },
            "durationSec": round(duration, 3),
            "eventsIncomplete": bool(collector.gaps),
            "eventGaps": collector.gaps,
        },
        "summary": {
            "winnerSeat": state.get("winner"),
            "endReason": end_reason,
            "rounds": int(state.get("turn", {}).get("roundNumber", 1)),
            "actions": {seat: sum(1 for entry in action_log if entry["seat"] == seat)
                        for seat in _SEATS},
            # 决策计时不含引擎 apply，按座位累计每次 act 的墙钟；
            # decisionCount 是 act 调用数（含被拒重选），与 actions 的日志条数在
            # 逐人模式拒绝路径上可能差 1（失败标记追加一条日志），均值分母用它。
            "decisionTimeSec": {seat: round(decision_time.get(seat, 0.0), 3) for seat in _SEATS},
            "decisionCount": {seat: int(decision_count.get(seat, 0)) for seat in _SEATS},
            # 墙钟截断次数与单次 decide 耗时峰值（审计第 74 条）：取自动作日志的
            # worker 诊断；未自报截断的算法恒为 0（不等于未截断，见 RELEASE_NOTES）。
            "decisionTruncated": {
                seat: sum(1 for entry in action_log
                          if entry["seat"] == seat and entry.get("truncated"))
                for seat in _SEATS
            },
            "maxDecisionMs": {
                seat: max((float(entry["decisionMs"]) for entry in action_log
                           if entry["seat"] == seat
                           and isinstance(entry.get("decisionMs"), (int, float))),
                          default=None)
                for seat in _SEATS
            },
        },
        "final": final,
        "derived": _derive_event_stats(collector),
        "timeline": [timeline_by_round[round_number] for round_number in sorted(timeline_by_round)],
        "actions": action_log,
        "events": collector.events,
    }
    return detail


def _play_sequential(worker: EngineWorker, seat_map: dict[str, SideController], args,
                     state: dict[str, Any], collector: EventCollector,
                     action_log: list[dict[str, Any]],
                     timeline_by_round: dict[int, dict[str, Any]],
                     decision_time: dict[str, float],
                     decision_count: dict[str, int]) -> tuple[dict[str, Any], int, bool]:
    """逐人轮流模式：按 currentPlayerId 逐动作执行，null 即 end_turn。"""
    acted = 0
    rounds_timeout = False
    while acted < args.max_actions:
        if state.get("phase") == "game_over":
            break
        round_number = int(state.get("turn", {}).get("roundNumber", 1))
        if round_number > args.max_rounds:
            rounds_timeout = True
            break
        # 同一回合的快照互相覆盖，保留的是该回合最后一次动作后的状态。
        timeline_by_round[round_number] = _state_snapshot(state)
        side = state.get("turn", {}).get("currentPlayerId")
        controller = seat_map.get(side)
        if controller is None:
            raise RuntimeError(f"unknown current player: {side!r}")
        act_started = time.perf_counter()
        action_type, payload, info = controller.act_with_info(state, args.stochastic)
        decision_time[side] += time.perf_counter() - act_started
        decision_count[side] += 1
        if args.verbose:
            print(f"  r{round_number} {controller.short}: {action_type} {payload}")
        action_log.append({
            "seat": side,
            "round": round_number,
            "action": {"type": action_type, **payload},
            **info,
        })
        try:
            state = worker.apply(side, action_type, payload)
        except RuntimeError as exc:
            if getattr(controller, "kind", "model") != "algorithm":
                raise
            # 线上 runner 对算法动作失败的处理是结束整个回合（algorithms/lib/interfaces.mjs），
            # 进程内评估对齐该语义：记录失败动作并改走 end_turn，不中断整批跑测。
            # fallback 标记供动作画像区分「控制器决策」与 runner 补偿动作（不计入动作次数）。
            print(f"  警告：{controller.short} 动作被引擎拒绝（{exc}），按线上语义结束该回合")
            action_log.append({"seat": side, "round": round_number,
                               "action": {"type": "end_turn"}, "kind": "algorithm",
                               "fallback": True, "failed": True, "error": str(exc)})
            state = worker.apply(side, "end_turn", {})
        collector.absorb(state)
        acted += 1
    return state, acted, rounds_timeout


def _play_simultaneous(worker: EngineWorker, seat_map: dict[str, SideController], args,
                       state: dict[str, Any], collector: EventCollector,
                       action_log: list[dict[str, Any]],
                       timeline_by_round: dict[int, dict[str, Any]],
                       decision_time: dict[str, float],
                       decision_count: dict[str, int]) -> tuple[dict[str, Any], int, bool]:
    """同时回合模式：每轮各座位把动作逐个入队，null 即提交；全员提交后引擎统一结算。

    与线上 runner 的语义一致：
    - 动作入队失败（被引擎计划期校验拒绝）不提交计划，记失败动作后继续重选；
    - 行动点用尽或算法主动返回 null 时提交（end_turn = commit），由引擎自动结算；
    - 结算后 plan.committed 清空、roundNumber +1，进入下一轮。
    """
    acted = 0
    rounds_timeout = False
    while acted < args.max_actions:
        if state.get("phase") == "game_over":
            break
        round_number = int(state.get("turn", {}).get("roundNumber", 1))
        if round_number > args.max_rounds:
            rounds_timeout = True
            break
        # 轮初快照与轮内最后一次入队后的快照都会保留，便于回看计划阶段。
        timeline_by_round[round_number] = _state_snapshot(state)
        players = state.get("players") or {}
        turn_order = (state.get("turn") or {}).get("turnOrder") or list(_SEATS)
        active = [seat for seat in turn_order if (players.get(seat) or {}).get("status") == "active"]
        # 引擎只在至少两名存活玩家且全员提交时自动结算；少于两人时交给上层超时兜底。
        if len(active) < 2:
            break
        committed = set((state.get("plan") or {}).get("committed") or [])
        pending = [seat for seat in active if seat not in committed]
        if not pending:
            break
        progressed = False
        for side in pending:
            if state.get("phase") == "game_over" or int((state.get("turn") or {}).get("roundNumber", 1)) != round_number:
                break
            controller = seat_map.get(side)
            if controller is None:
                raise RuntimeError(f"unknown active player: {side!r}")
            budget = int(((state.get("config") or {}).get("balance") or {}).get("actionsPerTurn") or 1)
            queued = 0
            rejected = 0
            committed_ok = False
            while queued <= budget and rejected < 20:
                act_started = time.perf_counter()
                action_type, payload, info = controller.act_with_info(state, args.stochastic)
                decision_time[side] += time.perf_counter() - act_started
                decision_count[side] += 1
                entry = {"seat": side, "round": round_number,
                         "action": {"type": action_type, **payload}, **info}
                action_log.append(entry)
                if args.verbose:
                    print(f"  r{round_number} {controller.short}: {action_type} {payload}")
                if action_type == "end_turn":
                    try:
                        state = worker.apply(side, "end_turn", {})
                        # 提交成功才标记 commit：下游按该字段统计提交次数，
                        # 失败的提交只记 failed/error，不能误计。
                        entry["commit"] = True
                        acted += 1
                        progressed = True
                        committed_ok = True
                        # 全员提交时这一步会触发整轮结算，事件量远大于一次普通动作；
                        # 立即合并，避免只靠下一轮动作快照的事件尾巴而丢事件。
                        collector.absorb(state)
                    except RuntimeError as exc:
                        entry["failed"] = True
                        entry["error"] = str(exc)
                        print(f"  警告：{controller.short} 提交计划失败（{exc}）")
                    break
                try:
                    state = worker.apply(side, action_type, payload)
                    acted += 1
                    queued += 1
                    progressed = True
                    collector.absorb(state)
                    timeline_by_round[round_number] = _state_snapshot(state)
                except RuntimeError as exc:
                    if getattr(controller, "kind", "model") != "algorithm":
                        raise
                    # 被拒动作没有入队、局面未变：继续让算法重选，不能直接 end_turn
                    # （那会把已排队列和剩余行动点一起提交作废）。
                    entry["failed"] = True
                    entry["error"] = str(exc)
                    rejected += 1
                    if queued >= budget:
                        # 队列已满（行动点用尽）时的拒绝说明算法仍想排队，重选无意义：
                        # 直接转兜底提交，避免在 rejected 上限内空转。队列未满的拒绝继续重选。
                        print(f"  警告：{controller.short} 行动点已用尽仍尝试排队（{exc}），按已排队列提交")
                        break
                    print(f"  警告：{controller.short} 动作被引擎拒绝（{exc}），继续重选")
                    continue
                if state.get("phase") == "game_over" or int((state.get("turn") or {}).get("roundNumber", 1)) != round_number:
                    break
            if state.get("phase") == "game_over" or int((state.get("turn") or {}).get("roundNumber", 1)) != round_number:
                break
            if not committed_ok:
                # 行动点/重选上限兜底：按已排队列提交，保证本轮能推进。
                try:
                    state = worker.apply(side, "end_turn", {})
                    acted += 1
                    progressed = True
                    collector.absorb(state)
                except RuntimeError as exc:
                    print(f"  警告：{controller.short} 兜底提交计划失败（{exc}）")
                    break
        if not progressed:
            break
    return state, acted, rounds_timeout


def play_one_game(worker: EngineWorker, seat_map: dict[str, SideController], args,
                  game_index: int) -> tuple[str | None, int, int, dict[str, Any]]:
    """跑完一局，返回 (winner, acted, rounds, detail)；detail 为该局完整明细。"""
    started_at = time.perf_counter()
    labels = [controller.label for controller in seat_map.values()]
    for seat, controller in seat_map.items():
        if getattr(controller, "kind", "model") == "algorithm":
            controller.decision_seed_base = decision_seed_base(
                args.seed_prefix, labels, game_index, seat)
    command = reset_command(args, game_index)
    map_seed = (command.get("random") or {}).get("seed")
    collector = EventCollector()
    state = worker.call(command)
    collector.seed_ownership(state)
    collector.absorb(state)

    timeline_by_round: dict[int, dict[str, Any]] = {}
    action_log: list[dict[str, Any]] = []
    decision_time: dict[str, float] = {seat: 0.0 for seat in _SEATS}
    decision_count: dict[str, int] = {seat: 0 for seat in _SEATS}
    # 现有 RL 模型只覆盖顺序模式：任何非顺序模式（含逐动作的歼灭与计划队列的歼灭+同时）
    # 都不接受模型座位，避免把标准动作空间套到别的规则上。
    mode = (state.get("config") or {}).get("mode", "standard")
    if mode != "standard" and any(
        getattr(controller, "kind", "model") == "model" for controller in seat_map.values()
    ):
        raise RuntimeError(
            f"map {args.map_id!r} uses {mode} mode; RL models currently support standard mode only"
        )
    if _is_plan_mode(state):
        state, acted, rounds_timeout = _play_simultaneous(
            worker, seat_map, args, state, collector, action_log, timeline_by_round,
            decision_time, decision_count)
    else:
        state, acted, rounds_timeout = _play_sequential(
            worker, seat_map, args, state, collector, action_log, timeline_by_round,
            decision_time, decision_count)
    timeline_by_round[int((state.get("turn") or {}).get("roundNumber", 1))] = _state_snapshot(state)
    detail = _build_detail(args, seat_map, state, action_log, timeline_by_round,
                           collector, started_at, game_index, map_seed, rounds_timeout,
                           decision_time, decision_count, combat_seed=command.get("gameSeed"))
    return state.get("winner"), acted, detail["summary"]["rounds"], detail


def warn_if_model_eval_disabled(map_id: str, specs: dict[str, str]) -> None:
    """地图声明 ``modelEval: false`` 且本局含模型座位时给出提示。

    竞技场跑批（round_robin.py）会直接跳过这些「图 × 模型」批次；单局 CLI 仍允许跑，
    但结果只作研究参考——这类图按当前模型的能力打不出胜负。
    """
    if all(spec.startswith("algo:") for spec in specs.values()):
        return
    try:
        config = json.loads((_PROJECT_ROOT / "maps" / f"{map_id}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    if not isinstance(config, dict) or config.get("modelEval") is not False:
        return
    note = str(config.get("modelEvalNote") or "").strip() or "该地图未开放模型评估"
    print(f"[警告] 地图 {map_id} 未开放模型评估（{note}）；"
          f"本局仅作研究参考，竞技场跑批会跳过含模型的批次。")


def main():
    global _SEATS
    # Windows 控制台默认 GBK，统一改用 UTF-8 输出避免乱码。
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    args = parse_args()
    schedule_doc: dict[str, Any] = {}
    if args.schedule_file:
        schedule_doc = json.loads(Path(args.schedule_file).read_text(encoding="utf-8"))
        if schedule_doc.get("playerCount") != 3 or not isinstance(schedule_doc.get("games"), list):
            raise ValueError("三人 schedule-file 必须包含 playerCount=3 与 games 数组")
    args.schedule_by_index = {
        int(game["gameIndex"]): game for game in schedule_doc.get("games", [])
    }
    args.rules_version = schedule_doc.get("rulesVersion")
    if args.schedule_file or args.player_c:
        _SEATS = ("player_a", "player_b", "player_c")
    spec_a = args.player_a or args.model_a
    spec_b = args.player_b or args.model_b
    spec_c = args.player_c
    if not spec_a or not spec_b or (len(_SEATS) == 3 and not spec_c):
        print("错误：需为每个座位提供参与者："
              "--player-a/--player-b（三人另需 --player-c；规格为 zip 或 algo:<name>）。",
              file=sys.stderr)
        return 2
    if len(_SEATS) == 3 and any(not spec.startswith("algo:") for spec in (spec_a, spec_b, spec_c)):
        print("错误：三人竞技场当前仅支持内置算法，现有 RL 模型不能参评。", file=sys.stderr)
        return 2
    name_a = args.name_a or default_display_name(spec_a)
    name_b = args.name_b or default_display_name(spec_b)
    name_c = args.name_c or default_display_name(spec_c) if spec_c else None
    participant_names = [name for name in (name_a, name_b, name_c) if name]
    if len(set(participant_names)) != len(participant_names):
        print("错误：同一阵容不能由同一参与者重复占座。", file=sys.stderr)
        return 2
    if args.mode and random_mode_for_map(args.map_id) not in (None, args.mode):
        # 随机图的模式由虚拟 id 决定：另传 --mode 只会让批次「看起来」在别的规则下跑。
        print(f"错误：随机图 {args.map_id} 的模式由 id 决定，不能用 --mode {args.mode} 改写。",
              file=sys.stderr)
        return 2
    if args.skip_games < 0:
        print("错误：--skip-games 必须是非负整数。", file=sys.stderr)
        return 2
    names = {"player_a": name_a, "player_b": name_b}
    specs = {"player_a": spec_a, "player_b": spec_b}
    if len(_SEATS) == 3:
        names["player_c"] = name_c
        specs["player_c"] = spec_c
    warn_if_model_eval_disabled(args.map_id, specs)

    details_dir = None if args.no_details else Path(args.details_dir)
    batch_id = f"{args.seed_prefix}-{time.strftime('%Y%m%d_%H%M%S')}-{os.getpid()}"
    writer = DetailWriter(details_dir, batch_id)
    detail_path = writer.display_path()
    if detail_path:
        print(f"明细输出：{detail_path}")

    workers = [EngineWorker()]
    try:
        controllers = {side: make_controller(names[side], specs[side], side, args, workers[0])
                       for side in _SEATS}
        # 双人换座的基准座次（显示名, 规格）：偶数局交换，见循环内。
        opening = {"player_a": (names["player_a"], specs["player_a"]),
                   "player_b": (names["player_b"], specs["player_b"])}
        tally: dict[str, int] = {name: 0 for name in participant_names}
        tally["draw"] = 0
        records: list[dict[str, Any]] = []
        if args.stats_file:
            stats_file = Path(args.stats_file)
            stats_file.parent.mkdir(parents=True, exist_ok=True)
        else:
            stats_file = None
        run_started = time.monotonic()
        last_profile: tuple | None = None
        spec_by_name = {names[seat]: specs[seat] for seat in _SEATS}
        # 三人批按 manifest 的待跑片段编号；双人批缺省 1..games，续跑时接在已入档的局之后。
        game_indexes = (list(args.schedule_by_index) if args.schedule_file
                        else planned_game_indexes(args.games, args.skip_games))
        if args.schedule_file:
            args.games = len(game_indexes)

        for game_position, game_index in enumerate(game_indexes, start=1):
            schedule = args.schedule_by_index.get(game_index)
            if schedule:
                seat_names = schedule.get("seatOrder")
                if not isinstance(seat_names, list) or set(seat_names) != set(participant_names):
                    raise ValueError(f"第 {game_index} 局 seatOrder 不是当前阵容的排列")
                names = dict(zip(_SEATS, seat_names))
                controllers = {
                    seat: make_controller(names[seat], spec_by_name[names[seat]], seat, args, workers[0])
                    for seat in _SEATS
                }
            elif args.swap_sides and game_index > 1:
                # 交换座位：重建控制器以匹配新的 owner 视角。
                # 规格取自开局座次、换座与否只看局号奇偶（偶数局交换），不从「上一局」翻转：
                # 上一次重建后控制器的 label 已与初始 names 相反，按 names[side] 取会让第 3 局
                # 起座位反复失效（v2.5.0 验收时踩到）；而按局号决定后，续跑（--skip-games）
                # 接上的对局与不中断的整批逐局一致。
                swapped = game_index % 2 == 0
                controllers = {
                    "player_a": make_controller(*opening["player_b" if swapped else "player_a"], "player_a", args, workers[0]),
                    "player_b": make_controller(*opening["player_a" if swapped else "player_b"], "player_b", args, workers[0]),
                }
                names = {"player_a": controllers["player_a"].label, "player_b": controllers["player_b"].label}
            for controller in controllers.values():
                controller.reset_for_game()

            print(f"— 第 {game_position}/{args.games} 局（"
                  + " vs ".join(controllers[seat].short for seat in _SEATS) + "）")
            winner, acted, rounds, detail = play_one_game(workers[0], controllers, args, game_index)
            last_profile = profile_key(detail["meta"]["evalProfile"])
            seats = {seat: controller.label for seat, controller in controllers.items()}
            writer.append(detail)
            end_reason = detail["summary"]["endReason"]
            final_scores = {seat: (detail["final"]["scores"].get(seat) or {}).get("total")
                            for seat in _SEATS}
            if winner in (None, "draw"):
                tally["draw"] += 1
                winner_label = "draw"
                result = "平局（达到回合/动作上限）"
            else:
                winner_name = names.get(winner, winner)
                tally[winner_name] = tally.get(winner_name, 0) + 1
                winner_label = winner_name
                result = f"胜者：{winner_name}"
            record = {
                "ts": time.strftime("%Y-%m-%d %H:%M:%S"),
                "map": args.map_id,
                # 4.1.1 起地图可声明多模式：记录实际对局模式，榜单归榜不再只靠 mapId 推导。
                "mode": detail["meta"]["mode"],
                "players": seats,
                "winner": winner_label,
                "playerCount": len(seats),
                # 评估口径档案（审计第 72 条）：round_robin 计数键纳入此档案，
                # 旧口径记录不占新名额。rulesVersion 同步填档案值（双人不再为空）。
                "evalProfile": detail["meta"]["evalProfile"],
                "rulesVersion": detail["meta"]["rulesVersion"],
                # 并发与墙钟截断（审计第 74 条）：jobs 为编排器并行批次数，
                # decisionTruncated 为各座位自报截断的 decide 次数。
                "jobs": detail["meta"]["jobs"],
                "decisionTruncated": detail["summary"]["decisionTruncated"],
                "rankGroups": detail["final"]["rankGroups"],
                "manifestHash": schedule.get("manifestHash") if schedule else None,
                "schedule": schedule,
                "rounds": rounds,
                "endReason": end_reason,
                "scores": final_scores,
                "actions": detail["summary"]["actions"],
                # 摘要行只保留榜单与统计必需的紧凑字段。裁决 7 分项、动作类型分布、
                # 控制点易手、policy 信号等玩法明细，由 generateArenaStats 从 detail
                # 一次性派生进 arena-stats.json 快照，不在入 git 的 matches.jsonl 重复存
                # （2026-10-30 体积治理：这些字段曾让单行涨到 2.5–4.5 KB）。
                # 摘要行自带双方 derived 统计（部署/伤害/占点等），弱点分析不必打开原始明细；
                # 明细文件本身 gitignored，仅本地留存（2026-09-08）。
                "derived": detail["derived"],
                "durationSec": detail["meta"]["durationSec"],
                "decisionSec": detail["summary"]["decisionTimeSec"],
                "decisionCount": detail["summary"]["decisionCount"],
                "seed": detail["meta"]["mapSeed"],
                "detailFile": detail_path,
                # 批内局号：静态图 mapSeed 为 null，聚合端靠 (detailFile, gameIndex)
                # 定位本地明细、派生玩法统计（2026-10-30）。
                "gameIndex": detail["meta"]["gameIndex"],
            }
            records.append(record)
            print(f"  结果：{result}（{rounds} 回合 / {acted} 动作 / {end_reason}）")
            # 每局完成立即入库（原为整批结束后一次性追加）：跑批中断时已完成对局
            # 仍在累积文件里、断点续跑只补差额；编排器也能按行透传逐局进度。
            if stats_file is not None:
                append_jsonl(stats_file, record)
            print(f"{GAME_PROGRESS_PREFIX}第 {game_position}/{args.games} 局完成"
                  f"（{detail['meta']['durationSec']:.0f}s，"
                  f"累计 {format_duration(time.monotonic() - run_started)}）", flush=True)

        print("\n===== 总结（本次运行）=====")
        for name in (*participant_names, "draw"):
            print(f"{name}: {tally.get(name, 0)}")
        print("分座位（本次运行）：")
        for line in seat_breakdown(records):
            print(line)

        if stats_file is not None:
            cumulative = load_stats(stats_file, set(participant_names), args.map_id,
                                    last_profile)
            print(f"\n===== 累计统计（{stats_file.name}，{len(cumulative)} 局）=====")
            for line in seat_breakdown(cumulative):
                print(line)
    finally:
        for worker in workers:
            worker.close()


if __name__ == "__main__":
    main()
