/**
 * 统计生成器公共层：严格参数解析、原子 JSON 写、输入完整性预检。
 *
 * 背景（审计 78/80/88）：生成器产物 public/data/*.json 入 git，但源数据
 * arena/matches.jsonl、arena/details/、rl/models/ 均 gitignored，只在跑批
 * 机器上存在。旧实现源缺失时只 warning 并用空/降级结果覆盖已跟踪产物，
 * 且 parseArgs 静默忽略拼错的参数（按默认路径写正式产物）。本模块把三件事
 * 收口：参数写错直接非零退出；源数据不完整默认拒绝覆盖（--allow-incomplete
 * 显式放行）；产物经同目录临时文件 + fsync + rename 原子替换。
 */
import {
  closeSync, fsyncSync, mkdirSync, openSync, renameSync, rmSync, writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

/** 参数错误：打印 usage 后以 2 退出。 */
export class CliUsageError extends Error {
  constructor(message, usage) {
    super(message);
    this.name = 'CliUsageError';
    this.usage = usage;
    this.exitCode = 2;
  }
}

/** 源数据不完整：拒绝覆盖既有产物，以 1 退出。 */
export class IncompleteInputError extends Error {
  constructor(problems) {
    super(
      `源数据不完整，拒绝覆盖既有产物：\n${problems.map(p => `  - ${p}`).join('\n')}\n`
      + '确认要在降级口径下生成时显式加 --allow-incomplete。',
    );
    this.name = 'IncompleteInputError';
    this.problems = problems;
    this.exitCode = 1;
  }
}

/**
 * 严格参数解析。options: { '--flag': { key, kind: 'value'|'number'|'flag',
 * integer?, min? } }。未知选项、缺值、重复指定、位置参数、非法数值一律
 * CliUsageError；--help/-h 打印 usage 并 exit 0；`--` 之后不允许再有参数
 * （生成器没有位置参数）。支持 --flag=value 形式。只返回显式给出的键，
 * 调用方与默认值合并。
 */
export function parseStrictArgs(argv, { usage, options }) {
  const values = {};
  const seen = new Set();
  const fail = message => { throw new CliUsageError(message, usage); };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (arg === '--') {
      if (i !== argv.length - 1) fail(`不支持位置参数：${argv[i + 1]}`);
      break;
    }
    if (arg === '--help' || arg === '-h') {
      console.log(`Usage: ${usage}`);
      process.exit(0);
    }
    let inlineValue;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 2) {
      inlineValue = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    const spec = options[arg];
    if (!spec) fail(arg.startsWith('-') ? `未知选项：${arg}` : `不支持位置参数：${arg}`);
    if (seen.has(arg)) fail(`选项重复指定：${arg}`);
    seen.add(arg);
    if (spec.kind === 'flag') {
      if (inlineValue !== undefined) fail(`选项 ${arg} 不接受值`);
      values[spec.key] = true;
      continue;
    }
    let raw = inlineValue;
    if (raw === undefined) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) fail(`选项 ${arg} 缺少值`);
      raw = next;
      i += 1;
    }
    if (raw === '') fail(`选项 ${arg} 缺少值`);
    if (spec.kind === 'number') {
      const num = Number(raw);
      if (!Number.isFinite(num)) fail(`选项 ${arg} 需要有限数值，得到：${raw}`);
      if (spec.integer && !Number.isInteger(num)) fail(`选项 ${arg} 需要整数，得到：${raw}`);
      if (spec.min !== undefined && num < spec.min) fail(`选项 ${arg} 不能小于 ${spec.min}，得到：${raw}`);
      values[spec.key] = num;
    } else {
      values[spec.key] = raw;
    }
  }
  return values;
}

/** 生成器 main 入口包装：把参数/预检错误转成干净的非零退出，其余异常照常抛。 */
export function runGeneratorMain(mainFn) {
  try {
    mainFn();
  } catch (err) {
    if (err instanceof CliUsageError) {
      console.error(`Error: ${err.message}\nUsage: ${err.usage}`);
      process.exitCode = err.exitCode;
      return;
    }
    if (err instanceof IncompleteInputError) {
      console.error(`Error: ${err.message}`);
      process.exitCode = err.exitCode;
      return;
    }
    throw err;
  }
}

/**
 * 输入完整性预检：problems 非空且未显式 --allow-incomplete 时抛
 * IncompleteInputError（调用方须在写产物前调用）；放行时返回 problems
 * 供调用方并入 warnings 留痕。
 */
export function assertCompleteInput(problems, { allowIncomplete = false } = {}) {
  if (problems.length === 0) return [];
  if (!allowIncomplete) throw new IncompleteInputError(problems);
  return problems.map(p => `allow-incomplete 降级生成：${p}`);
}

/** Windows 上 rename 覆盖可能被杀软/索引器短暂占用，退避重试。 */
function renameWithRetry(from, to) {
  const retryable = new Set(['EPERM', 'EACCES', 'EBUSY']);
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (err) {
      if (!retryable.has(err.code) || attempt >= 10) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
    }
  }
}

/**
 * 原子写文本：同目录临时文件写满 + fsync 后 rename 覆盖目标。进程中途被杀
 * 或磁盘满时旧产物保持完整，不留截断 JSON；失败时清理临时文件。
 */
export function writeTextAtomic(file, text) {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${basename(file)}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  try {
    const fd = openSync(tmp, 'w');
    try {
      writeSync(fd, text, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameWithRetry(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** 原子写 JSON 产物（2 空格缩进，与既有产物格式一致）。 */
export function writeJsonAtomic(file, payload) {
  writeTextAtomic(file, JSON.stringify(payload, null, 2));
}
