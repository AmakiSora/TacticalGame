// tests/algorithms/registry.test.ts
// 注册表模式声明的完整性：每个注册算法都必须声明支持的对局模式（modes），
// 全链路（大厅 bot 接口 / runner / 评估 decide 通道 / 跑批发现）按它隔离模式。
import { describe, expect, it } from 'vitest';
// @ts-expect-error 注册表为 ESM .mjs，类型声明见 registry.d.mts
import {
  ALGORITHMS,
  ALGORITHM_HISTORY,
  ALGORITHM_META,
  algorithmModes,
  algorithmPlayerCounts,
  algorithmSupportsMode,
  getAlgorithmMeta,
  listAlgorithmInfo,
  listHistoricalAlgorithmInfo,
} from '../../algorithms/registry.mjs';

const KNOWN_MODES = ['standard', 'simultaneous', 'annihilation', 'royale', 'fog'];

describe('algorithm registry modes', () => {
  it('registers ark only for royale', async () => {
    const { algorithmVersionedId, loadAlgorithm } = await import('../../algorithms/registry.mjs');
    expect(ALGORITHMS.ark).toBe('./builtin/ark.mjs');
    expect(getAlgorithmMeta('ark')).toMatchObject({
      displayName: '方舟算法', version: 'v1', modes: ['royale'],
    });
    expect(algorithmVersionedId('ark')).toBe('algo_ark@v1');
    expect(listAlgorithmInfo().find(i => i.name === 'ark')?.modes).toEqual(['royale']);
    for (const mode of KNOWN_MODES) expect(algorithmSupportsMode('ark', mode)).toBe(mode === 'royale');
    const algorithm = await loadAlgorithm('ark');
    expect(algorithm.name).toBe('ark');
    expect(typeof algorithm.decide).toBe('function');
  });

  it('declares a non-empty modes list for every registered algorithm', () => {
    for (const name of Object.keys(ALGORITHMS)) {
      const modes = ALGORITHM_META[name]?.modes;
      expect(modes, `algorithm "${name}" must declare modes`).toBeTruthy();
      expect(modes.length).toBeGreaterThan(0);
      for (const mode of modes) {
        expect(KNOWN_MODES).toContain(mode);
      }
    }
  });

  it('declares three-player support for the standard, annihilation, simultaneous, royale and fog algorithms', () => {
    const threePlayerModes = ['standard', 'annihilation', 'simultaneous', 'royale', 'fog'];
    const threePlayer = Object.keys(ALGORITHMS)
      .filter(name => algorithmModes(name).some(mode => threePlayerModes.includes(mode)));
    expect(threePlayer.sort()).toEqual([
      'apex', 'ark', 'bastion', 'crucible', 'dest-prob', 'echelon', 'field', 'fog-lattice', 'fog-scout', 'fog-weaver', 'greedy', 'horizon',
      'kriegspiel', 'matrix-eq', 'mcts', 'mistgambit', 'parallax', 'penumbra', 'prism', 'random', 'random-annihilation', 'random-fog',
      'random-royale', 'random-sim', 'shrinkroll', 'sonar', 'sovereign', 'tempo', 'tempo-weave', 'threat',
      'veiled-objective',
      'verdict', 'vortex',
    ]);
    for (const name of threePlayer) {
      // penumbra 额外验证过 standoff fog 变体的 6 人布局，声明 [2, 3, 6]；其余声明 [2, 3]。
      if (name === 'penumbra') expect(algorithmPlayerCounts(name), name).toEqual([2, 3, 6]);
      else expect(algorithmPlayerCounts(name), name).toEqual([2, 3]);
    }
    for (const name of Object.keys(ALGORITHMS).filter(name => !threePlayer.includes(name))) {
      expect(algorithmPlayerCounts(name), name).toEqual([2]);
    }
    // 七个 [2, 3] 迷雾+同时条目都声明三人支援（penumbra 的 [2, 3, 6] 已在上方断言），模式独占 fog。
    for (const name of ['fog-lattice', 'fog-scout', 'fog-weaver', 'mistgambit', 'random-fog', 'sonar', 'veiled-objective']) {
      expect(algorithmPlayerCounts(name), name).toEqual([2, 3]);
      expect(algorithmModes(name), name).toEqual(['fog']);
    }
    // 四个歼灭+同时条目都在 3.9.3 接入三人：模式仍独占 royale。
    for (const name of ['random-royale', 'echelon', 'apex', 'ark']) {
      expect(algorithmPlayerCounts(name), name).toEqual([2, 3]);
      expect(algorithmModes(name), name).toEqual(['royale']);
    }
  });

  it('exposes modes through listAlgorithmInfo and getAlgorithmMeta', () => {    const info = listAlgorithmInfo().find(i => i.name === 'random-sim');
    expect(info?.modes).toEqual(['simultaneous']);
    expect(getAlgorithmMeta('random-sim')?.modes).toEqual(['simultaneous']);
    const destProb = listAlgorithmInfo().find(i => i.name === 'dest-prob');
    expect(destProb?.modes).toEqual(['simultaneous']);
    expect(destProb?.displayName).toBe('落点概率算法');
    expect(destProb?.version).toBe('v2');
    expect(getAlgorithmMeta('dest-prob')?.modes).toEqual(['simultaneous']);
    expect(getAlgorithmMeta('dest-prob')?.version).toBe('v2');
    const matrixEq = listAlgorithmInfo().find(i => i.name === 'matrix-eq');
    expect(matrixEq?.modes).toEqual(['simultaneous']);
    expect(matrixEq?.displayName).toBe('矩阵均衡算法');
    expect(getAlgorithmMeta('matrix-eq')?.modes).toEqual(['simultaneous']);
    expect(getAlgorithmMeta('greedy')?.modes).toEqual(['standard']);
    // 三个随机基线是独立条目：注册名、展示名、版本与模式各自独立，避免同名混记。
    const randomInfo = listAlgorithmInfo().find(i => i.name === 'random');
    expect(randomInfo).toMatchObject({ displayName: '随机算法', version: 'v1', modes: ['standard'] });
    const randomAnnihilation = getAlgorithmMeta('random-annihilation');
    expect(randomAnnihilation).toMatchObject({
      displayName: '歼灭随机算法',
      version: 'v1',
      modes: ['annihilation'],
    });
    const randomRoyale = getAlgorithmMeta('random-royale');
    expect(randomRoyale).toMatchObject({
      displayName: '同时随机算法（歼灭+同时）',
      version: 'v1',
      modes: ['royale'],
    });
    const echelon = getAlgorithmMeta('echelon');
    expect(echelon).toMatchObject({
      displayName: '雁阵算法',
      version: 'v1',
      modes: ['royale'],
    });
  });

  it('defaults unregistered/undeclared algorithms to standard mode', () => {
    expect(algorithmModes('no-such-algorithm')).toEqual(['standard']);
  });

  it('answers supports-mode queries per registry declaration', () => {
    expect(algorithmSupportsMode('random-sim', 'simultaneous')).toBe(true);
    expect(algorithmSupportsMode('random-sim', 'standard')).toBe(false);
    expect(algorithmSupportsMode('dest-prob', 'simultaneous')).toBe(true);
    expect(algorithmSupportsMode('dest-prob', 'standard')).toBe(false);
    expect(algorithmSupportsMode('matrix-eq', 'simultaneous')).toBe(true);
    expect(algorithmSupportsMode('matrix-eq', 'standard')).toBe(false);
    expect(algorithmSupportsMode('greedy', 'standard')).toBe(true);
    expect(algorithmSupportsMode('greedy', 'simultaneous')).toBe(false);
    // 模式隔离：顺序 / 歼灭 / 歼灭+同时各有一个独立随机基线，互不覆盖。
    expect(algorithmSupportsMode('random', 'standard')).toBe(true);
    expect(algorithmSupportsMode('random', 'annihilation')).toBe(false);
    expect(algorithmSupportsMode('random-annihilation', 'annihilation')).toBe(true);
    expect(algorithmSupportsMode('random-annihilation', 'standard')).toBe(false);
    expect(algorithmSupportsMode('random-royale', 'royale')).toBe(true);
    expect(algorithmSupportsMode('random-royale', 'simultaneous')).toBe(false);
    // shrinkroll 只声明歼灭模式，不与同时 / 顺序混用。
    expect(algorithmSupportsMode('shrinkroll', 'annihilation')).toBe(true);
    expect(algorithmSupportsMode('shrinkroll', 'standard')).toBe(false);
    expect(algorithmSupportsMode('shrinkroll', 'simultaneous')).toBe(false);
    // 迷雾基线只声明 fog：不混进同时回合/竞技场。
    expect(algorithmSupportsMode('fog-scout', 'fog')).toBe(true);
    expect(algorithmSupportsMode('fog-scout', 'simultaneous')).toBe(false);
    expect(algorithmSupportsMode('fog-scout', 'standard')).toBe(false);
    expect(algorithmSupportsMode('veiled-objective', 'fog')).toBe(true);
    expect(algorithmSupportsMode('veiled-objective', 'simultaneous')).toBe(false);
    expect(algorithmSupportsMode('fog-weaver', 'fog')).toBe(true);
    expect(algorithmSupportsMode('fog-weaver', 'simultaneous')).toBe(false);
    expect(algorithmSupportsMode('mistgambit', 'fog')).toBe(true);
    expect(algorithmSupportsMode('mistgambit', 'simultaneous')).toBe(false);
    expect(algorithmSupportsMode('penumbra', 'fog')).toBe(true);
    expect(algorithmSupportsMode('penumbra', 'simultaneous')).toBe(false);
  });

  it('registers fog-scout for fog only with two/three-player support', async () => {
    const { algorithmVersionedId, loadAlgorithm } = await import('../../algorithms/registry.mjs');
    expect(ALGORITHMS['fog-scout']).toBe('./builtin/fog-scout.mjs');
    expect(ALGORITHM_META['fog-scout']).toMatchObject({
      displayName: '迷雾侦察算法',
      version: 'v1',
      modes: ['fog'],
      playerCounts: [2, 3],
    });
    expect(algorithmVersionedId('fog-scout')).toBe('algo_fog-scout@v1');
    const info = listAlgorithmInfo().find(entry => entry.name === 'fog-scout');
    expect(info?.modes).toEqual(['fog']);
    expect(info?.playerCounts).toEqual([2, 3]);
    const algorithm = await loadAlgorithm('fog-scout');
    expect(algorithm.name).toBe('fog-scout');
    expect(typeof algorithm.decide).toBe('function');
  });

  it('registers sonar for fog only with two/three-player support', async () => {
    const { algorithmVersionedId, loadAlgorithm } = await import('../../algorithms/registry.mjs');
    expect(ALGORITHMS['sonar']).toBe('./builtin/sonar.mjs');
    expect(ALGORITHM_META['sonar']).toMatchObject({
      displayName: '声呐算法',
      version: 'v1',
      modes: ['fog'],
      playerCounts: [2, 3],
    });
    expect(algorithmVersionedId('sonar')).toBe('algo_sonar@v1');
    expect(algorithmSupportsMode('sonar', 'fog')).toBe(true);
    expect(algorithmSupportsMode('sonar', 'simultaneous')).toBe(false);
    const info = listAlgorithmInfo().find(entry => entry.name === 'sonar');
    expect(info?.modes).toEqual(['fog']);
    expect(info?.playerCounts).toEqual([2, 3]);
    const algorithm = await loadAlgorithm('sonar');
    expect(algorithm.name).toBe('sonar');
    expect(typeof algorithm.decide).toBe('function');
    expect(typeof algorithm.playTurn).toBe('undefined');
  });

  it('registers veiled-objective for fog only with two/three-player support', async () => {
    const { algorithmVersionedId, loadAlgorithm } = await import('../../algorithms/registry.mjs');
    expect(ALGORITHMS['veiled-objective']).toBe('./builtin/veiled-objective.mjs');
    expect(ALGORITHM_META['veiled-objective']).toMatchObject({
      displayName: '帷筹算法',
      version: 'v1',
      modes: ['fog'],
      playerCounts: [2, 3],
    });
    expect(algorithmVersionedId('veiled-objective')).toBe('algo_veiled-objective@v1');
    const algorithm = await loadAlgorithm('veiled-objective');
    expect(algorithm.name).toBe('veiled-objective');
    expect(typeof algorithm.decide).toBe('function');
  });

  it('registers fog-weaver for fog only with two/three-player support', async () => {
    const { algorithmVersionedId, loadAlgorithm } = await import('../../algorithms/registry.mjs');
    expect(ALGORITHMS['fog-weaver']).toBe('./builtin/fog-weaver.mjs');
    expect(ALGORITHM_META['fog-weaver']).toMatchObject({
      displayName: '雾织算法',
      version: 'v1',
      modes: ['fog'],
      playerCounts: [2, 3],
    });
    expect(algorithmVersionedId('fog-weaver')).toBe('algo_fog-weaver@v1');
    const info = listAlgorithmInfo().find(entry => entry.name === 'fog-weaver');
    expect(info?.modes).toEqual(['fog']);
    expect(info?.playerCounts).toEqual([2, 3]);
    const algorithm = await loadAlgorithm('fog-weaver');
    expect(algorithm.name).toBe('fog-weaver');
    expect(typeof algorithm.decide).toBe('function');
  });

  it('registers mistgambit for fog with its own profile doc and arena participant id', async () => {
    const { readFileSync } = await import('node:fs');
    const { algorithmVersionedId, loadAlgorithm } = await import('../../algorithms/registry.mjs');
    expect(ALGORITHMS.mistgambit).toBe('./builtin/mistgambit.mjs');
    expect(ALGORITHM_META.mistgambit).toMatchObject({
      displayName: '雾弈算法',
      version: 'v1',
      modes: ['fog'],
      playerCounts: [2, 3],
    });
    expect(ALGORITHM_META.mistgambit.description).toContain('信念');
    expect(algorithmVersionedId('mistgambit')).toBe('algo_mistgambit@v1');
    const info = listAlgorithmInfo().find(entry => entry.name === 'mistgambit');
    expect(info?.modes).toEqual(['fog']);
    expect(info?.playerCounts).toEqual([2, 3]);
    const module = await loadAlgorithm('mistgambit');
    expect(module.name).toBe('mistgambit');
    expect(typeof module.decide).toBe('function');
    const doc = readFileSync('algorithms/docs/algorithms/mistgambit.md', 'utf8');
    expect(doc).toContain('## 身份与文件');
    expect(doc).toContain('algo_mistgambit@v1');
    const report = readFileSync('algorithms/docs/reports/mistgambit-report.md', 'utf8');
    expect(report).toContain('迷雾模式');
  });

  it('registers penumbra for fog only with two/three/six-player support', async () => {
    const { algorithmVersionedId, loadAlgorithm, algorithmSupportsRules } = await import('../../algorithms/registry.mjs');
    expect(ALGORITHMS.penumbra).toBe('./builtin/penumbra.mjs');
    expect(ALGORITHM_META.penumbra).toMatchObject({
      displayName: '半影算法',
      version: 'v1',
      modes: ['fog'],
      playerCounts: [2, 3, 6],
    });
    expect(algorithmVersionedId('penumbra')).toBe('algo_penumbra@v1');
    expect(algorithmModes('penumbra')).toEqual(['fog']);
    expect(algorithmSupportsMode('penumbra', 'fog')).toBe(true);
    for (const mode of ['standard', 'annihilation', 'simultaneous', 'royale']) {
      expect(algorithmSupportsMode('penumbra', mode)).toBe(false);
    }
    expect(algorithmSupportsRules('penumbra', { turn: 'simultaneous', elim: 'headquarters', fog: true })).toBe(true);
    expect(algorithmSupportsRules('penumbra', { turn: 'simultaneous', elim: 'annihilation', fog: true })).toBe(false);
    const algorithm = await loadAlgorithm('penumbra');
    expect(algorithm.name).toBe('penumbra');
    expect(typeof algorithm.decide).toBe('function');
  });

  it('registers shrinkroll with its own identity and profile doc', async () => {
    const { readFileSync } = await import('node:fs');
    const { algorithmVersionedId, loadAlgorithm } = await import('../../algorithms/registry.mjs');
    expect(ALGORITHMS['shrinkroll']).toBe('./builtin/shrinkroll.mjs');
    expect(ALGORITHM_META['shrinkroll']).toMatchObject({
      displayName: '缩圈推演算法',
      version: 'v1',
      modes: ['annihilation'],
    });
    expect(ALGORITHM_META['shrinkroll'].description).toContain('束搜索');
    expect(algorithmVersionedId('shrinkroll')).toBe('algo_shrinkroll@v1');

    const module = await loadAlgorithm('shrinkroll');
    expect(module.name).toBe('shrinkroll');
    expect(typeof module.decide).toBe('function');

    const doc = readFileSync('algorithms/docs/algorithms/shrinkroll.md', 'utf8');
    expect(doc).toContain('## 身份与文件');
    expect(doc).toContain('algo_shrinkroll@v1');
  });

  it('默认不登记历史算法版本', async () => {
    const { algorithmVersionedId } = await import('../../algorithms/registry.mjs');
    expect(Object.keys(ALGORITHM_HISTORY)).toEqual([]);
    expect(listHistoricalAlgorithmInfo()).toEqual([]);
    expect(listAlgorithmInfo().find(i => i.name === 'verdict')?.version).toBe('v2');
    expect(algorithmVersionedId('verdict')).toBe('algo_verdict@v2');
    // 显式版本仍能拼出旧 id（供解析历史数据用），但注册表不再登记 v1
    expect(algorithmVersionedId('verdict', 'v1')).toBe('algo_verdict@v1');
  });
});
