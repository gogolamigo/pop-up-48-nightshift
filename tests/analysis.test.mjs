import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PRESET_SCENARIOS, createSimulation, stepSimulation, getReport } from '../dist/engine.mjs';
import { getStrategies, runExperiment, runStrategy } from '../dist/lab-core.mjs';
import { ANALYSIS_DATA } from '../dist/analysis-data.mjs';
import {
  ANALYSIS_REFERENCE, analyzeScenario, compactExperiment, getReferenceScenario,
  marginalAnalysis, compareBreakEven, chooseBestAdvancedStrategy,
} from '../dist/analysis-core.mjs';
import { buildAnalysisData, serializeAnalysisData } from '../scripts/generate-analysis-data.mjs';

const near = (actual, expected, tolerance = 1e-10) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('analysis dataset provenance binds actual engine, lab, analytics and generator bytes', () => {
  for (const [key, locator] of Object.entries(ANALYSIS_DATA.implementationLocators)) {
    assert.equal(ANALYSIS_DATA.provenance[key], hash(readFileSync(new URL(`../${locator}`, import.meta.url))), key);
  }
  assert.equal(ANALYSIS_DATA.provenance.engineSha256, '07ebd94f04f5c0f35dd0de79866830d99bd9d650156f2b04928ab0b97a4167a2');
  assert.deepEqual(ANALYSIS_REFERENCE, { startSeed: 1000, endSeed: 1199, sampleCount: 200 });
  assert.equal(Object.isFrozen(ANALYSIS_DATA.scenarios[0].advanced.summaries[0]), true);
});

const periodReferences = [
  { id: 'weekday-warmup', periods: [
    [0, 60, [0.83, 2.28, 0.70]], [60, 90, [1.07, 2.97, 0.90]], [90, 180, [0.83, 2.28, 0.70]],
  ], average: [0.87, 2.40, 0.73], capacity121: 34.3, capacity211: 17.1, breakEven: 20 },
  { id: 'lunch-rush', periods: [
    [0, 45, [0.92, 1.96, 0.71]], [45, 105, [2.38, 3.92, 1.42]], [105, 115, [0.92, 1.96, 0.71]],
    [115, 145, [0.92, 1.96, 1.42]], [145, 180, [0.92, 1.96, 0.71]],
  ], average: [1.41, 2.61, 1.06], capacity121: 33.7, capacity211: 19.1, breakEven: 20 },
  { id: 'equipment-surprise', periods: [
    [0, 55, [0.69, 1.83, 0.58]], [55, 110, [0.69, 3.65, 0.58]], [110, 120, [0.69, 1.83, 0.58]],
    [120, 155, [1.11, 2.92, 0.92]], [155, 180, [0.69, 1.83, 0.58]],
  ], average: [0.77, 2.60, 0.64], capacity121: 30.5, capacity211: 16.1, breakEven: 19.58 },
];

for (const fixture of periodReferences) {
  test(`analysis ${fixture.id} period staffing, weighted average, capacity and break-even match independent rounded references`, () => {
    const model = analyzeScenario(fixture.id, [1, 2, 1]);
    assert.deepEqual(model.periods.map((period) => [period.start, period.end, period.requiredStaff.map((value) => +value.toFixed(2))]), fixture.periods);
    assert.deepEqual(model.weightedRequiredStaff.map((value) => +value.toFixed(2)), fixture.average);
    assert.equal(+model.nominalCapacity.toFixed(1), fixture.capacity121);
    assert.equal(+analyzeScenario(fixture.id, [2, 1, 1]).nominalCapacity.toFixed(1), fixture.capacity211);
    assert.equal(+model.breakEven.cups.toFixed(2), fixture.breakEven);
    assert.equal(model.periods.reduce((sum, period) => sum + period.duration, 0), 180);
  });
}

test('analysis overlapping events multiply, use half-open endpoints and preserve non-event intervals', () => {
  const scenario = { ...structuredClone(PRESET_SCENARIOS[0]), arrivalIntervalSeconds: 10, serviceSeconds: [2, 4, 6], events: [
    { id: 'a', at: 30, duration: 60, title: '事件甲', description: '', arrivalFactor: 1.5, serviceFactors: [2, 1, 1] },
    { id: 'b', at: 60, duration: 60, title: '事件乙', description: '', arrivalFactor: 2, serviceFactors: [1, 3, 0.5] },
  ] };
  const before = structuredClone(scenario);
  const model = analyzeScenario(scenario);
  assert.deepEqual(model.periods.map((period) => [period.start, period.end, period.eventIds]), [
    [0, 30, []], [30, 60, ['a']], [60, 90, ['a', 'b']], [90, 120, ['b']], [120, 180, []],
  ]);
  near(model.periods[2].arrivalRate, 0.3);
  assert.deepEqual(model.periods[2].serviceFactors, [2, 3, 0.5]);
  [1.2, 3.6, 0.9].forEach((expected, station) => near(model.periods[2].requiredStaff[station], expected));
  near(model.nominalArrivals, 28.5);
  assert.deepEqual(scenario, before);
});

test('analysis all fifteen configurations handle absent stations with infinite utilization and zero capacity', () => {
  for (const scenario of PRESET_SCENARIOS) {
    for (const strategy of getStrategies('basic')) {
      const model = analyzeScenario(scenario, strategy.allocation);
      for (const period of model.periods) {
        assert.equal(period.maxUtilization, Math.max(...period.utilization));
        for (let station = 0; station < 3; station += 1) {
          if (strategy.allocation[station] === 0) {
            assert.equal(period.utilization[station], Infinity);
            assert.ok(period.bottleneckStations.includes(station));
            assert.equal(period.serviceFraction, 0);
          }
        }
      }
      if (strategy.allocation.includes(0)) assert.equal(model.nominalCapacity, 0);
    }
  }
});

test('analysis rejects malformed allocations, missing scenarios and executable scenario accessors', () => {
  for (const allocation of [[], [1, 2], [1, 2, 2], [-1, 3, 2], [1.5, 1.5, 1], ['1', 2, 1], [1, NaN, 3], [1, , 3], null]) {
    assert.throws(() => analyzeScenario('weekday-warmup', allocation), TypeError);
  }
  assert.throws(() => analyzeScenario('unknown'), TypeError);
  assert.throws(() => analyzeScenario(null), TypeError);
  const getter = structuredClone(PRESET_SCENARIOS[0]);
  let read = false;
  Object.defineProperty(getter, 'price', { get() { read = true; return 65; } });
  assert.throws(() => analyzeScenario(getter), TypeError);
  assert.equal(read, false);
});

test('analysis nominal threshold handles nonpositive contribution without Infinity or a false achievable target', () => {
  for (const unitCost of [65, 70]) {
    const result = analyzeScenario({ ...structuredClone(PRESET_SCENARIOS[0]), unitCost });
    assert.equal(result.breakEven.cups, null);
    assert.equal(result.breakEven.wholeCups, null);
    assert.equal(result.breakEven.status, 'no-positive-contribution');
  }
  assert.equal(analyzeScenario({ ...structuredClone(PRESET_SCENARIOS[0]), fixedCost: 0, wagePerWorker: 0 }).breakEven.cups, 0);
});

test('analysis capacity is not asserted as a strict engine bound: carried backlog provides a real counterexample', () => {
  const scenario = { ...structuredClone(PRESET_SCENARIOS[0]), seed: 1000, patienceSeconds: 180, events: [
    { id: 'early-wave', at: 0, duration: 45, title: '前段集中', description: '', arrivalFactor: 4, serviceFactors: [1, 1, 1] },
    { id: 'quiet', at: 45, duration: 135, title: '後段舒緩', description: '', arrivalFactor: 0.25, serviceFactors: [1, 1, 1] },
  ] };
  const model = analyzeScenario(scenario, [1, 2, 1]);
  const state = createSimulation(scenario, [1, 2, 1]);
  stepSimulation(state, 180);
  const report = getReport(state);
  near(model.nominalCapacity, 15.908385093167702);
  assert.equal(report.served, 31);
  assert.ok(report.served > model.nominalCapacity);
  assert.match(model.capacityMeaning, /不是逐局/);
});

test('analysis separates nominal break-even from actual uncollected-drink material cost', () => {
  const scenario = PRESET_SCENARIOS[0];
  const row = runStrategy(scenario, 'B121', 1000);
  assert.equal(row.served, 30);
  assert.equal(row.prepared, 32);
  const comparison = compareBreakEven(scenario, {
    meanServed: row.served, meanPrepared: row.prepared, meanProfit: row.profit,
    meanLaborCost: row.laborCost, meanFixedCost: row.fixedCost,
  });
  assert.equal(comparison.meanExtraMaterialCost, 46);
  assert.equal(comparison.meanProfit, 374);
  near((row.served - comparison.adjustedThreshold) * (scenario.price - scenario.unitCost), row.profit);
  assert.equal(comparison.actualNonnegativeProfit, true);
  // Exact nominal threshold can still lose money when one prepared drink is uncollected.
  const edge = compareBreakEven(scenario, { meanServed: 20, meanPrepared: 21, meanProfit: -23, meanLaborCost: 480, meanFixedCost: 360 });
  assert.equal(edge.reachesSimpleThreshold, true);
  assert.equal(edge.actualNonnegativeProfit, false);
});

test('analysis simplification cannot distinguish lunch 211 from 112 but actual paired references do', () => {
  near(analyzeScenario('lunch-rush', [2, 1, 1]).nominalCapacity, analyzeScenario('lunch-rush', [1, 1, 2]).nominalCapacity);
  const summaries = getReferenceScenario(ANALYSIS_DATA, 'lunch-rush').basic.summaries;
  assert.equal(summaries.find((row) => row.strategyId === 'B211').meanProfit, -133.075);
  assert.equal(summaries.find((row) => row.strategyId === 'B112').meanProfit, -163.75);
});

test('analysis marginal contribution minus all labor costs equals paired profit difference for every advanced strategy', async () => {
  for (const scenario of PRESET_SCENARIOS) {
    const raw = await runExperiment({ scenarioId: scenario.id, mode: 'advanced', sampleCount: 200, startSeed: 1000 }, { batchSize: 100, yieldControl: async () => {} });
    const compact = compactExperiment(raw);
    const expected = getReferenceScenario(ANALYSIS_DATA, scenario.id).advanced;
    assert.deepEqual(compact.summaries, expected.summaries);
    assert.equal(compact.marginalChecks.length, 4);
    for (const check of compact.marginalChecks) {
      assert.equal(check.pairedCount, 200);
      assert.ok(check.maxIdentityError <= 0.01);
    }
    for (const row of marginalAnalysis(compact)) {
      assert.ok(Math.abs(row.meanContributionDelta - row.meanLaborDelta - row.meanProfitDelta) <= 0.01);
      assert.ok(row.identityError <= 0.01);
    }
    if (scenario.id === 'lunch-rush') {
      assert.equal(marginalAnalysis(compact).find((row) => row.strategyId === 'P2').meanProfitDelta, 7.325);
    }
    const corruptPairedMean = structuredClone(compact);
    corruptPairedMean.summaries.find((row) => row.strategyId === 'P1').meanDeltaProfit += 1;
    assert.throws(() => marginalAnalysis(corruptPairedMean), /配對平均損益差/);
    const altered = structuredClone(raw);
    altered.runs.find((row) => row.strategyId === 'P1').profit += 1;
    assert.throws(() => compactExperiment(altered), /邊際恆等式/);
    const differentFixedCost = structuredClone(raw);
    differentFixedCost.runs.find((row) => row.strategyId === 'P2').fixedCost += 1;
    assert.throws(() => compactExperiment(differentFixedCost), /相同固定成本/);
  }
});

test('analysis generated policy is ranked from observed means, has explicit 200-seed provenance and preserves lunch uncertainty', () => {
  for (const [scenarioId, expected] of [['weekday-warmup', 'P1'], ['lunch-rush', 'P2'], ['equipment-surprise', 'P1']]) {
    const ref = getReferenceScenario(ANALYSIS_DATA, scenarioId);
    const best = chooseBestAdvancedStrategy(ref);
    assert.equal(best.strategyId, expected);
    assert.deepEqual(best.source, { scenarioId, mode: 'advanced', startSeed: 1000, endSeed: 1199, sampleCount: 200 });
    const changed = structuredClone(ref);
    changed.advanced.summaries.find((row) => row.strategyId === 'P4').meanProfit = 1e6;
    assert.equal(chooseBestAdvancedStrategy(changed).strategyId, 'P4');
  }
  const lunch = chooseBestAdvancedStrategy(getReferenceScenario(ANALYSIS_DATA, 'lunch-rush'));
  assert.equal(lunch.winRate, 0.525);
  near(lunch.meanDeltaProfit, 7.325);
  assert.throws(() => getReferenceScenario(ANALYSIS_DATA, 'missing'), TypeError);
  assert.throws(() => chooseBestAdvancedStrategy({}), TypeError);
});

test('analysis reference rebuild replays all 12000 actual engine rounds and reproduces final module bytes exactly', async () => {
  const rebuilt = await buildAnalysisData();
  assert.deepEqual(rebuilt, ANALYSIS_DATA);
  assert.equal(rebuilt.reference.totalRuns, 12000);
  assert.equal(rebuilt.scenarios.length, 3);
  for (const entry of rebuilt.scenarios) {
    assert.equal(entry.basic.totalRuns, 3000);
    assert.equal(entry.advanced.totalRuns, 1000);
    assert.equal(entry.basic.summaries.length, 15);
    assert.equal(entry.advanced.summaries.length, 5);
    for (const mode of ['basic', 'advanced']) {
      assert.ok(entry[mode].summaries.every((row) => row.sampleCount === 200));
    }
  }
  assert.equal(serializeAnalysisData(rebuilt), readFileSync(new URL('../dist/analysis-data.mjs', import.meta.url), 'utf8'));
});
