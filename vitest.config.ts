import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    // 审计第 84 条：全量并行时 CPU 重任务（算法整局自博弈，单测显式超时
    // 120–300s）会挤占真实 socket/文件 I/O 用例，默认 5s testTimeout /
    // 10s hookTimeout 出现假失败（单文件重跑即过）。放宽到 15s/30s 给
    // I/O 用例留足余量；自博弈等慢用例的显式超时不受影响，仍是各自上限。
    // 不限制 maxWorkers：总 CPU 工作量不变，限并发只拉长全量墙钟；
    // 代价仅是真挂死的用例 15s 才报失败（原 5s）。
    testTimeout: 15_000,
    hookTimeout: 30_000,

    // 覆盖率只对 src/ 计量：public/ 是浏览器脚本（靠 readFileSync + vm 切片测，
    // 覆盖率对其无意义），algorithms/、rl/、script/ 不在 vitest 采集范围内。
    // 阈值按 4.1.8 基线（statements 86.15 / branches 79.49 / functions 91.05 /
    // lines 89.64）留 2–3 个点余量设定，只防退化、不是目标值；后续提升覆盖率时
    // 应同步上调阈值（只升不降），否则新增的死代码不会被门禁发现。
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: './coverage',
      thresholds: {
        statements: 84,
        branches: 77,
        functions: 89,
        lines: 87,
      },
    },
  },
});
