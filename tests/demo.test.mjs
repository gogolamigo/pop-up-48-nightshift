import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PRESET_SCENARIOS, createSimulation, stepSimulation, hireWorker, dismissWorker, getReport } from '../dist/engine.mjs';
import { createDemoPlan, createDemoSession, advanceDemo, abortDemo, getDemoComparison, getDemoCaption, DEMO_SPEED } from '../dist/demo-core.mjs';
import { ANALYSIS_DATA } from '../dist/analysis-data.mjs';
import { getReferenceScenario } from '../dist/analysis-core.mjs';

const evidence = [];
const appSource = readFileSync(new URL('../dist/app.mjs', import.meta.url), 'utf8');
function extractFunction(start, end) {
  const a = appSource.indexOf(start), b = appSource.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `unambiguous actual consumer boundary: ${start}`);
  assert.equal(appSource.indexOf(start, a + start.length), -1);
  return appSource.slice(a, b);
}
const consumerStep = extractFunction('function stepSimulation(state,deltaSeconds){', '\nfunction isBuiltIn');
const consumerFrame = extractFunction('function frame(timestamp){', "\n$('seed-input').value=");
const consumerStop = extractFunction('function stopDemo(){', '\nfunction renderGuide');
function manualRound(plan) {
  const state = createSimulation(plan.scenario, [...plan.strategy.allocation], { mode: plan.mode, initialStations: [...plan.strategy.initialStations] });
  const hires = new Map();
  for (const action of plan.strategy.actions) {
    stepSimulation(state, action.at - state.time);
    if (action.type === 'hire') {
      const hired = hireWorker(state, action.station);
      assert.equal(hired.ok, true);
      hires.set(action.hireKey, hired.workerId);
    } else assert.equal(dismissWorker(state, hires.get(action.hireKey)).ok, true);
  }
  stepSimulation(state, 180);
  return getReport(state);
}

test('demo policy is selected from the generated 200-seed reference, with default scenario seeds', () => {
  for (const scenario of PRESET_SCENARIOS) {
    for (const mode of ['basic', 'advanced']) {
      const plan = createDemoPlan(scenario.id, mode);
      assert.equal(plan.seed, scenario.seed);
      assert.deepEqual(plan.strategy.allocation, [1, 2, 1]);
      assert.equal(plan.speed, 4);
      assert.deepEqual(plan.baselineAllocation, [2, 1, 1]);
      if (mode === 'basic') assert.equal(plan.strategy.id, 'B121');
      else {
        const summaries = getReferenceScenario(ANALYSIS_DATA, scenario.id).advanced.summaries;
        const best = [...summaries].sort((a, b) => b.meanProfit - a.meanProfit || a.strategyId.localeCompare(b.strategyId))[0];
        assert.equal(plan.strategy.id, best.strategyId);
        assert.equal(plan.evidence.source.sampleCount, 200);
        assert.equal(plan.evidence.source.startSeed, 1000);
        assert.equal(plan.evidence.source.endSeed, 1199);
        assert.equal(plan.evidence.meanProfit, best.meanProfit);
      }
    }
  }
});

test('all six demos match full manual engine reports and real same-seed baseline reports', () => {
  for (const scenario of PRESET_SCENARIOS) {
    for (const mode of ['basic', 'advanced']) {
      const demo = createDemoSession(scenario.id, mode);
      const plan = demo.plan;
      const manual = manualRound(plan);
      assert.equal(getDemoComparison(demo), null);
      for (let i = 0; i < 1000 && demo.status === 'running'; i += 1) advanceDemo(demo, 0.73);
      assert.equal(demo.status, 'completed');
      const comparison = getDemoComparison(demo);
      assert.deepEqual(comparison.result, manual);
      const baseline = createSimulation(scenario, [2, 1, 1], { mode, initialStations: [0, 0, 1, 2] });
      stepSimulation(baseline, 180);
      assert.deepEqual(comparison.baseline, getReport(baseline));
      assert.equal(comparison.result.seed, comparison.baseline.seed);
      assert.equal(comparison.result.scenarioId, comparison.baseline.scenarioId);
      assert.equal(comparison.result.mode, comparison.baseline.mode);
      assert.equal(comparison.baseline.hiringCost, 0);
      assert.equal(comparison.baseline.dismissalCost, 0);
      evidence.push({ scenarioId: scenario.id, title: scenario.title, mode, seed: scenario.seed,
        strategyId: plan.strategy.id, result: comparison.result, baseline: comparison.baseline });
    }
  }
});

test('actual app frame and step wrapper play all demos at 4× and preserve the full report', () => {
  for (const scenario of PRESET_SCENARIOS) {
    for (const mode of ['basic', 'advanced']) {
      const session = createDemoSession(scenario.id, mode);
      const frame = new Function('demoSession', 'advanceDemo', 'engineStepSimulation', 'DEMO_SPEED', `
        const sim=demoSession.state;let phase='running',lastFrame=0,lastDisplay=0,speed=DEMO_SPEED;
        const motionQuery={matches:false};const scene={render(){}};
        const requestAnimationFrame=()=>{},renderDisplay=()=>{},finish=()=>{phase='ended';};
        ${consumerStep}
        ${consumerFrame}
        return frame;
      `)(session, advanceDemo, stepSimulation, DEMO_SPEED);
      for (let stamp = 1000; stamp <= 46000; stamp += 250) frame(stamp);
      assert.equal(session.status, 'completed');
      assert.deepEqual(getDemoComparison(session).result, manualRound(session.plan));
    }
  }
});

test('different frame partitions and oversized final steps give exactly the same demo report', () => {
  for (const mode of ['basic', 'advanced']) {
    const single = createDemoSession('lunch-rush', mode);
    advanceDemo(single, 180);
    const segmented = createDemoSession('lunch-rush', mode);
    const pieces = [1 / 60 * 4, .137, .05, .931, .00001];
    let i = 0;
    while (segmented.status === 'running') advanceDemo(segmented, pieces[i++ % pieces.length]);
    const oversized = createDemoSession('lunch-rush', mode);
    advanceDemo(oversized, 1e6);
    assert.deepEqual(getDemoComparison(segmented), getDemoComparison(single));
    assert.deepEqual(getDemoComparison(oversized), getDemoComparison(single));
  }
});

test('aborting freezes the abandoned engine state, produces no completed result, and a restart is fresh', () => {
  const demo = createDemoSession('weekday-warmup', 'advanced');
  advanceDemo(demo, 20.17);
  assert.equal(demo.state.staffing.activeCount, 5);
  const before = getReport(demo.state);
  assert.equal(abortDemo(demo), 'aborted');
  assert.equal(abortDemo(demo), 'aborted');
  advanceDemo(demo, 180);
  assert.deepEqual(getReport(demo.state), before);
  assert.equal(getDemoComparison(demo), null);
  const fresh = createDemoSession('weekday-warmup', 'advanced');
  assert.equal(fresh.state.time, 0);
  assert.equal(fresh.state.metrics.arrived, 0);
  assert.equal(fresh.state.staffing.activeCount, 4);
  assert.equal(fresh.state.staffing.pendingCount, 1);
  advanceDemo(fresh, 180);
  assert.deepEqual(getDemoComparison(fresh).result, manualRound(fresh.plan));
  assert.deepEqual(getReport(demo.state), before);
});

test('actual app stop handler restores the previous game and leaves history unchanged', () => {
  const abandoned = createDemoSession('lunch-rush', 'advanced');
  advanceDemo(abandoned, 20);
  const original = createSimulation(PRESET_SCENARIOS[1], [2, 1, 1]);
  const before = getReport(original);
  const restore = { sim: original, staffStations: [0, 0, 1, 2], initialAllocation: [2, 1, 1], initialStations: [0, 0, 1, 2], seed: '99', speed: 2, phase: 'ready', lastReport: null };
  const result = new Function('inputSession', 'restore', 'abortDemo', `
    let demoSession=inputSession,demoRestorePoint=restore,sim=inputSession.state,staffStations=[],initialAllocation=[],initialStations=[],speed=4,phase='running',lastReport=null,lastFrame=100,lastDisplay=100,dismissTarget='w4';
    const history=[{kept:true}],seedInput={value:'48621'};
    const $=id=>{if(id!=='seed-input')throw new Error('Unexpected DOM dependency '+id);return seedInput;};
    const demoActive=()=>Boolean(demoSession&&demoSession.status==='running');
    const renderStaff=()=>{},updateControls=()=>{},renderDisplay=()=>{},toast=()=>{};
    ${consumerStop}
    stopDemo();
    return {demoSession,demoRestorePoint,sim,staffStations,initialAllocation,initialStations,speed,phase,lastReport,lastFrame,lastDisplay,dismissTarget,history,seed:seedInput.value};
  `)(abandoned, restore, abortDemo);
  assert.equal(abandoned.status, 'aborted');
  assert.equal(result.demoSession, null);
  assert.equal(result.demoRestorePoint, null);
  assert.equal(result.sim, original);
  assert.deepEqual(getReport(original), before);
  assert.deepEqual(result.history, [{ kept: true }]);
  assert.equal(result.phase, 'ready');
  assert.equal(result.speed, 2);
  assert.equal(result.seed, '99');
  assert.equal(result.lastFrame, 0);
  assert.equal(result.lastDisplay, 0);
  assert.equal(result.dismissTarget, null);
});

test('demo captions are derived from actual events, queues, staffing, and completion', () => {
  const session = createDemoSession('lunch-rush', 'basic');
  assert.equal(getDemoCaption(session).kind, 'opening');
  advanceDemo(session, 8);
  assert.equal(getDemoCaption(session).kind, 'staffing');
  advanceDemo(session, 37);
  assert.equal(getDemoCaption(session).kind, 'event');
  assert.ok(session.state.activeEvents.length);
  let observedBottleneck = false;
  for (let time = 46; time < 170; time += 1) {
    advanceDemo(session, 1);
    const caption = getDemoCaption(session);
    if (caption.kind === 'bottleneck') {
      assert.ok(session.state.stations.some(station => station.queue.length >= 3));
      observedBottleneck = true;
    }
  }
  assert.equal(observedBottleneck, true);
  advanceDemo(session, 180);
  assert.equal(getDemoCaption(session).kind, 'ended');
});

test('unknown scenario/mode/session and invalid time are rejected without changing active state', () => {
  assert.throws(() => createDemoSession('custom', 'basic'), /內建/);
  assert.throws(() => createDemoPlan('weekday-warmup', 'invalid'), /模式/);
  assert.throws(() => advanceDemo({}, 1), /createDemoSession/);
  const demo = createDemoSession('equipment-surprise', 'advanced');
  const before = getReport(demo.state);
  for (const value of [-1, Infinity, NaN, '1', null]) assert.throws(() => advanceDemo(demo, value), /非負/);
  assert.deepEqual(getReport(demo.state), before);
  advanceDemo(demo, 0);
  assert.deepEqual(getReport(demo.state), before);
});

after(() => {
  if (process.env.POPUP48_DEMO_TRACE_PATH) {
    const sha256 = value => createHash('sha256').update(value).digest('hex');
    writeFileSync(process.env.POPUP48_DEMO_TRACE_PATH, JSON.stringify({
      appSha256: sha256(appSource), actualStepConsumerSha256: sha256(consumerStep),
      actualFrameConsumerSha256: sha256(consumerFrame), actualStopConsumerSha256: sha256(consumerStop),
      engineSha256: sha256(readFileSync(new URL('../dist/engine.mjs', import.meta.url))),
      comparisons: evidence,
    }, null, 2));
  }
});
