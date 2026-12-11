import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFixtures, readConsumer, createImportHarness, runFixture,
  runTemporalCases, qualifySensors, stateUnchanged, runBeforeAfterRegression,
} from '../scripts/import-matrix.mjs';

const fixtures = createFixtures();
const consumer = readConsumer();
const EXPECTED_ENGINE_SHA256 = '07ebd94f04f5c0f35dd0de79866830d99bd9d650156f2b04928ab0b97a4167a2';

test('import matrix has 92 physical bad files and 8 legal controls with exact byte boundaries', () => {
  assert.equal(fixtures.length, 100);
  assert.equal(fixtures.filter(row => row.expected === 'reject').length, 92);
  assert.equal(fixtures.filter(row => row.expected === 'accept').length, 8);
  assert.equal(new Set(fixtures.map(row => row.id)).size, fixtures.length);
  assert.equal(new Set(fixtures.map(row => row.filename)).size, fixtures.length);
  for (const fixture of fixtures) {
    assert.ok(Buffer.isBuffer(fixture.bytes));
    assert.equal(new File([fixture.bytes], fixture.filename).size, fixture.bytes.length);
    if (fixture.expected === 'reject') assert.ok(fixture.messagePart.length > 0);
  }
  for (const id of ['pollution_proto', 'pollution_constructor', 'pollution_event_proto', 'deep_nesting',
    'large_array', 'too_many_fields', 'too_many_nodes', 'token_NaN', 'token_Infinity', 'number_overflow',
    'invalid_utf8_inside_title', 'utf16_le_file', 'empty_file', 'plain_text', 'event_beyond_round']) {
    assert.equal(fixtures.find(row => row.id === id)?.expected, 'reject', id);
  }
  assert.equal(fixtures.find(row => row.id === 'bytes_51201').bytes.length, 51201);
  assert.equal(fixtures.find(row => row.id === 'valid_bytes_51200').bytes.length, 51200);
  assert.equal(fixtures.find(row => row.id === 'valid_bytes_51199').bytes.length, 51199);
});

test('import provider uses unique actual app functions, exact listener path, and unchanged engine bytes', () => {
  assert.equal(consumer.provenance.engineSha256, EXPECTED_ENGINE_SHA256);
  for (const key of ['importer', 'selector', 'allocator', 'clearDemo', 'importState']) {
    assert.ok(consumer.fragments[key].length > 0);
    assert.match(consumer.provenance.fragments[key].sha256, /^[a-f0-9]{64}$/u);
  }
  assert.ok(consumer.fragments.importer.includes('validateScenario(data)'));
  assert.ok(consumer.fragments.selector.includes('sim=newSimulation(s)'));
  assert.ok(consumer.fragments.allocator.includes('createSimulation(scenario'));
});

test('all 92 bad files are rejected by the actual handler in Chinese without changing game state', async () => {
  for (const fixture of fixtures.filter(row => row.expected === 'reject')) {
    const result = await runFixture(fixture, consumer);
    assert.equal(result.exception, null, fixture.id);
    assert.equal(result.pass, true, `${fixture.id}: ${JSON.stringify(result)}`);
    assert.equal(result.stateUnchanged, true, fixture.id);
    assert.equal(result.rejected, true, fixture.id);
  }
});

test('valid overlap, harmless extra fields, optional fields, UTF-8 BOM and 51200 bytes remain accepted', async () => {
  for (const fixture of fixtures.filter(row => row.expected === 'accept')) {
    const result = await runFixture(fixture, consumer);
    assert.equal(result.pass, true, `${fixture.id}: ${JSON.stringify(result)}`);
    assert.equal(result.currentId, 'matrix-import');
    assert.equal(result.importedExtraFieldPresent, false);
  }
  const optional = fixtures.find(row => row.id === 'valid_optional_omitted'), h = createImportHarness(consumer);
  await h.run(new File([optional.bytes], optional.filename));
  assert.equal(h.state().current.durationSeconds, 180);
  assert.deepEqual(h.state().current.events, []);
});

test('invalid UTF-8 bytes are distinct from a legitimate Unicode replacement character', async () => {
  const bad = fixtures.find(row => row.id === 'invalid_utf8_inside_title');
  const good = fixtures.find(row => row.id === 'valid_replacement_character');
  assert.ok(bad.bytes.includes(0xff));
  assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(bad.bytes));
  assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(good.bytes));
  assert.equal((await runFixture(bad, consumer)).rejected, true);
  assert.equal((await runFixture(good, consumer)).rejected, false);
});

test('nine actual-handler cancel, phase, read-failure and request-order cases preserve the correct state', async () => {
  const rows = await runTemporalCases(consumer);
  assert.equal(rows.length, 9);
  for (const row of rows) assert.equal(row.pass, true, `${row.id}: ${JSON.stringify(row)}`);
});

test('import sensors detect eight real source mutants including byte size, UTF-8, state and race guards', async () => {
  const qualification = await qualifySensors(consumer);
  assert.equal(qualification.baseline.length, 4);
  assert.equal(qualification.mutations.length, 8);
  assert.equal(qualification.pass, true);
  for (const row of qualification.mutations) {
    assert.notEqual(row.beforeAppSha256, row.mutantAppSha256);
    assert.equal(row.detectorRejectedMutant, true, row.id);
  }
});

test('import harness fails closed on an ambiguous provider, disconnected listener, or false before snapshot', async () => {
  assert.throws(() => readConsumer(consumer.source + '\nasync function importScenario(file){\n}\n'));
  assert.throws(() => readConsumer(consumer.source.replace("e=>importScenario(e.target.files[0])", 'e=>ignoredImport(e.target.files[0])')));
  await assert.rejects(runBeforeAfterRegression(consumer.source, consumer), /before source must match the frozen v5 Git object/u);
  const h = createImportHarness(consumer), before = h.snapshot();
  assert.equal(stateUnchanged(before, h.snapshot()), true);
  h.state().sim.metrics.served += 1;
  assert.equal(stateUnchanged(before, h.snapshot()), false, 'snapshot sensor must catch changed game values');
});
