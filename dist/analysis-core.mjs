/**
 * 營運分析只整理情境參數與原引擎的實驗輸出，不推進或改寫模擬。
 * Nominal interval capacity is an upper bound only in the simplified model:
 * mean work, no carried queues, and instantaneous flow through the stations.
 * It is not a strict upper bound on a stochastic queued engine round.
 */
import { PRESET_SCENARIOS, validateScenario } from './engine.mjs';
import { getStrategies, toJson } from './lab-core.mjs';

export const ANALYSIS_VERSION = '1.0.0';
export const ANALYSIS_REFERENCE = Object.freeze({ startSeed: 1000, endSeed: 1199, sampleCount: 200 });

function checkedScenario(input) {
  const source = typeof input === 'string' ? PRESET_SCENARIOS.find((item) => item.id === input) : input;
  const checked = validateScenario(source);
  if (!checked.valid) throw new TypeError(`無法分析情境：${checked.errors.join(' ')}`);
  return checked.scenario;
}

function checkedAllocation(allocation) {
  if (!Array.isArray(allocation) || allocation.length !== 3
      || ![0, 1, 2].every((index) => Number.isInteger(allocation[index]) && allocation[index] >= 0)
      || allocation.reduce((total, value) => total + value, 0) !== 4) {
    throw new TypeError('分析配工須為三個非負整數，合計四人。');
  }
  return [...allocation];
}

function simpleBreakEven(scenario) {
  const contributionPerCup = scenario.price - scenario.unitCost;
  const roundFixedAndWages = scenario.fixedCost + 4 * scenario.wagePerWorker;
  // A nonpositive contribution has no increasing-sales break-even threshold.
  const cups = contributionPerCup > 0 ? roundFixedAndWages / contributionPerCup : null;
  return {
    contributionPerCup, roundFixedAndWages, cups,
    wholeCups: cups === null ? null : Math.ceil(cups),
    status: cups === null ? 'no-positive-contribution' : 'finite',
    assumption: '每杯完成製作都完成取餐；四人整局工資；沒有招募或解僱費。',
  };
}

/** All quantities retain full precision; rounding belongs to presentation. */
export function analyzeScenario(input, requestedAllocation = [1, 2, 1]) {
  const scenario = checkedScenario(input);
  const allocation = checkedAllocation(requestedAllocation);
  const boundaries = [...new Set([0, scenario.durationSeconds,
    ...scenario.events.flatMap((event) => [event.at, event.at + event.duration])])].sort((a, b) => a - b);
  const periods = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    const duration = end - start;
    const active = scenario.events.filter((event) => start >= event.at && start < event.at + event.duration);
    const arrivalFactor = active.reduce((product, event) => product * event.arrivalFactor, 1);
    const serviceFactors = [0, 1, 2].map((station) => active.reduce((product, event) => product * event.serviceFactors[station], 1));
    const arrivalRate = arrivalFactor / scenario.arrivalIntervalSeconds;
    const nominalArrivals = arrivalRate * duration;
    const requiredStaff = scenario.serviceSeconds.map((work, station) => arrivalRate * work * serviceFactors[station]);
    const utilization = requiredStaff.map((required, station) => allocation[station] === 0 ? Infinity : required / allocation[station]);
    const maxUtilization = Math.max(...utilization);
    const limitingStations = [0, 1, 2].filter((station) => utilization[station] === maxUtilization);
    const overloadedStations = [0, 1, 2].filter((station) => utilization[station] > 1);
    const serviceFraction = Math.min(1, ...requiredStaff.map((required, station) => allocation[station] / required));
    periods.push({
      start, end, duration, eventIds: active.map((event) => event.id), eventTitles: active.map((event) => event.title),
      arrivalFactor, serviceFactors, arrivalRate, nominalArrivals, requiredStaff, utilization,
      limitingStations, overloadedStations, bottleneckStations: maxUtilization > 1 ? limitingStations : [],
      maxUtilization, serviceFraction, nominalCapacity: nominalArrivals * serviceFraction,
    });
  }
  return {
    scenarioId: scenario.id, title: scenario.title, allocation,
    duration: scenario.durationSeconds, periods,
    weightedRequiredStaff: [0, 1, 2].map((station) => periods.reduce((sum, period) => sum + period.requiredStaff[station] * period.duration, 0) / scenario.durationSeconds),
    nominalArrivals: periods.reduce((sum, period) => sum + period.nominalArrivals, 0),
    nominalCapacity: periods.reduce((sum, period) => sum + period.nominalCapacity, 0),
    capacityMeaning: '各時段不保留積壓的簡化模型上限；不是逐局隨機排隊模擬的嚴格上限。',
    breakEven: simpleBreakEven(scenario),
  };
}

const EXTRA_MEANS = Object.freeze({
  meanPrepared: 'prepared', meanArrived: 'arrived', meanUnfinished: 'unfinished', meanWaste: 'waste',
  meanRevenue: 'revenue', meanMaterialCost: 'materialCost', meanWageCost: 'wageCost',
  meanHiringCost: 'hiringCost', meanDismissalCost: 'dismissalCost', meanLaborCost: 'laborCost',
  meanFixedCost: 'fixedCost',
});

/** Generated references are derived from actual complete lab runs, never expected values. */
export function compactExperiment(result) {
  // Existing export contract verifies definitions, seeds, row order, counts and finite metrics.
  toJson(result);
  const summaries = result.summaries.map((summary) => {
    const rows = result.runs.filter((run) => run.strategyId === summary.strategyId);
    const extra = {};
    for (const [target, source] of Object.entries(EXTRA_MEANS)) {
      extra[target] = rows.reduce((sum, row) => sum + row[source], 0) / rows.length;
    }
    extra.meanUncollectedPrepared = rows.reduce((sum, row) => sum + row.prepared - row.served, 0) / rows.length;
    return { ...structuredClone(summary), ...extra };
  });
  const marginalChecks = [];
  if (result.config.mode === 'advanced') {
    const baseline = new Map(result.runs.filter((run) => run.strategyId === 'P0').map((run) => [run.seed, run]));
    for (const strategy of getStrategies('advanced').filter((item) => item.id !== 'P0')) {
      const rows = result.runs.filter((run) => run.strategyId === strategy.id);
      let maxIdentityError = 0;
      for (const row of rows) {
        const base = baseline.get(row.seed);
        if (!base || row.fixedCost !== base.fixedCost) throw new Error('邊際分析需要同種子與相同固定成本。');
        const contributionDelta = (row.revenue - row.materialCost) - (base.revenue - base.materialCost);
        const laborDelta = (row.wageCost + row.hiringCost + row.dismissalCost) - (base.wageCost + base.hiringCost + base.dismissalCost);
        const error = Math.abs(contributionDelta - laborDelta - (row.profit - base.profit));
        if (error > 0.01) throw new Error(`策略 ${strategy.id}、種子 ${row.seed} 的邊際恆等式不成立。`);
        maxIdentityError = Math.max(maxIdentityError, error);
      }
      marginalChecks.push({ strategyId: strategy.id, pairedCount: rows.length, maxIdentityError });
    }
  }
  return {
    config: { ...result.config }, totalRuns: result.totalRuns, baselineStrategyId: result.baselineStrategyId,
    summaries, marginalChecks,
  };
}

export function getReferenceScenario(data, scenarioId) {
  const entry = data?.scenarios?.find((scenario) => scenario.scenarioId === scenarioId);
  if (!entry || !entry.basic || !entry.advanced) throw new TypeError('這個情境沒有已驗證的配對參考資料。');
  return entry;
}

/** Marginal amounts are means of the same paired 200-seed experiment. */
export function marginalAnalysis(experiment) {
  if (experiment?.config?.mode !== 'advanced' || !Array.isArray(experiment.summaries)) throw new TypeError('邊際分析須使用完整進階模式結果。');
  const baseline = experiment.summaries.find((summary) => summary.strategyId === 'P0');
  if (!baseline || experiment.summaries.length !== getStrategies('advanced').length) throw new TypeError('邊際分析缺少基準或策略。');
  return getStrategies('advanced').filter((strategy) => strategy.id !== 'P0').map((strategy) => {
    const row = experiment.summaries.find((summary) => summary.strategyId === strategy.id);
    if (!row || row.sampleCount !== baseline.sampleCount || row.meanFixedCost !== baseline.meanFixedCost) throw new TypeError('邊際分析的樣本與固定成本必須一致。');
    const meanContributionDelta = (row.meanRevenue - row.meanMaterialCost) - (baseline.meanRevenue - baseline.meanMaterialCost);
    const meanWageDelta = row.meanWageCost - baseline.meanWageCost;
    const meanHiringDelta = row.meanHiringCost - baseline.meanHiringCost;
    const meanDismissalDelta = row.meanDismissalCost - baseline.meanDismissalCost;
    const meanLaborDelta = meanWageDelta + meanHiringDelta + meanDismissalDelta;
    // Preserve the lab's mean of per-seed differences. Subtracting two means
    // can turn an exact half-cent boundary (7.325) into 7.324999999999989.
    const meanProfitDelta = row.meanDeltaProfit;
    const differenceOfMeans = row.meanProfit - baseline.meanProfit;
    if (!Number.isFinite(meanProfitDelta) || Math.abs(meanProfitDelta - differenceOfMeans) > 1e-9) {
      throw new Error('配對平均損益差與兩策略平均損益不一致。');
    }
    const identityError = Math.abs(meanContributionDelta - meanLaborDelta - meanProfitDelta);
    if (![meanContributionDelta, meanLaborDelta, meanProfitDelta].every(Number.isFinite) || identityError > 0.01) {
      throw new Error('平均邊際貢獻 − 平均新增人事費不等於平均損益差。');
    }
    return {
      strategyId: strategy.id, label: strategy.label, sampleCount: row.sampleCount,
      meanContributionDelta, meanWageDelta, meanHiringDelta, meanDismissalDelta, meanLaborDelta,
      meanProfitDelta, identityError, winRate: row.winRate, winCount: row.winCount,
      meanProfit: row.meanProfit, meanServed: row.meanServed,
      profitableOnAverage: meanProfitDelta > 0,
      conclusion: meanProfitDelta > 0 ? '這批客群平均有增加損益；仍要一起看勝出比例。' : meanProfitDelta < 0 ? '這批客群增加的貢獻未抵新增人事費。' : '這批客群平均損益相同。',
    };
  });
}

export function compareBreakEven(input, summary) {
  const scenario = checkedScenario(input);
  for (const key of ['meanServed', 'meanPrepared', 'meanProfit', 'meanLaborCost', 'meanFixedCost']) {
    if (!Number.isFinite(summary?.[key])) throw new TypeError('損益兩平比較需要完整的模擬平均數。');
  }
  const simple = simpleBreakEven(scenario);
  const meanUncollectedPrepared = summary.meanPrepared - summary.meanServed;
  const meanExtraMaterialCost = meanUncollectedPrepared * scenario.unitCost;
  const adjustedThreshold = simple.contributionPerCup > 0
    ? (summary.meanFixedCost + summary.meanLaborCost + meanExtraMaterialCost) / simple.contributionPerCup : null;
  return {
    ...simple, meanServed: summary.meanServed, meanProfit: summary.meanProfit,
    meanUncollectedPrepared, meanExtraMaterialCost, adjustedThreshold,
    reachesSimpleThreshold: simple.cups === null ? null : summary.meanServed >= simple.cups,
    actualNonnegativeProfit: summary.meanProfit >= 0,
    warning: '已做未取的飲料仍計材料費；達到簡式杯數不代表實際損益一定非負。',
  };
}

/** Policy derives from the reference experiment, not a scenario-to-ID lookup. */
export function chooseBestAdvancedStrategy(referenceScenario) {
  const experiment = referenceScenario?.advanced;
  if (!experiment || experiment.config?.mode !== 'advanced' || !Array.isArray(experiment.summaries)
      || experiment.summaries.length !== getStrategies('advanced').length) throw new TypeError('演示需要完整的進階策略參考資料。');
  const ranked = [...experiment.summaries].sort((a, b) => b.meanProfit - a.meanProfit || a.strategyId.localeCompare(b.strategyId, 'en'));
  const best = ranked[0];
  if (!Number.isFinite(best.meanProfit) || !getStrategies('advanced').some((strategy) => strategy.id === best.strategyId)) throw new TypeError('最佳策略資料無效。');
  return {
    strategyId: best.strategyId, label: best.label, meanProfit: best.meanProfit,
    winRate: best.winRate, meanDeltaProfit: best.meanDeltaProfit,
    source: { scenarioId: referenceScenario.scenarioId, mode: 'advanced', startSeed: experiment.config.startSeed,
      endSeed: experiment.config.startSeed + experiment.config.sampleCount - 1, sampleCount: experiment.config.sampleCount },
  };
}
