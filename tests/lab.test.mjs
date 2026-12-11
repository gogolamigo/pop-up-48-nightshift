import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  PRESET_SCENARIOS, EMPLOYMENT_RULES, createSimulation, stepSimulation,
  hireWorker, dismissWorker, getReport,
} from '../dist/engine.mjs';
import {
  DEFAULT_CONFIG, ENGINE_SHA256, LAB_VERSION, STATISTICS_METHODS,
  validateExperimentConfig, getStrategies, summarizeValues, runStrategy,
  runExperiment, toCsv, toJson,
} from '../dist/lab-core.mjs';

const noWait = async () => {};
const smallConfig = { ...DEFAULT_CONFIG, sampleCount: 20 };
let basicPromise;
let advancedPromise;
const basicResult = () => basicPromise ??= runExperiment(smallConfig, { batchSize: 7, yieldControl: noWait });
const advancedResult = () => advancedPromise ??= runExperiment({ ...smallConfig, mode: 'advanced' }, { batchSize: 7, yieldControl: noWait });
const near = (actual, expected, tolerance = 1e-10) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);

test('lab binds its engine provenance to the unchanged actual engine file', () => {
  const actual = createHash('sha256').update(readFileSync(new URL('../dist/engine.mjs', import.meta.url))).digest('hex');
  assert.equal(actual, ENGINE_SHA256);
  assert.equal(actual, '07ebd94f04f5c0f35dd0de79866830d99bd9d650156f2b04928ab0b97a4167a2');
  assert.equal(LAB_VERSION, '1.0.0');
  assert.match(STATISTICS_METHODS.standardDeviation, /n-1/);
  assert.match(STATISTICS_METHODS.quantile, /Type 7/);
});

test('lab input validation accepts both sample boundaries and uint32 endpoints without coercion or getters', () => {
  for (const input of [smallConfig, { ...DEFAULT_CONFIG, sampleCount: 500 },
    { ...smallConfig, startSeed: 0 }, { ...smallConfig, startSeed: 4294967276 },
    { ...DEFAULT_CONFIG, sampleCount: 500, startSeed: 4294966796 }]) {
    const snapshot = structuredClone(input);
    const checked = validateExperimentConfig(input);
    assert.equal(checked.valid, true);
    assert.deepEqual(checked.errors, []);
    assert.deepEqual(checked.config, snapshot);
    assert.notEqual(checked.config, input);
    assert.deepEqual(input, snapshot);
  }
  for (const key of ['sampleCount', 'startSeed']) {
    for (const value of ['20', NaN, Infinity, -Infinity, null, undefined, 20.5]) {
      const checked = validateExperimentConfig({ ...smallConfig, [key]: value });
      assert.equal(checked.valid, false, `${key}=${String(value)}`);
      assert.equal(checked.config, null);
      assert.ok(checked.errors.length > 0);
    }
  }
  for (const input of [null, [], new Date(), {},
    { ...smallConfig, sampleCount: 19 }, { ...smallConfig, sampleCount: 501 },
    { ...smallConfig, startSeed: -1 }, { ...smallConfig, startSeed: 4294967296 },
    { ...smallConfig, startSeed: 4294967277 }, { ...smallConfig, mode: 'unknown' },
    { ...smallConfig, scenarioId: 'custom' }]) assert.equal(validateExperimentConfig(input).valid, false);
  let getterRead = false;
  const unsafe = { ...smallConfig };
  Object.defineProperty(unsafe, 'startSeed', { get() { getterRead = true; return 1000; } });
  assert.equal(validateExperimentConfig(unsafe).valid, false);
  assert.equal(getterRead, false);
  const nullPrototype = Object.assign(Object.create(null), smallConfig);
  assert.equal(validateExperimentConfig(nullPrototype).valid, true);
});

test('lab enumerates all fifteen four-person allocations once and preserves initial identities', () => {
  const strategies = getStrategies('basic');
  const expectedIds = ['B004', 'B013', 'B022', 'B031', 'B040', 'B103', 'B112', 'B121', 'B130', 'B202', 'B211', 'B220', 'B301', 'B310', 'B400'];
  assert.deepEqual(strategies.map((strategy) => strategy.id), expectedIds);
  assert.equal(new Set(strategies.map((strategy) => strategy.allocation.join(','))).size, 15);
  for (const strategy of strategies) {
    assert.equal(strategy.allocation.reduce((sum, count) => sum + count, 0), 4);
    assert.ok(strategy.allocation.every((count) => Number.isInteger(count) && count >= 0));
    assert.equal(strategy.initialStations.length, 4);
    for (let station = 0; station < 3; station += 1) {
      assert.equal(strategy.initialStations.filter((value) => value === station).length, strategy.allocation[station]);
    }
    assert.ok(Object.isFrozen(strategy) && Object.isFrozen(strategy.allocation) && Object.isFrozen(strategy.actions));
    assert.deepEqual(strategy.actions, []);
  }
  assert.throws(() => { strategies[0].allocation[0] = 4; }, TypeError);
  assert.throws(() => getStrategies('invalid'), TypeError);
  for (const strategy of getStrategies('advanced')) assert.deepEqual(strategy.initialStations, [0, 1, 1, 2]);
});

test('lab statistics use sample deviation and Type 7 quantiles on an independently known fixture', () => {
  const values = [30, -20, 10, 0];
  const snapshot = [...values];
  const result = summarizeValues(values);
  assert.equal(result.count, 4);
  assert.equal(result.mean, 5);
  near(result.sampleSd, Math.sqrt(1300 / 3));
  assert.equal(result.min, -20);
  assert.equal(result.max, 30);
  near(result.quantiles.p05, -17);
  assert.equal(result.quantiles.q1, -5);
  assert.equal(result.quantiles.median, 5);
  assert.equal(result.quantiles.q3, 15);
  near(result.quantiles.p95, 27);
  assert.deepEqual(values, snapshot);
  assert.deepEqual(summarizeValues([7, 7, 7]), {
    count: 3, mean: 7, sampleSd: 0, min: 7, max: 7,
    quantiles: { p05: 7, q1: 7, median: 7, q3: 7, p95: 7 },
  });
  for (const invalid of [[], [1], [1, NaN], [1, Infinity], [1, '2'], [1, , 2], null]) {
    assert.throws(() => summarizeValues(invalid), TypeError);
  }
});

test('lab identical settings and batch sizes one and seven produce byte-identical complete results', async () => {
  const first = await basicResult();
  const second = await runExperiment(smallConfig, { batchSize: 1, yieldControl: noWait });
  assert.deepEqual(second, first);
  assert.equal(toJson(second), toJson(first));
  assert.equal(toCsv(second), toCsv(first));
  assert.equal(first.engineSha256, ENGINE_SHA256);
  assert.deepEqual(first.scenario, PRESET_SCENARIOS[0]);
  assert.deepEqual(first.employmentRules, EMPLOYMENT_RULES);
  assert.equal(Object.hasOwn(first, 'createdAt'), false);
  assert.equal(Object.hasOwn(first, 'durationMs'), false);
});

test('lab pairs the same seed sequence across all strategies and conserves every planned round', async () => {
  for (const result of [await basicResult(), await advancedResult()]) {
    assert.deepEqual(result.seeds, Array.from({ length: 20 }, (_, index) => 1000 + index));
    assert.equal(result.totalRuns, result.strategies.length * 20);
    assert.equal(result.runs.length, result.totalRuns);
    const pairs = new Set();
    for (const strategy of result.strategies) {
      const rows = result.runs.filter((run) => run.strategyId === strategy.id);
      assert.deepEqual(rows.map((run) => run.seed), result.seeds);
      for (const row of rows) {
        pairs.add(`${row.strategyId}:${row.seed}`);
        assert.equal(row.arrived, row.served + row.lost + row.unfinished);
        assert.equal(row.profit, row.revenue - row.materialCost - row.laborCost - row.fixedCost);
      }
    }
    assert.equal(pairs.size, result.totalRuns);
    for (const seed of result.seeds) {
      assert.equal(new Set(result.runs.filter((run) => run.seed === seed).map((run) => run.arrived)).size, 1);
    }
  }
});

test('lab summaries rank deterministically and calculate wins, ties, losses and paired differences against the stated baseline', async () => {
  for (const result of [await basicResult(), await advancedResult()]) {
    assert.equal(result.baselineStrategyId, result.config.mode === 'basic' ? 'B211' : 'P0');
    const baseline = new Map(result.runs.filter((run) => run.strategyId === result.baselineStrategyId).map((run) => [run.seed, run.profit]));
    for (let index = 0; index < result.summaries.length; index += 1) {
      const summary = result.summaries[index];
      const rows = result.runs.filter((run) => run.strategyId === summary.strategyId);
      const differences = rows.map((run) => run.profit - baseline.get(run.seed));
      const win = differences.filter((difference) => difference > 0).length;
      const tie = differences.filter((difference) => difference === 0).length;
      const loss = differences.filter((difference) => difference < 0).length;
      assert.equal(summary.winCount, win);
      assert.equal(summary.tieCount, tie);
      assert.equal(summary.lossCount, loss);
      assert.equal(win + tie + loss, 20);
      assert.equal(summary.winRate, win / 20);
      assert.equal(summary.tieRate, tie / 20);
      assert.equal(summary.lossRate, loss / 20);
      assert.equal(summary.meanDeltaProfit, differences.reduce((sum, difference) => sum + difference, 0) / 20);
      assert.equal(summary.meanProfit, rows.reduce((sum, run) => sum + run.profit, 0) / 20);
      assert.equal(summary.meanServed, rows.reduce((sum, run) => sum + run.served, 0) / 20);
      assert.equal(summary.meanLost, rows.reduce((sum, run) => sum + run.lost, 0) / 20);
      assert.ok(summary.minProfit <= summary.quantiles.p05 && summary.quantiles.p05 <= summary.quantiles.q1);
      assert.ok(summary.quantiles.q1 <= summary.quantiles.median && summary.quantiles.median <= summary.quantiles.q3);
      assert.ok(summary.quantiles.q3 <= summary.quantiles.p95 && summary.quantiles.p95 <= summary.maxProfit);
      if (index > 0) {
        const previous = result.summaries[index - 1];
        assert.ok(previous.meanProfit >= summary.meanProfit);
        if (previous.meanProfit === summary.meanProfit) assert.ok(previous.strategyId < summary.strategyId);
      }
    }
    const self = result.summaries.find((summary) => summary.strategyId === result.baselineStrategyId);
    assert.equal(self.winRate, 0);
    assert.equal(self.tieRate, 1);
    assert.equal(self.meanDeltaProfit, 0);
    assert.equal(self.pairedDeltaSampleSd, 0);
  }
});

test('lab P4 dismisses the actual hired worker at the earliest legal time and preserves earned wages', () => {
  const scenario = PRESET_SCENARIOS[0];
  const state = createSimulation({ ...structuredClone(scenario), seed: 1000 }, [1, 2, 1], {
    mode: 'advanced', initialStations: [0, 1, 1, 2],
  });
  const hire = hireWorker(state, 1);
  assert.equal(hire.ok, true);
  stepSimulation(state, 11.95);
  assert.equal(state.workers.find((worker) => worker.id === hire.workerId).status, 'pending');
  stepSimulation(state, 0.05);
  assert.equal(state.time, 12);
  assert.equal(state.workers.find((worker) => worker.id === hire.workerId).joinedAt, 12);
  stepSimulation(state, 23.95);
  const beforeFailure = getReport(state);
  assert.equal(dismissWorker(state, hire.workerId).ok, false);
  assert.deepEqual(getReport(state), beforeFailure);
  stepSimulation(state, 0.05);
  assert.equal(state.time, 36);
  assert.equal(dismissWorker(state, hire.workerId).ok, true);
  stepSimulation(state, 144);
  const direct = getReport(state);
  const row = runStrategy(scenario, 'P4', 1000);
  assert.equal(row.wageCost, 4 * 120 + 120 * 24 / 180);
  assert.equal(row.hiringCost, 60);
  assert.equal(row.dismissalCost, 30);
  assert.equal(row.laborCost, 586);
  assert.deepEqual(row.employmentHistory, direct.employmentHistory.filter((event) => event.type !== 'initial'));
  assert.deepEqual(row.employmentHistory.map((event) => [event.type, event.time, event.workerId]), [
    ['hire', 0, hire.workerId], ['arrive', 12, hire.workerId], ['dismiss', 36, hire.workerId],
  ]);
  for (const key of ['profit', 'served', 'lost', 'arrived', 'unfinished', 'prepared', 'waste', 'avgWait', 'wageCost', 'hiringCost', 'dismissalCost', 'laborCost']) {
    assert.equal(row[key], direct[key], key);
  }
});

test('lab strategies call the engine with the declared recruitment order and cannot silently accept invented policies', () => {
  for (const scenario of PRESET_SCENARIOS) {
    for (const id of ['P0', 'P1', 'P2', 'P3']) {
      const definition = getStrategies('advanced').find((strategy) => strategy.id === id);
      const state = createSimulation({ ...structuredClone(scenario), seed: 0 }, [1, 2, 1], {
        mode: 'advanced', initialStations: [0, 1, 1, 2],
      });
      for (const action of definition.actions) assert.equal(hireWorker(state, action.station).ok, true);
      stepSimulation(state, 180);
      const direct = getReport(state);
      const row = runStrategy(scenario, definition, 0);
      for (const key of ['profit', 'served', 'lost', 'wageCost', 'hiringCost', 'dismissalCost']) assert.equal(row[key], direct[key]);
      assert.deepEqual(row.finalAllocation, direct.allocation);
      assert.deepEqual(row.employmentHistory, direct.employmentHistory.filter((event) => event.type !== 'initial'));
    }
  }
  assert.throws(() => runStrategy(PRESET_SCENARIOS[0], 'P99', 0), TypeError);
  assert.throws(() => runStrategy(PRESET_SCENARIOS[0], { ...getStrategies('advanced')[0] }, 0), TypeError);
  assert.throws(() => runStrategy({ ...PRESET_SCENARIOS[0] }, 'P0', 0), TypeError);
  assert.throws(() => runStrategy(PRESET_SCENARIOS[0], 'P0', -1), TypeError);
});

test('lab progress reflects actual completed rounds, yields between batches, and finishes at the exact total', async () => {
  const progress = [];
  let yields = 0;
  const result = await runExperiment({ ...smallConfig, mode: 'advanced' }, {
    batchSize: 7, onProgress: (event) => { assert.ok(Object.isFrozen(event)); progress.push({ ...event }); },
    yieldControl: async () => { yields += 1; },
  });
  assert.deepEqual(result, await advancedResult());
  assert.equal(progress[0].completed, 0);
  assert.equal(progress[0].strategyId, null);
  assert.equal(progress[0].seed, null);
  assert.equal(progress.at(-1).completed, 100);
  assert.ok(progress.every((event) => event.total === 100));
  assert.equal(yields, Math.ceil(100 / 7));
  for (let index = 1; index < progress.length; index += 1) {
    assert.ok(progress[index].completed > progress[index - 1].completed);
    const actualRun = result.runs[progress[index].completed - 1];
    assert.equal(progress[index].strategyId, actualRun.strategyId);
    assert.equal(progress[index].seed, actualRun.seed);
  }
});

test('lab cancellation rejects before work or between real timer turns without returning partial results', async () => {
  const before = new AbortController();
  before.abort();
  let touched = false;
  await assert.rejects(runExperiment(smallConfig, {
    signal: before.signal, onProgress: () => { touched = true; }, yieldControl: async () => { touched = true; },
  }), { name: 'AbortError' });
  assert.equal(touched, false);
  const during = new AbortController();
  const progress = [];
  await assert.rejects(runExperiment(smallConfig, {
    signal: during.signal,
    onProgress: (event) => {
      progress.push(event.completed);
      if (event.completed === 1) setTimeout(() => during.abort(), 0);
    },
  }), (error) => error.name === 'AbortError' && !Object.hasOwn(error, 'partialResult'));
  assert.deepEqual(progress, [0, 1]);
});

test('lab rejects invalid configuration and scheduler options before simulation starts', async () => {
  let called = false;
  await assert.rejects(runExperiment({ ...smallConfig, sampleCount: 19 }, { onProgress: () => { called = true; } }), TypeError);
  assert.equal(called, false);
  for (const options of [null, [], { batchSize: 0 }, { batchSize: 101 }, { batchSize: 1.5 },
    { batchSize: '1' }, { onProgress: true }, { yieldControl: null }, { signal: null }, { signal: {} }]) {
    await assert.rejects(runExperiment(smallConfig, options), TypeError);
  }
});

test('lab snapshots configuration before yielding and isolates results from shared presets and strategies', async () => {
  const input = { ...smallConfig };
  const result = await runExperiment(input, {
    batchSize: 100, yieldControl: noWait,
    onProgress: (event) => { if (event.completed === 0) { input.startSeed = 8000; input.mode = 'advanced'; } },
  });
  assert.deepEqual(result, await basicResult());
  result.scenario.title = 'changed';
  result.strategies[0].allocation[0] = 99;
  result.statisticsMethods.quantile = 'changed';
  assert.equal(PRESET_SCENARIOS[0].title, '平日暖身場');
  assert.equal(getStrategies('basic')[0].allocation[0], 0);
  assert.match(STATISTICS_METHODS.quantile, /Type 7/);
});

// Independent RFC-style CSV parser for roundtrip verification, not the exporter implementation.
function parseCsv(csv) {
  const text = csv.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === ',' && !quoted) { row.push(cell); cell = ''; }
    else if (character === '\n' && !quoted) { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (character !== '\r' || quoted) cell += character;
  }
  assert.equal(quoted, false);
  assert.equal(cell, '');
  assert.equal(row.length, 0);
  const [header, ...data] = rows;
  assert.equal(new Set(header).size, header.length);
  return data.map((values) => {
    assert.equal(values.length, header.length);
    return Object.fromEntries(header.map((key, index) => [key, values[index]]));
  });
}

test('lab CSV and JSON preserve settings, statistical definitions, actions and every unrounded paired run', async () => {
  const result = await advancedResult();
  assert.deepEqual(JSON.parse(toJson(result)), result);
  const csv = toCsv(result);
  assert.ok(csv.startsWith('\uFEFF'));
  const rows = parseCsv(csv);
  assert.equal(rows.filter((row) => row.recordType === 'strategy').length, 5);
  assert.equal(rows.filter((row) => row.recordType === 'summary').length, 5);
  const metadata = Object.fromEntries(rows.filter((row) => row.recordType === 'metadata').map((row) => [row.metadataKey, row.metadataValue]));
  assert.deepEqual(JSON.parse(metadata.config), result.config);
  assert.deepEqual(JSON.parse(metadata.scenario), result.scenario);
  assert.deepEqual(JSON.parse(metadata.statisticsMethods), STATISTICS_METHODS);
  assert.deepEqual(JSON.parse(metadata.seeds), result.seeds);
  const csvRuns = rows.filter((row) => row.recordType === 'run');
  assert.equal(csvRuns.length, result.totalRuns);
  csvRuns.forEach((row, index) => {
    const actual = result.runs[index];
    assert.equal(row.strategyId, actual.strategyId);
    assert.equal(Number(row.seed), actual.seed);
    for (const key of ['profit', 'served', 'lost', 'avgWait', 'wageCost', 'hiringCost', 'dismissalCost']) assert.equal(Number(row[key]), actual[key]);
    assert.deepEqual(JSON.parse(row.employmentHistory), actual.employmentHistory);
    assert.equal(row.engineSha256, ENGINE_SHA256);
  });
  for (const row of rows.filter((item) => item.recordType === 'summary')) {
    const summary = result.summaries.find((item) => item.strategyId === row.strategyId);
    assert.equal(Number(row.sampleSdProfit), summary.sampleSdProfit);
    assert.equal(Number(row.meanProfit), summary.meanProfit);
    assert.equal(Number(row.p05Profit), summary.quantiles.p05);
    assert.equal(Number(row.p95Profit), summary.quantiles.p95);
    assert.equal(Number(row.winRate), summary.winRate);
  }
  const escaped = structuredClone(result);
  escaped.strategies[0].label = '含逗號,、雙引號"與\n換行';
  const escapedRows = parseCsv(toCsv(escaped));
  assert.equal(escapedRows.find((row) => row.recordType === 'strategy' && row.strategyId === 'P0').strategyLabel, escaped.strategies[0].label);
});

test('lab exports refuse incomplete rounds, missing statistics and duplicate or mismatched paired records', async () => {
  const full = await advancedResult();
  const wrong = [];
  const incomplete = structuredClone(full); incomplete.runs.pop(); wrong.push(incomplete);
  const forgedTotal = structuredClone(incomplete); forgedTotal.totalRuns -= 1; wrong.push(forgedTotal);
  const missingSummary = structuredClone(full); missingSummary.summaries.pop(); wrong.push(missingSummary);
  const wrongSeed = structuredClone(full); wrongSeed.runs[1].seed = wrongSeed.runs[0].seed; wrong.push(wrongSeed);
  const wrongStrategy = structuredClone(full); wrongStrategy.runs[0].strategyId = 'P9'; wrong.push(wrongStrategy);
  const invalidNumber = structuredClone(full); invalidNumber.runs[0].profit = NaN; wrong.push(invalidNumber);
  const wrongBaseline = structuredClone(full); wrongBaseline.baselineStrategyId = 'P1'; wrong.push(wrongBaseline);
  for (const candidate of [null, {}, ...wrong]) {
    assert.throws(() => toJson(candidate), TypeError);
    assert.throws(() => toCsv(candidate), TypeError);
  }
});
