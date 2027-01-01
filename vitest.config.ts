import { defineConfig } from 'vitest/config';

// --coverage 会由 V8 对全部已加载脚本（含 algorithms/ 热循环）插桩计数，
// 100ms 级性能断言的测量值不再代表生产性能。通过 test.env 把覆盖率模式传给
// 测试，仅跳过时间上限断言；功能/合法性/确定性断言照常执行。
const coverageRun = process.argv.includes('--coverage');

export default defineConfig({
  test: {
    env: coverageRun ? { TACTICAL_VITEST_COVERAGE: '1' } : {},
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    // 审计第 84 条：全量并行时 CPU 重任务（算法整局自博弈，单测显式超时
    // 120–300s）会挤占真实 socket/文件 I/O 用例，默认 5s testTimeout /
    // 10s hookTimeout 出现假失败（单文件重跑即过）。放宽到 15s/30s 给
    // I/O 用例留足余量；自博弈等慢用例的显式超时不受影响，仍是各自上限。
    // 并发上限：套件里有 sonar / penumbra / mistgambit 的 100ms 级耗时断言
    // 与真实 socket 用例。fork 数接近逻辑核数时，线程 CPU 时间也会被内核
    // 记账放大到 100–200ms，15s 的 I/O 用例同样会被挤到超时；限 3 个 worker
    // 让每个重任务独占物理核，覆盖率采集下全量 220 文件稳定通过。CLI 可用
    // --maxWorkers 覆盖本值。
    maxWorkers: 3,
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
