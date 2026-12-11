import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PRESET_SCENARIOS, createSimulation, stepSimulation, getReport } from '../dist/engine.mjs';
import {
  EXPECTED_ENGINE_SHA256, qualifyDetectors, runMatrix, runFuzz,
  assertCoverage, assertInvariants, assertUnchanged, assertSameReport, encode,
} from '../scripts/stability-engine.mjs';

test('stability harness binds to the unchanged phase-three engine bytes', () => {
  const actual = createHash('sha256').update(readFileSync(new URL('../dist/engine.mjs', import.meta.url))).digest('hex');
  assert.equal(actual, EXPECTED_ENGINE_SHA256);
});

test('stability detectors accept a real provider state and reject ten deliberate faults', () => {
  const observations = qualifyDetectors();
  assert.equal(observations.length, 11);
  assert.equal(observations.filter((row) => row.detected).length, 10);
  assert.ok(observations.every((row) => row.pass));
});

test('all six scenario/mode combinations replay identically across four time partitions', () => {
  const records = [];
  const result = runMatrix({ seedCount: 1, record: (row) => records.push(row) });
  assert.equal(result.cases, PRESET_SCENARIOS.length * 2);
  assert.equal(result.rounds, result.cases * 5);
  assert.equal(result.replayComparisons, result.cases);
  assert.equal(result.partitionComparisons, result.cases * 3);
  assert.equal(records.length, result.cases);
  for (const row of records) assert.ok(Object.values(row.partitionHashes).every((value) => value === row.reportHash));
});

test('fixed random operation corpus covers every refusal class without changing refused state', () => {
  const result = runFuzz({ sequences: 30 });
  assertCoverage(result);
  assert.equal(result.sequences, 30);
  assert.equal(result.primaryRounds, 30);
  assert.equal(result.shadowRounds, 30);
  assert.ok(result.rejected > 0);
  assert.equal(result.publicUnchangedChecks, result.rejected);
});

test('fuzz sequence generation, action traces and final reports are reproducible', () => {
  const first = []; const second = [];
  const a = runFuzz({ sequences: 6, record: (row) => first.push(row) });
  const b = runFuzz({ sequences: 6, record: (row) => second.push(row) });
  assert.deepStrictEqual(b, a);
  assert.deepStrictEqual(second, first);
  assert.match(encode(first), /__number/);
  assert.equal(JSON.parse(encode(first))[0].actions.find((row) => row.op === 'step' && row.delta?.__number === 'NaN').delta.__number, 'NaN');
});

test('invalid time calls preserve pending fractional clock as well as public state', () => {
  const a = createSimulation(PRESET_SCENARIOS[0]);
  const b = createSimulation(PRESET_SCENARIOS[0]);
  stepSimulation(a, 0.007); stepSimulation(b, 0.007);
  for (const delta of [-1, NaN, Infinity, -Infinity, 0, '1', null]) {
    const before = structuredClone(a);
    stepSimulation(a, delta);
    assertUnchanged(before, a);
  }
  stepSimulation(a, 0.043); stepSimulation(b, 0.043);
  assert.equal(a.time, 0.05);
  stepSimulation(a, 180); stepSimulation(b, 180);
  assertInvariants(a);
  assertSameReport(getReport(a), getReport(b));
  assert.deepStrictEqual(a, b);
});
