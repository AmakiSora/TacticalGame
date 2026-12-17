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
  },
});
