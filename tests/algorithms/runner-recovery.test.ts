// tests/algorithms/runner-recovery.test.ts
// 审计第 71 条：runner 回合异常处置按规则轴分流——同时/迷雾模式异常不得
// endTurn 提交残缺计划（返回 retry 由主循环退避重连），顺序模式保留强制
// 结束回合，外部取消（aborted）两种模式都不 endTurn 直接抛出。
import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error runner 为 ESM .mjs，无类型声明
import { runTurnWithRecovery } from '../../algorithms/runner.mjs';

type FakeClient = {
  getState: ReturnType<typeof vi.fn>;
  move: ReturnType<typeof vi.fn>;
  endTurn: ReturnType<typeof vi.fn>;
};

/** 动作入队成功、随后刷新状态抛网络错误——审计条目的复现场景。 */
function makeClientAfterQueuedAction(): FakeClient {
  return {
    move: vi.fn(async () => ({ queued: true })),
    getState: vi.fn(async () => {
      const error = new Error('network error: socket hang up') as Error & { code?: string };
      error.code = 'network_error';
      throw error;
    }),
    endTurn: vi.fn(async () => ({})),
  };
}

function decideOnceAlgorithm() {
  let decided = false;
  return {
    name: 'fake',
    decide: vi.fn(async () => {
      if (decided) return null;
      decided = true;
      return { type: 'move', payload: { unitId: 'u1', q: 1, r: 0 } };
    }),
  };
}

describe('runTurnWithRecovery (audit #71)', () => {
  it.each(['simultaneous', 'royale', 'fog'])(
    '%s: getState failure after a queued action retries without end-turn',
    async mode => {
      const client = makeClientAfterQueuedAction();
      const result = await runTurnWithRecovery(
        decideOnceAlgorithm(),
        { config: { mode } },
        client,
        {},
        { owner: 'player_a' },
      );
      expect(client.move).toHaveBeenCalledTimes(1);
      expect(result.outcome).toBe('retry');
      expect(result.error?.code).toBe('network_error');
      // 关键断言：不得出现 end-turn 请求，残缺计划不被提交。
      expect(client.endTurn).not.toHaveBeenCalled();
    },
  );

  it.each(['standard', 'annihilation'])(
    '%s: getState failure after an action force-ends the turn',
    async mode => {
      const client = makeClientAfterQueuedAction();
      const result = await runTurnWithRecovery(
        decideOnceAlgorithm(),
        { config: { mode } },
        client,
        {},
        { owner: 'player_a' },
      );
      expect(result.outcome).toBe('forced-end-turn');
      expect(client.endTurn).toHaveBeenCalledTimes(1);
    },
  );

  it('simultaneous: algorithm throwing before any action also retries without end-turn', async () => {
    const client = makeClientAfterQueuedAction();
    const algorithm = {
      name: 'fake',
      decide: vi.fn(async () => {
        throw new Error('decide exploded');
      }),
    };
    const result = await runTurnWithRecovery(
      algorithm,
      { config: { mode: 'fog' } },
      client,
      {},
      { owner: 'player_a' },
    );
    expect(result.outcome).toBe('retry');
    expect(client.endTurn).not.toHaveBeenCalled();
  });

  it.each(['simultaneous', 'standard'])(
    '%s: external abort propagates without end-turn',
    async mode => {
      const client = makeClientAfterQueuedAction();
      const algorithm = {
        name: 'fake',
        decide: vi.fn(async () => {
          const error = new Error('aborted') as Error & { code?: string };
          error.code = 'aborted';
          throw error;
        }),
      };
      await expect(
        runTurnWithRecovery(algorithm, { config: { mode } }, client, {}, { owner: 'player_a' }),
      ).rejects.toMatchObject({ code: 'aborted' });
      expect(client.endTurn).not.toHaveBeenCalled();
    },
  );

  it('standard: forced end-turn failure rethrows the original error', async () => {
    const client = makeClientAfterQueuedAction();
    client.endTurn = vi.fn(async () => {
      throw new Error('end-turn unreachable');
    });
    await expect(
      runTurnWithRecovery(
        decideOnceAlgorithm(),
        { config: { mode: 'standard' } },
        client,
        {},
        { owner: 'player_a' },
      ),
    ).rejects.toMatchObject({ code: 'network_error' });
  });

  it('completed turn reports completed outcome', async () => {
    const client = {
      move: vi.fn(async () => ({})),
      getState: vi.fn(async () => ({ config: { mode: 'simultaneous' } })),
      endTurn: vi.fn(async () => ({})),
    };
    const result = await runTurnWithRecovery(
      decideOnceAlgorithm(),
      { config: { mode: 'simultaneous' } },
      client,
      {},
      { owner: 'player_a' },
    );
    expect(result.outcome).toBe('completed');
    // 正常完成时 interfaces 内部提交计划，endTurn 恰好一次。
    expect(client.endTurn).toHaveBeenCalledTimes(1);
  });
});
