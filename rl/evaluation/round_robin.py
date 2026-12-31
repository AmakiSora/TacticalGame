"""AI 竞技场 round-robin 批量对战编排器（模型 × 模型 / 模型 × 算法 / 算法 × 算法）。

自动发现 rl/models/ 下的可对战模型与 algorithms/registry.mjs 注册的内置算法，
两两 × 指定地图批量互打，结果累积到单个 JSONL，
供 script/generateArenaLeaderboard.mjs 评分与竞技场页面使用。

- 断点续跑：按（参与者对, 地图, evalProfile）统计 JSONL 已有局数，只补差额；
  未跑完的批次从已入档的局之后接着编号（--skip-games），不重放已有对局；
  evalProfile（mode/rulesVersion/engineVersion/playerCount，见 eval_profile.py）
  与当前口径不一致的旧记录不占新名额（审计第 72 条），规则/引擎升版后自动重跑；
- 每局完成即写入累积 JSONL（中断只丢进行中的一局），逐局进度行经 ``进度|`` 前缀
  实时透传到控制台，批次完成行与剩余耗时预估按各批预估单独计算；
- 种子盐：显式 --salt 优先；留空沿用同模式同人数最近一条记录的 seedSalt（默认
  同参数重跑即可断点续跑），没有历史记录才生成时间戳+随机 hex；要另开新一批抽样
  或重跑 random 图换新地图，须显式传新的 --salt；
- 复用 rl/evaluation/evaluate_cross.py 子进程，原样保留其跨版本编码路由与配对换座逻辑；
- 算法参与者的名字以 ``algo_`` 前缀 + 版本写入 matches.jsonl（如 algo_threat@v1），
  传参规格为 ``algo:<name>@<version>``（版本取 registry.mjs 的当前标注，保证
  算法升版后历史对局仍归属旧版本 id）；--algorithms none 可退回纯模型循环赛；
- 地图模式：缺省（``--mode auto``）从 maps/<id>.json 的 ``mode`` 字段推断，同一批只能跑
  同一默认模式；多模式图（声明了 ``supportedModes``）用显式 ``--mode`` 选择变体，如
  trench-run 的 royale、dual-lanes 的 simultaneous——显式指定时整批地图都必须支持该模式，
  默认模式不同的图可以同批。四种模式的虚拟随机图 id 固定为顺序 ``random``、歼灭
  ``random-annihilation``、同时 ``random-simultaneous``、歼灭+同时 ``random-royale``
  （与 ``src/config/randomMap.ts`` 的 ``RANDOM_MAP_MODES`` 同表），模式由 id 决定；
  迷雾没有随机图，只有 fog-harbor / fog-paths / fog-crossing 与多模式图的 fog 变体。
  五种模式均已接入：standard / annihilation 逐动作执行（歼灭的炮火缩圈与淘汰由引擎在
  轮界结算），simultaneous / royale / fog 走计划入队与统一结算。模式内只纳入注册表
  ``ALGORITHM_META.modes`` 声明该模式的算法；RL 模型仅支持顺序模式，不参与其他模式跑批
  （fog 图另设 ``modelEval: false``）。迷雾自 4.2.0 起进入竞技场：local-worker 的 decide
  通道在 fog 局按座位做服务端投影（与线上 GET 状态同一函数），算法只拿本人视角；
  编排器读的 apply/state 快照仍是全量。歼灭已有 random-annihilation、shrinkroll、vortex、
  crucible、sovereign 五个条目，同时回合已有 random-sim、dest-prob、kriegspiel、matrix-eq、
  prism、tempo、tempo-weave、horizon 八个条目，歼灭+同时已有 random-royale、apex 等条目，
  迷雾+同时已有 random-fog、fog-scout、sonar、veiled-objective、fog-weaver、mistgambit、
  penumbra 七个条目（penumbra 声明 [2, 3, 6]，其余 [2, 3]），2 人与 3 人批均可组批。
- 三人（``--player-count 3``）：每阵容 × 每图固定 3 座位轮换 × 2 先手 = 6 局一个
  superblock，按模式分规则版本（standard-3p-v1 / annihilation-3p-v1 /
  simultaneous-3p-v1 / royale-3p-v1 / fog-3p-v1）各成独立分榜；不参评 RL 模型，只跑注册表
  声明 ``playerCounts`` 含 3 的算法。三人局需要每张图都有三人布局，缺省地图池是顺序模式
  双人图，须显式给图（如歼灭的 artillery-zone、同时的 standoff、歼灭+同时的
  snowflake、迷雾的 fog-crossing）。

用法示例：

    # 全量顺序模式（模型+算法两两 × 5 图 × 24 局，可分批跑）
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py

    # 先跑随机图池
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py --maps random

    # 同时回合（仅内置算法；两张同时模式地图）
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py \
        --maps standoff,molten-throne --games 24

    # 三人歼灭（六局一个 superblock；仅 artillery-zone 与随机歼灭图有三人布局）
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py --player-count 3 \
        --maps artillery-zone,random-annihilation --games 12

    # 三人同时回合（仅 standoff 与随机同时回合图有三人布局）
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py --player-count 3 \
        --mode simultaneous --maps standoff,random-simultaneous --games 36

    # 三人歼灭+同时（仅 snowflake 与随机歼灭+同时图有三人布局）
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py --player-count 3 \
        --mode royale --maps snowflake,random-royale --games 36

    # 多模式图的变体（trench-run 默认是顺序歼灭；显式 --mode 跑它的歼灭+同时变体）
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py \
        --mode royale --maps trench-run,snowflake --games 24

    # 迷雾+同时（仅内置算法，算法只拿本人座位的投影视角；2 人图：fog-harbor / fog-paths 与 trench-run fog 变体）
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py \
        --mode fog --maps fog-harbor,fog-paths,trench-run --games 24

    # 迷雾+同时三人（fog-crossing 与 standoff fog 变体有三人布局；4.2.2 起已有 ≥ 3 个支持 3 人的 fog 算法可组批）
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py --player-count 3 \
        --mode fog --maps fog-crossing --games 6

    # 冒烟测试
    rl/.venv/Scripts/python.exe rl/evaluation/round_robin.py --maps default \
        --models v2.7.0 --algorithms greedy,threat --games 2

完成后运行 ``npm run arena-leaderboard`` 刷新排行榜数据。
"""

from __future__ import annotations

import argparse
import hashlib
import itertools
import json
import re
import secrets
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

# 支持 ``python -m rl.evaluation.round_robin``：模块方式启动时 sys.path[0] 是项目根，
# 需要先把 rl 下的代码目录挂上来，才能导入扁平的 mode_rules / env 等模块。
_RL_ROOT = Path(__file__).resolve().parent.parent
for _sub in ("envs", "runners", "training", "evaluation"):
    _p = str(_RL_ROOT / _sub)
    if _p not in sys.path:
        sys.path.insert(0, _p)

from eval_profile import build_eval_profile, current_profile_key, profile_key, record_profile_key
from mode_rules import MODE_RULESETS, is_plan_mode, rules_key

MODEL_RE = re.compile(r"^hex_ppo_(v\d+\.\d+\.\d+)_")
# v1.0.0 为 512 动作旧格式，evaluate_cross.py 无法在进程内互打。
EXCLUDED_VERSIONS = {"v1.0.0"}
DEFAULT_MAPS = "random,default,breach,danger-close,dual-lanes"
DEFAULT_STATS_FILE = Path("arena/matches.jsonl")
# 评估链路已接入的模式：standard / annihilation 走逐动作执行（歼灭在轮界由引擎结算
# 炮火伤害与淘汰），simultaneous / royale / fog 走计划入队/提交；RL 模型只覆盖 standard。
# 迷雾（fog）是同时回合骨架 × 视野迷雾：4.2.0 起进入竞技场，算法对算法照跑；
# 保密由 local-worker 的 decide 通道保证（fog 局按座位做服务端投影），本脚本不做投影。
SUPPORTED_EVAL_MODES = ("standard", "simultaneous", "annihilation", "royale", "fog")
# 计划队列按 turn=simultaneous 轴判断；PLAN_MODES 与 PLAN_RULE_KEYS 由规则表同一轴推出，恒为同一组模式
# （fog 也是计划回合，与 simultaneous / royale 走同一条计划循环）。
PLAN_MODES = tuple(mode for mode, rules in MODE_RULESETS.items() if rules["turn"] == "simultaneous")
PLAN_RULE_KEYS = {rules_key(mode) for mode in PLAN_MODES}
# 虚拟随机图 id → 模式。一张随机图只能属于一种规则，故四种模式各有一个 id；
# standard 沿用历史的 ``random``（存量 matches.jsonl 全是它）。
# 与 src/config/randomMap.ts 的 RANDOM_MAP_MODES、evaluate_cross.RANDOM_MAP_MODES
# 以及 generateArenaLeaderboard.loadMapModes 同表，四处必须一起改。
RANDOM_MAP_MODES = {
    "standard": "random",
    "annihilation": "random-annihilation",
    "simultaneous": "random-simultaneous",
    "royale": "random-royale",
}
# 模型批次的固定开销（torch 导入 + tsx worker 启动 + 模型加载）与单局耗时；
# 纯算法批次不加载模型，开销低一档。单局耗时优先用累积历史均速，缺历史时按
# 模式兜底：计划队列模式单局远慢于逐动作模式且地图间差异大（实测对峙之地 ~6s/局、
# 雾杉疏林重算法对 ~160s/局），兜底值取偏保守的中间量。
TASK_OVERHEAD_SEC_MODEL = 15
SEC_PER_GAME_MODEL = 3.5
TASK_OVERHEAD_SEC_ALGO = 6
SEC_PER_GAME_ALGO_SEQUENTIAL = 1.0
SEC_PER_GAME_ALGO_PLAN = 20.0
# evaluate_cross.py 每局完成的进度行前缀：实时透传到评估控制台，其余输出仅在
# 批次失败时回显尾部。字面量与前者保持一致（脚本间不经 import 共享）。
GAME_PROGRESS_PREFIX = "进度|"
# 三人竞技场按模式分规则版本：轮换/先手口径相同，但玩法规则不同即不可同池评分，
# 榜单再按 rulesVersion 拆 division。新增三人模式时在此登记。
THREE_PLAYER_RULES_VERSIONS = {
    "standard": "standard-3p-v1",
    "annihilation": "annihilation-3p-v1",
    "simultaneous": "simultaneous-3p-v1",
    "royale": "royale-3p-v1",
    "fog": "fog-3p-v1",
}
# 真正参与分榜的是规则轴；值保留历史 id，已有 manifest 与 matches.jsonl 无需迁移。
THREE_PLAYER_RULES_VERSIONS_BY_KEY = {
    rules_key(mode): version for mode, version in THREE_PLAYER_RULES_VERSIONS.items()
}
# 已接入三人跑批的模式。RL 模型是单对手观测编码，三人一律不含模型。
THREE_PLAYER_MODES = tuple(THREE_PLAYER_RULES_VERSIONS)
# 缺省（standard）规则版本；既有引用与历史 manifest 都指向它。
THREE_PLAYER_RULES_VERSION = THREE_PLAYER_RULES_VERSIONS["standard"]
# 三人批次单局耗时兜底（秒）：三人局轮换比双人更多停顿，逐动作模式按双人 1.5 倍估，
# 计划队列模式（同时回合）直接用远高的计划档再留余量——三人同时回合单局实测
# 6s（轻量阵容）到数十秒（kriegspiel/matrix-eq 重搜索）不等，三人逃杀还要叠加缩圈与
# 淘汰，取保守值只影响进度估算。
THREE_PLAYER_COST_PER_GAME = {
    mode: (SEC_PER_GAME_ALGO_PLAN if is_plan_mode(mode)
           else SEC_PER_GAME_ALGO_SEQUENTIAL) * 1.5
    for mode in THREE_PLAYER_MODES
}


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--maps", default=DEFAULT_MAPS,
                        help=f"逗号分隔地图池（默认 {DEFAULT_MAPS}）")
    parser.add_argument("--mode", choices=("auto",) + SUPPORTED_EVAL_MODES, default="auto",
                        help="对局模式（默认 auto：按所选地图的默认 mode 字段推断，同一批不能混模式；"
                             "显式指定时整批地图都按该模式跑，多模式图取对应变体，如 trench-run 的 royale）")
    parser.add_argument("--games", type=int, default=24,
                        help="每对参与者 × 地图的目标总局数（含已跑局数，默认 24）")
    parser.add_argument("--player-count", type=int, choices=(2, 3), default=2,
                        help="参赛人数；三人仅 standard / annihilation / simultaneous / royale / fog "
                             "内置算法，每阵容局数必须为 6 的倍数")
    parser.add_argument("--stats-file", default=None,
                        help=f"累积 JSONL 路径（默认 {DEFAULT_STATS_FILE}）")
    parser.add_argument("--salt", default=None,
                        help="种子盐（留空=沿用该模式同人数上次种子盐，无历史记录才生成时间戳+随机 hex；"
                             "要另开新一批/重跑 random 图换新图需显式给新盐）")
    parser.add_argument("--jobs", type=int, default=1,
                        help="并行任务数（默认 1；每个任务独立 python+引擎进程，建议 ≤ 物理核数-2）")
    parser.add_argument("--device", default="auto", help="torch 设备：auto / cuda / cpu")
    parser.add_argument("--models", default=None,
                        help="逗号分隔的文件名子串过滤，只评测匹配的模型（冒烟测试用）；"
                             "none=不带模型，只跑算法对算法")
    parser.add_argument("--algorithms", default=None,
                        help="逗号分隔算法名（缺省=当前模式全部注册算法；none=不带算法，纯模型循环赛）")
    parser.add_argument("--policy-stats", action="store_true",
                        help="透传给 evaluate_cross：每步额外记录价值估计/策略熵，跑批耗时约翻倍")
    parser.add_argument("--dry-run", action="store_true", help="只打印任务计划，不实际对战")
    return parser.parse_args()


def resolve_python(root: Path) -> str:
    for candidate in (
        root / "rl" / ".venv" / "Scripts" / "python.exe",
        root / "rl" / ".venv" / "bin" / "python",
    ):
        if candidate.exists():
            return str(candidate)
    return sys.executable


def discover_models(models_dir: Path) -> tuple[list[Path], list[Path]]:
    """返回 (可对战模型, 旧格式排除的模型)，均按文件名排序。"""
    included, excluded = [], []
    for path in sorted(models_dir.glob("*.zip")):
        match = MODEL_RE.match(path.name)
        if not match or match.group(1) in EXCLUDED_VERSIONS:
            excluded.append(path)
        else:
            included.append(path)
    return included, excluded


def load_map_modes(root: Path) -> dict[str, str]:
    """读取 maps/*.json 的 mode 字段；缺省字段按 standard。

    四种虚拟随机图固定映射到各自模式（``RANDOM_MAP_MODES``），这样
    ``--maps random-annihilation`` 能被解析成歼灭批次，而 ``--maps random``
    仍只表示顺序模式。迷雾没有随机图，fog-harbor 等静态图按自身 mode 登记为 fog。
    """
    modes = {map_id: mode for mode, map_id in RANDOM_MAP_MODES.items()}
    for path in sorted((root / "maps").glob("*.json")):
        try:
            config = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ValueError(f"无法读取地图 {path.name}：{exc}") from exc
        mode = config.get("mode") if isinstance(config, dict) else None
        modes[path.stem] = mode if isinstance(mode, str) and mode else "standard"
    return modes


def load_map_mode_matrix(root: Path) -> dict[str, set[str]]:
    """每张地图可评估的模式集合：虚拟随机图只有自身模式；静态图取 ``supportedModes``。

    没写 ``supportedModes`` 的单模式图等价于 ``[mode]``；声明表总会包含默认模式
    （loader 的硬约束），这里仍补上，坏文件不至于让默认模式凭空消失。
    """
    matrix: dict[str, set[str]] = {map_id: {mode} for mode, map_id in RANDOM_MAP_MODES.items()}
    for path in sorted((root / "maps").glob("*.json")):
        try:
            config = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise ValueError(f"无法读取地图 {path.name}：{exc}") from exc
        default = config.get("mode") if isinstance(config, dict) else None
        default = default if isinstance(default, str) and default else "standard"
        declared = config.get("supportedModes") if isinstance(config, dict) else None
        modes = {mode for mode in declared if isinstance(mode, str) and mode} \
            if isinstance(declared, list) else set()
        matrix[path.stem] = modes | {default}
    return matrix


def describe_modes(modes: set[str]) -> str:
    """模式集合的可读列表：按评估接入顺序排列，未接入的排在最后。"""
    def rank(mode: str) -> tuple[int, str]:
        return (SUPPORTED_EVAL_MODES.index(mode) if mode in SUPPORTED_EVAL_MODES
                else len(SUPPORTED_EVAL_MODES), mode)
    return " / ".join(sorted(modes, key=rank))


def resolve_mode(root: Path, maps: list[str], requested: str) -> str:
    """把地图池解析成唯一对局模式；混模式/未知地图/未接入模式一律拒绝。

    ``requested == "auto"``：整批按各图默认模式推断，默认模式必须一致。
    显式 ``requested``：整批都按该模式跑——单模式图必须就是它，多模式图取对应变体
    （如 ``trench-run`` 的 royale），默认模式不同的图因此可以同批。
    """
    if not maps:
        raise ValueError("地图池不能为空")
    map_modes = load_map_modes(root)
    unknown = [map_id for map_id in maps if map_id not in map_modes]
    if unknown:
        raise ValueError(f"未知地图：{', '.join(unknown)}")
    if requested != "auto":
        if requested not in SUPPORTED_EVAL_MODES:
            raise ValueError(f"地图模式 {requested} 尚未接入评估跑批（当前支持 {' / '.join(SUPPORTED_EVAL_MODES)}）")
        matrix = load_map_mode_matrix(root)
        mismatched = [map_id for map_id in maps if requested not in matrix[map_id]]
        if mismatched:
            detail = "、".join(f"{map_id}（支持 {describe_modes(matrix[map_id])}）" for map_id in mismatched)
            raise ValueError(f"--mode {requested} 与地图模式不一致：{detail}")
        return requested
    modes = {map_modes[map_id] for map_id in maps}
    if len(modes) != 1:
        detail = "、".join(f"{map_id}={map_modes[map_id]}" for map_id in maps)
        raise ValueError(f"同一批只能跑同一模式，不能混合：{detail}")
    mode = modes.pop()
    if mode not in SUPPORTED_EVAL_MODES:
        raise ValueError(f"地图模式 {mode} 尚未接入评估跑批（当前支持 {' / '.join(SUPPORTED_EVAL_MODES)}）")
    return mode


def variant_maps(root: Path, maps: list[str], mode: str) -> set[str]:
    """批次里「按非默认模式跑」的地图：它们需要把 ``--mode`` 传给 evaluate_cross。

    随机图与默认模式就是本批模式的静态图都不在其中，命令行与历史逐字一致。
    """
    map_modes = load_map_modes(root)
    return {map_id for map_id in maps if map_modes[map_id] != mode}


def discover_algorithms(root: Path, mode: str = "standard", player_count: int = 2) -> list[tuple[str, str]]:
    """读取 algorithms/registry.mjs 的注册算法及当前版本（经 node，避免手工维护第二份名单）。

    返回 (注册名, 版本) 对，两者拼成竞技场参与者 id ``algo_<注册名>@<版本>``。
    只发现支持当前地图模式的算法（注册表 ALGORITHM_META.modes 是唯一口径）；
    不同模式不能混用算法。
    """
    registry_url = (root / "algorithms" / "registry.mjs").as_posix()
    mode_literal = json.dumps(mode)
    count_literal = json.dumps(player_count)
    script = (f"import('file:///{registry_url}').then(r => console.log("
              f"r.listAlgorithmInfo().filter(i => r.algorithmSupportsRules(i.name, {mode_literal})"
              f" && (i.playerCounts || [2]).includes({count_literal}))"
              ".map(i => i.name + '@' + i.version).join(',')))")
    result = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=str(root), capture_output=True, text=True,
        encoding="utf-8", errors="replace",
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip() or f"node exit {result.returncode}")
    pairs: list[tuple[str, str]] = []
    for token in result.stdout.strip().split(","):
        token = token.strip()
        if not token:
            continue
        name, _, version = token.partition("@")
        pairs.append((name, version or "v1"))
    return pairs


def resolve_algorithms(root: Path, raw: str | None, mode: str = "standard",
                       player_count: int = 2) -> tuple[list[tuple[str, str]], str | None]:
    """把 --algorithms 参数解析成 (注册名, 版本) 清单；node 不可用时降级为空清单并给出警告。"""
    if raw is not None and raw.strip().lower() in ("none", "off", ""):
        return [], None
    try:
        registered = discover_algorithms(root, mode, player_count)
    except (OSError, RuntimeError) as exc:
        return [], f"无法读取算法注册表（node 不可用？）：{exc}；本轮不带算法参与者。"
    if raw is None:
        return registered, None
    needles = [n.strip() for n in raw.split(",") if n.strip()]
    names = [name for name, _ in registered]
    unknown = [n for n in needles if n not in names]
    if unknown:
        raise ValueError(f"未注册的算法：{', '.join(unknown)}（可选：{', '.join(names)}）")
    return [pair for pair in registered if pair[0] in needles], None


def apply_model_filter(included: list[Path], excluded: list[Path],
                       raw: str | None) -> tuple[list[Path], list[Path]]:
    """解析 ``--models``：缺省 = 全部模型，``none``/``off`` = 不带模型，其余按文件名子串过滤。

    ``none`` 是控制台「只勾算法」时显式传下来的哨兵值：不这样区分的话，空列表会被当成
    「未指定」而把全部模型拉进纯算法跑批。
    """
    if raw is None:
        return included, excluded
    text = raw.strip()
    if not text:
        return included, excluded
    if text.lower() in ("none", "off"):
        return [], []
    needles = [n.strip() for n in text.split(",") if n.strip()]
    return ([model for model in included if any(n in model.name for n in needles)],
            [model for model in excluded if any(n in model.name for n in needles)])


def load_model_eval_policy(root: Path, maps: list[str]) -> dict[str, str]:
    """读取地图里的 ``modelEval: false`` 声明，返回「不跑含模型批次」的地图 → 说明。

    只在图层面拦：这些图纸跑算法对算法。随机图 id（``random`` / ``random-*``）没有静态配置，
    视为开放；地图文件缺失或损坏时不在此处报错，交给写批阶段的地图校验兜底。
    """
    disabled: dict[str, str] = {}
    for map_id in maps:
        try:
            config = json.loads((root / "maps" / f"{map_id}.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(config, dict) and config.get("modelEval") is False:
            note = str(config.get("modelEvalNote") or "").strip()
            disabled[map_id] = note or "该地图未开放模型评估"
    return disabled


def describe_model_skips(model_skipped: dict[str, int], disabled_maps: dict[str, str]) -> str:
    """把「跳过图 → 批数」写成一行可读说明（图名 + 原因；批数由调用方的总数承担）。"""
    return "、".join(
        f"{map_id}（{disabled_maps.get(map_id, '未开放模型评估')}）"
        for map_id in sorted(model_skipped)
    )


def plan_tasks(ordered: list[tuple[str, str]], maps: list[str], salt: str,
               counts: dict[tuple, int], games_per_pair: int,
               disabled_maps: dict[str, str],
               profile: tuple | None = None) -> tuple[list[dict], int, dict[str, int]]:
    """按「地图 × 参与者对」生成待跑批次。

    返回 ``(批次, 已满足且不补跑的局数, 因地图不评估模型而跳过的批次)``。
    跳过只发生在「该图声明 modelEval: false 且对局至少一方是模型」；算法对算法照跑。
    种子前缀仍按地图下标与参与者下标生成，跳过不会移动其它批次的种子（断点续跑兼容）。
    已有局数只认与 ``profile``（当前 evalProfile 键）一致的记录：同图同对但
    mode/rulesVersion/引擎版本不同的旧局不占名额（审计第 72 条）；profile 为
    None 时不认任何已有记录（fail-closed，全量补跑）。
    """
    tasks: list[dict] = []
    skipped_games = 0
    model_skipped: dict[str, int] = {}
    for map_idx, map_id in enumerate(maps):
        skip_note = disabled_maps.get(map_id)
        for i, j in itertools.combinations(range(len(ordered)), 2):
            spec_a, name_a = ordered[i]
            spec_b, name_b = ordered[j]
            have = counts.get((map_id, name_a, name_b, profile), 0) if profile else 0
            need = max(0, games_per_pair - have)
            if need % 2 == 1:
                need += 1
            if need <= 0:
                skipped_games += have
                continue
            if skip_note and (not spec_a.startswith("algo:") or not spec_b.startswith("algo:")):
                model_skipped[map_id] = model_skipped.get(map_id, 0) + 1
                continue
            tasks.append({
                "spec_a": spec_a, "spec_b": spec_b,
                "name_a": name_a, "name_b": name_b,
                "map": map_id, "games": need,
                # 已入档的局数：同盐续跑时 evaluate_cross 从第 have+1 局接着编号，
                # 否则已入档的对局会按原局号逐局复现、再写一遍。
                "skip": have,
                "seed_prefix": f"rr-{salt}-{map_idx}-{i}-{j}",
            })
    return tasks, skipped_games, model_skipped


def _pair_key(map_id: str, name_a: str, name_b: str,
              profile: tuple | None = None) -> tuple:
    """累积统计的键：地图 + 排序后的参与者显示名 + evalProfile 键。

    座位次序不敏感；profile 隔离不同 mode/rulesVersion/引擎版本的记录
    （审计第 72 条），旧记录的 profile 为 None、自成一桶且永不被当前口径认领。
    """
    first, second = sorted((name_a, name_b))
    return (map_id, first, second, profile)


def count_existing(stats_file: Path) -> tuple[dict[tuple, int], dict[tuple, float]]:
    """按（地图, 参与者 A, 参与者 B, evalProfile 键）统计已累积局数与总耗时（秒）。

    耗时取记录的 durationSec，供耗时预估用；早期无计时的旧局只计局数、不进样本。
    无 evalProfile 的旧记录键尾为 None：只进自己的桶，不占当前口径名额。
    """
    counts: dict[tuple, int] = {}
    durations: dict[tuple, float] = {}
    if not stats_file.exists():
        return counts, durations
    for line in stats_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            record = json.loads(line)
        except ValueError:
            continue
        players = record.get("players")
        if not isinstance(players, dict) or len(players) != 2:
            continue
        names = sorted(str(name) for name in players.values())
        key = (str(record.get("map", "")), names[0], names[1],
               record_profile_key(record))
        counts[key] = counts.get(key, 0) + 1
        duration = record.get("durationSec")
        if isinstance(duration, (int, float)) and duration > 0:
            durations[key] = durations.get(key, 0.0) + float(duration)
    return counts, durations


def last_seed_salt(stats_file: Path, mode: str, player_count: int) -> str | None:
    """同模式、同人数最近一条带 seedSalt 的历史记录；没有匹配返回 None。

    JSONL 按追加顺序写入，后出现的记录覆盖先出现的；旧记录缺少 evalProfile 或
    seedSalt 时忽略。留空 --salt 时用它沿用上次种子盐，保持同口径续跑。
    """
    if not stats_file.exists():
        return None
    latest: str | None = None
    for line in stats_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if not isinstance(record, dict):
            continue
        profile = record.get("evalProfile")
        if not isinstance(profile, dict):
            continue
        if profile.get("mode") != mode or profile.get("playerCount") != player_count:
            continue
        salt = profile.get("seedSalt")
        if isinstance(salt, str) and salt:
            latest = salt
    return latest


def resolve_seed_salt(requested: str | None, last_salt: str | None) -> tuple[str, str]:
    """确定本批种子盐：显式 --salt > 同模式同人数上次种子盐 > 新生成。

    返回 (salt, source)，source 为 explicit / reused / generated，供启动日志说明来源。
    """
    if isinstance(requested, str) and requested:
        return requested, "explicit"
    if isinstance(last_salt, str) and last_salt:
        return last_salt, "reused"
    return f"{time.strftime('%Y%m%d-%H%M%S')}-{secrets.token_hex(2)}", "generated"


def seed_salt_note(source: str) -> str:
    """启动日志里的种子盐来源说明。"""
    if source == "explicit":
        return "显式指定"
    if source == "reused":
        return "未指定，沿用该模式上次种子盐；同参数重跑会跳过已跑满批次，要另开一批请显式传 --salt"
    return "未指定且该模式暂无历史记录，新生成"


def build_command(python: str, script: Path, spec_a: str, spec_b: str,
                  map_id: str, games: int, stats_file: Path, seed_prefix: str,
                  device: str, policy_stats: bool = False, jobs: int = 1,
                  eval_salt: str | None = None, mode: str | None = None,
                  skip_games: int = 0) -> list[str]:
    command = [
        python, str(script),
        "--player-a", spec_a,
        "--player-b", spec_b,
        "--games", str(games),
        "--map", map_id,
        "--swap-sides",
        "--stats-file", str(stats_file),
        "--seed-prefix", seed_prefix,
        "--device", device,
        # 并发数写入每局记录（审计第 74 条）：墙钟截止算法的截断率与 jobs 相关，
        # 不记录就无法事后区分「算法慢」与「机器被并行批次挤占」。
        "--jobs", str(jobs),
    ]
    if policy_stats:
        command.append("--policy-stats")
    if eval_salt:
        command += ["--eval-salt", eval_salt]
    if mode:
        # 多模式图的变体才带 --mode（见 variant_maps）；默认模式不传，命令行保持历史原样。
        command += ["--mode", mode]
    if skip_games:
        # 续跑：前 skip_games 局已入档，本批从下一局号接着跑，不重放已有对局。
        command += ["--skip-games", str(skip_games)]
    return command


def map_supports_player_count(root: Path, map_id: str, player_count: int) -> bool:
    if map_id in RANDOM_MAP_MODES.values():
        return True
    try:
        config = json.loads((root / "maps" / f"{map_id}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    layouts = config.get("layouts")
    if isinstance(layouts, dict) and layouts:
        return str(player_count) in layouts
    declared = config.get("supportedPlayerCounts")
    if isinstance(declared, list) and declared:
        return str(player_count) in {str(count) for count in declared}
    # 旧格式地图没有 layouts：与 loader 的归一化同口径，缺省即 2 人布局。
    return player_count == 2


def _manifest_hash(document: dict) -> str:
    payload = json.dumps(document, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def build_three_player_manifest(ordered: list[tuple[str, str]], map_id: str,
                                seed_prefix: str, target_games: int,
                                mode: str = "standard") -> dict:
    """冻结一个阵容 × 地图的全部六局双向轮换 superblock。"""
    if len(ordered) != 3 or target_games <= 0 or target_games % 6:
        raise ValueError("三人 manifest 需要三个不同参与者，且局数为 6 的倍数")
    if mode not in THREE_PLAYER_RULES_VERSIONS:
        raise ValueError(f"三人 manifest 不支持 {mode} 模式（可选："
                         f"{', '.join(THREE_PLAYER_MODES)}）")
    names = [name for _spec, name in ordered]
    if len(set(names)) != 3:
        raise ValueError("三人正式阵容不允许同一参与者重复占座")
    lineup_id = "lineup-" + hashlib.sha256("\0".join(names).encode("utf-8")).hexdigest()[:12]
    document = {
        "schema": 1,
        "mode": mode,
        "playerCount": 3,
        "rulesVersion": THREE_PLAYER_RULES_VERSIONS_BY_KEY[rules_key(mode)],
        "map": map_id,
        "lineup": names,
        "lineupId": lineup_id,
        "seedPrefix": seed_prefix,
        "targetGames": target_games,
        "games": [],
    }
    rotations = ((0, 1, 2), (1, 2, 0), (2, 0, 1))
    for block_index in range(target_games // 6):
        block_seed = f"{seed_prefix}-sb{block_index + 1}"
        superblock_id = f"{lineup_id}:{map_id}:{block_seed}"
        for direction, order in (("forward", (0, 1, 2)), ("reverse", (0, 2, 1))):
            for rotation in rotations:
                seat_order = [names[order[index]] for index in rotation]
                document["games"].append({
                    "gameIndex": len(document["games"]) + 1,
                    "lineupId": lineup_id,
                    "superblockId": superblock_id,
                    "blockId": f"{superblock_id}:{direction}",
                    "direction": direction,
                    "rotation": rotations.index(rotation),
                    "seatOrder": seat_order,
                    "firstSeat": 0,
                    "mapSeed": block_seed if map_id in RANDOM_MAP_MODES.values() else None,
                    "gameSeed": block_seed,
                })
    document["manifestHash"] = _manifest_hash(document)
    for game in document["games"]:
        game["manifestHash"] = document["manifestHash"]
    return document


def count_three_player_existing(stats_file: Path,
                                profile: tuple | None = None) -> dict[tuple, list[dict]]:
    """三人已有记录；传 profile 时只认同口径记录（引擎升版后旧局不占名额）。"""
    records: dict[tuple, list[dict]] = {}
    if not stats_file.exists():
        return records
    for line in stats_file.read_text(encoding="utf-8").splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            continue
        players = record.get("players")
        if record.get("playerCount") != 3 or not isinstance(players, dict) or len(players) != 3:
            continue
        if profile is not None and record_profile_key(record) != profile:
            continue
        names = tuple(sorted(str(name) for name in players.values()))
        key = (str(record.get("map", "")),) + names
        records.setdefault(key, []).append(record)
    return records


def plan_three_player_tasks(ordered: list[tuple[str, str]], maps: list[str], salt: str,
                            existing: dict[tuple, list[dict]], target_games: int,
                            stats_file: Path, mode: str = "standard") -> tuple[list[dict], int]:
    if target_games <= 0 or target_games % 6:
        raise ValueError("三人每阵容 × 地图的目标局数必须为 6 的倍数")
    tasks: list[dict] = []
    skipped_games = 0
    manifest_dir = stats_file.parent / "details" / "manifests"
    manifest_dir.mkdir(parents=True, exist_ok=True)
    for map_index, map_id in enumerate(maps):
        for indices in itertools.combinations(range(len(ordered)), 3):
            trio = [ordered[index] for index in indices]
            names = [name for _spec, name in trio]
            key = (map_id, *sorted(names))
            previous = existing.get(key, [])
            need = max(0, target_games - len(previous))
            if need <= 0:
                skipped_games += len(previous)
                continue
            seed_prefix = f"rr-{salt}-{map_index}-{'-'.join(map(str, indices))}"
            manifest = build_three_player_manifest(trio, map_id, seed_prefix, target_games, mode)
            current = [r for r in previous if r.get("manifestHash") == manifest["manifestHash"]]
            current_indexes = sorted((r.get("schedule") or {}).get("gameIndex") for r in current)
            if current_indexes != list(range(1, len(current) + 1)):
                raise ValueError(f"{map_id} / {', '.join(names)} 的 manifest 续跑记录不是连续前缀")
            if not current and need % 6:
                need += 6 - need % 6
            pending = manifest["games"][len(current):len(current) + need]
            if not pending:
                skipped_games += len(previous)
                continue
            manifest_path = manifest_dir / f"{manifest['manifestHash']}.json"
            serialized = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
            if manifest_path.exists() and manifest_path.read_text(encoding="utf-8") != serialized:
                raise ValueError(f"manifest 文件与待跑计划不一致：{manifest_path}")
            manifest_path.write_text(serialized, encoding="utf-8")
            schedule = {key: value for key, value in manifest.items() if key != "games"}
            schedule["games"] = pending
            schedule_path = manifest_dir / (
                f"{manifest['manifestHash']}.{pending[0]['gameIndex']}-{pending[-1]['gameIndex']}.pending.json")
            schedule_path.write_text(json.dumps(schedule, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            tasks.append({
                "specs": [spec for spec, _name in trio],
                "names": names,
                "map": map_id,
                "games": len(pending),
                "schedule_file": schedule_path,
                "manifestHash": manifest["manifestHash"],
                "seed_prefix": seed_prefix,
            })
    return tasks, skipped_games


def build_three_player_command(python: str, script: Path, task: dict, stats_file: Path,
                               device: str, jobs: int = 1,
                               eval_salt: str | None = None, mode: str | None = None) -> list[str]:
    command = [python, str(script)]
    for seat, spec, name in zip(("a", "b", "c"), task["specs"], task["names"]):
        command += [f"--player-{seat}", spec, f"--name-{seat}", name]
    command += [
        "--games", str(task["games"]), "--map", task["map"],
        "--schedule-file", str(task["schedule_file"]),
        "--stats-file", str(stats_file), "--seed-prefix", task["seed_prefix"],
        "--device", device, "--jobs", str(jobs),
    ]
    if eval_salt:
        command += ["--eval-salt", eval_salt]
    if mode:
        # 多模式图的变体才带 --mode；三人图池目前都是单模式图，缺省不传。
        command += ["--mode", mode]
    return command



def profile_mode(profile: str | None) -> str | None:
    """档案键（规范 JSON）里的 mode；无档案的旧记录返回 None。"""
    if not profile:
        return None
    try:
        mode = json.loads(profile).get("mode")
    except (TypeError, ValueError, AttributeError):
        return None
    return mode if isinstance(mode, str) else None


def estimate_batch_seconds(task: dict, counts: dict, durations: dict,
                           map_avgs: dict[str, float], mode: str,
                           profile: tuple | None = None) -> float:
    """逐批次预估耗时（秒）：模型批保持常量；纯算法批单局耗时按
    同图同对累积历史均速 > 同图均速 > 模式兜底 的顺序取值。"""
    if not (task["spec_a"].startswith("algo:") and task["spec_b"].startswith("algo:")):
        return TASK_OVERHEAD_SEC_MODEL + task["games"] * SEC_PER_GAME_MODEL
    per_game: float | None = None
    key = _pair_key(task["map"], task["name_a"], task["name_b"], profile)
    count = counts.get(key, 0)
    if count and key in durations:
        per_game = durations[key] / count
    else:
        per_game = map_avgs.get(task["map"])
    if per_game is None:
        per_game = (SEC_PER_GAME_ALGO_PLAN if is_plan_mode(mode)
                    else SEC_PER_GAME_ALGO_SEQUENTIAL)
    return TASK_OVERHEAD_SEC_ALGO + task["games"] * per_game


def format_eta(seconds: float) -> str:
    seconds = max(0, int(seconds))
    hours, rem = divmod(seconds, 3600)
    minutes, secs = divmod(rem, 60)
    if hours:
        return f"{hours}h{minutes:02d}m"
    if minutes:
        return f"{minutes}m{secs:02d}s"
    return f"{secs}s"


class Progress:
    def __init__(self, total: int, estimates: list[float], jobs: int):
        self.total = total
        self.done = 0
        self.failed = 0
        self.elapsed = 0.0
        self.games = 0
        # 各批预估耗时的副本：完成一批清零一项，剩余 ETA = 未完成批次预估和 / 并发数。
        # 比「平均批次耗时 × 剩余批数」更贴近慢批次垫底（如重算法对 × 大地图）的收尾。
        self.remaining_estimates = list(estimates)
        self.jobs = max(1, jobs)
        self._lock = threading.Lock()

    def report(self, index: int, label: str, ok: bool, games: int, duration: float,
               tail: str = "") -> None:
        with self._lock:
            self.done += 1
            if not ok:
                self.failed += 1
            self.elapsed += duration
            self.games += games
            self.remaining_estimates[index] = 0.0
            eta = sum(self.remaining_estimates) / self.jobs
            status = "OK " if ok else "FAIL"
            detail = f"{games} 局 / {format_eta(duration)}"
            if games > 0 and duration > 0:
                rate = games / duration
                # 慢批次按 局/s 会显示成 0.0，低速率改用 s/局 更可读。
                detail += f"，{rate:.1f} 局/s" if rate >= 0.1 else f"，{duration / games:.0f}s/局"
            print(f"[{self.done}/{self.total}] {status} {label}（{detail}）| 剩余约 {format_eta(eta)}",
                  flush=True)
            if not ok and tail:
                for line in tail.strip().splitlines()[-8:]:
                    print(f"    {line}", flush=True)


def run_task(command: list[str], label: str, games: int, progress: Progress,
             task_index: int) -> None:
    start = time.monotonic()
    ok, tail = False, ""
    try:
        proc = subprocess.Popen(
            command,
            cwd=str(Path(__file__).resolve().parent.parent.parent),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        # stderr 由独立线程排空，避免管道写满阻塞子进程；stdout 逐行读，
        # 每局完成的进度行即时透传（多路并发下带 label 才能分清属于哪批），
        # 其余输出留作失败回显，只保留尾部防长跑积内存。
        stderr_lines: list[str] = []
        stderr_thread = threading.Thread(
            target=lambda: stderr_lines.extend(proc.stderr or []), daemon=True)
        stderr_thread.start()
        stdout_tail: list[str] = []
        for line in proc.stdout or []:
            line = line.rstrip("\n")
            if not line:
                continue
            if line.startswith(GAME_PROGRESS_PREFIX):
                print(f"  [{label}] {line[len(GAME_PROGRESS_PREFIX):]}", flush=True)
            else:
                stdout_tail.append(line)
                if len(stdout_tail) > 200:
                    stdout_tail.pop(0)
        proc.wait()
        stderr_thread.join(timeout=5)
        ok = proc.returncode == 0
        tail = "\n".join(stderr_lines) or "\n".join(stdout_tail)
    except OSError as exc:
        tail = str(exc)
    duration = time.monotonic() - start
    progress.report(task_index, label, ok, games if ok else 0, duration, tail if not ok else "")


def run_three_player(args, root: Path, maps: list[str], mode: str, stats_file: Path) -> int:
    if mode not in THREE_PLAYER_MODES:
        print(f"错误：三人竞技场当前仅支持 {' / '.join(THREE_PLAYER_MODES)} 模式。", file=sys.stderr)
        return 1
    if args.models and args.models.strip().lower() not in ("none", "off"):
        print("错误：三人竞技场不支持现有 RL 模型，请使用 --models none。", file=sys.stderr)
        return 1
    unsupported = [map_id for map_id in maps if not map_supports_player_count(root, map_id, 3)]
    if unsupported:
        print(f"错误：以下地图没有三人布局：{', '.join(unsupported)}", file=sys.stderr)
        return 1
    rules_version = THREE_PLAYER_RULES_VERSIONS_BY_KEY[rules_key(mode)]
    try:
        algorithm_infos, warning = resolve_algorithms(root, args.algorithms, mode, 3)
        if warning:
            print(f"警告：{warning}")
        participants = [
            (f"algo:{name}@{version}", f"algo_{name}@{version}")
            for name, version in algorithm_infos
        ]
        last_salt = None if args.salt else last_seed_salt(stats_file, mode, 3)
        salt, salt_source = resolve_seed_salt(args.salt, last_salt)
        profile = build_eval_profile(
            mode, 3, rules_version, seed_salt=salt,
            policy_stats=False, max_rounds=100, max_actions=5000,
            stochastic=False, jobs=int(args.jobs))
        existing = count_three_player_existing(
            stats_file, profile_key(profile))
        tasks, skipped = plan_three_player_tasks(
            sorted(participants, key=lambda part: part[1]), maps, salt, existing,
            args.games, stats_file, mode)
    except (ValueError, RuntimeError) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1
    if len(participants) < 3:
        print(f"错误：三人参评算法不足 3 个（当前 {len(participants)} 个）。", file=sys.stderr)
        return 1
    print(f"对局模式：{mode} / 三人；规则版本：{rules_version}")
    print(f"参评算法：{', '.join(name for _spec, name in participants)}")
    print(f"地图池：{', '.join(maps)}；每阵容 × 每图 {args.games} 局（六局双向 superblock）")
    print(f"seed 盐：{salt}（{seed_salt_note(salt_source)}）；manifest：{stats_file.parent / 'details' / 'manifests'}")
    total_games = sum(task["games"] for task in tasks)
    print(f"任务：{len(tasks)} 个阵容批次，待跑 {total_games} 局（已完成 {skipped} 局）")
    estimates = [TASK_OVERHEAD_SEC_ALGO + task["games"] * THREE_PLAYER_COST_PER_GAME[mode]
                 for task in tasks]
    if not tasks:
        print("所有目标局数已达成，无需补跑。")
        return 0
    if args.dry_run:
        for task, estimate in zip(tasks, estimates):
            print(f"  {' vs '.join(task['names'])} @ {task['map']}：补 {task['games']} 局，"
                  f"manifest={task['manifestHash'][:12]}，预估约 {format_eta(estimate)}")
        return 0
    python = resolve_python(root)
    script = root / "rl" / "evaluation" / "evaluate_cross.py"
    progress = Progress(len(tasks), estimates, args.jobs)
    variants = variant_maps(root, maps, mode)
    commands = [
        (build_three_player_command(python, script, task, stats_file, args.device, args.jobs,
                                    eval_salt=salt, mode=mode if task["map"] in variants else None),
         f"{' vs '.join(task['names'])} @ {task['map']}", task["games"])
        for task in tasks
    ]
    started = time.monotonic()
    if args.jobs <= 1:
        for index, (command, label, games) in enumerate(commands):
            run_task(command, label, games, progress, index)
    else:
        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            futures = [pool.submit(run_task, command, label, games, progress, index)
                       for index, (command, label, games) in enumerate(commands)]
            for future in as_completed(futures):
                future.result()
    print(f"\n===== 总结 =====\n完成批次 {progress.done}/{progress.total}，新增 {progress.games} 局，"
          f"失败 {progress.failed} 批，总用时 {format_eta(time.monotonic() - started)}。")
    print("刷新排行榜数据：npm run arena-leaderboard")
    return 1 if progress.failed else 0


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    args = parse_args()

    # 本文件位于 rl/evaluation/，项目根需上溯三级。
    root = Path(__file__).resolve().parent.parent.parent
    models_dir = root / "rl" / "models"
    stats_file = root / args.stats_file if args.stats_file else root / DEFAULT_STATS_FILE
    maps = [m.strip() for m in args.maps.split(",") if m.strip()]

    try:
        mode = resolve_mode(root, maps, args.mode)
    except ValueError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1

    if args.player_count == 3:
        return run_three_player(args, root, maps, mode, stats_file)

    # 2 人批同样要校验地图布局：fog-crossing 只有 3 人布局，不能混进 2 人 fog 池。
    unsupported = [map_id for map_id in maps if not map_supports_player_count(root, map_id, 2)]
    if unsupported:
        print(f"错误：以下地图没有两人布局：{', '.join(unsupported)}", file=sys.stderr)
        return 1

    if mode == "standard":
        included, excluded = discover_models(models_dir)
        included, excluded = apply_model_filter(included, excluded, args.models)
    else:
        # none/off 与「未指定」同义：非顺序模式本来就不带模型。
        if args.models and args.models.strip().lower() not in ("none", "off"):
            print(f"错误：{mode} 模式暂不支持 RL 模型参评（现有模型仅覆盖 standard）。",
                  file=sys.stderr)
            return 1
        included, excluded = [], []

    try:
        algorithm_infos, algo_warning = resolve_algorithms(root, args.algorithms, mode)
    except ValueError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1

    # 统一参与者列表：(规格, 显示名)。显示名即 matches.jsonl 中的玩家 id。
    participants: list[tuple[str, str]] = [(str(path), path.name) for path in included]
    participants += [
        (f"algo:{name}@{version}", f"algo_{name}@{version}")
        for name, version in algorithm_infos
    ]
    if len(participants) < 2:
        hint = (f"：{mode} 模式当前注册算法只有 {len(algorithm_infos)} 个，"
                "补齐第二个该模式算法后才能组批") if mode != "standard" else ""
        print(f"错误：可对战参与者不足 2 个（当前 {len(participants)} 个）{hint}。", file=sys.stderr)
        return 1

    last_salt = None if args.salt else last_seed_salt(stats_file, mode, 2)
    salt, salt_source = resolve_seed_salt(args.salt, last_salt)
    python = resolve_python(root)
    evaluate_script = root / "rl" / "evaluation" / "evaluate_cross.py"

    print(f"对局模式：{mode}")
    print(f"参评模型 {len(included)} 个：" if included else "参评模型：无（该模式不参评）")
    for path in included:
        version = MODEL_RE.match(path.name).group(1)
        print(f"  {version:<8} {path.name}")
    if excluded:
        print(f"排除 {len(excluded)} 个（{', '.join(sorted(EXCLUDED_VERSIONS))} 不支持进程内互打）：")
        for path in excluded:
            print(f"  - {path.name}")
    if algorithm_infos:
        print(f"参评算法 {len(algorithm_infos)} 个："
              f"{', '.join(f'{name}@{version}' for name, version in algorithm_infos)}")
    elif (args.algorithms or "").strip().lower() in ("none", "off", ""):
        print("参评算法：无（--algorithms none）")
    if algo_warning:
        print(f"警告：{algo_warning}")
    # 多模式图的变体：批次模式与地图默认模式不同，跑批时给 evaluate_cross 带 --mode。
    variants = variant_maps(root, maps, mode)
    print("地图池：" + "、".join(
        f"{map_id}（{mode} 变体）" if map_id in variants else map_id for map_id in maps))
    print(f"目标：每对 × 每图 {args.games} 局；累积文件：{stats_file}")
    print(f"seed 盐：{salt}（{seed_salt_note(salt_source)}）")

    profile = build_eval_profile(
        mode, 2, seed_salt=salt, policy_stats=bool(args.policy_stats),
        max_rounds=100, max_actions=5000, stochastic=False, jobs=int(args.jobs))
    profile_id = profile_key(profile)
    print(f"评估口径：mode={profile['mode']} rulesVersion={profile['rulesVersion']} "
          f"engineVersion={profile['engineVersion']}（旧口径记录不占名额）")
    counts, durations = count_existing(stats_file)
    # 同图均速兜底样本：该图全部带计时历史合并平均，覆盖「新对子尚无历史」的场景。
    # 只取与本批同模式的档案：多模式图的各变体单局耗时不同（如 trench-run 的歼灭与歼灭+同时）。
    map_games: dict[str, int] = {}
    map_seconds: dict[str, float] = {}
    for (map_key, _name_a, _name_b, _profile), total_sec in durations.items():
        if profile_mode(_profile) not in (None, mode):
            continue
        map_games[map_key] = map_games.get(map_key, 0) + counts.get(
            (map_key, _name_a, _name_b, _profile), 0)
        map_seconds[map_key] = map_seconds.get(map_key, 0.0) + total_sec
    map_avgs = {mid: map_seconds[mid] / n for mid, n in map_games.items() if n > 0}
    ordered = sorted(participants, key=lambda part: part[1])
    disabled_maps = load_model_eval_policy(root, maps)
    tasks, skipped_games, model_skipped = plan_tasks(
        ordered, maps, salt, counts, args.games, disabled_maps, profile_id)

    total_games = sum(task["games"] for task in tasks)
    skipped_batches = sum(model_skipped.values())
    if skipped_batches:
        print(f"\n跳过 {skipped_batches} 个含模型的对战批次："
              f"{describe_model_skips(model_skipped, disabled_maps)}；这些图只跑算法对算法。")
    print(f"\n任务：{len(tasks)} 个对战批次，待跑 {total_games} 局"
          f"（已完成 {skipped_games} 局直接跳过）")
    if not tasks:
        if skipped_batches and not skipped_games:
            print("所选地图均未开放模型评估，本次没有可跑批次：换图，或只选算法再跑。")
        else:
            print("所有目标局数已达成，无需补跑。")
        return 0
    estimates = [estimate_batch_seconds(task, counts, durations, map_avgs, mode, profile_id)
                 for task in tasks]
    estimated = sum(estimates) / max(1, args.jobs)
    algo_fallback = (SEC_PER_GAME_ALGO_PLAN if is_plan_mode(mode)
                     else SEC_PER_GAME_ALGO_SEQUENTIAL)
    print(f"预估耗时：约 {format_eta(estimated)}"
          f"（jobs={args.jobs}，逐批按累积历史均速预估；缺历史时纯算法批 ~{algo_fallback:g}s/局、"
          f"模型批 ~{SEC_PER_GAME_MODEL:g}s/局兜底，另加批次启动开销）\n")

    if args.dry_run:
        for task, estimate in zip(tasks, estimates):
            print(f"  {task['name_a']} vs {task['name_b']} "
                  f"@ {task['map']}：补 {task['games']} 局，预估约 {format_eta(estimate)}")
        return 0

    progress = Progress(len(tasks), estimates, args.jobs)
    commands = [
        (build_command(python, evaluate_script, task["spec_a"], task["spec_b"],
                       task["map"], task["games"], stats_file,
                       task["seed_prefix"], args.device, args.policy_stats, args.jobs,
                       eval_salt=salt, mode=mode if task["map"] in variants else None,
                       skip_games=task["skip"]),
         f"{task['name_a']} vs {task['name_b']} @ {task['map']}",
         task["games"])
        for task in tasks
    ]

    start = time.monotonic()
    if args.jobs <= 1:
        for index, (command, label, games) in enumerate(commands):
            run_task(command, label, games, progress, index)
    else:
        with ThreadPoolExecutor(max_workers=args.jobs) as pool:
            futures = [pool.submit(run_task, command, label, games, progress, index)
                       for index, (command, label, games) in enumerate(commands)]
            for future in as_completed(futures):
                future.result()

    elapsed = time.monotonic() - start
    rate = progress.games / elapsed if elapsed > 0 else 0
    print(f"\n===== 总结 =====")
    print(f"完成批次 {progress.done}/{progress.total}，新增 {progress.games} 局，"
          f"失败 {progress.failed} 批，总用时 {format_eta(elapsed)}（{rate:.1f} 局/s）。")
    if progress.failed:
        print("存在失败批次：可原样重跑（断点续跑会只补差额），失败原因见上方输出。")
    if skipped_batches:
        print(f"另跳过 {skipped_batches} 个含模型的对战批次："
              f"{describe_model_skips(model_skipped, disabled_maps)}；这些图只跑算法对算法。")
    print(f"刷新排行榜数据：npm run arena-leaderboard")
    return 1 if progress.failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
