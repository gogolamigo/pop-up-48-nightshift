#!/usr/bin/env node
/**
 * Execute the actual app import consumer with native Node File bytes and a
 * controlled DOM presentation boundary. This is not a browser upload test.
 * The fixture contract is declared independently of validateScenario results.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESET_SCENARIOS, validateScenario, createSimulation, getReport } from '../dist/engine.mjs';
import { abortDemo } from '../dist/demo-core.mjs';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const BASELINE_APP_SHA256 = 'c2013ebea7d739b3e1533f1a9f5085255073a22929a9aff182ece70916939efe';
export const BASELINE_COMMIT = 'a6cd3b102441194395372be67e6598600e0657a9';
const hash = value => createHash('sha256').update(value).digest('hex');
const clone = value => structuredClone(value);
const BASE = clone(PRESET_SCENARIOS[0]);
BASE.id = 'matrix-import';
BASE.title = '匯入測試情境';
const base = () => clone(BASE);
const event = (id = 'test-event') => ({ id, at: 20, duration: 15, title: '測試事件', description: '檢查情境匯入', arrivalFactor: 1, serviceFactors: [1, 1, 1] });
const encode = value => Buffer.from(JSON.stringify(value), 'utf8');
const change = (key, value) => ({ ...base(), [key]: value });
const eventChange = (key, value) => ({ ...base(), events: [{ ...event(), [key]: value }] });
const ownField = (value, key, addition) => JSON.parse(JSON.stringify(value).slice(0, -1) + `,${JSON.stringify(key)}:${JSON.stringify(addition)}}`);

/** Physical files only. No undefined, getters, functions, or fake NaN values. */
export function createFixtures() {
  const fixtures = [];
  const add = (id, category, title, bytes, expected, messagePart = '', note = '') => {
    const content = Buffer.isBuffer(bytes) ? bytes : encode(bytes);
    fixtures.push({ id, category, title, expected, messagePart, note, bytes: content,
      filename: `${String(fixtures.length + 1).padStart(3, '0')}_${id}.json` });
  };
  const reject = (id, category, title, value, messagePart, note) => add(id, category, title, value, 'reject', messagePart, note);
  const accept = (id, category, title, value, note) => add(id, category, title, value, 'accept', '', note);
  for (const [id, value] of [['null', null], ['array', []], ['string', '文字'], ['number', 12], ['boolean', true]]) {
    reject(`root_${id}`, '最外層型別', `最外層為 ${id}`, value, '情境最外層必須是一個 JSON 物件');
  }
  reject('schema_wrong', '版本', '不支援的 schemaVersion', change('schemaVersion', 2), 'schemaVersion 必須是 1');
  reject('schema_string', '型別', 'schemaVersion 是字串', change('schemaVersion', '1'), 'schemaVersion 必須是 1');
  const missing = {
    schemaVersion: 'schemaVersion 必須是 1', id: '情境 ID必須是文字', title: '情境名稱必須是文字',
    subtitle: '副標題必須是文字', description: '情境說明必須是文字', seed: '亂數種子須為',
    arrivalIntervalSeconds: '基準到客間隔秒數須為', patienceSeconds: '累積排隊耐心秒數須為',
    serviceSeconds: '各站服務秒數必須依', price: '單杯售價須為', unitCost: '每杯材料成本須為',
    fixedCost: '每回合固定成本須為', wagePerWorker: '每人每回合人力成本須為',
  };
  for (const [key, message] of Object.entries(missing)) {
    const value = base(); delete value[key];
    reject(`missing_${key}`, '缺必填欄位', `缺少 ${key}`, value, message);
  }
  for (const [key, value, message] of [
    ['seed', '1000', '亂數種子須為'], ['price', { amount: 65 }, '單杯售價須為'],
    ['arrivalIntervalSeconds', true, '基準到客間隔秒數須為'],
    ['title', null, '情境名稱必須是文字'], ['serviceSeconds', {}, '各站服務秒數必須依'],
    ['events', {}, 'events 必須是陣列'],
  ]) reject(`type_${key}`, '欄位型別', `${key} 型別錯誤`, change(key, value), message);
  for (const [key, suffix, value, message] of [
    ['seed', 'negative', -1, '亂數種子須為'], ['seed', 'overflow', 4294967296, '亂數種子須為'], ['seed', 'fraction', 1.5, '亂數種子須為'],
    ['arrivalIntervalSeconds', 'below', 1.49, '基準到客間隔秒數須為'], ['arrivalIntervalSeconds', 'above', 30.01, '基準到客間隔秒數須為'],
    ['patienceSeconds', 'zero', 0, '累積排隊耐心秒數須為'], ['patienceSeconds', 'above', 180.01, '累積排隊耐心秒數須為'],
    ['price', 'zero', 0, '單杯售價須為'], ['price', 'above', 500.01, '單杯售價須為'], ['price', 'precision', 65.001, '單杯售價須為'],
    ['unitCost', 'negative', -1, '每杯材料成本須為'], ['unitCost', 'above', 500.01, '每杯材料成本須為'],
    ['fixedCost', 'negative', -1, '每回合固定成本須為'], ['fixedCost', 'above', 10000.01, '每回合固定成本須為'],
    ['wagePerWorker', 'negative', -1, '每人每回合人力成本須為'], ['wagePerWorker', 'above', 5000.01, '每人每回合人力成本須為'],
    ['durationSeconds', 'changed', 179, '本版每回合固定為 180 秒'],
  ]) reject(`range_${key}_${suffix}`, '數值範圍', `${key}：${value}`, change(key, value), message);
  for (const [suffix, value, message] of [
    ['short', [3, 8], '各站服務秒數必須依'], ['long', [3, 8, 3, 1], '各站服務秒數必須依'],
    ['string_item', [3, '8', 3], '各站服務秒數第 2 項須為'],
    ['negative', [3, -1, 3], '各站服務秒數第 2 項須為'], ['above', [3, 60.01, 3], '各站服務秒數第 2 項須為'],
  ]) reject(`service_${suffix}`, '三站工作量', `serviceSeconds ${suffix}`, change('serviceSeconds', value), message);
  for (const [suffix, key, value, message] of [
    ['blank_title', 'title', '  ', '情境名稱長度須為'],
    ['id_space', 'id', 'not valid', '情境 ID限英數字'],
    ['html_title', 'title', '<script>alert(1)</script>', '情境名稱只能使用一般純文字'],
    ['hidden_control', 'title', '前\u202e後', '情境名稱只能使用一般純文字'],
    ['title_newline', 'title', '前\n後', '情境名稱只能使用一般純文字'],
    ['description_long', 'description', '字'.repeat(501), '情境說明長度須為'],
    ['structure_text_long', 'description', '字'.repeat(2001), '文字內容過長'],
  ]) reject(`text_${suffix}`, '文字格式', suffix, change(key, value), message);
  reject('event_null', '事件型別', '事件是 null', change('events', [null]), '事件 1必須是 JSON 物件');
  reject('events_seven', '事件數量', '七個事件超過上限六個', change('events', Array.from({ length: 7 }, (_, i) => event(`e${i}`))), 'events 必須是陣列，最多 6 個事件');
  for (const [key, value, suffix, message] of [
    ['at', -1, 'negative', '事件 1開始秒數須為'], ['at', 10.1, 'fraction', '事件 1開始秒數須為'],
    ['duration', 0, 'zero', '事件 1持續秒數須為'], ['duration', 1.5, 'fraction', '事件 1持續秒數須為'],
    ['arrivalFactor', 0.24, 'below', '事件 1到客倍率須為'], ['arrivalFactor', 4.01, 'above', '事件 1到客倍率須為'],
    ['serviceFactors', [1, 1], 'short', '事件 1各站服務時間倍率必須依'],
    ['serviceFactors', [1, 4.01, 1], 'above', '事件 1各站服務時間倍率第 2 項須為'],
  ]) reject(`event_${key}_${suffix}`, '事件範圍', `${key} ${suffix}`, eventChange(key, value), message);
  reject('event_beyond_round', '事件時間', '事件結束超過回合', { ...base(), events: [{ ...event(), at: 175, duration: 10 }] }, '事件 1結束時間不能超過 180 秒');
  reject('event_duplicate_id', '事件識別', '事件 ID 重複', { ...base(), events: [event(), { ...event(), at: 50 }] }, '事件 ID 不能重複');
  const missingEvent = event(); delete missingEvent.title;
  reject('event_missing_title', '缺必填欄位', '事件缺少名稱', { ...base(), events: [missingEvent] }, '事件 1名稱必須是文字');
  const tooManyCustomers = { ...base(), arrivalIntervalSeconds: 1.5, events: [{ ...event(), at: 0, duration: 180, arrivalFactor: 4 }] };
  reject('arrival_plan_over_180', '客群上限', '合法單欄範圍但整局超過180人', tooManyCustomers, '此情境在 180 秒內會超過 180 位顧客');
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    reject(`pollution_${key.replaceAll('_', '')}`, '禁止欄位', `完整合法情境加 ${key}`, ownField(base(), key, { polluted: true }), '情境包含不允許的欄位名稱');
  }
  reject('pollution_event_proto', '禁止欄位', '事件含 __proto__', { ...base(), events: [ownField(event(), '__proto__', { polluted: true })] }, '情境包含不允許的欄位名稱');
  reject('pollution_nested_constructor', '禁止欄位', '額外巢狀欄位含 constructor', change('extra', { nested: { constructor: {} } }), '情境包含不允許的欄位名稱');
  let deep = '末端'; for (let i = 0; i < 8; i += 1) deep = { child: deep };
  reject('deep_nesting', '結構大小', '八層巢狀額外欄位', change('extra', deep), '情境結構太大或層次太深');
  reject('large_array', '結構大小', '額外陣列含10000個數字', change('extra', Array(10000).fill(0)), '單一物件的欄位或陣列項目太多');
  const many = base(); for (let i = 0; i < 50; i += 1) many[`extra${i}`] = i;
  reject('too_many_fields', '多餘欄位數量', '單一物件超過50欄', many, '單一物件的欄位或陣列項目太多');
  reject('too_many_nodes', '結構大小', '單欄及深度合格但總節點超過300', change('extra', Array.from({ length: 40 }, (_, i) => ({ a: i, b: i, c: i, d: i, e: i, f: i, g: i }))), '情境結構太大或層次太深');
  for (const token of ['NaN', 'Infinity', '-Infinity']) {
    reject(`token_${token.replace('-', 'minus_')}`, '非 JSON 數值 token', `JSON 中直接寫 ${token}`, Buffer.from(JSON.stringify(base()).replace(/"seed":\d+/, `"seed":${token}`)), '這份檔案不是有效的 JSON', '不是把 NaN 交給 JSON.stringify；檔案含原始非法 token。');
  }
  reject('number_overflow', '非有限數字', '合法 JSON 數字1e400解碼後為 Infinity', Buffer.from(JSON.stringify(base()).replace(/"seed":\d+/, '"seed":1e400')), '數值必須是有限數字');
  reject('empty_file', '空檔與格式', '0 bytes 空檔', Buffer.alloc(0), '這份檔案不是有效的 JSON');
  reject('whitespace', '空檔與格式', '只有空白', Buffer.from(' \r\n\t'), '這份檔案不是有效的 JSON');
  reject('plain_text', '空檔與格式', '一般中文文字', Buffer.from('這不是 JSON'), '這份檔案不是有效的 JSON');
  reject('trailing_comma', '空檔與格式', '尾端多餘逗號', Buffer.from(JSON.stringify(base()).slice(0, -1) + ',}'), '這份檔案不是有效的 JSON');
  reject('truncated_json', '空檔與格式', 'JSON 被截斷', Buffer.from(JSON.stringify(base()).slice(0, -7)), '這份檔案不是有效的 JSON');
  const marker = { ...base(), title: 'ENCODING_MARKER' };
  const raw = encode(marker), offset = raw.indexOf('ENCODING_MARKER');
  const invalidUtf8 = Buffer.concat([raw.subarray(0, offset), Buffer.from([0xff]), raw.subarray(offset + 'ENCODING_MARKER'.length)]);
  reject('invalid_utf8_inside_title', '檔案編碼', '字串內含0xFF非法UTF-8', invalidUtf8, 'UTF-8', '舊版 Blob.text() 會把0xFF改成U+FFFD並誤收；應由fatal decoder拒絕。');
  reject('invalid_utf8_truncated_sequence', '檔案編碼', '字串內含不完整UTF-8多位元序列', Buffer.concat([raw.subarray(0, offset), Buffer.from([0xe4, 0xb8]), raw.subarray(offset + 'ENCODING_MARKER'.length)]), 'UTF-8');
  reject('utf16_le_file', '檔案編碼', '帶BOM的UTF-16LE', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JSON.stringify(base()), 'utf16le')]), 'UTF-8');
  const validBytes = encode(base());
  const padded = length => Buffer.concat([validBytes, Buffer.alloc(length - validBytes.length, 0x20)]);
  reject('bytes_51201', '檔案大小', '合法JSON但51201 bytes', padded(51201), '檔案大小不可超過 50 KiB（51,200 bytes）');
  reject('bytes_51200_invalid', '檔案大小與格式', '51200 bytes全為空白', Buffer.alloc(51200, 0x20), '這份檔案不是有效的 JSON');
  accept('valid_base', '合法對照', '完整合法情境', base(), '載入並建立新的引擎狀態。');
  accept('valid_unknown_field', '合法對照', '少量一般額外欄位', change('extra_note', '應被清除而非拒絕'), '既有validator允許一般額外欄位；正規化結果不保留此欄。');
  accept('valid_overlap', '合法對照', '兩個合法重疊事件', { ...base(), events: [event('overlap-a'), { ...event('overlap-b'), at: 25, arrivalFactor: 1.1 }] }, '原規則允許重疊，作用中的倍率相乘。');
  const optional = base(); delete optional.durationSeconds; delete optional.events;
  accept('valid_optional_omitted', '合法對照', '省略durationSeconds與events', optional, '沿用180秒與空事件陣列。');
  accept('valid_bytes_51199', '合法邊界', '51199 bytes合法JSON', padded(51199));
  accept('valid_bytes_51200', '合法邊界', '51200 bytes合法JSON', padded(51200), '大小限制是大於51200才拒絕。');
  accept('valid_utf8_bom', '合法編碼', 'UTF-8 BOM加合法JSON', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), validBytes]));
  accept('valid_replacement_character', '合法編碼', '合法UTF-8編碼的U+FFFD字元', change('title', '有效字元�'), '拒絕非法位元組，不是全面禁止文字中的U+FFFD。');
  return fixtures;
}

export function readConsumer(source = readFileSync(join(ROOT, 'dist/app.mjs'), 'utf8')) {
  const extract = (start, end) => {
    const a = source.indexOf(start), b = source.indexOf(end, a);
    assert.ok(a >= 0 && b > a, `actual source function boundary exists: ${start}`);
    assert.equal(source.indexOf(start, a + start.length), -1, `actual source function is unique: ${start}`);
    return source.slice(a, b);
  };
  const fragments = {
    importer: extract('async function importScenario(file){', "\n\n$('demo-button')"),
    selector: extract('function selectScenario(s){', '\nfunction renderStaff'),
    allocator: extract('function allocation(){', '\nfunction modeName'),
    clearDemo: extract('function clearDemo(){', '\nfunction renderDemo'),
  };
  const revision = source.match(/\blet importRevision\s*=\s*0\s*;/g) ?? [];
  assert.ok(revision.length <= 1, 'importRevision declaration is unambiguous');
  fragments.importState = revision[0] ?? '';
  assert.ok(source.includes("$('scenario-file').addEventListener('change',e=>importScenario(e.target.files[0]));"), 'actual file change listener routes to this import handler');
  return { fragments, source, provenance: {
    appPath: 'dist/app.mjs', appSha256: hash(source), enginePath: 'dist/engine.mjs',
    engineSha256: hash(readFileSync(join(ROOT, 'dist/engine.mjs'))),
    fragments: Object.fromEntries(Object.entries(fragments).map(([name, value]) => [name, { sha256: hash(value), bytes: Buffer.byteLength(value) }])),
    scope: 'Actual import/select/newSimulation/allocation/clearDemo functions in Node with native File bytes; pure DOM rendering stubs. Not a real browser file chooser or touch test.',
  } };
}

export function createImportHarness(consumer = readConsumer(), initialPhase = 'ready') {
  const { fragments } = consumer;
  const build = new Function('PRESET_SCENARIOS', 'validateScenario', 'createSimulation', 'getReport', 'abortDemo', 'initialPhase', `
    const nodes=new Map(),renders=[];
    const $=id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,textContent:'',value:'selected.json',classList:{values:new Set(),add(x){this.values.add(x)},remove(x){this.values.delete(x)},contains(x){return this.values.has(x)}}});return nodes.get(id);};
    const STAGES=['點單','調飲','取餐'];
    let scenarios=PRESET_SCENARIOS.map(x=>structuredClone(x)),current=scenarios[1],staffStations=[0,0,1,2],initialAllocation=[2,1,1],initialStations=[...staffStations];
    let mode='advanced',phase=initialPhase,speed=1,demoSession=null,demoRestorePoint=null,sim=createSimulation(current,initialAllocation,{mode,initialStations}),lastReport=null;
    let history=[{sentinel:'previous-history'}],lastFrame=123,lastDisplay=111,dismissTarget=null;
    $('seed-input').value=String(current.seed);
    const renderStaff=()=>renders.push('staff'),updateControls=()=>renders.push('controls'),renderScenarios=()=>renders.push('scenarios'),renderDisplay=()=>renders.push('display'),renderDemo=()=>renders.push('demo');
    const showScenario=()=>renders.push('scenario-dialog'),toast=message=>renders.push(['toast',message]);
    ${fragments.importState}
    ${fragments.allocator}
    ${fragments.clearDemo}
    ${fragments.selector}
    ${fragments.importer}
    const snapshot=()=>({serialized:JSON.stringify({scenarios,current,staffStations,initialAllocation,initialStations,mode,phase,speed,demoSession,demoRestorePoint,sim,lastReport,history,lastFrame,lastDisplay,dismissTarget,seedInput:$('seed-input').value,report:getReport(sim)}),scenarioRef:scenarios,currentRef:current,simRef:sim});
    return {run:importScenario,snapshot,setPhase(value){phase=value},selectBuiltIn(index){selectScenario(scenarios[index]);},state(){return {phase,current,scenarios,sim,history}},feedback(){return {text:$('import-feedback').textContent,error:$('import-feedback').classList.contains('error'),hidden:$('import-feedback').hidden,fileValue:$('scenario-file').value}},renders};
  `);
  return build(PRESET_SCENARIOS, validateScenario, createSimulation, getReport, abortDemo, initialPhase);
}

export function stateUnchanged(before, after) {
  return before.serialized === after.serialized && before.scenarioRef === after.scenarioRef
    && before.currentRef === after.currentRef && before.simRef === after.simRef;
}
export function inspectOutcome(fixture, before, after, feedback) {
  const checks = {
    expectedDisposition: fixture.expected === 'reject' ? feedback.error === true : feedback.error === false,
    chineseMessage: /[\u3400-\u9fff]/u.test(feedback.text),
    expectedMessage: fixture.messagePart ? feedback.text.includes(fixture.messagePart) : feedback.text.startsWith('已匯入「'),
    feedbackVisible: feedback.hidden === false,
    fileInputCleared: feedback.fileValue === '',
    stateEffect: fixture.expected === 'reject' ? stateUnchanged(before, after) : !stateUnchanged(before, after),
  };
  return { pass: Object.values(checks).every(Boolean), checks };
}

export async function runFixture(fixture, consumer = readConsumer(), initialPhase = 'ready') {
  const harness = createImportHarness(consumer, initialPhase);
  const before = harness.snapshot();
  const file = new File([fixture.bytes], fixture.filename, { type: 'application/json' });
  assert.equal(file.size, fixture.bytes.length, 'native File byte size matches exact fixture');
  let exception = null;
  try { await harness.run(file); } catch (error) { exception = String(error.stack ?? error); }
  const after = harness.snapshot(), feedback = harness.feedback();
  const outcome = inspectOutcome(fixture, before, after, feedback);
  return { id: fixture.id, category: fixture.category, title: fixture.title, filename: fixture.filename,
    expected: fixture.expected, size: fixture.bytes.length, sha256: hash(fixture.bytes), expectedMessage: fixture.messagePart,
    pass: outcome.pass && !exception, checks: outcome.checks, rejected: feedback.error,
    actualMessage: feedback.text, stateUnchanged: stateUnchanged(before, after),
    beforeStateSha256: hash(before.serialized), afterStateSha256: hash(after.serialized), exception,
    currentId: harness.state().current.id, importedExtraFieldPresent: Object.hasOwn(harness.state().current, 'extra_note'),
    note: fixture.note,
  };
}

function deferredFile(bytes, name = 'delayed.json') {
  let resolveRead;
  const promise = new Promise(resolveValue => { resolveRead = resolveValue; });
  return { file: { name, size: bytes.length, arrayBuffer: () => promise, text: () => promise.then(value => new TextDecoder().decode(value)) },
    finish: () => resolveRead(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) };
}

export async function runTemporalCases(consumer = readConsumer()) {
  const rows = [];
  const valid = createFixtures().find(f => f.id === 'valid_base');
  for (const phase of ['running', 'paused']) {
    const h = createImportHarness(consumer, phase), before = h.snapshot();
    await h.run(new File([valid.bytes], valid.filename));
    const feedback = h.feedback(), unchanged = stateUnchanged(before, h.snapshot());
    rows.push({ id: `guard_${phase}`, pass: unchanged && feedback.error && feedback.text.includes('營業中'), stateUnchanged: unchanged, feedback });
  }
  {
    const h = createImportHarness(consumer), before = h.snapshot(); await h.run(undefined);
    const feedback = h.feedback(), unchanged = stateUnchanged(before, h.snapshot());
    rows.push({ id: 'cancel_no_file', pass: unchanged && feedback.error && feedback.text.includes('尚未選擇檔案'), stateUnchanged: unchanged, feedback });
  }
  {
    const h = createImportHarness(consumer), before = h.snapshot();
    await h.run({ name: 'unreadable.json', size: 200, arrayBuffer: async () => { throw Error('NotReadableError'); }, text: async () => { throw Error('NotReadableError'); } });
    const feedback = h.feedback(), unchanged = stateUnchanged(before, h.snapshot());
    rows.push({ id: 'file_read_error', pass: unchanged && feedback.error && /[\u3400-\u9fff]/u.test(feedback.text) && !feedback.text.includes('NotReadableError'), stateUnchanged: unchanged, feedback });
  }
  for (const phase of ['running', 'paused']) {
    const h = createImportHarness(consumer), pending = deferredFile(valid.bytes), call = h.run(pending.file);
    h.setPhase(phase); const before = h.snapshot(); pending.finish(); await call;
    const feedback = h.feedback(), unchanged = stateUnchanged(before, h.snapshot());
    rows.push({ id: `async_phase_${phase}`, pass: unchanged && feedback.error && feedback.text.includes('營業'), stateUnchanged: unchanged, feedback });
  }
  {
    const h = createImportHarness(consumer), pending = deferredFile(valid.bytes), call = h.run(pending.file);
    h.selectBuiltIn(2); const before = h.snapshot(); pending.finish(); await call;
    const feedback = h.feedback(), unchanged = stateUnchanged(before, h.snapshot());
    rows.push({ id: 'async_ready_game_changed', pass: unchanged && feedback.error && feedback.text.includes('遊戲狀態已變更') && h.state().current.id === PRESET_SCENARIOS[2].id, stateUnchanged: unchanged, feedback });
  }
  {
    const h = createImportHarness(consumer), older = deferredFile(valid.bytes), first = h.run(older.file);
    const newer = { ...base(), id: 'newer-import', title: '較新的讀檔請求' };
    await h.run(new File([encode(newer)], 'newer.json')); const before = h.snapshot(), messageBefore = h.feedback().text;
    older.finish(); await first;
    const unchanged = stateUnchanged(before, h.snapshot()), feedback = h.feedback();
    rows.push({ id: 'async_latest_request_wins', pass: unchanged && h.state().current.id === newer.id && feedback.text === messageBefore, stateUnchanged: unchanged, feedback });
  }
  {
    const h = createImportHarness(consumer), older = deferredFile(valid.bytes), first = h.run(older.file);
    await h.run(undefined); const before = h.snapshot(), feedbackBefore = h.feedback(); older.finish(); await first;
    const unchanged = stateUnchanged(before, h.snapshot()), feedback = h.feedback();
    rows.push({ id: 'async_cancel_supersedes_read', pass: unchanged && feedback.text === feedbackBefore.text && feedback.error, stateUnchanged: unchanged, feedback });
  }
  return rows;
}

/** Mutation qualification is executed before the full matrix, against real source. */
export async function qualifySensors(consumer = readConsumer()) {
  const fixtures = createFixtures();
  const baseline = await Promise.all(['valid_base', 'bytes_51201', 'pollution_proto', 'invalid_utf8_inside_title'].map(id => {
    const f = fixtures.find(x => x.id === id); assert.ok(f, id); return runFixture(f, consumer);
  }));
  const mutations = [];
  const mutate = async (id, find, replacement, fixtureId) => {
    assert.equal(consumer.source.split(find).length - 1, 1, `unique source mutation boundary: ${id}`);
    const source = consumer.source.replace(find, replacement);
    const mutant = readConsumer(source), result = await runFixture(fixtures.find(f => f.id === fixtureId), mutant);
    const row = { id, beforeAppSha256: consumer.provenance.appSha256, mutantAppSha256: mutant.provenance.appSha256,
      detectorRejectedMutant: !result.pass, observed: result };
    mutations.push(row);
  };
  await mutate('size_guard_off_by_one', 'file.size>50*1024', 'file.size>50*1024+1', 'bytes_51201');
  await mutate('rejected_state_corruption', "feedback.textContent=error.message||'無法讀取這個檔案。';", "sim.metrics.served+=1;feedback.textContent=error.message||'無法讀取這個檔案。';", 'plain_text');
  await mutate('english_error_message', "feedback.textContent=error.message||'無法讀取這個檔案。';", "feedback.textContent='Import error';", 'plain_text');
  await mutate('missing_error_presentation', "feedback.classList.add('error');", "feedback.classList.remove('error');", 'plain_text');
  await mutate('utf8_decoder_nonfatal', "new TextDecoder('utf-8',{fatal:true})", "new TextDecoder('utf-8',{fatal:false})", 'invalid_utf8_inside_title');
  for (const [id, find, focus] of [
    ['post_read_phase_guard_removed', "if(phase==='running'||phase==='paused')throw new Error('讀檔期間已開始營業，請先結束或重新準備，再匯入新情境。');", ['async_phase_running', 'async_phase_paused']],
    ['post_read_game_guard_removed', "if(sim!==sourceSimulation)throw new Error('讀檔期間遊戲狀態已變更，請重新選擇檔案。');", ['async_ready_game_changed']],
  ]) {
    assert.equal(consumer.source.split(find).length - 1, 1, `unique temporal mutation boundary: ${id}`);
    const mutant = readConsumer(consumer.source.replace(find, ''));
    const observed = (await runTemporalCases(mutant)).filter(row => focus.includes(row.id));
    mutations.push({ id, beforeAppSha256: consumer.provenance.appSha256, mutantAppSha256: mutant.provenance.appSha256,
      detectorRejectedMutant: observed.length === focus.length && observed.every(row => !row.pass), observed });
  }
  {
    const find = 'if(revision!==importRevision)return;';
    assert.equal(consumer.source.split(find).length - 1, 2, 'current stale request guards before commit and in catch');
    const mutant = readConsumer(consumer.source.replaceAll(find, ''));
    const observed = (await runTemporalCases(mutant)).filter(row => ['async_latest_request_wins', 'async_cancel_supersedes_read'].includes(row.id));
    mutations.push({ id: 'stale_request_guards_removed', beforeAppSha256: consumer.provenance.appSha256,
      mutantAppSha256: mutant.provenance.appSha256, detectorRejectedMutant: observed.length === 2 && observed.every(row => !row.pass), observed });
  }
  return { pass: baseline.every(r => r.pass) && mutations.every(r => r.detectorRejectedMutant), baseline, mutations };
}

export async function runBeforeAfterRegression(beforeSource, currentConsumer = readConsumer()) {
  assert.equal(hash(beforeSource), BASELINE_APP_SHA256, 'before source must match the frozen v5 Git object, not a concurrently copied working tree');
  const beforeConsumer = readConsumer(beforeSource), fixtures = createFixtures();
  const focus = ['invalid_utf8_inside_title', 'invalid_utf8_truncated_sequence'];
  const files = [];
  for (const id of focus) {
    const fixture = fixtures.find(row => row.id === id);
    files.push({ id, before: await runFixture(fixture, beforeConsumer), after: await runFixture(fixture, currentConsumer) });
  }
  const beforeTemporal = await runTemporalCases(beforeConsumer), afterTemporal = await runTemporalCases(currentConsumer);
  const temporal = afterTemporal.filter(row => row.id.startsWith('async_')).map(after => ({ id: after.id,
    before: beforeTemporal.find(row => row.id === after.id), after }));
  return { baselineCommit: BASELINE_COMMIT, beforeProvider: beforeConsumer.provenance, afterProvider: currentConsumer.provenance,
    files, temporal, pass: [...files, ...temporal].every(row => !row.before.pass && row.after.pass),
    scope: 'Same actual-consumer harness executes both archived v5 app source and current app source; engine bytes are unchanged. The before failures are intentionally retained as defect evidence.' };
}

export function writeFixtures(outDirectory, fixtures = createFixtures()) {
  const fixturesDirectory = join(outDirectory, 'fixtures'); mkdirSync(fixturesDirectory, { recursive: true });
  const manifest = fixtures.map(fixture => {
    const path = join(fixturesDirectory, fixture.filename); writeFileSync(path, fixture.bytes);
    const actual = readFileSync(path); assert.deepEqual(actual, fixture.bytes, 'fixture reread equals final bytes');
    return { id: fixture.id, filename: fixture.filename, category: fixture.category, title: fixture.title,
      bytes: actual.length, sha256: hash(actual), expected: fixture.expected, expectedChineseContains: fixture.messagePart, note: fixture.note };
  });
  writeFileSync(join(outDirectory, 'fixture-manifest.json'), JSON.stringify({ encoding: 'UTF-8 except deliberately invalid encoding fixtures', runtime: process.version,
    rejectedFixtureCount: manifest.filter(f => f.expected === 'reject').length, legalControlCount: manifest.filter(f => f.expected === 'accept').length,
    fixtures: manifest }, null, 2));
  return manifest;
}

export async function runImportMatrix({ outDirectory, generateOnly = false, preflightOnly = false, beforeAppPath = null } = {}) {
  const consumer = readConsumer(), fixtures = createFixtures();
  const out = resolve(outDirectory ?? join(ROOT, 'tmp/import-matrix'));
  mkdirSync(out, { recursive: true });
  const manifest = writeFixtures(out, fixtures);
  if (generateOnly) return { fixtureCount: manifest.length, out };
  const qualification = await qualifySensors(consumer);
  writeFileSync(join(out, 'sensor-qualification.json'), JSON.stringify(qualification, null, 2));
  if (!qualification.pass) throw Error('Import harness qualification failed; full matrix was not executed. See sensor-qualification.json.');
  if (preflightOnly) return { qualification, out };
  let beforeAfter = null;
  if (beforeAppPath) {
    beforeAfter = await runBeforeAfterRegression(readFileSync(resolve(beforeAppPath), 'utf8'), consumer);
    writeFileSync(join(out, 'before-after-regression.json'), JSON.stringify(beforeAfter, null, 2));
    if (!beforeAfter.pass) throw Error('Before/after regression evidence did not detect each old defect and verify each fix.');
  }
  const cases = [];
  for (const fixture of fixtures) {
    const result = await runFixture(fixture, consumer); cases.push(result);
    console.log(`${result.pass ? 'PASS' : 'FAIL'} ${result.id} | ${result.expected} | ${result.size} bytes | ${result.actualMessage.replaceAll('\n', ' / ')}`);
  }
  const temporalCases = await runTemporalCases(consumer);
  for (const row of temporalCases) console.log(`${row.pass ? 'PASS' : 'FAIL'} ${row.id} | ${row.feedback.text.replaceAll('\n', ' / ')}`);
  const report = { schemaVersion: 1, runtime: process.version, provider: consumer.provenance,
    fixtureManifestSha256: hash(readFileSync(join(out, 'fixture-manifest.json'))),
    scriptSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
    counts: { rejectedFiles: cases.filter(r => r.expected === 'reject').length, legalControls: cases.filter(r => r.expected === 'accept').length,
      fileCases: cases.length, temporalCases: temporalCases.length, passed: [...cases, ...temporalCases].filter(r => r.pass).length,
      failed: [...cases, ...temporalCases].filter(r => !r.pass).length },
    pass: [...cases, ...temporalCases].every(r => r.pass), cases, temporalCases,
    beforeAfterEvidence: beforeAfter ? 'before-after-regression.json' : null,
    untested: ['Browser file chooser and actual Android/iOS File decoding UI are separately covered by the root browser matrix.', 'Native mobile touch, Safari/iOS, and offline file:// opening are not established by this Node harness.'] };
  writeFileSync(join(out, 'observed.json'), JSON.stringify(report, null, 2));
  const rows = cases.map(r => `| ${r.id} | ${r.category} | ${r.expected === 'reject' ? '拒絕' : '接受（合法對照）'} | ${r.size} | ${r.pass ? '通過' : '失敗'} | ${r.actualMessage.replaceAll('\n', '／').replaceAll('|', '｜')} |`);
  writeFileSync(join(out, 'cases.md'), `# 情境檔案匯入矩陣\n\n真實 app 函式於 Node 受控 DOM 執行，非瀏覽器選檔實測。\n\n| 案例 | 分類 | 預期 | bytes | 結果 | 實際中文訊息 |\n|---|---|---|---:|---|---|\n${rows.join('\n')}\n`);
  console.log(`SUMMARY ${JSON.stringify(report.counts)} | ${report.pass ? 'PASS' : 'FAIL'}`);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2); const position = args.indexOf('--out'), beforePosition = args.indexOf('--before-app');
  try {
    const result = await runImportMatrix({ outDirectory: position >= 0 ? args[position + 1] : undefined,
      generateOnly: args.includes('--generate-only'), preflightOnly: args.includes('--preflight-only'),
      beforeAppPath: beforePosition >= 0 ? args[beforePosition + 1] : null });
    if (result.pass === false) process.exitCode = 1;
    if (args.includes('--generate-only') || args.includes('--preflight-only')) console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(error.stack ?? error); process.exitCode = 1; }
}
