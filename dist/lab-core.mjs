/**
 * 策略實驗室：只負責排定實驗、彙整及匯出。
 * 每一局直接呼叫原 engine.mjs；此檔不實作排隊、服務或計薪規則。
 * Pure result data excludes wall-clock time and batch size for exact replay.
 */
import {
  PRESET_SCENARIOS, EMPLOYMENT_RULES, createSimulation,
  stepSimulation, hireWorker, dismissWorker, getReport,
} from './engine.mjs';

export const LAB_VERSION = '1.0.0';
// Bound to actual engine bytes by tests/lab.test.mjs; update only after an explicit engine revision.
export const ENGINE_SHA256 = '07ebd94f04f5c0f35dd0de79866830d99bd9d650156f2b04928ab0b97a4167a2';
export const DEFAULT_CONFIG = Object.freeze({
  scenarioId: 'weekday-warmup', mode: 'basic', sampleCount: 200, startSeed: 1000,
});

function freezeTree(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeTree);
    Object.freeze(value);
  }
  return value;
}

export const STATISTICS_METHODS = freezeTree({
  standardDeviation: 'sample: sqrt(sum((x-mean)^2)/(n-1))',
  quantile: 'Type 7: sorted values, linear interpolation at (n-1)*p',
  pairedComparison: 'same seed and complete scenario for every strategy; profit > baseline is a win',
  ties: 'profit === baseline; excluded from wins and reported separately',
  seedPolicy: 'consecutive uint32 integers without wrap; each run seed overrides scenario.seed',
  currency: 'fictional TWD per 180-simulation-second round',
  inference: 'descriptive results for this finite paired seed set; no global optimality or confidence claim',
});

const basic = [];
for (let order = 0; order <= 4; order += 1) {
  for (let make = 0; make <= 4 - order; make += 1) {
    const allocation = [order, make, 4 - order - make];
    basic.push({
      id: `B${allocation.join('')}`, label: `[${allocation.join(', ')}]`, mode: 'basic',
      allocation, initialStations: allocation.flatMap((count, station) => Array(count).fill(station)),
      actions: [],
    });
  }
}

const advanced = [
  { id: 'P0', label: 'P0 不招募', actions: [] },
  { id: 'P1', label: 'P1 招 1 人調飲', actions: [{ at: 0, type: 'hire', station: 1, hireKey: 'hire1' }] },
  { id: 'P2', label: 'P2 招調飲＋點單', actions: [
    { at: 0, type: 'hire', station: 1, hireKey: 'hire1' },
    { at: 0, type: 'hire', station: 0, hireKey: 'hire2' },
  ] },
  { id: 'P3', label: 'P3 招 2 人調飲', actions: [
    { at: 0, type: 'hire', station: 1, hireKey: 'hire1' },
    { at: 0, type: 'hire', station: 1, hireKey: 'hire2' },
  ] },
  { id: 'P4', label: 'P4 招調飲，36 秒解僱', actions: [
    { at: 0, type: 'hire', station: 1, hireKey: 'hire1' },
    { at: EMPLOYMENT_RULES.arrivalDelay + EMPLOYMENT_RULES.minServiceSeconds, type: 'dismiss', hireKey: 'hire1' },
  ] },
].map((strategy) => ({
  id: strategy.id, label: strategy.label, mode: 'advanced',
  allocation: [1, 2, 1], initialStations: [0, 1, 1, 2], actions: strategy.actions,
}));

const STRATEGIES = freezeTree({ basic, advanced });
const ALL_STRATEGIES = [...STRATEGIES.basic, ...STRATEGIES.advanced];

/** Immutable built-in definitions; order is stable, independent of ranking. */
export function getStrategies(mode) {
  if (mode !== 'basic' && mode !== 'advanced') throw new TypeError('模式必須是 basic 或 advanced。');
  return STRATEGIES[mode];
}

function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function validateExperimentConfig(input) {
  const errors = [];
  let fields;
  try {
    if (!isPlainRecord(input)) throw new TypeError('實驗設定必須是一般物件。');
    fields = {};
    for (const key of ['scenarioId', 'mode', 'sampleCount', 'startSeed']) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !('value' in descriptor)) throw new TypeError('設定須包含情境、模式、種子數量及起始種子，且不能使用 getter 或 setter。');
      fields[key] = descriptor.value;
    }
  } catch (error) {
    return { valid: false, errors: [error.message || '實驗設定無法讀取。'], config: null };
  }
  if (typeof fields.scenarioId !== 'string' || !PRESET_SCENARIOS.some((scenario) => scenario.id === fields.scenarioId)) {
    errors.push('請選擇三個內建情境之一。');
  }
  if (fields.mode !== 'basic' && fields.mode !== 'advanced') errors.push('模式必須是 basic 或 advanced。');
  if (!Number.isInteger(fields.sampleCount) || fields.sampleCount < 20 || fields.sampleCount > 500) {
    errors.push('種子數量須為 20～500 的整數。');
  }
  if (!Number.isInteger(fields.startSeed) || fields.startSeed < 0 || fields.startSeed > 4294967295) {
    errors.push('起始種子須為 0～4294967295 的整數。');
  }
  if (Number.isInteger(fields.sampleCount) && Number.isInteger(fields.startSeed)
      && fields.startSeed + fields.sampleCount - 1 > 4294967295) {
    errors.push('最後一個種子超過 4294967295，請降低起始種子或種子數量。');
  }
  return errors.length ? { valid: false, errors, config: null }
    : { valid: true, errors: [], config: { ...fields } };
}

function quantile(sorted, probability) {
  const position = (sorted.length - 1) * probability;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

/** Statistical helper only. Simulation values always come from engine.mjs. */
export function summarizeValues(values) {
  if (!Array.isArray(values) || values.length < 2
      || values.some((value) => typeof value !== 'number' || !Number.isFinite(value))
      || Object.keys(values).length !== values.length) {
    throw new TypeError('統計資料須為至少兩個有限數字，不可包含空格。');
  }
  const count = values.length;
  const mean = values.reduce((sum, value) => sum + value, 0) / count;
  const sampleSd = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (count - 1));
  const sorted = [...values].sort((left, right) => left - right);
  return {
    count, mean, sampleSd, min: sorted[0], max: sorted.at(-1),
    quantiles: {
      p05: quantile(sorted, 0.05), q1: quantile(sorted, 0.25),
      median: quantile(sorted, 0.5), q3: quantile(sorted, 0.75), p95: quantile(sorted, 0.95),
    },
  };
}

const METRIC_FIELDS = Object.freeze([
  'profit', 'served', 'lost', 'arrived', 'unfinished', 'prepared', 'waste', 'avgWait',
  'satisfaction', 'completionRate', 'revenue', 'materialCost', 'wageCost', 'hiringCost',
  'dismissalCost', 'laborCost', 'fixedCost',
]);

/** One real engine round. Accept a built-in strategy object or its exact ID. */
export function runStrategy(scenario, requestedStrategy, seed) {
  const strategy = typeof requestedStrategy === 'string'
    ? ALL_STRATEGIES.find((item) => item.id === requestedStrategy)
    : ALL_STRATEGIES.find((item) => item === requestedStrategy);
  if (!strategy) throw new TypeError('請使用內建策略 ID 或 getStrategies 回傳的策略。');
  if (!PRESET_SCENARIOS.includes(scenario)) throw new TypeError('實驗僅支援原引擎的三個內建情境。');
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw new TypeError('種子須為 uint32 整數。');
  const state = createSimulation({ ...structuredClone(scenario), seed }, [...strategy.allocation], {
    mode: strategy.mode, initialStations: [...strategy.initialStations],
  });
  const hires = new Map();
  for (const action of strategy.actions) {
    if (action.at > state.time) stepSimulation(state, action.at - state.time);
    if (state.time !== action.at) throw new Error(`策略 ${strategy.id} 無法到達指定操作時間。`);
    let result;
    if (action.type === 'hire') {
      result = hireWorker(state, action.station);
      if (result.ok) hires.set(action.hireKey, result.workerId);
    } else if (action.type === 'dismiss') {
      const workerId = hires.get(action.hireKey);
      if (!workerId) throw new Error(`策略 ${strategy.id} 找不到要解僱的新進員工。`);
      result = dismissWorker(state, workerId);
    } else {
      throw new Error(`策略 ${strategy.id} 包含未知操作。`);
    }
    if (!result.ok) throw new Error(`策略 ${strategy.id} 在 ${action.at} 秒操作失敗：${result.error}`);
  }
  stepSimulation(state, state.duration - state.time);
  const report = getReport(state);
  if (!report.ended || report.elapsedSeconds !== 180) throw new Error('模擬未完整結束，不能列入統計。');
  if (report.seed !== seed || report.scenarioId !== scenario.id || report.mode !== strategy.mode) {
    throw new Error('引擎回報的情境、模式或種子與實驗排程不一致。');
  }
  const row = { strategyId: strategy.id, seed: report.seed };
  for (const key of METRIC_FIELDS) {
    if (!Number.isFinite(report[key])) throw new Error(`引擎指標 ${key} 不是有限數字。`);
    row[key] = report[key];
  }
  row.finalAllocation = [...report.allocation];
  row.employmentHistory = report.employmentHistory.filter((event) => event.type !== 'initial');
  return row;
}

function abortIfNeeded(signal) {
  if (signal?.aborted) {
    const error = new Error('實驗已取消；未完成的批次不會產生排名或匯出結果。');
    error.name = 'AbortError';
    throw error;
  }
}

function createSummaries(strategies, runs, seeds, baselineStrategyId) {
  const baseline = new Map(runs.filter((run) => run.strategyId === baselineStrategyId).map((run) => [run.seed, run.profit]));
  if (baseline.size !== seeds.length || seeds.some((seed) => !baseline.has(seed))) throw new Error('基準策略的配對種子不完整。');
  return strategies.map((strategy) => {
    const rows = runs.filter((run) => run.strategyId === strategy.id);
    if (rows.length !== seeds.length || rows.some((row, index) => row.seed !== seeds[index])) throw new Error('策略的配對種子或局數不一致。');
    const profits = summarizeValues(rows.map((run) => run.profit));
    const deltas = rows.map((run) => run.profit - baseline.get(run.seed));
    const differences = summarizeValues(deltas);
    const winCount = deltas.filter((value) => value > 0).length;
    const tieCount = deltas.filter((value) => value === 0).length;
    const lossCount = deltas.filter((value) => value < 0).length;
    return {
      strategyId: strategy.id, label: strategy.label, allocation: [...strategy.allocation], sampleCount: rows.length,
      meanProfit: profits.mean, sampleSdProfit: profits.sampleSd, minProfit: profits.min, maxProfit: profits.max,
      quantiles: profits.quantiles,
      meanServed: rows.reduce((sum, run) => sum + run.served, 0) / rows.length,
      meanLost: rows.reduce((sum, run) => sum + run.lost, 0) / rows.length,
      winCount, tieCount, lossCount, winRate: winCount / rows.length, tieRate: tieCount / rows.length, lossRate: lossCount / rows.length,
      meanDeltaProfit: differences.mean, pairedDeltaSampleSd: differences.sampleSd, deltaQuantiles: differences.quantiles,
    };
  }).sort((left, right) => right.meanProfit - left.meanProfit
    || (left.strategyId < right.strategyId ? -1 : left.strategyId > right.strategyId ? 1 : 0));
}

/**
 * Cooperative batching. Default yields after every round, including before work,
 * so the browser can paint progress and process cancellation. No shared game state.
 */
export async function runExperiment(input, options = {}) {
  const checked = validateExperimentConfig(input);
  if (!checked.valid) throw new TypeError(checked.errors.join(' '));
  if (!isPlainRecord(options)) throw new TypeError('執行選項必須是一般物件。');
  const { batchSize = 1, onProgress, signal, yieldControl = () => new Promise((resolve) => setTimeout(resolve, 0)) } = options;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 100) throw new TypeError('分批大小須為 1～100 的整數。');
  if (onProgress !== undefined && typeof onProgress !== 'function') throw new TypeError('onProgress 必須是函式。');
  if (typeof yieldControl !== 'function') throw new TypeError('yieldControl 必須是函式。');
  if (signal !== undefined && (signal === null || typeof signal.aborted !== 'boolean')) throw new TypeError('signal 必須是有效的 AbortSignal。');
  const config = checked.config;
  const scenario = PRESET_SCENARIOS.find((item) => item.id === config.scenarioId);
  const strategies = getStrategies(config.mode);
  const seeds = Array.from({ length: config.sampleCount }, (_, index) => config.startSeed + index);
  const total = strategies.length * seeds.length;
  const baselineStrategyId = config.mode === 'basic' ? 'B211' : 'P0';
  const runs = [];
  let completed = 0;
  abortIfNeeded(signal);
  onProgress?.(Object.freeze({ completed, total, strategyId: null, seed: null }));
  abortIfNeeded(signal);
  await yieldControl();
  for (const strategy of strategies) {
    for (const seed of seeds) {
      abortIfNeeded(signal);
      runs.push(runStrategy(scenario, strategy, seed));
      completed += 1;
      if (completed % batchSize === 0 || completed === total) {
        onProgress?.(Object.freeze({ completed, total, strategyId: strategy.id, seed }));
        abortIfNeeded(signal);
        if (completed < total) await yieldControl();
      }
    }
  }
  abortIfNeeded(signal);
  if (runs.length !== total) throw new Error('實驗局數不完整，不能產生結果。');
  return {
    schemaVersion: 1, labVersion: LAB_VERSION, engineSha256: ENGINE_SHA256,
    config: { ...config }, scenario: structuredClone(scenario), employmentRules: { ...EMPLOYMENT_RULES },
    baselineStrategyId, statisticsMethods: structuredClone(STATISTICS_METHODS), seeds,
    strategies: structuredClone(strategies), totalRuns: runs.length, runs,
    summaries: createSummaries(strategies, runs, seeds, baselineStrategyId),
  };
}

function requireCompleteResult(result) {
  if (!isPlainRecord(result) || result.schemaVersion !== 1 || !Array.isArray(result.runs)
      || !Array.isArray(result.summaries) || !Array.isArray(result.strategies) || !Array.isArray(result.seeds)
      || result.totalRuns !== result.runs.length
      || result.runs.length !== result.strategies.length * result.seeds.length) {
    throw new TypeError('只能匯出已完整完成的實驗結果。');
  }
  const checked = validateExperimentConfig(result.config);
  if (!checked.valid) throw new TypeError('匯出結果的實驗設定不完整。');
  const definitions = getStrategies(checked.config.mode);
  const count = checked.config.sampleCount;
  if (result.strategies.length !== definitions.length || result.summaries.length !== definitions.length
      || result.seeds.length !== count || result.totalRuns !== definitions.length * count
      || result.seeds.some((seed, index) => seed !== checked.config.startSeed + index)
      || result.baselineStrategyId !== (checked.config.mode === 'basic' ? 'B211' : 'P0')) {
    throw new TypeError('匯出結果的策略、種子或總局數不完整。');
  }
  const summaryIds = new Set(result.summaries.map((summary) => summary.strategyId));
  if (summaryIds.size !== definitions.length || definitions.some((definition) => !summaryIds.has(definition.id))) {
    throw new TypeError('匯出結果缺少策略統計。');
  }
  for (let index = 0; index < result.runs.length; index += 1) {
    const run = result.runs[index];
    const definition = definitions[Math.floor(index / count)];
    if (run.strategyId !== definition.id || run.seed !== result.seeds[index % count]
        || METRIC_FIELDS.some((key) => !Number.isFinite(run[key]))) {
      throw new TypeError('匯出結果包含未配對、重複或無效的局資料。');
    }
  }
}

export function toJson(result) {
  requireCompleteResult(result);
  return JSON.stringify(result, null, 2) + '\n';
}

const CSV_COLUMNS = Object.freeze([
  'recordType', 'scenarioId', 'mode', 'startSeed', 'sampleCount', 'baselineStrategyId', 'engineSha256', 'labVersion',
  'metadataKey', 'metadataValue', 'strategyId', 'strategyLabel', 'allocation', 'initialStations', 'actions', 'seed',
  ...METRIC_FIELDS, 'finalAllocation', 'employmentHistory',
  'meanProfit', 'sampleSdProfit', 'minProfit', 'p05Profit', 'q1Profit', 'medianProfit', 'q3Profit', 'p95Profit', 'maxProfit',
  'meanServed', 'meanLost', 'winCount', 'tieCount', 'lossCount', 'winRate', 'tieRate', 'lossRate',
  'meanDeltaProfit', 'pairedDeltaSampleSd', 'p05DeltaProfit', 'p95DeltaProfit',
]);

function csvCell(value) {
  const text = value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

/** One UTF-8 CSV: metadata, strategy definitions, summaries and every paired run. */
export function toCsv(result) {
  requireCompleteResult(result);
  const common = {
    scenarioId: result.config.scenarioId, mode: result.config.mode, startSeed: result.config.startSeed,
    sampleCount: result.config.sampleCount, baselineStrategyId: result.baselineStrategyId,
    engineSha256: result.engineSha256, labVersion: result.labVersion,
  };
  const rows = [];
  for (const [metadataKey, metadataValue] of Object.entries({
    config: result.config, scenario: result.scenario, employmentRules: result.employmentRules,
    statisticsMethods: result.statisticsMethods, seeds: result.seeds, totalRuns: result.totalRuns,
  })) rows.push({ ...common, recordType: 'metadata', metadataKey, metadataValue });
  for (const strategy of result.strategies) {
    rows.push({ ...common, recordType: 'strategy', strategyId: strategy.id, strategyLabel: strategy.label,
      allocation: strategy.allocation, initialStations: strategy.initialStations, actions: strategy.actions });
  }
  for (const summary of result.summaries) {
    rows.push({ ...common, recordType: 'summary', ...summary, strategyLabel: summary.label,
      p05Profit: summary.quantiles.p05, q1Profit: summary.quantiles.q1, medianProfit: summary.quantiles.median,
      q3Profit: summary.quantiles.q3, p95Profit: summary.quantiles.p95,
      p05DeltaProfit: summary.deltaQuantiles.p05, p95DeltaProfit: summary.deltaQuantiles.p95 });
  }
  for (const run of result.runs) rows.push({ ...common, recordType: 'run', ...run });
  return '\uFEFF' + [CSV_COLUMNS.map(csvCell).join(','), ...rows.map((row) => CSV_COLUMNS.map((key) => csvCell(row[key])).join(','))].join('\r\n') + '\r\n';
}
