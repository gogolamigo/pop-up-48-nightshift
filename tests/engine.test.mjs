import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRESET_SCENARIOS,
  validateScenario,
  createSimulation,
  stepSimulation,
  setAllocation,
  getReport,
  EMPLOYMENT_RULES,
  hireWorker,
  dismissWorker,
  assignWorker,
} from '../dist/engine.mjs';

function scenario(overrides = {}) {
  return {
    ...structuredClone(PRESET_SCENARIOS[0]),
    id: 'test-round',
    title: '行為驗證用情境',
    subtitle: '虛構參數',
    description: '用來驗證同一到客條件下的分工、排隊與成本。',
    seed: 0,
    events: [],
    ...overrides,
  };
}

function closeTo(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be within ${tolerance} of ${expected}`);
}

function advanceBy(state, seconds, chunks = [seconds]) {
  let elapsed = 0;
  let index = 0;
  while (elapsed < seconds - 1e-10) {
    const amount = Math.min(chunks[index % chunks.length], seconds - elapsed);
    stepSimulation(state, amount);
    elapsed += amount;
    index += 1;
  }
}

function runReplay(chunks) {
  const state = createSimulation(PRESET_SCENARIOS[1]);
  advanceBy(state, 40, chunks);
  assert.equal(setAllocation(state, [2, 1, 1]), true);
  advanceBy(state, 50, chunks);
  assert.equal(setAllocation(state, [1, 2, 1]), true);
  advanceBy(state, 40, chunks);
  assert.equal(setAllocation(state, [1, 1, 2]), true);
  advanceBy(state, 50, chunks);
  return state;
}

function assertConservation(state) {
  const m = state.metrics;
  assert.equal(m.arrived, state.customers.length);
  assert.equal(m.arrived, m.served + m.lost + m.unfinished);
  assert.equal(m.served, state.customers.filter((person) => person.stage === 'served').length);
  assert.equal(m.lost, state.customers.filter((person) => person.stage === 'lost').length);
  assert.equal(m.prepared, state.customers.filter((person) => person.preparedAt !== null).length);
  const pickup = state.customers.filter((person) => person.stage === 'pickup').length;
  assert.equal(m.prepared, m.served + m.waste + pickup);
  const occupied = state.stations.flatMap((station) => [...station.queue, ...station.active]);
  assert.equal(new Set(occupied).size, occupied.length, 'a person may occupy only one station position');
  assert.equal(occupied.length, m.unfinished);
  for (const station of state.stations) {
    for (const id of station.queue) {
      const person = state.customers.find((customer) => customer.id === id);
      assert.equal(person.stage, station.id);
      assert.equal(person.phase, 'waiting');
    }
    for (const id of station.active) {
      const person = state.customers.find((customer) => customer.id === id);
      assert.equal(person.stage, station.id);
      assert.equal(person.phase, 'service');
      assert.ok(person.remainingWork > 0);
    }
  }
  for (const value of Object.values(m)) assert.ok(Number.isFinite(value));
  assert.ok(m.satisfaction >= 0 && m.satisfaction <= 100);
  assert.ok(m.arrived <= 180);
}

test('three bounded zh-TW presets preserve every customer and drink throughout the round', () => {
  assert.equal(PRESET_SCENARIOS.length, 3);
  for (const preset of PRESET_SCENARIOS) {
    assert.equal(validateScenario(preset).valid, true);
    assert.match(preset.title, /[\u3400-\u9fff]/u);
    const state = createSimulation(preset);
    for (let second = 0; second < 180; second += 1) {
      stepSimulation(state, 1);
      assertConservation(state);
    }
    assert.equal(state.time, 180);
    assert.equal(state.ended, true);
    assert.ok(state.metrics.served > 0);
    assert.ok(state.metrics.unfinished > 0, 'closing must retain unfinished guests');
    assert.equal(state.history.length, 181);
    assert.deepEqual(state.history.map((point) => point.time), Array.from({ length: 181 }, (_, index) => index));
  }
});

test('playback speed and frame partition do not change an identical action replay', () => {
  const coarse = runReplay([180]);
  const regular = runReplay([1 / 60]);
  const irregular = runReplay([0.007, 0.113, 0.021, 0.399, 0.05]);
  assert.deepEqual(regular, coarse);
  assert.deepEqual(irregular, coarse);
  assert.deepEqual(getReport(regular), getReport(coarse));
});

test('staff changes leave arrivals and pre-sampled service requirements fair', () => {
  const input = scenario({ patienceSeconds: 180, serviceSeconds: [4, 7, 3], arrivalIntervalSeconds: 4 });
  const normal = createSimulation(input, [1, 2, 1]);
  const changed = createSimulation(input, [2, 1, 1]);
  const observed = [new Map(), new Map()];
  for (let tick = 0; tick < 3600; tick += 1) {
    if (tick === 1200) setAllocation(changed, [1, 1, 2]);
    if (tick === 2400) setAllocation(changed, [1, 2, 1]);
    for (const [index, state] of [normal, changed].entries()) {
      stepSimulation(state, 0.05);
      for (const person of state.customers) {
        if (['served', 'lost'].includes(person.stage)) continue;
        const key = `${person.id}:${person.stage}`;
        if (!observed[index].has(key)) observed[index].set(key, person.remainingWork);
      }
    }
  }
  assert.deepEqual(normal.customers.map(({ id, arrivedAt }) => ({ id, arrivedAt })), changed.customers.map(({ id, arrivedAt }) => ({ id, arrivedAt })));
  let sharedStages = 0;
  for (const [key, work] of observed[0]) {
    if (observed[1].has(key)) {
      assert.equal(observed[1].get(key), work, `work must match for ${key}`);
      sharedStages += 1;
    }
  }
  assert.ok(sharedStages > 80, 'check service requirements across many customers and all three stages');
  assert.notEqual(normal.metrics.served, changed.metrics.served, 'allocation must make an actual difference');
});

test('financial arithmetic charges materials at preparation and money only at pickup', () => {
  const input = scenario({ arrivalIntervalSeconds: 2, serviceSeconds: [0.5, 0.5, 12], patienceSeconds: 8, price: 57.5, unitCost: 17.25, fixedCost: 113.5, wagePerWorker: 42.25 });
  const state = createSimulation(input);
  assert.equal(state.metrics.laborCost, 169, 'four workers include the owner');
  assert.equal(state.metrics.profit, -282.5);
  let observedPreparedWithoutSale = false;
  for (let second = 0; second < 180; second += 1) {
    stepSimulation(state, 1);
    const served = state.customers.filter((person) => person.servedAt !== null).length;
    const prepared = state.customers.filter((person) => person.preparedAt !== null).length;
    if (prepared > 0 && served === 0) observedPreparedWithoutSale = true;
    assert.equal(state.metrics.revenue, served * 57.5);
    assert.equal(state.metrics.materialCost, prepared * 17.25);
    assert.equal(state.metrics.laborCost, 169);
    assert.equal(state.metrics.fixedCost, 113.5);
    assert.equal(state.metrics.profit, served * 57.5 - prepared * 17.25 - 169 - 113.5);
    assertConservation(state);
  }
  assert.ok(observedPreparedWithoutSale);
  assert.ok(state.metrics.waste > 0, 'prepared drinks abandoned in the pickup queue are waste');
  assert.equal(state.metrics.waste, state.customers.filter((person) => person.stage === 'lost' && person.preparedAt !== null).length);
});

test('zero-staff stations halt their own work without creating phantom sales', () => {
  const input = scenario({ arrivalIntervalSeconds: 3, serviceSeconds: [1, 1, 1], patienceSeconds: 10 });
  for (const allocation of [[0, 2, 2], [2, 0, 2], [2, 2, 0]]) {
    const state = createSimulation(input, allocation);
    stepSimulation(state, 180);
    assertConservation(state);
    assert.equal(state.metrics.served, 0);
    assert.equal(state.metrics.revenue, 0);
    assert.ok(state.metrics.lost > 0);
    if (allocation[0] === 0 || allocation[1] === 0) assert.equal(state.metrics.prepared, 0);
    else assert.ok(state.metrics.prepared > 0);
  }
});

test('moving staff preserves work, shares capacity, and cannot advance a paused round', () => {
  const state = createSimulation(scenario({ arrivalIntervalSeconds: 3, serviceSeconds: [60, 60, 60], patienceSeconds: 180 }), [4, 0, 0]);
  stepSimulation(state, 15);
  assert.equal(state.stations[0].active.length, 4);
  const ids = [...state.stations[0].active];
  const before = ids.map((id) => state.customers[id - 1].remainingWork);
  assert.equal(setAllocation(state, [1, 2, 1]), true);
  assert.deepEqual(ids.map((id) => state.customers[id - 1].remainingWork), before);
  assert.equal(state.time, 15);
  stepSimulation(state, 1);
  for (let index = 0; index < ids.length; index += 1) closeTo(before[index] - state.customers[ids[index] - 1].remainingWork, 0.25);
  const suspended = ids.map((id) => state.customers[id - 1].remainingWork);
  assert.equal(setAllocation(state, [0, 2, 2]), true);
  stepSimulation(state, 5);
  assert.deepEqual(ids.map((id) => state.customers[id - 1].remainingWork), suspended);
  for (const id of ids) assert.equal(state.customers[id - 1].stage, 'order', 'active service does not abandon while suspended');
  assertConservation(state);
  assert.equal(setAllocation(state, [4, 0, 0]), true);
  stepSimulation(state, 1);
  for (let index = 0; index < ids.length; index += 1) closeTo(suspended[index] - state.customers[ids[index] - 1].remainingWork, 1);
});

test('events use inclusive start and exclusive end and affect service only in that interval', () => {
  const input = scenario({ arrivalIntervalSeconds: 5, serviceSeconds: [60, 60, 60], patienceSeconds: 180, events: [
    { id: 'slow-order', at: 10, duration: 2, title: '點餐變慢', description: '測試邊界', arrivalFactor: 1, serviceFactors: [2, 1, 1] },
  ] });
  const state = createSimulation(input, [4, 0, 0]);
  stepSimulation(state, 9.95);
  assert.equal(state.activeEvents.length, 0);
  const first = state.customers[0];
  const before = first.remainingWork;
  stepSimulation(state, 0.05);
  closeTo(before - first.remainingWork, 0.05);
  assert.equal(state.time, 10);
  assert.equal(state.activeEvents[0].id, 'slow-order');
  const atStart = first.remainingWork;
  stepSimulation(state, 0.05);
  closeTo(atStart - first.remainingWork, 0.025);
  stepSimulation(state, 1.9);
  assert.equal(state.activeEvents.length, 1);
  stepSimulation(state, 0.05);
  assert.equal(state.time, 12);
  assert.equal(state.activeEvents.length, 0);
  const after = first.remainingWork;
  stepSimulation(state, 0.05);
  closeTo(after - first.remainingWork, 0.05);
  assert.ok(state.log.some((event) => event.time === 10 && event.text === '事件開始：點餐變慢'));
  assert.ok(state.log.some((event) => event.time === 12 && event.text === '事件結束：點餐變慢'));
});

test('an arrival event changes demand during its advertised window', () => {
  const plain = createSimulation(scenario({ arrivalIntervalSeconds: 6 }), [0, 4, 0]);
  const busy = createSimulation(scenario({ arrivalIntervalSeconds: 6, events: [
    { id: 'rush', at: 60, duration: 30, title: '人潮', description: '', arrivalFactor: 3, serviceFactors: [1, 1, 1] },
  ] }), [0, 4, 0]);
  stepSimulation(plain, 60);
  stepSimulation(busy, 60);
  assert.deepEqual(plain.customers, busy.customers, 'nothing changes before the event starts');
  const plainBefore = plain.metrics.arrived;
  const busyBefore = busy.metrics.arrived;
  stepSimulation(plain, 30);
  stepSimulation(busy, 30);
  assert.ok(busy.metrics.arrived - busyBefore >= 2 * (plain.metrics.arrived - plainBefore));
  assert.equal(busy.activeEvents.length, 0);
});

test('waiting and satisfaction formulas match their declared populations', () => {
  const state = createSimulation(scenario({ arrivalIntervalSeconds: 2.8, patienceSeconds: 20, serviceSeconds: [3, 9, 3] }));
  stepSimulation(state, 180);
  const served = state.customers.filter((person) => person.stage === 'served');
  assert.ok(served.length > 0 && state.metrics.lost > 0 && state.metrics.unfinished > 0);
  const average = served.reduce((sum, person) => sum + person.totalWait, 0) / served.length;
  closeTo(state.metrics.avgWait, average, 0.0051);
  const satisfaction = served.reduce((sum, person) => sum + Math.max(20, 100 * (1 - person.totalWait / 20)), 0) / state.customers.length;
  closeTo(state.metrics.satisfaction, satisfaction, 0.051);
  closeTo(state.metrics.completionRate, 100 * served.length / state.customers.length, 0.051);
});

test('validation allowlists fields without mutating the supplied scenario', () => {
  const input = scenario({ harmlessExtra: '可移除', events: [{ id: 'one', at: 20, duration: 10, title: '事件', description: '', arrivalFactor: 1, serviceFactors: [1, 1, 1], extra: 123 }] });
  const before = JSON.stringify(input);
  const result = validateScenario(input);
  assert.equal(result.valid, true);
  assert.equal('harmlessExtra' in result.scenario, false);
  assert.equal('extra' in result.scenario.events[0], false);
  stepSimulation(createSimulation(input), 180);
  assert.equal(JSON.stringify(input), before);
  const optional = scenario();
  delete optional.durationSeconds;
  delete optional.events;
  assert.equal(validateScenario(optional).scenario.durationSeconds, 180);
});

test('validation rejects unsafe structures, invalid ranges and oversized demand', () => {
  const invalid = [
    null, [], 'text',
    scenario({ schemaVersion: 2 }),
    scenario({ seed: -1 }), scenario({ seed: 4294967296 }), scenario({ seed: 0.5 }),
    scenario({ price: Number.NaN }), scenario({ price: Infinity }), scenario({ price: 12.345 }),
    scenario({ price: undefined }), scenario({ unitCost: -1 }), scenario({ serviceSeconds: [1, 2] }),
    scenario({ title: '<img src=x onerror=alert(1)>' }), scenario({ title: '\u202E倒序' }),
    scenario({ description: '長'.repeat(501) }), scenario({ durationSeconds: 60 }),
    scenario({ events: [{ id: 'late', at: 170, duration: 20, title: '太晚', description: '', arrivalFactor: 1, serviceFactors: [1, 1, 1] }] }),
    scenario({ arrivalIntervalSeconds: 1.5, events: [{ id: 'too-busy', at: 0, duration: 180, title: '太多人', description: '', arrivalFactor: 4, serviceFactors: [1, 1, 1] }] }),
    JSON.parse('{"__proto__":{"polluted":true}}'),
    scenario({ extra: () => 1 }),
  ];
  const cycle = scenario();
  cycle.extra = cycle;
  invalid.push(cycle);
  let getterCalls = 0;
  const getter = scenario();
  Object.defineProperty(getter, 'title', { enumerable: true, get() { getterCalls += 1; return '不應執行'; } });
  invalid.push(getter);
  for (const input of invalid) {
    const result = validateScenario(input);
    assert.equal(result.valid, false);
    assert.equal(result.scenario, null);
    assert.ok(result.errors.length > 0);
    assert.ok(result.errors.every((message) => typeof message === 'string' && /[\u3400-\u9fff]/u.test(message)));
  }
  assert.equal(getterCalls, 0);
  assert.equal({}.polluted, undefined);
});

test('seed zero is valid, reproducible and distinct from seed one; uint32 maximum is valid', () => {
  const zeroA = createSimulation(scenario({ seed: 0 }));
  const zeroB = createSimulation(scenario({ seed: 0 }));
  const one = createSimulation(scenario({ seed: 1 }));
  assert.equal(validateScenario(scenario({ seed: 4294967295 })).valid, true);
  stepSimulation(zeroA, 180);
  advanceBy(zeroB, 180, [0.031, 0.019, 0.3]);
  stepSimulation(one, 180);
  assert.equal(zeroA.seed, 0);
  assert.deepEqual(zeroA, zeroB);
  assert.notDeepEqual(zeroA.customers.map((person) => person.arrivedAt), one.customers.map((person) => person.arrivedAt));
});

test('invalid allocation and deltas do not mutate state, large deltas end once, reports are snapshots', () => {
  const state = createSimulation(scenario());
  const initial = JSON.stringify(state);
  for (const allocation of [[0, 0, 0], [1, 1, 1], [1, 1, 3], [-1, 3, 2], [1.5, 1.5, 1], [4], Object.assign(new Array(3), { 0: 4 }), null]) {
    assert.equal(setAllocation(state, allocation), false);
  }
  for (const delta of [NaN, Infinity, -1, 0, '1']) stepSimulation(state, delta);
  assert.equal(JSON.stringify(state), initial);
  stepSimulation(state, Number.MAX_VALUE);
  assert.equal(state.time, 180);
  assert.equal(state.ended, true);
  const final = JSON.stringify(state);
  stepSimulation(state, 180);
  assert.equal(setAllocation(state, [4, 0, 0]), false);
  assert.equal(JSON.stringify(state), final);
  const report = getReport(state);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  report.allocation[0] = 99;
  report.history[0].profit = 99;
  report.allocationHistory[0].allocation[0] = 99;
  assert.equal(JSON.stringify(state), final);
});

function advanced(input = scenario(), allocation = [1, 2, 1], options = {}) {
  return createSimulation(input, allocation, { mode: 'advanced', ...options });
}

function rejectWithoutChange(state, action) {
  const before = JSON.stringify(state);
  const result = action();
  assert.equal(result.ok, false);
  assert.match(result.error, /[\u3400-\u9fff]/u);
  assert.equal(JSON.stringify(state), before, 'rejected actions cannot change public state or charge fees');
  return result;
}

function assertWorkforce(state) {
  const active = state.workers.filter((worker) => worker.status === 'active');
  const pending = state.workers.filter((worker) => worker.status === 'pending');
  assert.equal(active.length, state.staffing.activeCount);
  assert.equal(pending.length, state.staffing.pendingCount);
  assert.ok(active.length + pending.length <= 6);
  assert.deepEqual(state.allocation, [0, 1, 2].map((station) => active.filter((worker) => worker.station === station).length));
  assert.equal(state.workers.filter((worker) => worker.isOwner).length, 1);
  assert.equal(state.workers.find((worker) => worker.isOwner).status, 'active');
  assert.equal(new Set(state.workers.map((worker) => worker.id)).size, state.workers.length);
  assert.equal(state.staffing.feesSpent, state.metrics.hiringCost + state.metrics.dismissalCost);
  assert.equal(state.staffing.remainingBudget, 240 - state.staffing.feesSpent);
  assert.ok(state.staffing.remainingBudget >= 0);
  closeTo(state.metrics.laborCost, state.metrics.wageCost + state.metrics.hiringCost + state.metrics.dismissalCost);
  closeTo(state.metrics.profit, state.metrics.revenue - state.metrics.materialCost - state.metrics.laborCost - state.metrics.fixedCost);
}

test('basic mode retains all six published v1 preset outcomes and original four-person wages', () => {
  assert.deepEqual(EMPLOYMENT_RULES, {
    maxWorkers: 6, hireFee: 60, dismissFee: 30, arrivalDelay: 12, minServiceSeconds: 24, adjustmentBudget: 240,
  });
  assert.ok(Object.isFrozen(EMPLOYMENT_RULES));
  const expected = [
    [41, 16, 15, 10, 16, 0, 25.35, -168], [41, 30, 0, 11, 32, 0, 12.87, 374],
    [50, 17, 26, 7, 17, 0, 21.48, -135], [50, 27, 15, 8, 30, 2, 14.34, 240],
    [38, 14, 13, 11, 14, 0, 26.22, -268], [38, 28, 0, 10, 28, 0, 12.88, 404],
  ];
  let index = 0;
  for (const preset of PRESET_SCENARIOS) {
    for (const allocation of [[2, 1, 1], [1, 2, 1]]) {
      const state = createSimulation(preset, allocation);
      assert.equal(state.mode, 'basic');
      assert.equal(state.metrics.wageCost, 480);
      stepSimulation(state, 180);
      const m = state.metrics;
      assert.deepEqual([m.arrived, m.served, m.lost, m.unfinished, m.prepared, m.waste, m.avgWait, m.profit], expected[index++]);
      assert.equal(m.wageCost, m.laborCost);
      assert.equal(m.hiringCost, 0);
      assert.equal(m.dismissalCost, 0);
      assertWorkforce(state);
    }
  }
});

test('initialStations preserves individual identity and both modes permit free individual reassignment', () => {
  for (const mode of ['basic', 'advanced']) {
    const initialStations = [2, 1, 0, 1];
    const state = createSimulation(scenario(), [1, 2, 1], { mode, initialStations });
    assert.deepEqual(state.workers.map(({ id, station, isOwner }) => ({ id, station, isOwner })), [
      { id: 'w0', station: 2, isOwner: true }, { id: 'w1', station: 1, isOwner: false },
      { id: 'w2', station: 0, isOwner: false }, { id: 'w3', station: 1, isOwner: false },
    ]);
    initialStations[0] = 0;
    assert.equal(state.initialStations[0], 2, 'caller arrays are copied');
    const beforeMoney = structuredClone(state.metrics);
    assert.deepEqual(assignWorker(state, 'w0', 0), { ok: true, workerId: 'w0' });
    assert.deepEqual(state.allocation, [2, 2, 0]);
    assert.equal(state.time, 0);
    assert.deepEqual(state.metrics, beforeMoney);
    assert.deepEqual(state.initialStations, [2, 1, 0, 1]);
    assert.equal(state.workers[0].station, 0);
    assert.equal(state.workers[0].isOwner, true);
    assertWorkforce(state);
    if (mode === 'basic') {
      rejectWithoutChange(state, () => hireWorker(state, 1));
      rejectWithoutChange(state, () => dismissWorker(state, 'w1'));
    }
  }
  for (const options of [null, [], 'advanced', { mode: null }, { mode: 'other' },
    { initialStations: null }, { initialStations: [0, 1, 2] }, { initialStations: [0, 1, 2, 3] },
    { initialStations: [0, 1, 1, 1] }, { initialStations: [0, 1.5, 0.5, 2] }]) {
    assert.throws(() => createSimulation(scenario(), [1, 2, 1], options), TypeError);
  }
  let getterCalls = 0;
  const options = {};
  Object.defineProperty(options, 'initialStations', { get() { getterCalls += 1; return [0, 1, 1, 2]; } });
  assert.throws(() => createSimulation(scenario(), [1, 2, 1], options), TypeError);
  assert.equal(getterCalls, 0);
});

test('hired people add neither production nor wages before the exact arrival boundary', () => {
  const input = scenario({ wagePerWorker: 180, serviceSeconds: [60, 60, 60], patienceSeconds: 180, arrivalIntervalSeconds: 3 });
  const state = advanced(input, [0, 4, 0]);
  assert.equal(state.metrics.wageCost, 0);
  assert.deepEqual(hireWorker(state, 0), { ok: true, workerId: 'w4' });
  assert.equal(state.metrics.hiringCost, 60);
  assert.equal(state.metrics.wageCost, 0);
  assert.equal(state.staffing.remainingBudget, 180);
  const hire = state.workers.find((worker) => worker.id === 'w4');
  assert.equal(hire.status, 'pending');
  assert.equal(hire.readyAt, 12);
  assert.equal(hire.joinedAt, null);
  rejectWithoutChange(state, () => dismissWorker(state, 'w4'));
  rejectWithoutChange(state, () => assignWorker(state, 'w4', 2));
  stepSimulation(state, 11.95);
  assert.equal(hire.status, 'pending');
  assert.equal(state.metrics.wageCost, 47.8);
  const first = state.customers[0];
  const unstartedWork = first.remainingWork;
  assert.equal(first.phase, 'waiting');
  stepSimulation(state, 0.05);
  assert.equal(state.time, 12);
  assert.equal(hire.status, 'active');
  assert.equal(hire.joinedAt, 12);
  assert.equal(state.metrics.wageCost, 48, 'arrival itself does not charge prior time');
  assert.equal(first.remainingWork, unstartedWork, 'arrival itself does not perform prior work');
  assert.deepEqual(state.allocation, [1, 4, 0]);
  stepSimulation(state, 0.05);
  closeTo(unstartedWork - first.remainingWork, 0.05);
  assert.equal(state.metrics.wageCost, 48.25, 'five active people earn for the next 0.05-second interval');
  assertWorkforce(state);
  assertConservation(state);
});

test('dismissal stops future wages, retains earned pay and leaves a zero-worker station job intact', () => {
  const input = scenario({ wagePerWorker: 180, serviceSeconds: [0.5, 60, 60], patienceSeconds: 180, arrivalIntervalSeconds: 3 });
  const state = advanced(input, [2, 1, 1]);
  stepSimulation(state, 23.95);
  rejectWithoutChange(state, () => dismissWorker(state, 'w2'));
  stepSimulation(state, 0.05);
  assert.equal(state.metrics.wageCost, 96);
  assert.equal(state.stations[1].active.length, 1);
  const customerId = state.stations[1].active[0];
  const remainingWork = state.customers[customerId - 1].remainingWork;
  assert.deepEqual(dismissWorker(state, 'w2'), { ok: true, workerId: 'w2' });
  assert.deepEqual(state.allocation, [2, 0, 1]);
  assert.equal(state.workers[2].leftAt, 24);
  assert.equal(state.metrics.wageCost, 96);
  assert.equal(state.metrics.dismissalCost, 30);
  assert.equal(state.customers[customerId - 1].remainingWork, remainingWork);
  stepSimulation(state, 5);
  assert.equal(state.metrics.wageCost, 111, 'only three people earn in the following five seconds');
  assert.equal(state.customers[customerId - 1].remainingWork, remainingWork);
  assert.deepEqual(state.stations[1].active, [customerId]);
  assert.deepEqual(assignWorker(state, 'w1', 1), { ok: true, workerId: 'w1' });
  assert.equal(state.metrics.wageCost, 111, 'paused reassignment does not advance wages');
  stepSimulation(state, 1);
  closeTo(remainingWork - state.customers[customerId - 1].remainingWork, 1);
  assert.equal(state.metrics.wageCost, 114);
  rejectWithoutChange(state, () => dismissWorker(state, 'w2'));
  rejectWithoutChange(state, () => assignWorker(state, 'w2', 0));
  assertWorkforce(state);
  assertConservation(state);
});

test('the minimum service clock starts on arrival, owner is protected, and pending hires count toward six', () => {
  const state = advanced(scenario({ wagePerWorker: 180 }));
  assert.equal(hireWorker(state, 1).workerId, 'w4');
  assert.equal(hireWorker(state, 2).workerId, 'w5');
  assert.deepEqual([state.staffing.activeCount, state.staffing.pendingCount], [4, 2]);
  rejectWithoutChange(state, () => hireWorker(state, 0));
  stepSimulation(state, 12);
  assert.deepEqual([state.staffing.activeCount, state.staffing.pendingCount], [6, 0]);
  rejectWithoutChange(state, () => hireWorker(state, 0));
  stepSimulation(state, 23.95);
  rejectWithoutChange(state, () => dismissWorker(state, 'w4'));
  rejectWithoutChange(state, () => dismissWorker(state, 'w0'));
  stepSimulation(state, 0.05);
  assert.equal(state.time, 36);
  assert.equal(dismissWorker(state, 'w4').ok, true);
  assert.equal(state.workers[4].joinedAt, 12);
  assert.equal(state.workers[4].leftAt, 36);
  assert.equal(state.metrics.wageCost, 192, 'four people for 36 seconds and two extras for 24 seconds');
  assert.equal(hireWorker(state, 0).workerId, 'w6', 'a dismissed identity is never reused');
  assertWorkforce(state);
});

test('the adjustment budget accounts only for nonrefundable fees and cannot overspend', () => {
  const state = advanced(scenario({ wagePerWorker: 5000 }));
  hireWorker(state, 1);
  hireWorker(state, 2);
  stepSimulation(state, 36);
  assert.ok(state.metrics.wageCost > 240);
  assert.equal(state.staffing.remainingBudget, 120, 'large wages do not consume the adjustment budget');
  for (const id of ['w4', 'w5', 'w1']) assert.equal(dismissWorker(state, id).ok, true);
  assert.equal(state.staffing.remainingBudget, 30);
  rejectWithoutChange(state, () => hireWorker(state, 0));
  assert.equal(dismissWorker(state, 'w2').ok, true);
  assert.equal(state.staffing.feesSpent, 240);
  assert.equal(state.staffing.remainingBudget, 0);
  assert.equal(state.metrics.hiringCost, 120);
  assert.equal(state.metrics.dismissalCost, 120);
  rejectWithoutChange(state, () => hireWorker(state, 0));
  rejectWithoutChange(state, () => dismissWorker(state, 'w3'));
  assertWorkforce(state);
});

test('failed actions have no hidden future effects and paused assignments retain station work', () => {
  const input = scenario({ wagePerWorker: 180, serviceSeconds: [60, 60, 60], patienceSeconds: 180, arrivalIntervalSeconds: 3 });
  const tested = advanced(input, [4, 0, 0]);
  const control = advanced(input, [4, 0, 0]);
  for (const state of [tested, control]) stepSimulation(state, 15);
  for (const badStation of [-1, 3, 1.5, '1', null, NaN]) {
    rejectWithoutChange(tested, () => hireWorker(tested, badStation));
    rejectWithoutChange(tested, () => assignWorker(tested, 'w1', badStation));
  }
  for (const badId of ['absent', 'w99', null, 1, {}]) {
    rejectWithoutChange(tested, () => dismissWorker(tested, badId));
    rejectWithoutChange(tested, () => assignWorker(tested, badId, 1));
  }
  rejectWithoutChange(tested, () => dismissWorker(tested, 'w0'));
  rejectWithoutChange(tested, () => dismissWorker(tested, 'w1'));
  const ids = [...tested.stations[0].active];
  const before = ids.map((id) => tested.customers[id - 1].remainingWork);
  assert.equal(ids.length, 4);
  for (const state of [tested, control]) {
    assert.equal(assignWorker(state, 'w1', 1).ok, true);
    assert.equal(hireWorker(state, 2).workerId, 'w4');
  }
  assert.deepEqual(tested.customers, control.customers);
  assert.deepEqual(ids.map((id) => tested.customers[id - 1].remainingWork), before);
  assert.equal(tested.time, 15);
  assert.equal(tested.metrics.wageCost, 60);
  for (const state of [tested, control]) stepSimulation(state, 1);
  for (let index = 0; index < ids.length; index += 1) {
    closeTo(before[index] - tested.customers[ids[index] - 1].remainingWork, 0.75);
  }
  stepSimulation(tested, 164);
  advanceBy(control, 164, [0.007, 0.113, 0.019, 0.41]);
  assert.deepEqual(tested, control, 'rejected actions cannot secretly consume IDs, time, random draws, budgets or wages');
  assertWorkforce(tested);
  assertConservation(tested);
});

function advancedReplay(chunks) {
  const state = advanced(scenario({ wagePerWorker: 42.25 }), [1, 2, 1], { initialStations: [2, 1, 0, 1] });
  const at = (time, action) => {
    advanceBy(state, time - state.time, chunks);
    if (action) assert.equal(action().ok, true);
  };
  at(5.15, () => hireWorker(state, 0));
  at(20.1, () => assignWorker(state, 'w4', 1));
  at(40.35, () => dismissWorker(state, 'w2'));
  assert.equal(assignWorker(state, 'w0', 0).ok, true);
  at(80.75, () => dismissWorker(state, 'w4'));
  at(100, () => assignWorker(state, 'w3', 2));
  at(180);
  return state;
}

test('advanced action replay is identical at arbitrary speeds and wages follow actual service duration to cents', () => {
  const coarse = advancedReplay([180]);
  const regular = advancedReplay([1 / 60]);
  const irregular = advancedReplay([0.013, 0.007, 0.371, 0.004, 0.05]);
  assert.deepEqual(regular, coarse);
  assert.deepEqual(irregular, coarse);
  // Four initial people, one leaving at 40.35; the hire works from 17.15 to 80.75.
  const workerSeconds = 4 * 180 - (180 - 40.35) + (80.75 - 17.15);
  const expectedWage = Math.round(42.25 * workerSeconds / 180 * 100) / 100;
  assert.equal(expectedWage, 151.15);
  assert.equal(coarse.metrics.wageCost, 151.15);
  assert.equal(coarse.metrics.hiringCost, 60);
  assert.equal(coarse.metrics.dismissalCost, 60);
  assert.equal(coarse.metrics.laborCost, 271.15);
  assertWorkforce(coarse);
  assertConservation(coarse);
  const before = JSON.stringify(coarse);
  stepSimulation(coarse, 1000);
  rejectWithoutChange(coarse, () => hireWorker(coarse, 1));
  rejectWithoutChange(coarse, () => dismissWorker(coarse, 'w1'));
  rejectWithoutChange(coarse, () => assignWorker(coarse, 'w1', 1));
  assert.equal(JSON.stringify(coarse), before);
});

test('late hiring is accepted only before a useful arrival and all payroll stops at 180 seconds', () => {
  const input = scenario({ wagePerWorker: 180 });
  const accepted = advanced(input);
  stepSimulation(accepted, 167.95);
  assert.equal(hireWorker(accepted, 1).ok, true);
  assert.equal(accepted.workers[4].readyAt, 179.95);
  stepSimulation(accepted, 12);
  assert.equal(accepted.time, 179.95);
  assert.equal(accepted.workers[4].status, 'active');
  assert.equal(accepted.metrics.wageCost, 719.8);
  stepSimulation(accepted, Number.MAX_VALUE);
  assert.equal(accepted.time, 180);
  assert.equal(accepted.metrics.wageCost, 720.05);
  assert.equal(accepted.metrics.laborCost, 780.05);
  const denied = advanced(input);
  stepSimulation(denied, 168);
  rejectWithoutChange(denied, () => hireWorker(denied, 1));
  assert.equal(denied.workers.length, 4);
  assert.equal(denied.metrics.hiringCost, 0);
  stepSimulation(denied, 12);
  assert.equal(denied.metrics.wageCost, 720);
  assertWorkforce(accepted);
  assertWorkforce(denied);
});

test('hiring, dismissing and assigning never change the fixed customer demand or sampled service needs', () => {
  const input = scenario({ arrivalIntervalSeconds: 4, patienceSeconds: 180, serviceSeconds: [1, 6, 1.5] });
  const control = advanced(input);
  const changed = advanced(input);
  const observed = [new Map(), new Map()];
  for (let tick = 0; tick < 3600; tick += 1) {
    if (tick === 400) assert.equal(hireWorker(changed, 1).ok, true);
    if (tick === 1900) assert.equal(dismissWorker(changed, 'w4').ok, true);
    if (tick === 2200) assert.equal(assignWorker(changed, 'w1', 0).ok, true);
    for (const [index, state] of [control, changed].entries()) {
      stepSimulation(state, 0.05);
      for (const person of state.customers) {
        if (['served', 'lost'].includes(person.stage)) continue;
        const key = `${person.id}:${person.stage}`;
        if (!observed[index].has(key)) observed[index].set(key, person.remainingWork);
      }
      if (tick % 20 === 0) { assertWorkforce(state); assertConservation(state); }
    }
  }
  assert.deepEqual(control.customers.map(({ id, arrivedAt }) => ({ id, arrivedAt })), changed.customers.map(({ id, arrivedAt }) => ({ id, arrivedAt })));
  let compared = 0;
  for (const [key, work] of observed[0]) {
    if (observed[1].has(key)) { assert.equal(observed[1].get(key), work, key); compared += 1; }
  }
  assert.ok(compared > 100);
  assert.notEqual(control.metrics.wageCost, changed.metrics.wageCost);
  assert.notEqual(control.metrics.avgWait, changed.metrics.avgWait, 'staffing has a causal effect despite the same customer stream');
});

test('reports retain complete serializable employment evidence without sharing mutable references', () => {
  const state = advancedReplay([180]);
  const before = JSON.stringify(state);
  const report = getReport(state);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  assert.equal(report.mode, 'advanced');
  assert.deepEqual(report.initialStations, [2, 1, 0, 1]);
  assert.equal(report.employmentHistory.filter((entry) => entry.type === 'initial').length, 4);
  assert.deepEqual(report.employmentHistory.filter((entry) => ['hire', 'arrive', 'dismiss'].includes(entry.type)).map(({ time, type, workerId, fee }) => ({ time, type, workerId, fee })), [
    { time: 5.15, type: 'hire', workerId: 'w4', fee: 60 },
    { time: 17.15, type: 'arrive', workerId: 'w4', fee: 0 },
    { time: 40.35, type: 'dismiss', workerId: 'w2', fee: 30 },
    { time: 80.75, type: 'dismiss', workerId: 'w4', fee: 30 },
  ]);
  report.workers[0].station = 99;
  report.staffing.remainingBudget = 999;
  report.employmentHistory[0].fee = 999;
  report.initialStations[0] = 99;
  assert.equal(JSON.stringify(state), before);
});


test('validation rejects forbidden names in otherwise complete valid root and event objects', () => {
  const complete = structuredClone(PRESET_SCENARIOS[0]);
  assert.equal(validateScenario(complete).valid, true, 'positive control must be a complete valid scenario');
  const addOwnJsonField = (value, name) => JSON.parse(
    JSON.stringify(value).slice(0, -1) + `,${JSON.stringify(name)}:{"polluted":true}}`,
  );
  for (const name of ['__proto__', 'prototype', 'constructor']) {
    for (const location of ['root', 'event']) {
      let input = structuredClone(complete);
      if (location === 'root') input = addOwnJsonField(input, name);
      else input.events[0] = addOwnJsonField(input.events[0], name);
      const container = location === 'root' ? input : input.events[0];
      assert.equal(Object.hasOwn(container, name), true, `${location} must contain an own ${name} JSON field`);
      const before = JSON.stringify(input);
      const result = validateScenario(input);
      assert.equal(result.valid, false, `${location}.${name} must be rejected despite all required fields being valid`);
      assert.equal(result.scenario, null);
      assert.deepEqual(result.errors, ['情境包含不允許的欄位名稱。']);
      assert.equal(JSON.stringify(input), before, 'validation must not mutate the rejected input');
    }
  }
  assert.equal({}.polluted, undefined);
});
