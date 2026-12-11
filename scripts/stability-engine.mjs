import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PRESET_SCENARIOS, EMPLOYMENT_RULES, createSimulation, stepSimulation,
  setAllocation, hireWorker, dismissWorker, assignWorker, getReport,
} from '../dist/engine.mjs';

export const EXPECTED_ENGINE_SHA256 = '07ebd94f04f5c0f35dd0de79866830d99bd9d650156f2b04928ab0b97a4167a2';
const ENGINE_PATH = fileURLToPath(new URL('../dist/engine.mjs', import.meta.url));
const MODES = ['basic', 'advanced'];
const PARTITIONS = [0.05, 0.1, 0.5, 1];
const MASTER_SEED = 0x48485334;
const STAGES = ['order', 'make', 'pickup'];
const COUNT_KEYS = ['arrived', 'served', 'lost', 'unfinished', 'prepared', 'waste'];
const ALLOCATIONS = [];
for (let a = 0; a <= 4; a += 1) for (let b = 0; b <= 4 - a; b += 1) ALLOCATIONS.push([a, b, 4 - a - b]);

export function encode(value) {
  return JSON.stringify(value, (_, item) => {
    if (typeof item === 'number' && !Number.isFinite(item)) return { __number: String(item) };
    if (item === undefined) return { __undefined: true };
    return item;
  });
}

function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
export function digest(value) { return sha256(encode(value)); }

function rng(seed) {
  let n = seed >>> 0;
  return () => {
    n = (n + 0x6d2b79f5) >>> 0;
    let t = n;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bump(object, key) { object[key] = (object[key] ?? 0) + 1; }

export function assertInvariants(state) {
  const m = state.metrics;
  for (const [key, value] of Object.entries(m)) assert.ok(Number.isFinite(value), `finite metric: ${key}`);
  for (const key of COUNT_KEYS) assert.ok(Number.isInteger(m[key]) && m[key] >= 0, `nonnegative integer count: ${key}`);
  assert.equal(m.arrived, state.customers.length, 'arrival count matches customer objects');
  assert.equal(m.arrived, m.served + m.lost + m.unfinished, 'customer conservation');
  assert.equal(m.served, state.customers.filter((p) => p.stage === 'served').length, 'served projection');
  assert.equal(m.lost, state.customers.filter((p) => p.stage === 'lost').length, 'lost projection');
  assert.equal(m.prepared, state.customers.filter((p) => p.preparedAt !== null).length, 'prepared projection');
  assert.equal(m.prepared, m.served + m.waste + state.customers.filter((p) => p.stage === 'pickup').length, 'drink conservation');
  assert.ok(m.arrived <= 180, 'bounded arrivals');
  const moneyCents = (v) => Math.round(v * 100);
  assert.equal(moneyCents(m.laborCost), moneyCents(m.wageCost) + moneyCents(m.hiringCost) + moneyCents(m.dismissalCost), 'labor identity');
  assert.equal(moneyCents(m.profit), moneyCents(m.revenue) - moneyCents(m.materialCost) - moneyCents(m.laborCost) - moneyCents(m.fixedCost), 'profit identity');
  assert.equal(moneyCents(m.revenue), m.served * moneyCents(state.scenario.price), 'revenue recognition');
  assert.equal(moneyCents(m.materialCost), m.prepared * moneyCents(state.scenario.unitCost), 'material recognition');
  for (const [key, value] of Object.entries(state.staffing)) assert.ok(Number.isFinite(value) && value >= 0, `valid staffing: ${key}`);
  assert.equal(state.staffing.activeCount, state.workers.filter((w) => w.status === 'active').length, 'active staff projection');
  assert.equal(state.staffing.pendingCount, state.workers.filter((w) => w.status === 'pending').length, 'pending staff projection');
  assert.ok(state.staffing.activeCount + state.staffing.pendingCount <= EMPLOYMENT_RULES.maxWorkers, 'staff capacity');
  assert.equal(state.staffing.feesSpent + state.staffing.remainingBudget, EMPLOYMENT_RULES.adjustmentBudget, 'adjustment budget conservation');
  assert.equal(state.workers.filter((w) => w.isOwner && w.status === 'active').length, 1, 'one active owner');
  assert.equal(state.allocation.reduce((a, b) => a + b, 0), state.staffing.activeCount, 'allocation headcount');
  for (const [index, count] of state.allocation.entries()) {
    assert.ok(Number.isInteger(count) && count >= 0, 'nonnegative station count');
    assert.equal(count, state.workers.filter((w) => w.status === 'active' && w.station === index).length, 'station staff projection');
  }
  const occupied = state.stations.flatMap((s) => [...s.queue, ...s.active]);
  assert.equal(new Set(occupied).size, occupied.length, 'one queue/service slot per customer');
  assert.equal(occupied.length, m.unfinished, 'unfinished projection');
  const byId = new Map(state.customers.map((p) => [p.id, p]));
  for (const station of state.stations) {
    for (const [ids, phase] of [[station.queue, 'waiting'], [station.active, 'service']]) for (const id of ids) {
      const person = byId.get(id);
      assert.ok(person, 'queued customer exists');
      assert.equal(person.stage, station.id, 'customer station agrees');
      assert.equal(person.phase, phase, 'customer phase agrees');
      assert.ok(Number.isFinite(person.remainingWork) && person.remainingWork > 0, 'positive remaining work');
    }
  }
  assert.ok(Number.isFinite(state.time) && state.time >= 0 && state.time <= state.duration, 'valid clock');
  return true;
}

export function assertUnchanged(before, after) { assert.deepStrictEqual(after, before, 'rejected action preserves public state'); }
export function assertSameReport(a, b) { assert.deepStrictEqual(b, a, 'full report replay/partition equality'); }

function callAction(state, action) {
  switch (action.op) {
    case 'hire': return hireWorker(state, action.station);
    case 'dismiss': return dismissWorker(state, action.workerId);
    case 'assign': return assignWorker(state, action.workerId, action.station);
    case 'allocate': return setAllocation(state, action.allocation);
    case 'step': return stepSimulation(state, action.delta);
    default: throw new Error(`Unknown harness action: ${action.op}`);
  }
}

function isRejected(action, result) {
  if (action.op === 'step') return typeof action.delta !== 'number' || !Number.isFinite(action.delta) || action.delta <= 0;
  return result === false || result?.ok === false;
}

function rejectionClass(action, result) {
  if (action.op === 'step') return `time:${typeof action.delta === 'number' ? String(action.delta) : typeof action.delta}`;
  if (action.op === 'allocate') return 'allocation-invalid-or-ended';
  const message = result.error;
  const classes = [
    ['mode-basic', /只適用於進階/], ['round-ended', /本回合已結束/],
    ['station-invalid', /工作站須/], ['hire-too-late', /距離打烊不足/],
    ['worker-capacity', /合計最多/], ['budget-hire', /預算不足.*招募/],
    ['budget-dismiss', /預算不足.*解僱/], ['worker-missing', /找不到指定/],
    ['owner-dismiss', /店長不能/], ['pending-dismiss', /尚未到職.*不能取消/],
    ['pending-assign', /尚未到職.*不能改派/], ['minimum-tenure', /在職滿/],
    ['dismissed-dismiss', /已經離職/], ['dismissed-assign', /已離職員工/],
  ];
  const found = classes.find(([, re]) => re.test(message));
  assert.ok(found, `Unclassified engine rejection: ${message}`);
  assert.match(message, /[\u3400-\u9fff]/u, 'human-readable Chinese rejection');
  return found[0];
}

function advanceTo(state, targetTick, stepTicks = 20, inspect) {
  for (let tick = Math.round(state.time * 20); tick < targetTick;) {
    const deltaTicks = Math.min(stepTicks, targetTick - tick);
    stepSimulation(state, deltaTicks / 20);
    tick += deltaTicks;
    if (inspect && (tick % 20 === 0 || tick === targetTick)) inspect(state);
  }
  assert.equal(state.time, targetTick / 20, 'exact requested simulation time');
}

function matrixActions(mode, index) {
  const actions = [{ tick: 0, op: 'allocate', allocation: ALLOCATIONS[index % ALLOCATIONS.length] }];
  if (mode === 'advanced') {
    actions.push({ tick: 0, op: 'hire', station: 1 });
    actions.push({ tick: 720, op: 'dismiss', workerId: 'w4' });
  }
  actions.push({ tick: 1225, op: 'allocate', allocation: [1, 2, 1] });
  actions.push({ tick: 2100, op: 'assign', workerId: 'w0', station: index % 3 });
  return actions;
}

function runMatrixRound(preset, mode, seed, actions, delta, stats) {
  const state = createSimulation({ ...structuredClone(preset), seed }, [2, 1, 1], { mode });
  const inspect = (s) => { assertInvariants(s); stats.invariantObservations += 1; };
  inspect(state);
  for (const action of actions) {
    advanceTo(state, action.tick, Math.round(delta * 20), inspect);
    const result = callAction(state, action);
    assert.equal(isRejected(action, result), false, 'matrix action is valid');
    inspect(state);
  }
  advanceTo(state, 3600, Math.round(delta * 20), inspect);
  assert.equal(state.ended, true, 'round finishes');
  stats.rounds += 1;
  return getReport(state);
}

export function runMatrix({ seedCount = 50, startSeed = 1000, record = () => {} } = {}) {
  assert.ok(Number.isInteger(seedCount) && seedCount >= 1);
  const stats = { cases: 0, rounds: 0, replayComparisons: 0, partitionComparisons: 0, invariantObservations: 0, byCombination: {}, partitions: PARTITIONS };
  for (const preset of PRESET_SCENARIOS) for (const mode of MODES) for (let index = 0; index < seedCount; index += 1) {
    const seed = startSeed + index;
    const actions = matrixActions(mode, index);
    const a = runMatrixRound(preset, mode, seed, actions, PARTITIONS[0], stats);
    const repeated = runMatrixRound(preset, mode, seed, actions, PARTITIONS[0], stats);
    assertSameReport(a, repeated);
    stats.replayComparisons += 1;
    const partitionHashes = { '0.05': digest(a) };
    for (const delta of PARTITIONS.slice(1)) {
      const b = runMatrixRound(preset, mode, seed, actions, delta, stats);
      assertSameReport(a, b);
      stats.partitionComparisons += 1;
      partitionHashes[String(delta)] = digest(b);
    }
    stats.cases += 1;
    bump(stats.byCombination, `${preset.id}/${mode}`);
    record({ scenarioId: preset.id, mode, seed, initialAllocation: [2, 1, 1], actions, reportHash: digest(a), repeatHash: digest(repeated), partitionHashes });
  }
  return stats;
}

function forcedActions(template) {
  const common = [
    { tick: 0, op: 'step', delta: -1 }, { tick: 0, op: 'step', delta: NaN },
    { tick: 0, op: 'step', delta: Infinity }, { tick: 0, op: 'step', delta: '1' },
    { tick: 0, op: 'dismiss', workerId: 'w0' },
    { tick: 0, op: 'dismiss', workerId: 'absent-worker' },
    { tick: 0, op: 'assign', workerId: 'absent-worker', station: 1 },
    { tick: 0, op: 'hire', station: -1 },
    { tick: 0, op: 'assign', workerId: 'w0', station: NaN },
    { tick: 0, op: 'allocate', allocation: [0, 0, 0] },
    { tick: 0, op: 'dismiss', workerId: 'w1' },
  ];
  if (template === 0) return [...common,
    { tick: 0, op: 'hire', station: 1 },
    { tick: 0, op: 'assign', workerId: 'w4', station: 0 },
    { tick: 0, op: 'dismiss', workerId: 'w4' },
    { tick: 0, op: 'hire', station: 0 }, { tick: 0, op: 'hire', station: 2 },
  ];
  if (template === 1) return [...common,
    { tick: 0, op: 'hire', station: 1 }, { tick: 0, op: 'hire', station: 0 },
    { tick: 480, op: 'dismiss', workerId: 'w1' }, { tick: 480, op: 'dismiss', workerId: 'w2' },
    { tick: 480, op: 'hire', station: 2 }, { tick: 480, op: 'hire', station: 2 },
    { tick: 480, op: 'dismiss', workerId: 'w3' },
  ];
  if (template === 2) return [...common,
    { tick: 0, op: 'hire', station: 1 }, { tick: 240, op: 'dismiss', workerId: 'w4' },
    { tick: 720, op: 'dismiss', workerId: 'w4' }, { tick: 720, op: 'dismiss', workerId: 'w4' },
    { tick: 720, op: 'assign', workerId: 'w4', station: 0 },
  ];
  if (template === 3) return [...common,
    { tick: 0, op: 'allocate', allocation: [4, 0, 0] },
    { tick: 3360, op: 'hire', station: 1 },
  ];
  return common;
}

function randomAction(random, state, tick) {
  const pick = (values) => values[Math.floor(random() * values.length)];
  const workerId = pick([...state.workers.map((w) => w.id), 'absent-worker', 'w0']);
  const station = pick([0, 1, 2, 0, 1, 2, -1, 3, NaN, 1.5, '1']);
  const choice = Math.floor(random() * 5);
  if (choice === 0) return { tick, op: 'hire', station };
  if (choice === 1) return { tick, op: 'dismiss', workerId };
  if (choice === 2) return { tick, op: 'assign', workerId, station };
  if (choice === 3) {
    const total = state.staffing.activeCount;
    const a = Math.floor(random() * (total + 1));
    const b = Math.floor(random() * (total - a + 1));
    return { tick, op: 'allocate', allocation: random() < 0.7 ? [a, b, total - a - b] : pick([[0, 0, 0], [NaN, 1, 1], [-1, 2, 3], [1, 2], [1.5, 1.5, 1]]) };
  }
  return { tick, op: 'step', delta: pick([-1, -0.05, NaN, Infinity, -Infinity, 0, '1', null]) };
}

export function runFuzz({ sequences = 2000, masterSeed = MASTER_SEED, record = () => {} } = {}) {
  assert.ok(Number.isInteger(sequences) && sequences >= 1);
  const sourceRandom = rng(masterSeed);
  const stats = { masterSeed, sequences: 0, primaryRounds: 0, shadowRounds: 0, actions: 0, accepted: 0, rejected: 0, publicUnchangedChecks: 0, shadowStateComparisons: 0, invariantObservations: 0, unhandledExceptions: 0, byCombination: {}, operations: {}, rejectionClasses: {}, rejectionMessages: {}, templateCounts: {} };
  for (let index = 0; index < sequences; index += 1) {
    const sequenceSeed = Math.floor(sourceRandom() * 4294967296) >>> 0;
    const random = rng(sequenceSeed);
    const preset = PRESET_SCENARIOS[Math.floor(index / 2) % PRESET_SCENARIOS.length];
    const mode = MODES[index % MODES.length];
    const customerSeed = Math.floor(random() * 4294967296) >>> 0;
    const allocation = [...ALLOCATIONS[Math.floor(random() * ALLOCATIONS.length)]];
    const input = { ...structuredClone(preset), seed: customerSeed };
    const state = createSimulation(input, allocation, { mode });
    const shadow = createSimulation(input, allocation, { mode });
    const template = Math.floor(index / 6) % 5;
    const trace = [];
    const evidence = { index, sequenceSeed, customerSeed, scenarioId: preset.id, mode, initialAllocation: allocation, template, actions: trace };
    const inspect = (s) => { assertInvariants(s); stats.invariantObservations += 1; };
    function execute(action) {
      advanceTo(state, action.tick);
      advanceTo(shadow, action.tick);
      const before = structuredClone(state);
      let result;
      try { result = callAction(state, action); }
      catch (error) {
        stats.unhandledExceptions += 1;
        trace.push({ ...action, outcome: 'unexpected-exception', error: { name: error.name, message: error.message } });
        error.reproduction = evidence;
        throw error;
      }
      const denied = isRejected(action, result);
      const outcome = denied ? 'rejected' : 'accepted';
      const entry = { ...action, observedTime: state.time, outcome };
      if (denied) {
        assertUnchanged(before, state);
        stats.publicUnchangedChecks += 1;
        entry.rejectionClass = rejectionClass(action, result);
        entry.error = action.op === 'step' ? '依契約忽略無效時間；不丟出例外' : action.op === 'allocate' ? '回傳 false；無中文訊息的底層布林介面' : result.error;
        bump(stats.rejectionClasses, entry.rejectionClass);
        bump(stats.rejectionMessages, entry.error);
        stats.rejected += 1;
      } else {
        const shadowResult = callAction(shadow, action);
        assert.deepStrictEqual(shadowResult, result, 'accepted result matches shadow');
        stats.accepted += 1;
      }
      assert.deepStrictEqual(state, shadow, 'state matches replay omitting rejected actions');
      stats.shadowStateComparisons += 1;
      inspect(state);
      stats.actions += 1;
      bump(stats.operations, action.op);
      trace.push(entry);
    }
    try {
      inspect(state);
      const forced = forcedActions(template);
      for (const action of forced) execute(action);
      const firstTick = forced.at(-1)?.tick ?? 0;
      const times = Array.from({ length: 24 + Math.floor(random() * 25) }, () => firstTick + Math.floor(random() * (3601 - firstTick))).sort((a, b) => a - b);
      for (const tick of times) execute(randomAction(random, state, tick));
      advanceTo(state, 3600, 20, inspect);
      advanceTo(shadow, 3600);
      for (const action of [
        { tick: 3600, op: 'hire', station: 1 },
        { tick: 3600, op: 'dismiss', workerId: 'w1' },
        { tick: 3600, op: 'assign', workerId: 'w0', station: 2 },
        { tick: 3600, op: 'allocate', allocation: [...state.allocation] },
      ]) execute(action);
      inspect(state);
      assert.deepStrictEqual(state, shadow, 'final state detects latent private mutation');
      assertSameReport(getReport(state), getReport(shadow));
      stats.shadowStateComparisons += 1;
      evidence.finalReportHash = digest(getReport(state));
      evidence.finalShadowReportHash = digest(getReport(shadow));
      evidence.finalStateHash = digest(state);
      stats.sequences += 1;
      stats.primaryRounds += 1;
      stats.shadowRounds += 1;
      bump(stats.byCombination, `${preset.id}/${mode}`);
      bump(stats.templateCounts, String(template));
      record(evidence);
    } catch (error) {
      error.reproduction ??= evidence;
      error.partialStats = stats;
      throw error;
    }
  }
  return stats;
}

export function qualifyDetectors() {
  const state = createSimulation(PRESET_SCENARIOS[0], [1, 2, 1], { mode: 'advanced' });
  stepSimulation(state, 50);
  assertInvariants(state);
  const observations = [{ name: 'positive-provider-state', detected: false, expected: 'accept', pass: true, stateHash: digest(state) }];
  const mutants = [
    ['arrival-conservation', (s) => { s.metrics.unfinished += 1; }, 'customer conservation'],
    ['profit-identity', (s) => { s.metrics.profit += 0.01; }, 'profit identity'],
    ['labor-identity', (s) => { s.metrics.wageCost += 0.01; }, 'labor identity'],
    ['finite-count', (s) => { s.metrics.served = NaN; }, 'finite metric'],
    ['negative-count', (s) => { s.metrics.lost = -1; }, 'nonnegative integer count'],
    ['station-count', (s) => { s.allocation[0] += 1; }, 'allocation headcount'],
    ['queue-duplication', (s) => { const q = s.stations.find((x) => x.queue.length); assert.ok(q); q.queue.push(q.queue[0]); }, 'one queue/service slot'],
  ];
  for (const [name, mutate, pattern] of mutants) {
    const mutant = structuredClone(state);
    mutate(mutant);
    let error;
    try { assertInvariants(mutant); } catch (found) { error = found; }
    assert.ok(error, `detector catches ${name}`);
    assert.match(error.message, new RegExp(pattern));
    observations.push({ name, detected: true, expected: 'reject', pass: true, originalHash: digest(state), mutantHash: digest(mutant), detectorMessage: error.message });
  }
  for (const name of ['rejected-action-mutates-state', 'full-report-replay-diff', 'partition-report-diff']) {
    let error;
    if (name === 'rejected-action-mutates-state') {
      const after = structuredClone(state); after.workers[0].station = 2;
      try { assertUnchanged(state, after); } catch (found) { error = found; }
    } else {
      const before = getReport(state); const after = structuredClone(before); after.history[1].profit += 1;
      try { assertSameReport(before, after); } catch (found) { error = found; }
    }
    assert.ok(error, `detector catches ${name}`);
    observations.push({ name, detected: true, expected: 'reject', pass: true, detectorMessage: error.message.split('\n')[0] });
  }
  return observations;
}

export function assertCoverage(stats) {
  const required = ['time:-1', 'time:NaN', 'time:Infinity', 'time:string', 'mode-basic', 'station-invalid', 'hire-too-late', 'worker-capacity', 'budget-hire', 'budget-dismiss', 'worker-missing', 'owner-dismiss', 'pending-dismiss', 'pending-assign', 'minimum-tenure', 'round-ended', 'dismissed-dismiss', 'dismissed-assign', 'allocation-invalid-or-ended'];
  for (const category of required) assert.ok(stats.rejectionClasses[category] > 0, `required rejection observed: ${category}`);
  for (const operation of ['step', 'hire', 'dismiss', 'assign', 'allocate']) assert.ok(stats.operations[operation] > 0);
  assert.equal(stats.actions, stats.accepted + stats.rejected, 'actual action accounting');
  assert.equal(stats.rejected, stats.publicUnchangedChecks, 'each rejected action inspected');
  assert.equal(Object.values(stats.byCombination).reduce((a, b) => a + b, 0), stats.sequences);
  assert.equal(stats.unhandledExceptions, 0);
  return true;
}

function main() {
  const args = process.argv.slice(2);
  const arg = (key, fallback) => { const at = args.indexOf(key); return at < 0 ? fallback : args[at + 1]; };
  const out = resolve(arg('--out', 'artifacts/stability-engine'));
  const seedCount = Number(arg('--seeds', 50));
  const sequences = Number(arg('--sequences', 2000));
  const masterSeed = Number(arg('--master-seed', MASTER_SEED));
  mkdirSync(out, { recursive: true });
  const actualEngineHash = sha256(readFileSync(ENGINE_PATH));
  assert.equal(actualEngineHash, EXPECTED_ENGINE_SHA256, 'immutable engine identity');
  const summary = { status: 'RUNNING', engineSha256: actualEngineHash, harnessSha256: sha256(readFileSync(fileURLToPath(import.meta.url))), node: process.version, settings: { seedCount, startSeed: 1000, sequences, masterSeed }, startedAt: new Date().toISOString() };
  const writeSummary = () => writeFileSync(resolve(out, 'summary.json'), `${encode(summary)}\n`);
  writeSummary();
  try {
    summary.qualification = qualifyDetectors();
    console.log(`QUALIFICATION ${summary.qualification.length} observations PASS (1 positive, ${summary.qualification.length - 1} deliberate mutants)`);
    const matrixPath = resolve(out, 'matrix.jsonl'); writeFileSync(matrixPath, '');
    summary.matrix = runMatrix({ seedCount, record: (line) => appendFileSync(matrixPath, `${encode(line)}\n`) });
    console.log(`MATRIX ${encode(summary.matrix)}`);
    writeSummary();
    const fuzzPath = resolve(out, 'fuzz.jsonl'); writeFileSync(fuzzPath, '');
    summary.fuzz = runFuzz({ sequences, masterSeed, record: (line) => { appendFileSync(fuzzPath, `${encode(line)}\n`); if ((line.index + 1) % 100 === 0) console.log(`FUZZ_PROGRESS ${line.index + 1}/${sequences}`); } });
    assertCoverage(summary.fuzz);
    console.log(`FUZZ ${encode(summary.fuzz)}`);
    summary.files = { matrixSha256: sha256(readFileSync(matrixPath)), fuzzSha256: sha256(readFileSync(fuzzPath)) };
    assert.equal(sha256(readFileSync(ENGINE_PATH)), actualEngineHash, 'engine remains byte-identical');
    summary.status = 'PASS';
    summary.finishedAt = new Date().toISOString();
    writeSummary();
    console.log(`RESULT PASS engine=${actualEngineHash}`);
  } catch (error) {
    summary.status = 'FAIL';
    summary.finishedAt = new Date().toISOString();
    summary.failure = { name: error.name, message: error.message, stack: error.stack, partialStats: error.partialStats };
    if (error.reproduction) writeFileSync(resolve(out, 'failure-reproduction.json'), `${encode(error.reproduction)}\n`);
    writeSummary();
    console.error(error.stack);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
