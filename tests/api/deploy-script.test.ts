// deploy/deploy.py 纯函数单测：模块级会加载 .env.deploy 且依赖 paramiko，
// 这里用 AST 抽取目标函数单独执行，验证备份保留与回滚命令的生成逻辑。
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function pythonCommand(): string {
  if (process.env.PYTHON) return process.env.PYTHON;
  if (process.platform === 'win32') return 'python';
  return existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';
}

function evalDeployHelpers(expression: string): unknown {
  const script = `
import ast, json, shlex, sys
src = open(${JSON.stringify(join(process.cwd(), 'deploy/deploy.py'))}, encoding='utf-8').read()
tree = ast.parse(src)
names = {'backup_filename', 'retention_cleanup_command', 'rollback_commands'}
nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
ns = {'shlex': shlex}
exec(compile(ast.Module(body=nodes, type_ignores=[]), 'deploy.py', 'exec'), ns)
print(json.dumps(eval(${JSON.stringify(expression)}, ns)))
`;
  return JSON.parse(execFileSync(pythonCommand(), ['-c', script], { encoding: 'utf8' }));
}

describe('deploy.py backup/rollback helpers', () => {
  it('names volume backups with a sortable timestamp', () => {
    expect(evalDeployHelpers("backup_filename('20261217-101500')"))
      .toBe('tactical-game-runtime-20261217-101500.tgz');
  });

  it('retention cleanup keeps the newest N backups and their checksums', () => {
    const cmd = evalDeployHelpers("retention_cleanup_command('/srv/tactical-game', 5)") as string;
    expect(cmd).toContain('cd /srv/tactical-game/backups');
    // tail -n +6 = 跳过最新 5 份，其余连同 .sha256 一起删。
    expect(cmd).toContain('tail -n +6');
    expect(cmd).toContain('rm -f "$f" "$f.sha256"');
    // keep 下限钳到 1，避免误删全部备份。
    expect(evalDeployHelpers("retention_cleanup_command('/srv/tactical-game', 0)") as string)
      .toContain('tail -n +2');
  });

  it('rollback commands archive the failed image, retag the old one and start without build', () => {
    const cmds = evalDeployHelpers(
      "rollback_commands('/srv/tactical-game', 'sha256:old', 'tactical-game-app', 'tactical-game:failed-1')",
    ) as string[];
    expect(cmds).toHaveLength(3);
    expect(cmds[0]).toContain('tactical-game:failed-1');
    expect(cmds[1]).toBe('docker tag sha256:old tactical-game-app');
    expect(cmds[2]).toContain('docker compose up --detach --no-build');
  });

  it('unpacks run_cmd result before checking docker compose up exit code', () => {
    // run_cmd 返回 (exit_code, stdout, stderr)；直接和 0 比较会把成功启动误判为失败并触发回滚。
    const source = readFileSync(join(process.cwd(), 'deploy/deploy.py'), 'utf8');
    expect(source).toMatch(/up_code,\s*_,\s*_\s*=\s*run_cmd\(/);
    expect(source).not.toMatch(/\bup_code\s*=\s*run_cmd\(/);
  });
});
