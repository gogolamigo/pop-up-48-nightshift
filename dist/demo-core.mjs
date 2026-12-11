/** A reproducible playback controller. All operations use the original engine. */
import { PRESET_SCENARIOS, createSimulation, stepSimulation, hireWorker, dismissWorker, getReport } from './engine.mjs';
import { getStrategies } from './lab-core.mjs';
import { ANALYSIS_DATA } from './analysis-data.mjs';
import { getReferenceScenario, chooseBestAdvancedStrategy } from './analysis-core.mjs';

export const DEMO_SPEED = 4;
const STATIONS = ['點單', '調飲', '取餐'];
const sessions = new WeakMap();
function freezeTree(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freezeTree); Object.freeze(value); }
  return value;
}

export function createDemoPlan(scenarioId, mode) {
  const scenario = PRESET_SCENARIOS.find(item => item.id === scenarioId);
  if (!scenario) throw new TypeError('演示僅支援三個內建情境。');
  if (!['basic', 'advanced'].includes(mode)) throw new TypeError('演示模式須為 basic 或 advanced。');
  let strategyId = 'B121';
  let evidence = { type: 'designed-basic-allocation', description: '基礎演示依專案設計使用 [1,2,1]，展示調飲站的分工。' };
  if (mode === 'advanced') {
    const ranked = chooseBestAdvancedStrategy(getReferenceScenario(ANALYSIS_DATA, scenarioId));
    strategyId = ranked.strategyId;
    evidence = { type: 'paired-reference-ranking', ...ranked };
  }
  const strategy = getStrategies(mode).find(item => item.id === strategyId);
  if (!strategy) throw new Error('演示策略不在目前的實驗室策略清單內。');
  return freezeTree({ scenarioId, mode, seed: scenario.seed, speed: DEMO_SPEED,
    scenario: structuredClone(scenario), strategy: structuredClone(strategy), evidence,
    baselineAllocation: [2, 1, 1], baselineInitialStations: [0, 0, 1, 2] });
}

function internalOf(session) {
  const internal = sessions.get(session);
  if (!internal) throw new TypeError('請使用 createDemoSession 建立演示。');
  return internal;
}

function applyAction(internal, action) {
  const state = internal.state;
  if (Math.abs(state.time - action.at) > 1e-9) throw new Error('演示操作未對齊指定的模擬時間。');
  let result;
  if (action.type === 'hire') {
    result = hireWorker(state, action.station);
    if (result.ok) internal.hires.set(action.hireKey, result.workerId);
  } else if (action.type === 'dismiss') {
    const id = internal.hires.get(action.hireKey);
    if (!id) throw new Error('演示找不到對應的新進員工。');
    result = dismissWorker(state, id);
  } else throw new Error('演示包含未支援的操作。');
  if (!result.ok) throw new Error(`演示操作失敗：${result.error || action.type}`);
}

export function createDemoSession(scenarioId, mode) {
  const plan = createDemoPlan(scenarioId, mode);
  const state = createSimulation(plan.scenario, [...plan.strategy.allocation], {
    mode, initialStations: [...plan.strategy.initialStations],
  });
  const internal = { state, plan, status: 'running', hires: new Map(), actionIndex: 0,
    requestedTime: 0, compensation: 0, comparison: null };
  while (internal.actionIndex < plan.strategy.actions.length && plan.strategy.actions[internal.actionIndex].at === 0) {
    applyAction(internal, plan.strategy.actions[internal.actionIndex++]);
  }
  const session = Object.freeze({
    get state() { return internal.state; }, get plan() { return internal.plan; },
    get status() { return internal.status; },
  });
  sessions.set(session, internal);
  return session;
}

/** deltaSeconds is simulation time; the caller applies the 4× wall-clock speed. */
export function advanceDemo(session, deltaSeconds) {
  const internal = internalOf(session);
  if (internal.status !== 'running') return internal.state;
  if (typeof deltaSeconds !== 'number' || !Number.isFinite(deltaSeconds) || deltaSeconds < 0) {
    throw new TypeError('演示推進時間須為非負的有限數字。');
  }
  const delta = Math.min(deltaSeconds, internal.state.duration - internal.requestedTime);
  const corrected = delta - internal.compensation;
  const target = Math.min(internal.state.duration, internal.requestedTime + corrected);
  internal.compensation = (target - internal.requestedTime) - corrected;
  let cursor = internal.requestedTime;
  const actions = internal.plan.strategy.actions;
  while (internal.actionIndex < actions.length && actions[internal.actionIndex].at <= target + 1e-9) {
    const action = actions[internal.actionIndex++];
    stepSimulation(internal.state, action.at - cursor);
    cursor = action.at;
    applyAction(internal, action);
  }
  stepSimulation(internal.state, target - cursor);
  internal.requestedTime = target;
  if (internal.state.ended) internal.status = 'completed';
  return internal.state;
}

export function abortDemo(session) {
  const internal = internalOf(session);
  if (internal.status === 'running') {
    internal.status = 'aborted';
    internal.actionIndex = internal.plan.strategy.actions.length;
    internal.hires.clear();
    internal.comparison = null;
  }
  return internal.status;
}

export function getDemoComparison(session) {
  const internal = internalOf(session);
  if (internal.status !== 'completed') return null;
  if (!internal.comparison) {
    const { plan } = internal;
    const baseline = createSimulation(plan.scenario, [...plan.baselineAllocation], {
      mode: plan.mode, initialStations: [...plan.baselineInitialStations],
    });
    stepSimulation(baseline, baseline.duration);
    internal.comparison = freezeTree({ plan: structuredClone(plan), result: getReport(internal.state), baseline: getReport(baseline) });
  }
  return internal.comparison;
}

export function getDemoCaption(session) {
  const internal = internalOf(session);
  const { state, plan } = internal;
  if (internal.status === 'aborted') return { kind: 'aborted', text: '演示已中止，這場未完成的演示不列入紀錄。' };
  if (state.ended) return { kind: 'ended', text: '打烊了。用相同客群，比較演示策略與原配工 [2,1,1] 的完成量和損益。' };
  if (state.time < 8) return { kind: 'opening', text: `開始演示：${state.scenario.title}，以 [1,2,1] 分工，使用本情境預設客群。` };
  if (state.time < 20) {
    const hires = plan.strategy.actions.filter(action => action.at === 0 && action.type === 'hire');
    return { kind: 'staffing', text: hires.length
      ? `開局已付費招募 ${hires.length} 人，12 秒到職支援${hires.map(action => STATIONS[action.station]).join('與')}；新增人力也會增加費用。`
      : '這次把兩人安排在調飲站，點單與取餐各一人。固定四人，也能比較分工效果。' };
  }
  const freshEvent = state.activeEvents.find(event => state.time < event.at + 12);
  if (freshEvent) return { kind: 'event', text: `${freshEvent.title}：${freshEvent.description}` };
  if (state.time >= state.duration - 10) return { kind: 'closing', text: '即將收店。完成調飲就會計材料成本，顧客完成取餐才會認列收入。' };
  const queues = state.stations.map((station, index) => ({ station: index, waiting: station.queue.length }))
    .sort((a, b) => b.waiting - a.waiting || a.station - b.station);
  if (queues[0].waiting >= 3) return { kind: 'bottleneck', text: `${STATIONS[queues[0].station]}站已有 ${queues[0].waiting} 位排隊，是目前最明顯的隊伍。注意瓶頸會不會隨事件改變。` };
  if (state.activeEvents.length) return { kind: 'event', text: `目前事件：${state.activeEvents.map(event => event.title).join('、')}。觀察隊伍和新增人力能否配合需求。` };
  return { kind: 'watch', text: '目前各站排隊少於 3 人。繼續觀察服務量、等待與人事成本，結算時再一起比較。' };
}
