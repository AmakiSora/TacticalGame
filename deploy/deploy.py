#!/usr/bin/env python3
"""Deploy tactical-game to remote server via SFTP + Docker Compose.

Credentials are read from deploy/.env.deploy (not tracked in git).
Copy deploy/.env.deploy.example to deploy/.env.deploy and fill in the values.

Transfer is incremental: a file is re-uploaded only when its remote size or
mtime differs (mtime is written back after upload, since SFTP put does not
preserve it). The very first run after switching to this script uploads
everything once to establish the timestamp baseline.

Every run writes a timestamped log to deploy/logs/ (console output is
mirrored there) with per-stage durations and a final SUCCESS/FAILURE summary
naming the stage that failed. The 30 most recent logs are kept.
"""

import os
import re
import shlex
import stat as stat_module
import sys
import time
import traceback
from datetime import datetime
from pathlib import Path

import paramiko

ENV_FILE = Path(__file__).resolve().parent / ".env.deploy"
LOG_DIR = Path(__file__).resolve().parent / "logs"
LOG_KEEP = 30

# 与 compose.yml 发布端口一致，健康检查走容器内回环
HEALTH_PORT = 3123
# 容器启动到 Node 完成监听需要数秒，健康检查轮询直到通过或超时
HEALTH_TIMEOUT = 90
HEALTH_INTERVAL = 3


def soften_console_encoding():
    """控制台输出只做 best-effort：Windows 默认 cp936 打不出远端构建输出里的 ✓ 一类字符，
    print 会抛 UnicodeEncodeError 并把整个部署中断在「构建启动」阶段（日志文件是 UTF-8 全量写入，
    不受影响）。保留原编码，只把编不了的字符换成占位符。"""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors="replace")
        except (AttributeError, ValueError):
            pass


def load_env():
    """Load deploy credentials from .env.deploy file."""
    if not ENV_FILE.exists():
        print(f"ERROR: {ENV_FILE} not found.")
        print(f"Copy deploy/.env.deploy.example to deploy/.env.deploy and fill in the values.")
        sys.exit(1)

    env = {}
    with open(ENV_FILE, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if "=" in line:
                key, _, val = line.partition("=")
                env[key.strip()] = val.strip()
    return env


# --- Load credentials from .env.deploy ---
env = load_env()

HOST = env.get("DEPLOY_HOST") or sys.exit("ERROR: DEPLOY_HOST not set in .env.deploy")
try:
    PORT = int(env.get("DEPLOY_PORT", "22"))
except ValueError:
    sys.exit(f"ERROR: DEPLOY_PORT must be an integer, got {env.get('DEPLOY_PORT')!r}")
USERNAME = env.get("DEPLOY_USER", "root")
PASSWORD = env.get("DEPLOY_PASSWORD", "")
KEY_PATH = env.get("DEPLOY_KEY_PATH", "").strip()
REMOTE_BASE = env.get("DEPLOY_REMOTE_BASE", "/srv/tactical-game")
LOG_LEVEL = env.get("LOG_LEVEL", "info")
METRICS_TOKEN = env.get("METRICS_TOKEN", "").strip()
TOKEN_PEPPER = env.get("TACTICAL_GAME_TOKEN_PEPPER", "").strip()
PRUNE_REMOTE = env.get("DEPLOY_PRUNE", "0").strip() == "1"
try:
    BACKUP_KEEP = max(1, int(env.get("DEPLOY_BACKUP_KEEP", "5")))
except ValueError:
    sys.exit(f"ERROR: DEPLOY_BACKUP_KEEP must be an integer, got {env.get('DEPLOY_BACKUP_KEEP')!r}")
LOCAL_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 认证方式：SSH 密钥优先，密码作为 fallback（也兼作加密密钥的 passphrase）
if KEY_PATH:
    key_path = Path(KEY_PATH).expanduser()
    if not key_path.exists():
        sys.exit(f"ERROR: DEPLOY_KEY_PATH points to a missing file: {KEY_PATH}")
    KEY_PATH = str(key_path)
elif not PASSWORD:
    sys.exit("ERROR: set DEPLOY_PASSWORD or DEPLOY_KEY_PATH in .env.deploy")

# 固定 token 保证历次部署之间调用方（脚本/agent）不失效，也避免把新 token 明文打进部署日志
CONTROL_TOKEN = env.get("CONTROL_TOKEN", "").strip() or sys.exit(
    "ERROR: CONTROL_TOKEN not set in .env.deploy (generate one: openssl rand -hex 32)"
)

# 日志脱敏：密钥绝不进本地保留日志与终端输出。DeployLog 的 line/stream 统一过
# redact_secrets，run_cmd 失败时打印的命令与远端 stderr 也由此兜底（审计 #14）。
SECRET_VALUES = tuple(
    value for value in (CONTROL_TOKEN, METRICS_TOKEN, TOKEN_PEPPER, PASSWORD) if value
)
_SECRET_ASSIGNMENT_RE = re.compile(
    r"\b(AUTO_CONTROL_TOKEN|METRICS_TOKEN|TACTICAL_GAME_TOKEN_PEPPER|CONTROL_TOKEN|DEPLOY_PASSWORD)=[^\s'\"]*"
)


def redact_secrets(text):
    """把文本中的密钥明文与 KEY=value 形式的赋值替换为 ***。"""
    if not text:
        return text
    redacted = str(text)
    for secret in SECRET_VALUES:
        redacted = redacted.replace(secret, "***")
    return _SECRET_ASSIGNMENT_RE.sub(r"\1=***", redacted)

EXCLUDE_PATTERNS = [
    r'\.git$', r'\.git/.*', r'node_modules/', r'node_modules$',
    r'\.env$', r'\.env\..*', r'dist/', r'dist$', r'dist-public/', r'dist-public$',
    r'coverage/', r'coverage$',
    r'\.idea/', r'\.idea$', r'\.claude/', r'\.claude$', r'\.omp/', r'\.omp$',
    r'\.workbuddy/', r'\.workbuddy$', r'\.github/', r'\.github$',
    r'runtime/', r'runtime$', r'backups/', r'backups$', r'temp/', r'temp$',
    r'\.log$', r'hexstate\.json$', r'state\.json$', r'skill\.zip$',
    # records/ 是随镜像发布的回放归档（Dockerfile COPY records，观战页 /api/records* 的数据源），
    # 必须上传：排除它会让远端构建因缺 records/ 目录直接失败。
    r'deploy/', r'deploy$',
    # RL 训练产物与 Windows 本地环境体积大且服务器用不上（镜像内重建）
    r'^rl/\.venv', r'^rl/checkpoints', r'^rl/tb', r'^rl/distill',
    r'^rl/models/deprecated', r'^rl/test-output', r'^rl/selfplay', r'__pycache__',
    # 竞技场每局明细约 2GB/轮，仅本地弱点分析用（原 rl/leaderboard/details；不上服务器）
    r'^arena/details',
    # 对局原始累积数据 60MB+，容器内用不到（榜单读 public/data/*.json 构建产物），
    # 传上去只会拖慢每次部署
    r'^arena/matches\.jsonl',
    # 编辑器 / agent 工具目录与本地状态，与 .gitignore 对齐，不上服务器
    r'\.pi/', r'\.pi$', r'\.zcode/', r'\.zcode$', r'\.qoder/', r'\.qoder$',
    r'\.pytest_cache/', r'\.pytest_cache$', r'\.superpowers/', r'\.superpowers$',
    r'\.meituan-catpaw/', r'\.meituan-catpaw$', r'\.dsh/', r'\.dsh$',
    # 本地调试残留与平台遗留二进制
    r'^events\.json$', r'^body\.json$', r'^nul$', r'sshpass\.exe$',
]


def should_exclude(rel_path):
    for p in EXCLUDE_PATTERNS:
        if re.search(p, rel_path):
            return True
    return False


def backup_filename(timestamp):
    """状态卷备份文件名（与 .sha256 校验文件同名加后缀）。"""
    return f"tactical-game-runtime-{timestamp}.tgz"


def retention_cleanup_command(remote_base, keep):
    """只保留最近 keep 份有效卷备份（校验通过的才计数）的远端 shell 命令。"""
    keep = max(1, int(keep))
    q = shlex.quote
    return (
        f"cd {q(remote_base)}/backups && "
        "for f in $(ls -t tactical-game-runtime-*.tgz 2>/dev/null); do "
        "[ -f \"$f.sha256\" ] && sha256sum -c \"$f.sha256\" >/dev/null 2>&1 && echo \"$f\"; "
        f"done | tail -n +{keep + 1} | "
        "while read -r f; do rm -f \"$f\" \"$f.sha256\"; done; true"
    )


def rollback_commands(remote_base, old_image_id, image_name, failed_tag):
    """健康检查失败后的回滚命令序列：先给新镜像留档，再把旧镜像 tag 回 compose 镜像名并无构建启动。"""
    q = shlex.quote
    return [
        f"docker tag $(cd {q(remote_base)} && docker compose images -q app) {q(failed_tag)} 2>/dev/null || true",
        f"docker tag {q(old_image_id)} {q(image_name)}",
        f"cd {q(remote_base)} && docker compose up --detach --no-build --force-recreate",
    ]


def fmt_dur(seconds):
    if seconds < 60:
        return f"{seconds:.1f}s"
    minutes, secs = divmod(int(seconds), 60)
    return f"{minutes}m{secs:02d}s"


class DeployError(Exception):
    """可预期的部署失败（远端命令/健康检查等），main 统一转为失败汇总。"""


class DeployLog:
    """控制台与日志文件双写；按阶段计时，结束时汇总各阶段耗时与结果。"""

    def __init__(self, path):
        self.path = path
        self.t0 = time.monotonic()
        self.stage_name = None
        self.stage_t0 = None
        self.durations = {}
        self.notes = {}

    def _append(self, text):
        with open(self.path, "a", encoding="utf-8") as f:
            f.write(text + "\n")

    def line(self, msg=""):
        if not msg:
            print()
            return
        msg = redact_secrets(msg)
        stamp = datetime.now().strftime("%H:%M:%S")
        print(f"[{stamp}] {msg}")
        self._append(f"[{stamp}] {msg}")

    def stream(self, raw_line):
        """远端命令的逐行输出入控制台与日志（过脱敏）；卡住时日志尾部即现场。"""
        text = redact_secrets(raw_line.rstrip("\n"))
        if not text.strip():
            return
        stamp = datetime.now().strftime("%H:%M:%S")
        print(f"  [{stamp}] {text}")
        self._append(f"  [{stamp}] {text}")

    def stage(self, name):
        self.stage_name = name
        self.stage_t0 = time.monotonic()
        self.line(f"== {name} ==")

    def stage_done(self, note=""):
        name, dur = self._close_stage()
        if name is None:
            return
        if note:
            self.notes[name] = note
        suffix = f"（{note}）" if note else ""
        self.line(f"== {name} 完成，耗时 {fmt_dur(dur)}{suffix}")

    def _close_stage(self):
        """关闭当前阶段，返回 (阶段名, 耗时)；无打开阶段返回 (None, 0)。"""
        if self.stage_name is None:
            return None, 0.0
        dur = time.monotonic() - self.stage_t0
        self.durations[self.stage_name] = self.durations.get(self.stage_name, 0.0) + dur
        name = self.stage_name
        self.stage_name = None
        self.stage_t0 = None
        return name, dur

    def current_stage(self):
        return self.stage_name or "(阶段外)"

    def summary(self, ok, failure=None):
        # 中止时把未完成阶段的已耗时计入，失败停在哪个阶段一目了然
        self._close_stage()
        self.line()
        self.line("======== 部署结果 ========")
        if ok:
            self.line("结果: 成功")
        else:
            self.line(f"结果: 失败  失败阶段: {failure or '未知'}")
        for name, dur in self.durations.items():
            note = f"  {self.notes[name]}" if name in self.notes else ""
            self.line(f"  {name}: {fmt_dur(dur)}{note}")
        self.line(f"总耗时: {fmt_dur(time.monotonic() - self.t0)}")
        self.line(f"日志文件: {self.path}")


def init_log():
    LOG_DIR.mkdir(exist_ok=True)
    log_path = LOG_DIR / f"deploy-{datetime.now().strftime('%Y%m%d-%H%M%S')}.log"
    for old in sorted(LOG_DIR.glob("deploy-*.log"))[:-LOG_KEEP]:
        try:
            old.unlink()
        except OSError:
            pass
    return DeployLog(log_path)


def fail(msg):
    raise DeployError(msg)


def connect(log):
    client = paramiko.SSHClient()
    client.load_system_host_keys()
    known_hosts_file = Path.home() / ".ssh" / "known_hosts"
    try:
        client.load_host_keys(str(known_hosts_file))
    except FileNotFoundError:
        pass
    client.set_missing_host_key_policy(InteractiveHostKeyPolicy(str(known_hosts_file)))
    kwargs = dict(
        hostname=HOST, port=PORT, username=USERNAME, timeout=15,
        banner_timeout=30, auth_timeout=30,
        allow_agent=False, look_for_keys=False,
    )
    if KEY_PATH:
        kwargs["key_filename"] = KEY_PATH
    if PASSWORD:
        kwargs["password"] = PASSWORD
    try:
        client.connect(**kwargs)
    except Exception as exc:
        fail(f"could not connect to {HOST}:{PORT} as {USERNAME}: {exc}")
    # NAT/防火墙下的静默断连会让部署"卡死"无输出，keepalive 让其变成可见错误
    client.get_transport().set_keepalive(30)
    return client


def run_cmd(client, log, cmd, stream=False, check=True, stdin_data=None):
    """Execute a remote command; returns (exit_code, stdout, stderr).

    stdin_data 经 SSH 通道 stdin 传输，不进命令字符串：含密钥的内容（如远端
    .env）走这里，失败日志与远端 ps 都看不到明文。
    """
    stdin, stdout, stderr = client.exec_command(cmd)
    if stdin_data is not None:
        stdin.write(stdin_data)
        stdin.channel.shutdown_write()
    if stream:
        for line in iter(stdout.readline, ""):
            log.stream(line)
    exit_code = stdout.channel.recv_exit_status()
    out = "" if stream else stdout.read().decode().strip()
    err = stderr.read().decode().strip()
    if check and exit_code != 0:
        log.line(f"ERROR: 远端命令失败 (exit={exit_code}): {cmd}")
        if err:
            log.line(err)
        fail(f"远端命令失败 (exit={exit_code})，详见上方输出")
    return exit_code, out, err


def needs_upload(sftp, remote_path, local_stat):
    try:
        remote_stat = sftp.stat(remote_path)
    except FileNotFoundError:
        return True
    return (remote_stat.st_size != local_stat.st_size
            or int(remote_stat.st_mtime) != int(local_stat.st_mtime))


def ensure_remote_dir(sftp, remote_dir):
    if remote_dir == REMOTE_BASE:
        return
    try:
        sftp.stat(remote_dir)
        return
    except FileNotFoundError:
        pass
    parts = remote_dir[len(REMOTE_BASE):].strip("/").split("/")
    path = REMOTE_BASE
    for part in parts:
        if not part:
            continue
        path = f"{path}/{part}"
        try:
            sftp.stat(path)
        except FileNotFoundError:
            sftp.mkdir(path)


def transfer_files(sftp, log):
    """Upload changed files; return (uploaded, skipped, bytes_sent, manifest).

    manifest 是本地仍存在的全部远端相对路径，供 DEPLOY_PRUNE 清理远端残留。
    """
    uploaded = 0
    skipped = 0
    bytes_sent = 0
    manifest = set()

    for root, dirs, files in os.walk(LOCAL_BASE):
        filtered = []
        for d in dirs:
            try:
                rel = os.path.relpath(os.path.join(root, d), LOCAL_BASE).replace("\\", "/")
            except ValueError:
                continue
            if not should_exclude(rel):
                filtered.append(d)
        dirs[:] = filtered

        for f in files:
            local_path = os.path.join(root, f)
            try:
                rel_path = os.path.relpath(local_path, LOCAL_BASE).replace("\\", "/")
            except ValueError:
                continue
            if should_exclude(rel_path):
                continue
            manifest.add(rel_path)

            remote_path = f"{REMOTE_BASE}/{rel_path}"
            local_stat = os.stat(local_path)
            if needs_upload(sftp, remote_path, local_stat):
                ensure_remote_dir(sftp, os.path.dirname(remote_path))
                sftp.put(local_path, remote_path)
                # SFTP put 不保留本地时间戳；回写后下次部署才能靠 mtime 判定"未变更"
                sftp.utime(remote_path, (int(local_stat.st_atime), int(local_stat.st_mtime)))
                uploaded += 1
                bytes_sent += local_stat.st_size
                if uploaded % 50 == 0:
                    log.line(f"  已上传 {uploaded} 个文件...")
            else:
                skipped += 1

    return uploaded, skipped, bytes_sent, manifest


# 这些远端路径不属于本次上传清单，prune 时必须保留
PRUNE_PROTECTED_FILES = {".env"}
PRUNE_PROTECTED_PREFIXES = ("backups/",)


def prune_remote(sftp, log, manifest):
    """Delete remote files under REMOTE_BASE that are no longer present locally."""
    removed = []

    def walk(dir_path):
        for entry in sftp.listdir_attr(dir_path):
            path = f"{dir_path}/{entry.filename}"
            rel = path[len(REMOTE_BASE) + 1:]
            is_dir = entry.st_mode is not None and stat_module.S_ISDIR(entry.st_mode)
            if is_dir:
                walk(path)
                if rel != "backups":
                    try:
                        sftp.rmdir(path)
                    except OSError:
                        pass
            elif (rel not in manifest
                  and rel not in PRUNE_PROTECTED_FILES
                  and not rel.startswith(PRUNE_PROTECTED_PREFIXES)):
                sftp.remove(path)
                removed.append(rel)

    walk(REMOTE_BASE)
    if removed:
        log.line(f"清理远端残留 {len(removed)} 个文件:")
        for rel in removed[:20]:
            log.line(f"  removed {rel}")
        if len(removed) > 20:
            log.line(f"  ... and {len(removed) - 20} more")
    return removed


class InteractiveHostKeyPolicy(paramiko.MissingHostKeyPolicy):
    """TOFU 式主机指纹确认：首次连接询问并持久化，此后指纹变化会直接连接失败。"""

    def __init__(self, known_hosts_file):
        self.known_hosts_file = known_hosts_file

    def missing_host_key(self, client, hostname, key):
        fingerprint = ":".join(f"{b:02x}" for b in key.get_fingerprint())
        if not sys.stdin.isatty():
            raise paramiko.SSHException(
                f"Host key for {hostname} is not in known_hosts and cannot prompt "
                f"non-interactively. Fingerprint: {fingerprint}"
            )
        answer = input(
            f"The authenticity of host '{hostname}' can't be established.\n"
            f"Key fingerprint: {fingerprint}\n"
            f"Accept and save to {self.known_hosts_file}? [y/N] "
        )
        if answer.strip().lower() not in ("y", "yes"):
            raise paramiko.SSHException(f"Host key for {hostname} rejected by user")
        client.get_host_keys().add(hostname, key.get_name(), key)
        try:
            client.save_host_keys()
        except Exception as exc:
            print(f"  note: could not persist host key ({exc}); you will be prompted again")


def current_app_image(client, log):
    """当前运行容器的 (镜像ID, compose 镜像名)；无容器（首次部署）返回 (None, None)。"""
    q = shlex.quote
    _, container_id, _ = run_cmd(
        client, log, f"cd {q(REMOTE_BASE)} && docker compose ps -q app", check=False)
    container_id = container_id.strip().splitlines()[0] if container_id.strip() else ""
    if not container_id:
        return None, None
    _, out, _ = run_cmd(
        client, log,
        f"docker inspect -f '{{{{.Image}}}} {{{{.Config.Image}}}}' {q(container_id)}",
        check=False)
    parts = out.strip().split()
    if len(parts) != 2:
        return None, None
    return parts[0], parts[1]


def backup_state_volume(client, log, timestamp):
    """部署前自动备份状态卷（审计 #31 轻量版）：tar + SHA-256 校验 + 保留最近 N 份。

    卷不存在（首次部署）跳过；备份或校验失败直接中止部署，不带病升级。
    备份留在服务器 backups/（同机防坏升级/误删，不做异地全套）。
    """
    q = shlex.quote
    _, out, _ = run_cmd(
        client, log,
        "docker volume inspect tactical-game-runtime >/dev/null 2>&1 && echo yes || echo no",
        check=False)
    if out.strip() != "yes":
        log.line("状态卷不存在（首次部署），跳过备份")
        return None
    filename = backup_filename(timestamp)
    run_cmd(client, log, f"mkdir -p {q(REMOTE_BASE)}/backups")
    # 先写临时档，校验 SUM 写在最终 .sha256，全部成功后才改名并复核；任一步失败由
    # trap 清理临时/最终残档，避免截断的 .tgz 在下次清理时按时间挤掉有效备份。
    backup_sh = (
        f"set -eu; cd /backup; tmp=.{filename}.tmp; out={filename}; "
        "trap 'rm -f \"$tmp\" \"$out\" \"$out.sha256\"' 0; "
        "tar czf \"$tmp\" -C /data .; "
        "sum=$(sha256sum \"$tmp\" | cut -d' ' -f1); "
        f"printf '%s  %s\\n' \"$sum\" \"{filename}\" > \"$out.sha256\"; "
        "mv \"$tmp\" \"$out\"; "
        "sha256sum -c \"$out.sha256\"; "
        "trap - 0"
    )
    run_cmd(
        client, log,
        "docker run --rm "
        "-v tactical-game-runtime:/data:ro "
        f"-v {q(REMOTE_BASE)}/backups:/backup "
        f"alpine:3.21 sh -c {q(backup_sh)}")
    run_cmd(client, log, retention_cleanup_command(REMOTE_BASE, BACKUP_KEEP), check=False)
    log.line(f"状态卷已备份并校验：backups/{filename}（保留最近 {BACKUP_KEEP} 份）")
    return filename


def wait_healthy(client, log):
    """轮询 /healthz 与 /readyz 直到双 200 或超时；返回 (是否通过, 状态码 dict)。"""
    def probe():
        codes = {}
        for route in ("/healthz", "/readyz"):
            _, out, _ = run_cmd(
                client, log,
                f"curl -s -o /dev/null -w '%{{http_code}}' http://127.0.0.1:{HEALTH_PORT}{route}",
                check=False)
            codes[route] = out.strip() or "(无响应)"
        return codes

    deadline = time.monotonic() + HEALTH_TIMEOUT
    codes = probe()
    attempt = 1
    while any(code != "200" for code in codes.values()):
        if time.monotonic() >= deadline:
            break
        log.line(f"  第 {attempt} 次探测未通过 "
                 f"({' '.join(f'{k} {v}' for k, v in codes.items())})，{HEALTH_INTERVAL}s 后重试...")
        time.sleep(HEALTH_INTERVAL)
        attempt += 1
        codes = probe()
    log.line(f"  第 {attempt} 次探测: "
             f"{' '.join(f'{k} {v}' for k, v in codes.items())}")
    return all(code == "200" for code in codes.values()), codes


def run_deploy(log):
    q = shlex.quote
    timestamp = datetime.now().strftime("%Y%m%d-%H%M%S")

    log.stage("连接")
    log.line(f"{USERNAME}@{HOST}:{PORT}，远端目录 {REMOTE_BASE}")
    client = connect(log)
    run_cmd(client, log, f"mkdir -p {q(REMOTE_BASE)}")
    log.stage_done("keepalive 30s")

    # 升级前先备份状态卷并记录旧镜像：任一失败都在替换唯一实例之前中止（审计 #30/#31）。
    log.stage("备份状态卷")
    old_image_id, image_name = current_app_image(client, log)
    if old_image_id:
        rollback_tag = f"tactical-game:rollback-{timestamp}"
        run_cmd(client, log, f"docker tag {q(old_image_id)} {q(rollback_tag)}")
        log.line(f"旧镜像已记录：{old_image_id[:19]}…（tag {rollback_tag}，镜像名 {image_name}）")
    else:
        log.line("无运行中的旧容器（首次部署），健康检查失败时无可回滚镜像")
    backup_file = backup_state_volume(client, log, timestamp)
    log.stage_done(backup_file or "无卷跳过")

    log.stage("文件传输")
    log.line("增量模式：未变更文件跳过")
    sftp = client.open_sftp()
    uploaded, skipped, bytes_sent, manifest = transfer_files(sftp, log)
    note = f"上传 {uploaded} 个 ({bytes_sent / 1048576:.1f} MB)，跳过 {skipped} 个未变更"
    if PRUNE_REMOTE:
        removed_count = len(prune_remote(sftp, log, manifest))
        note += f"，清理残留 {removed_count} 个"
    sftp.close()
    log.stage_done(note)

    log.stage("写入 .env")
    # 远端 .env 由部署脚本统一管理：每次部署按 .env.deploy 重写，服务器上手工改动不保留
    env_content = f"AUTO_CONTROL_TOKEN={CONTROL_TOKEN}\nLOG_LEVEL={LOG_LEVEL}\n"
    if METRICS_TOKEN:
        env_content += f"METRICS_TOKEN={METRICS_TOKEN}\n"
    if TOKEN_PEPPER:
        env_content += f"TACTICAL_GAME_TOKEN_PEPPER={TOKEN_PEPPER}\n"
    # 密钥经 stdin 传输而非 heredoc 命令串：命令失败时日志只记录不含密钥的命令
    run_cmd(client, log,
            f"cat > {q(REMOTE_BASE)}/.env && chmod 600 {q(REMOTE_BASE)}/.env",
            stdin_data=env_content)
    log.stage_done()

    # 先构建、后替换：构建失败时旧容器原样运行，不进入回滚路径。
    log.stage("构建镜像")
    run_cmd(client, log, f"cd {q(REMOTE_BASE)} && docker compose build 2>&1", stream=True)
    log.stage_done()

    log.stage("启动新版本")
    up_code, _, _ = run_cmd(client, log, f"cd {q(REMOTE_BASE)} && docker compose up --detach 2>&1",
                            stream=True, check=False)
    log.stage_done()

    log.stage("健康检查")
    if up_code != 0:
        # 旧容器可能仍在返回 200；不能用它的健康结果给一次失败的 up 放行。
        healthy = False
        codes = {"compose up": f"exit {up_code}"}
        log.line(f"docker compose up 失败（exit {up_code}），不探测旧容器健康状态，进入回滚")
    else:
        run_cmd(client, log, f"cd {q(REMOTE_BASE)} && docker compose ps", check=False)
        healthy, codes = wait_healthy(client, log)
    if healthy:
        log.stage_done(" ".join(f"{k} {v}" for k, v in codes.items()))
        client.close()
        log.line(f"服务地址: http://{HOST}:{HEALTH_PORT}")
        return

    # 健康检查失败：保留诊断（ps + 日志尾），有旧镜像则自动回滚并等旧版 ready。
    log.line(f"健康检查在 {HEALTH_TIMEOUT}s 内未通过 {codes}，保留现场诊断：")
    run_cmd(client, log, f"cd {q(REMOTE_BASE)} && docker compose ps", check=False, stream=True)
    run_cmd(client, log, f"cd {q(REMOTE_BASE)} && docker compose logs --tail 50 app",
            check=False, stream=True)
    if not old_image_id or not image_name:
        fail(f"健康检查未通过 {codes} 且无旧镜像可回滚；"
             f"服务器上执行 docker compose logs app 查看原因"
             + (f"；状态卷备份在 backups/{backup_file}" if backup_file else ""))
    log.line(f"自动回滚到旧镜像 {old_image_id[:19]}…")
    for cmd in rollback_commands(REMOTE_BASE, old_image_id, image_name,
                                 f"tactical-game:failed-{timestamp}"):
        run_cmd(client, log, cmd, check=False, stream=True)
    rolled_back, rollback_codes = wait_healthy(client, log)
    if rolled_back:
        fail(f"新版本健康检查未通过 {codes}，已自动回滚旧镜像并恢复 ready {rollback_codes}；"
             f"失败镜像保留为 tactical-game:failed-{timestamp} 供排查")
    fail(f"新版本健康检查未通过 {codes}，自动回滚后仍未 ready {rollback_codes}；"
         f"请人工介入（docker compose logs app"
         + (f"，状态卷备份 backups/{backup_file}" if backup_file else "") + "）")

def main():
    soften_console_encoding()
    log = init_log()
    log.line(f"部署开始: {LOCAL_BASE}")
    log.line(f"日志文件: {log.path}")
    try:
        run_deploy(log)
    except DeployError as exc:
        log.summary(ok=False, failure=f"{log.current_stage()}：{exc}")
        sys.exit(1)
    except KeyboardInterrupt:
        log.line("ERROR: 被用户中断 (Ctrl+C)")
        log.summary(ok=False, failure=f"{log.current_stage()}：被中断")
        sys.exit(130)
    except Exception:
        log.line("ERROR: 未预期异常:")
        for tb_line in traceback.format_exc().splitlines():
            log.line(tb_line)
        log.summary(ok=False, failure=f"{log.current_stage()}：未预期异常")
        sys.exit(1)
    log.summary(ok=True)


if __name__ == "__main__":
    main()
