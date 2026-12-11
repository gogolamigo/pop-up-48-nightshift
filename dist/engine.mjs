/**
 * 開店前 48 小時：可重播的單攤位離散時間模擬。
 * All money is fictional TWD per 180-second round, not a business forecast.
 * No DOM, network, clock, Math.random(), or user-provided executable code.
 */

const TICKS_PER_SECOND = 20;
const STEP = 1 / TICKS_PER_SECOND;
const DURATION = 180;
const MAX_CUSTOMERS = 180;
const MAX_EVENTS = 6;
const EPSILON = 1e-9;
const STAGE_IDS = ['order', 'make', 'pickup'];
const STAGE_LABELS = ['點餐', '調飲', '取餐'];
const internals = new WeakMap();

// Fictional game rules only; these are not real-world employment standards.
export const EMPLOYMENT_RULES = Object.freeze({
  maxWorkers: 6,
  hireFee: 60,
  dismissFee: 30,
  arrivalDelay: 12,
  minServiceSeconds: 24,
  adjustmentBudget: 240,
});

function freezeTree(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeTree);
    Object.freeze(value);
  }
  return value;
}

export const PRESET_SCENARIOS = freezeTree([
  {
    schemaVersion: 1,
    id: 'weekday-warmup',
    title: '平日暖身場',
    subtitle: '人潮穩定，先找出調飲瓶頸',
    description: '第一次試營運。四個人要完成點餐、調飲與取餐；中段有一小波同學經過。觀察哪裡開始排隊，再決定要不要調動人手。所有金額都是每回合的虛構模擬值。',
    seed: 20261116,
    durationSeconds: DURATION,
    arrivalIntervalSeconds: 4.6,
    patienceSeconds: 35,
    serviceSeconds: [3.8, 10.5, 3.2],
    price: 65,
    unitCost: 23,
    fixedCost: 360,
    wagePerWorker: 120,
    events: [
      { id: 'small-wave', at: 60, duration: 30, title: '同學揪團來了', description: '這 30 秒的到客速率提高為 1.3 倍。', arrivalFactor: 1.3, serviceFactors: [1, 1, 1] },
    ],
  },
  {
    schemaVersion: 1,
    id: 'lunch-rush',
    title: '午休人潮爆發',
    subtitle: '尖峰來得快，顧客也更沒耐心',
    description: '下課鈴後出現集中人潮，部分同學還會多問幾個菜單問題。要在點餐與調飲之間取捨，別只看哪一條隊伍最長。所有金額都是每回合的虛構模擬值。',
    seed: 48621,
    durationSeconds: DURATION,
    arrivalIntervalSeconds: 4.8,
    patienceSeconds: 28,
    serviceSeconds: [4.4, 9.4, 3.4],
    price: 70,
    unitCost: 25,
    fixedCost: 420,
    wagePerWorker: 120,
    events: [
      { id: 'lunch-wave', at: 45, duration: 60, title: '下課尖峰', description: '60 秒內到客速率變成 2 倍，點餐所需時間也增加為 1.3 倍。', arrivalFactor: 2, serviceFactors: [1.3, 1, 1] },
      { id: 'late-pickup', at: 115, duration: 30, title: '取餐確認變慢', description: '同學互相代領飲料，取餐所需時間增加為 2 倍。', arrivalFactor: 1, serviceFactors: [1, 1, 2] },
    ],
  },
  {
    schemaVersion: 1,
    id: 'equipment-surprise',
    title: '設備突發狀況',
    subtitle: '封口機變慢，重新安排四個人的工作',
    description: '原本順暢的快閃攤位突然遇到封口設備異常。減少某站人力不會抹掉正在做的工作，但原本的工作會共享剩下的處理能力。所有金額都是每回合的虛構模擬值。',
    seed: 81703,
    durationSeconds: DURATION,
    arrivalIntervalSeconds: 5.2,
    patienceSeconds: 40,
    serviceSeconds: [3.6, 9.5, 3],
    price: 75,
    unitCost: 27,
    fixedCost: 460,
    wagePerWorker: 120,
    events: [
      { id: 'machine-delay', at: 55, duration: 55, title: '封口機卡住了', description: '這 55 秒的調飲所需時間增加為 2 倍。', arrivalFactor: 1, serviceFactors: [1, 2, 1] },
      { id: 'after-repair', at: 120, duration: 35, title: '修好後的新一波客人', description: '設備恢復後，35 秒內到客速率提高為 1.6 倍。', arrivalFactor: 1.6, serviceFactors: [1, 1, 1] },
    ],
  },
]);

// Validate structure before reading fields: no getters, unusual prototypes,
// cycles, executable values, prototype-pollution keys, or unbounded nesting.
function inspectStructure(input) {
  let nodes = 0;
  const seen = new WeakSet();
  function visit(value, depth) {
    nodes += 1;
    if (nodes > 300 || depth > 6) throw new Error('情境結構太大或層次太深。');
    if (value === null || typeof value === 'boolean') return;
    if (typeof value === 'string') {
      if (value.length > 2000) throw new Error('文字內容過長。');
      return;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) throw new Error('數值必須是有限數字。');
      return;
    }
    if (typeof value !== 'object') throw new Error('情境只能包含 JSON 資料，不能包含程式或特殊值。');
    if (seen.has(value)) throw new Error('情境不能包含循環或重複物件參照。');
    seen.add(value);
    const prototype = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
      throw new Error('情境必須使用一般 JSON 物件。');
    }
    if (Array.isArray(value) && prototype !== Array.prototype) throw new Error('陣列格式不正確。');
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const keys = Reflect.ownKeys(descriptors);
    if (keys.length > 50) throw new Error('單一物件的欄位或陣列項目太多。');
    for (const key of keys) {
      if (typeof key !== 'string' || ['__proto__', 'prototype', 'constructor'].includes(key)) {
        throw new Error('情境包含不允許的欄位名稱。');
      }
      const descriptor = descriptors[key];
      if (!('value' in descriptor)) throw new Error('情境不能包含 getter 或 setter。');
      if (Array.isArray(value) && key === 'length') continue;
      visit(descriptor.value, depth + 1);
    }
  }
  visit(input, 0);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readText(value, label, minimum, maximum, errors, { id = false, multiline = false } = {}) {
  if (typeof value !== 'string') {
    errors.push(`${label}必須是文字。`);
    return '';
  }
  const text = value.trim();
  const length = [...text].length;
  if (length < minimum || length > maximum) errors.push(`${label}長度須為 ${minimum}～${maximum} 字。`);
  if (/[<>\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u.test(text)
      || (!multiline && /[\n\r\t]/u.test(text))) {
    errors.push(`${label}只能使用一般純文字，不能含 HTML 或隱藏控制字元。`);
  }
  if (id && !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u.test(text)) errors.push(`${label}限英數字、底線與連字號，並以英數字開頭。`);
  return text;
}

function readNumber(value, label, minimum, maximum, errors, { integer = false, money = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum
      || (integer && !Number.isInteger(value)) || (money && Math.abs(value * 100 - Math.round(value * 100)) > EPSILON)) {
    errors.push(`${label}須為 ${minimum}～${maximum} 的${integer ? '整數' : money ? '數字，最多兩位小數' : '有限數字'}。`);
    return minimum;
  }
  return Object.is(value, -0) ? 0 : value;
}

function readTriple(value, label, minimum, maximum, errors) {
  if (!Array.isArray(value) || value.length !== 3) {
    errors.push(`${label}必須依點餐、調飲、取餐順序提供三個數字。`);
    return [1, 1, 1];
  }
  return [0, 1, 2].map((index) => readNumber(value[index], `${label}第 ${index + 1} 項`, minimum, maximum, errors));
}

export function validateScenario(input) {
  const errors = [];
  try {
    inspectStructure(input);
  } catch (error) {
    return { valid: false, errors: [error instanceof Error ? error.message : '情境結構無法讀取。'], scenario: null };
  }
  if (!isRecord(input)) return { valid: false, errors: ['情境最外層必須是一個 JSON 物件。'], scenario: null };
  if (input.schemaVersion !== 1) errors.push('schemaVersion 必須是 1。');
  const scenario = {
    schemaVersion: 1,
    id: readText(input.id, '情境 ID', 1, 48, errors, { id: true }),
    title: readText(input.title, '情境名稱', 1, 40, errors),
    subtitle: readText(input.subtitle, '副標題', 0, 80, errors),
    description: readText(input.description, '情境說明', 1, 500, errors, { multiline: true }),
    seed: readNumber(input.seed, '亂數種子', 0, 4294967295, errors, { integer: true }),
    durationSeconds: DURATION,
    arrivalIntervalSeconds: readNumber(input.arrivalIntervalSeconds, '基準到客間隔秒數', 1.5, 30, errors),
    patienceSeconds: readNumber(input.patienceSeconds, '累積排隊耐心秒數', 1, 180, errors),
    serviceSeconds: readTriple(input.serviceSeconds, '各站服務秒數', 0.5, 60, errors),
    price: readNumber(input.price, '單杯售價', 1, 500, errors, { money: true }),
    unitCost: readNumber(input.unitCost, '每杯材料成本', 0, 500, errors, { money: true }),
    fixedCost: readNumber(input.fixedCost, '每回合固定成本', 0, 10000, errors, { money: true }),
    wagePerWorker: readNumber(input.wagePerWorker, '每人每回合人力成本', 0, 5000, errors, { money: true }),
    events: [],
  };
  if (input.durationSeconds !== undefined && input.durationSeconds !== DURATION) errors.push('本版每回合固定為 180 秒。');
  const eventInputs = input.events === undefined ? [] : input.events;
  if (!Array.isArray(eventInputs) || eventInputs.length > MAX_EVENTS) {
    errors.push(`events 必須是陣列，最多 ${MAX_EVENTS} 個事件。`);
  } else {
    const ids = new Set();
    eventInputs.forEach((event, index) => {
      const label = `事件 ${index + 1}`;
      if (!isRecord(event)) {
        errors.push(`${label}必須是 JSON 物件。`);
        return;
      }
      const parsed = {
        id: readText(event.id, `${label} ID`, 1, 48, errors, { id: true }),
        at: readNumber(event.at, `${label}開始秒數`, 0, 179, errors, { integer: true }),
        duration: readNumber(event.duration, `${label}持續秒數`, 1, 180, errors, { integer: true }),
        title: readText(event.title, `${label}名稱`, 1, 50, errors),
        description: readText(event.description, `${label}說明`, 0, 240, errors, { multiline: true }),
        arrivalFactor: readNumber(event.arrivalFactor, `${label}到客倍率`, 0.25, 4, errors),
        serviceFactors: readTriple(event.serviceFactors, `${label}各站服務時間倍率`, 0.25, 4, errors),
      };
      if (parsed.at + parsed.duration > DURATION) errors.push(`${label}結束時間不能超過 180 秒。`);
      if (ids.has(parsed.id)) errors.push('事件 ID 不能重複。');
      ids.add(parsed.id);
      scenario.events.push(parsed);
    });
  }
  scenario.events.sort((left, right) => left.at - right.at || left.id.localeCompare(right.id, 'en'));
  if (!errors.length && makeArrivalPlan(scenario).tooMany) errors.push('此情境在 180 秒內會超過 180 位顧客；請增加到客間隔或降低尖峰倍率。');
  return errors.length ? { valid: false, errors, scenario: null } : { valid: true, errors: [], scenario };
}

// Mulberry32 accepts every uint32, including zero, without substituting a seed.
function seededRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6D2B79F5) | 0;
    let mixed = Math.imul(value ^ (value >>> 15), 1 | value);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function eventsAt(scenario, time) {
  return scenario.events.filter((event) => time >= event.at && time < event.at + event.duration);
}

function factorsAt(scenario, time) {
  let arrival = 1;
  const services = [1, 1, 1];
  for (const event of eventsAt(scenario, time)) {
    arrival *= event.arrivalFactor;
    for (let index = 0; index < 3; index += 1) services[index] *= event.serviceFactors[index];
  }
  return { arrival, services };
}

// The whole demand stream is generated before staffing decisions. Overlapping
// event multipliers multiply. A customer's three workloads are sampled here,
// so a staffing change never consumes random draws or changes future demand.
function makeArrivalPlan(scenario) {
  const random = seededRandom(scenario.seed);
  const arrivals = [];
  let arrivalBudget = 0;
  const gap = () => scenario.arrivalIntervalSeconds * (0.85 + random() * 0.3);
  let nextGap = gap();
  for (let tick = 1; tick < DURATION * TICKS_PER_SECOND; tick += 1) {
    const time = (tick - 1) / TICKS_PER_SECOND;
    arrivalBudget += STEP * factorsAt(scenario, time).arrival;
    while (arrivalBudget + EPSILON >= nextGap) {
      arrivalBudget -= nextGap;
      arrivals.push({
        id: arrivals.length + 1,
        tick,
        arrivedAt: tick / TICKS_PER_SECOND,
        work: scenario.serviceSeconds.map((seconds) => seconds * (0.88 + random() * 0.24)),
      });
      if (arrivals.length > MAX_CUSTOMERS) return { arrivals, tooMany: true };
      nextGap = gap();
    }
  }
  return { arrivals, tooMany: false };
}

function validAllocation(allocation, total = 4) {
  return Array.isArray(allocation) && allocation.length === 3
    && [0, 1, 2].every((index) => Number.isInteger(allocation[index]) && allocation[index] >= 0 && allocation[index] <= total)
    && allocation.reduce((sum, number) => sum + number, 0) === total;
}

function getInternal(state) {
  const internal = internals.get(state);
  if (!internal) throw new TypeError('請使用 createSimulation 建立模擬狀態。');
  return internal;
}

function pushLog(state, time, text) {
  state.log.push({ time, text });
  if (state.log.length > 160) state.log.shift();
}

function round(value, digits = 2) {
  const multiplier = 10 ** digits;
  return Math.round((value + Number.EPSILON) * multiplier) / multiplier;
}

function refreshMetrics(state, internal) {
  const arrived = state.customers.length;
  const revenueCents = internal.served * internal.money.price;
  const materialCents = internal.prepared * internal.money.unitCost;
  // Accumulate integer worker-ticks, never rounded wages per frame or per hire.
  // The complete round wage is denominated in cents; round the aggregate once.
  const wageCents = internal.mode === 'advanced'
    ? Math.round(internal.money.wagePerWorker * internal.workedTicks / (DURATION * TICKS_PER_SECOND))
    : internal.money.wagePerWorker * 4;
  const laborCents = wageCents + internal.money.hiring + internal.money.dismissal;
  state.metrics = {
    arrived,
    served: internal.served,
    lost: internal.lost,
    unfinished: arrived - internal.served - internal.lost,
    prepared: internal.prepared,
    waste: internal.waste,
    // Served customers only; excludes service time, lost and unfinished guests.
    avgWait: internal.served ? round(internal.servedWaitTotal / internal.served) : 0,
    // A transparent simulation proxy, not an empirical customer rating.
    satisfaction: arrived ? round(internal.satisfactionTotal / arrived, 1) : 0,
    revenue: revenueCents / 100,
    materialCost: materialCents / 100,
    wageCost: wageCents / 100,
    hiringCost: internal.money.hiring / 100,
    dismissalCost: internal.money.dismissal / 100,
    laborCost: laborCents / 100,
    fixedCost: internal.money.fixed / 100,
    profit: (revenueCents - materialCents - laborCents - internal.money.fixed) / 100,
    completionRate: arrived ? round(internal.served / arrived * 100, 1) : 0,
  };
}

function sampleHistory(state) {
  const point = {
    time: state.time,
    served: state.metrics.served,
    lost: state.metrics.lost,
    waiting: state.stations.reduce((sum, station) => sum + station.queue.length, 0),
    profit: state.metrics.profit,
  };
  if (state.history.at(-1)?.time === state.time) state.history[state.history.length - 1] = point;
  else state.history.push(point);
}

function initialWorkers(stations) {
  const names = ['店長', '夥伴 A', '夥伴 B', '夥伴 C'];
  return stations.map((station, index) => ({
    id: `w${index}`, name: names[index], isOwner: index === 0, kind: 'initial',
    station, status: 'active', requestedAt: 0, readyAt: 0, joinedAt: 0, leftAt: null,
  }));
}

function recordEmployment(state, type, worker, fee = 0, fromStation = null) {
  state.employmentHistory.push({
    time: state.time, type, workerId: worker.id, name: worker.name,
    station: worker.station, fromStation, fee,
  });
}

function recordAllocation(state) {
  const record = { time: state.time, allocation: [...state.allocation] };
  const previous = state.allocationHistory.at(-1);
  if (previous?.time === state.time) state.allocationHistory[state.allocationHistory.length - 1] = record;
  else state.allocationHistory.push(record);
}

function syncWorkforce(state, internal) {
  const allocation = [0, 0, 0];
  let pendingCount = 0;
  for (const worker of state.workers) {
    if (worker.status === 'active') allocation[worker.station] += 1;
    else if (worker.status === 'pending') pendingCount += 1;
  }
  if (state.allocation.some((count, station) => count !== allocation[station])) {
    state.allocation = allocation;
    recordAllocation(state);
  }
  const feesCents = internal.money.hiring + internal.money.dismissal;
  state.staffing = {
    activeCount: allocation.reduce((total, count) => total + count, 0),
    pendingCount,
    remainingBudget: EMPLOYMENT_RULES.adjustmentBudget - feesCents / 100,
    feesSpent: feesCents / 100,
  };
}

export function createSimulation(input, allocation = [1, 2, 1], options = { mode: 'basic' }) {
  const checked = validateScenario(input);
  if (!checked.valid) throw new TypeError(`情境無法開始：${checked.errors.join(' ')}`);
  if (!validAllocation(allocation)) throw new TypeError('人力配置須為三個非負整數，合計四人。');
  if (!isRecord(options)) throw new TypeError('模擬選項必須是物件。');
  const modeDescriptor = Object.getOwnPropertyDescriptor(options, 'mode');
  if (modeDescriptor && !('value' in modeDescriptor)) throw new TypeError('模式不能使用 getter 或 setter。');
  const mode = modeDescriptor?.value === undefined ? 'basic' : modeDescriptor.value;
  if (!['basic', 'advanced'].includes(mode)) throw new TypeError('模式必須是 basic 或 advanced。');
  const stationsDescriptor = Object.getOwnPropertyDescriptor(options, 'initialStations');
  if (stationsDescriptor && !('value' in stationsDescriptor)) throw new TypeError('初始工作站不能使用 getter 或 setter。');
  const requestedStations = stationsDescriptor?.value;
  if (requestedStations !== undefined && (!Array.isArray(requestedStations) || requestedStations.length !== 4
      || !requestedStations.every(validStation)
      || allocation.some((count, station) => count !== requestedStations.filter((value) => value === station).length))) {
    throw new TypeError('initialStations 須為四個 0～2 整數，且各站人數符合初始配置。');
  }
  const stations = requestedStations === undefined
    ? allocation.flatMap((count, station) => Array(count).fill(station))
    : [...requestedStations];
  const scenario = freezeTree(checked.scenario);
  const state = {
    time: 0,
    duration: DURATION,
    ended: false,
    seed: scenario.seed,
    mode,
    initialStations: Object.freeze([...stations]),
    scenario,
    allocation: [...allocation],
    customers: [],
    stations: STAGE_IDS.map((id, index) => ({ id, label: STAGE_LABELS[index], queue: [], active: [] })),
    metrics: {},
    history: [],
    activeEvents: eventsAt(scenario, 0),
    log: [],
    allocationHistory: [{ time: 0, allocation: [...allocation] }],
    workers: initialWorkers(stations),
    staffing: {},
    employmentHistory: [],
  };
  const internal = {
    mode,
    tick: 0,
    requestedTime: 0,
    compensation: 0,
    plan: makeArrivalPlan(scenario).arrivals,
    nextArrival: 0,
    waitTicks: [],
    served: 0,
    lost: 0,
    prepared: 0,
    waste: 0,
    servedWaitTotal: 0,
    satisfactionTotal: 0,
    workedTicks: 0,
    nextWorkerId: 4,
    workerClocks: new Map(state.workers.map((worker) => [worker.id, { readyTick: 0, joinedTick: 0, leftTick: null }])),
    money: {
      price: Math.round(scenario.price * 100),
      unitCost: Math.round(scenario.unitCost * 100),
      wagePerWorker: Math.round(scenario.wagePerWorker * 100),
      hiring: 0,
      dismissal: 0,
      fixed: Math.round(scenario.fixedCost * 100),
    },
  };
  internals.set(state, internal);
  for (const worker of state.workers) recordEmployment(state, 'initial', worker);
  syncWorkforce(state, internal);
  pushLog(state, 0, '試營運開始：四人分工，180 秒後結算。');
  for (const event of state.activeEvents) pushLog(state, 0, `事件開始：${event.title}`);
  refreshMetrics(state, internal);
  sampleHistory(state);
  return state;
}

export function setAllocation(state, allocation) {
  const internal = getInternal(state);
  const active = state.workers.filter((worker) => worker.status === 'active');
  if (state.ended || !validAllocation(allocation, active.length)) return false;
  if (state.allocation.every((count, index) => count === allocation[index])) return true;
  // Retain as many existing assignments as possible; stable IDs survive moves.
  const vacancies = [...allocation];
  const moving = [];
  for (const worker of active) {
    if (vacancies[worker.station] > 0) vacancies[worker.station] -= 1;
    else moving.push(worker);
  }
  let cursor = 0;
  for (let station = 0; station < 3; station += 1) {
    for (let count = 0; count < vacancies[station]; count += 1) {
      const worker = moving[cursor++];
      const previousStation = worker.station;
      worker.station = station;
      recordEmployment(state, 'assign', worker, 0, previousStation);
    }
  }
  syncWorkforce(state, internal);
  pushLog(state, state.time, `調整人力：點餐 ${allocation[0]} 人、調飲 ${allocation[1]} 人、取餐 ${allocation[2]} 人。`);
  // Only a simulation tick starts work. Pausing and repeatedly changing staffing
  // cannot reserve extra jobs or advance service. Existing active work stays put.
  return true;
}

function employmentActionError(state, internal, allowBasic = false) {
  if (!internal) return '請先建立模擬狀態。';
  if (!allowBasic && internal.mode !== 'advanced') return '招工與解僱只適用於進階模式。';
  if (state.ended) return '本回合已結束，不能再調整員工。';
  return null;
}

function validStation(station) {
  return Number.isInteger(station) && station >= 0 && station < 3;
}

export function hireWorker(state, stationIndex) {
  const internal = internals.get(state);
  const error = employmentActionError(state, internal);
  if (error) return { ok: false, error };
  if (!validStation(stationIndex)) return { ok: false, error: '工作站須為 0、1 或 2。' };
  const readyTick = internal.tick + EMPLOYMENT_RULES.arrivalDelay * TICKS_PER_SECOND;
  if (readyTick >= DURATION * TICKS_PER_SECOND) return { ok: false, error: '距離打烊不足，新員工無法在 180 秒前到職。' };
  if (state.staffing.activeCount + state.staffing.pendingCount >= EMPLOYMENT_RULES.maxWorkers) {
    return { ok: false, error: '在職與待到職員工合計最多 6 人。' };
  }
  if (internal.money.hiring + internal.money.dismissal + EMPLOYMENT_RULES.hireFee * 100 > EMPLOYMENT_RULES.adjustmentBudget * 100) {
    return { ok: false, error: '調整預算不足以支付 60 元招募費。' };
  }
  const index = internal.nextWorkerId;
  const worker = {
    id: `w${index}`, name: `臨時夥伴 ${index - 3}`, isOwner: false, kind: 'temporary',
    station: stationIndex, status: 'pending', requestedAt: state.time,
    readyAt: readyTick / TICKS_PER_SECOND, joinedAt: null, leftAt: null,
  };
  internal.nextWorkerId += 1;
  internal.workerClocks.set(worker.id, { readyTick, joinedTick: null, leftTick: null });
  internal.money.hiring += EMPLOYMENT_RULES.hireFee * 100;
  state.workers.push(worker);
  recordEmployment(state, 'hire', worker, EMPLOYMENT_RULES.hireFee);
  syncWorkforce(state, internal);
  refreshMetrics(state, internal);
  sampleHistory(state);
  pushLog(state, state.time, `招募${worker.name}至${STAGE_LABELS[stationIndex]}：支付 60 元不可退費用，12 秒後到職。`);
  return { ok: true, workerId: worker.id };
}

export function dismissWorker(state, workerId) {
  const internal = internals.get(state);
  const error = employmentActionError(state, internal);
  if (error) return { ok: false, error };
  const worker = state.workers.find((person) => person.id === workerId);
  if (!worker) return { ok: false, error: '找不到指定員工。' };
  if (worker.isOwner) return { ok: false, error: '店長不能被解僱。' };
  if (worker.status === 'pending') return { ok: false, error: '員工尚未到職，不能取消招募或退費。' };
  if (worker.status !== 'active') return { ok: false, error: '這位員工已經離職。' };
  const clock = internal.workerClocks.get(worker.id);
  if (internal.tick - clock.joinedTick < EMPLOYMENT_RULES.minServiceSeconds * TICKS_PER_SECOND) {
    return { ok: false, error: '員工需在職滿 24 模擬秒才能解僱。' };
  }
  if (internal.money.hiring + internal.money.dismissal + EMPLOYMENT_RULES.dismissFee * 100 > EMPLOYMENT_RULES.adjustmentBudget * 100) {
    return { ok: false, error: '調整預算不足以支付 30 元解僱費。' };
  }
  worker.status = 'dismissed';
  worker.leftAt = state.time;
  clock.leftTick = internal.tick;
  internal.money.dismissal += EMPLOYMENT_RULES.dismissFee * 100;
  recordEmployment(state, 'dismiss', worker, EMPLOYMENT_RULES.dismissFee);
  syncWorkforce(state, internal);
  refreshMetrics(state, internal);
  sampleHistory(state);
  pushLog(state, state.time, `${worker.name}離職：支付 30 元解僱費，已發生工資保留，在製工作不刪除。`);
  return { ok: true, workerId: worker.id };
}

export function assignWorker(state, workerId, stationIndex) {
  const internal = internals.get(state);
  const error = employmentActionError(state, internal, true);
  if (error) return { ok: false, error };
  if (!validStation(stationIndex)) return { ok: false, error: '工作站須為 0、1 或 2。' };
  const worker = state.workers.find((person) => person.id === workerId);
  if (!worker) return { ok: false, error: '找不到指定員工。' };
  if (worker.status === 'pending') return { ok: false, error: '員工尚未到職，暫時不能改派。' };
  if (worker.status !== 'active') return { ok: false, error: '已離職員工不能改派。' };
  if (worker.station === stationIndex) return { ok: true, workerId: worker.id };
  const previousStation = worker.station;
  worker.station = stationIndex;
  recordEmployment(state, 'assign', worker, 0, previousStation);
  syncWorkforce(state, internal);
  pushLog(state, state.time, `${worker.name}從${STAGE_LABELS[previousStation]}改派至${STAGE_LABELS[stationIndex]}。`);
  // Changing people never changes customers or their in-progress station work.
  return { ok: true, workerId: worker.id };
}

function activateWorkers(state, internal) {
  let changed = false;
  for (const worker of state.workers) {
    const clock = internal.workerClocks.get(worker.id);
    if (worker.status !== 'pending' || clock.readyTick > internal.tick) continue;
    worker.status = 'active';
    worker.joinedAt = state.time;
    clock.joinedTick = internal.tick;
    recordEmployment(state, 'arrive', worker);
    pushLog(state, state.time, `${worker.name}已到職，開始在${STAGE_LABELS[worker.station]}工作並計薪。`);
    changed = true;
  }
  if (changed) syncWorkforce(state, internal);
}

function fillStations(state) {
  for (let index = 0; index < 3; index += 1) {
    const station = state.stations[index];
    while (station.active.length < state.allocation[index] && station.queue.length) {
      const id = station.queue.shift();
      const customer = state.customers[id - 1];
      customer.phase = 'service';
      station.active.push(id);
    }
  }
}

function updateWaiting(state, internal, endTime) {
  for (const station of state.stations) {
    const waiting = [];
    for (const id of station.queue) {
      const customer = state.customers[id - 1];
      internal.waitTicks[id - 1] += 1;
      customer.totalWait = internal.waitTicks[id - 1] / TICKS_PER_SECOND;
      if (customer.totalWait + EPSILON >= state.scenario.patienceSeconds) {
        if (customer.stage === 'pickup') internal.waste += 1;
        customer.stage = 'lost';
        customer.phase = 'done';
        customer.lostAt = endTime;
        internal.lost += 1;
      } else waiting.push(id);
    }
    station.queue = waiting;
  }
}

function advanceService(state, internal, startTime, endTime) {
  const factors = factorsAt(state.scenario, startTime).services;
  // Reverse traversal ensures a just-finished job cannot receive service twice
  // within one tick. Each station has its own parallel workers.
  for (let index = 2; index >= 0; index -= 1) {
    const station = state.stations[index];
    if (!station.active.length || state.allocation[index] === 0) continue;
    const capacityPerJob = Math.min(1, state.allocation[index] / station.active.length);
    const work = STEP * capacityPerJob / factors[index];
    const continuing = [];
    for (const id of station.active) {
      const customer = state.customers[id - 1];
      customer.remainingWork = Math.max(0, customer.remainingWork - work);
      if (customer.remainingWork > EPSILON) {
        continuing.push(id);
        continue;
      }
      if (index === 2) {
        customer.stage = 'served';
        customer.phase = 'done';
        customer.remainingWork = 0;
        customer.servedAt = endTime;
        internal.served += 1;
        internal.servedWaitTotal += customer.totalWait;
        internal.satisfactionTotal += Math.max(20, 100 * (1 - customer.totalWait / state.scenario.patienceSeconds));
      } else {
        if (index === 1) {
          internal.prepared += 1;
          customer.preparedAt = endTime;
        }
        customer.stage = STAGE_IDS[index + 1];
        customer.phase = 'waiting';
        customer.remainingWork = internal.plan[id - 1].work[index + 1];
        state.stations[index + 1].queue.push(id);
      }
    }
    station.active = continuing;
  }
}

function addArrivals(state, internal) {
  while (internal.nextArrival < internal.plan.length && internal.plan[internal.nextArrival].tick === internal.tick) {
    const planned = internal.plan[internal.nextArrival];
    state.customers.push({
      id: planned.id,
      stage: 'order',
      phase: 'waiting',
      arrivedAt: planned.arrivedAt,
      totalWait: 0,
      remainingWork: planned.work[0],
      preparedAt: null,
      servedAt: null,
      lostAt: null,
    });
    internal.waitTicks.push(0);
    state.stations[0].queue.push(planned.id);
    internal.nextArrival += 1;
  }
}

function syncEvents(state, time) {
  const previous = new Set(state.activeEvents.map((event) => event.id));
  const next = eventsAt(state.scenario, time);
  const current = new Set(next.map((event) => event.id));
  for (const event of state.activeEvents) if (!current.has(event.id)) pushLog(state, time, `事件結束：${event.title}`);
  for (const event of next) if (!previous.has(event.id)) pushLog(state, time, `事件開始：${event.title}`);
  state.activeEvents = next;
}

function tickOnce(state, internal) {
  const startTime = internal.tick / TICKS_PER_SECOND;
  internal.tick += 1;
  const endTime = internal.tick / TICKS_PER_SECOND;
  fillStations(state);
  updateWaiting(state, internal, endTime);
  advanceService(state, internal, startTime, endTime);
  addArrivals(state, internal);
  // Only people active for [startTime, endTime) earn wages for this tick.
  // Someone becoming active at endTime first contributes on the next tick.
  if (internal.mode === 'advanced') internal.workedTicks += state.staffing.activeCount;
  state.time = endTime;
  activateWorkers(state, internal);
  syncEvents(state, endTime);
  refreshMetrics(state, internal);
  if (internal.tick % TICKS_PER_SECOND === 0) sampleHistory(state);
  if (internal.tick >= DURATION * TICKS_PER_SECOND) {
    state.ended = true;
    pushLog(state, DURATION, '試營運結束：未完成顧客另外列計，不當作流失。');
  }
}

export function stepSimulation(state, deltaSeconds) {
  const internal = getInternal(state);
  if (state.ended || typeof deltaSeconds !== 'number' || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return state;
  // Bound computation to the remaining round. Kahan summation makes different
  // frame partitions (and thus playback speeds) converge on the same fixed ticks.
  const delta = Math.min(deltaSeconds, DURATION - internal.requestedTime);
  const corrected = delta - internal.compensation;
  const nextTime = internal.requestedTime + corrected;
  internal.compensation = (nextTime - internal.requestedTime) - corrected;
  internal.requestedTime = Math.min(DURATION, nextTime);
  const targetTick = Math.min(DURATION * TICKS_PER_SECOND, Math.floor((internal.requestedTime + EPSILON) * TICKS_PER_SECOND));
  while (internal.tick < targetTick) tickOnce(state, internal);
  return state;
}

export function getReport(state) {
  getInternal(state);
  return {
    schemaVersion: 1,
    scenarioId: state.scenario.id,
    scenarioTitle: state.scenario.title,
    seed: state.seed,
    mode: state.mode,
    initialStations: [...state.initialStations],
    durationSeconds: state.duration,
    elapsedSeconds: state.time,
    ended: state.ended,
    allocation: [...state.allocation],
    workers: state.workers.map((worker) => ({ ...worker })),
    staffing: { ...state.staffing },
    employmentHistory: state.employmentHistory.map((entry) => ({ ...entry })),
    ...state.metrics,
    allocationHistory: state.allocationHistory.map((entry) => ({ time: entry.time, allocation: [...entry.allocation] })),
    history: state.history.map((entry) => ({ ...entry })),
  };
}
