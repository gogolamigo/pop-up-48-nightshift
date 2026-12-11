import { PRESET_SCENARIOS } from './engine.mjs';
import { getStrategies } from './lab-core.mjs';
import { analyzeScenario, getReferenceScenario, marginalAnalysis, compareBreakEven, chooseBestAdvancedStrategy } from './analysis-core.mjs';
import { ANALYSIS_DATA } from './analysis-data.mjs';

const $ = (id) => document.getElementById(id);
const STATION_NAMES = ['點單', '調飲', '取餐'];
const number = (value, digits = 2) => Number.isFinite(value) ? value.toLocaleString('zh-TW', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—';
const signed = (value, digits = 2) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${number(Math.abs(value), digits)}`;
const percent = (ratio, digits = 1) => Number.isFinite(ratio) ? `${number(ratio * 100, digits)}%` : '∞';
const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (className) node.className = className; return node; };

for (const scenario of PRESET_SCENARIOS) { const option = el('option', scenario.title); option.value = scenario.id; $('analysis-scenario').append(option); }
for (const strategy of getStrategies('basic')) { const option = el('option', `${strategy.label}${strategy.id === 'B211' ? ' · 網站原配工' : strategy.id === 'B121' ? ' · 調飲多一人' : ''}`); option.value = strategy.id; $('analysis-allocation').append(option); }
$('analysis-allocation').value = 'B121';
const ref = ANALYSIS_DATA.reference;
$('analysis-data-source').textContent = `每策略 ${ref.sampleCount} 局 · 種子 ${ref.startSeed}～${ref.endSeed}`;

function appendCapacity(target, scenario, reference, strategyId, chosenId) {
  const strategy = getStrategies('basic').find((item) => item.id === strategyId);
  const row = reference.basic.summaries.find((item) => item.strategyId === strategyId);
  const model = analyzeScenario(scenario, strategy.allocation);
  const card = el('article', undefined, `capacity-card${strategyId === chosenId ? ' chosen' : ''}`);
  const title = el('h3', `配工 ${strategy.label}`); title.append(el('span', strategyId === chosenId ? '目前所選' : strategyId === 'B211' ? '網站原配工' : '調飲多一人'));
  card.append(title);
  const bars = el('div', undefined, 'capacity-bars');
  const scale = Math.max(model.nominalCapacity, row.meanServed, 1);
  for (const [label, value, className] of [['簡化理想容量', model.nominalCapacity, ''], ['模擬平均完成', row.meanServed, ' actual']]) {
    const line = el('div', undefined, `capacity-line${className}`); const track = el('div'); const bar = el('i'); bar.style.width = `${100 * value / scale}%`; track.append(bar);
    line.append(el('span', label), track, el('strong', number(value, 1))); bars.append(line);
  }
  const ratio = model.nominalCapacity > 0 ? row.meanServed / model.nominalCapacity : null;
  const note = el('p'); note.append('模擬 ÷ 理論：', el('b', ratio === null ? '不適用（容量 0）' : percent(ratio)), '。單位：杯／回合。');
  card.append(bars, note); target.append(card);
}

function render() {
  try {
    const scenario = PRESET_SCENARIOS.find((item) => item.id === $('analysis-scenario').value);
    const strategy = getStrategies('basic').find((item) => item.id === $('analysis-allocation').value);
    const model = analyzeScenario(scenario, strategy.allocation);
    const reference = getReferenceScenario(ANALYSIS_DATA, scenario.id);
    const chosen = reference.basic.summaries.find((item) => item.strategyId === strategy.id);
    $('analysis-error').hidden = true; $('analysis-content').hidden = false;
    $('analysis-margin').textContent = `NT$ ${number(model.breakEven.contributionPerCup, 0)}`;
    $('analysis-margin-note').textContent = `售價 ${number(scenario.price, 0)} − 材料 ${number(scenario.unitCost, 0)}`;
    $('analysis-break-even').textContent = `${number(model.breakEven.cups)} 杯`;
    $('analysis-break-note').textContent = `完整杯數至少 ${model.breakEven.wholeCups} 杯；另看已做未取成本`;
    $('analysis-mean-profit').textContent = signed(chosen.meanProfit, 1);
    $('analysis-mean-note').textContent = `${strategy.label} · 平均取餐 ${number(chosen.meanServed, 1)} 杯 · NT$／局`;
    $('analysis-config-badge').textContent = `點單 ${strategy.allocation[0]} · 調飲 ${strategy.allocation[1]} · 取餐 ${strategy.allocation[2]}`;
    const weighted = $('analysis-weighted'); weighted.replaceChildren();
    model.weightedRequiredStaff.forEach((value, station) => { const cell = el('div', undefined, 'weighted-cell'); const strong = el('strong', number(value)); strong.append(el('small', '人')); cell.append(el('span', STATION_NAMES[station]), strong, el('small', '整局時間加權平均')); weighted.append(cell); });
    const periods = $('analysis-periods'); periods.replaceChildren();
    for (const period of model.periods) {
      const tr = el('tr'); const head = el('td', `${period.start}–${period.end} 秒`); head.append(el('small', period.eventTitles.join('＋') || '一般時段')); tr.append(head);
      period.requiredStaff.forEach((value, station) => {
        const td = el('td', undefined, 'station-cell'); td.dataset.label = STATION_NAMES[station]; const overloaded = period.utilization[station] > 1;
        const track = el('span', undefined, `util-track${overloaded ? ' over' : ''}`); track.setAttribute('aria-hidden', 'true'); const bar = el('i'); bar.style.width = `${Number.isFinite(period.utilization[station]) ? Math.min(100, period.utilization[station] * 100) : 100}%`; track.append(bar);
        td.append(el('span', `${number(value)} 人`, 'demand-value'), el('span', `使用率 ${percent(period.utilization[station])}`, `utilization-value${overloaded ? ' over' : ''}`), track); tr.append(td);
      });
      const result = el('td'); const bottlenecks = period.bottleneckStations.map((station) => STATION_NAMES[station]);
      result.append(el('span', bottlenecks.length ? `${bottlenecks.join('、')}瓶頸` : '各站可接住需求', `bottleneck-tag${bottlenecks.length ? '' : ' clear'}`));
      result.append(el('small', `到客率 ${number(period.arrivalRate, 3)} 人／秒`)); tr.append(result); periods.append(tr);
    }
    const capacity = $('analysis-capacity'); capacity.replaceChildren();
    for (const id of [...new Set(['B211', 'B121', strategy.id])]) appendCapacity(capacity, scenario, reference, id, strategy.id);
    const equation = $('analysis-cost-equation'); equation.replaceChildren();
    const fraction = el('div', undefined, 'cost-fraction'); const numerator = el('div', `${number(scenario.fixedCost, 0)} ＋ 4 × ${number(scenario.wagePerWorker, 0)}`); numerator.append(el('small', '固定費＋工資')); const denominator = el('div', `${number(scenario.price, 0)} − ${number(scenario.unitCost, 0)}`); denominator.append(el('small', '單杯貢獻')); fraction.append(numerator, denominator);
    const total = el('div', `＝ ${number(model.breakEven.cups)}`, 'cost-total'); total.append(el('span', '杯'), el('small', `完整杯數至少 ${model.breakEven.wholeCups} 杯；本式未計已做未取`)); equation.append(fraction, total);
    const comparison = $('analysis-break-comparison'); comparison.replaceChildren();
    for (const id of ['B211', 'B121']) {
      const row = reference.basic.summaries.find((item) => item.strategyId === id); const check = compareBreakEven(scenario, row); const card = el('article', undefined, 'break-card');
      card.append(el('h3', `${id === 'B211' ? '網站原配工' : '調飲多一人'} ${getStrategies('basic').find((item) => item.id === id).label}`));
      const served = el('p', '平均完成取餐 '); served.append(el('strong', number(row.meanServed, 2)), ' 杯');
      const profit = el('p', '實際平均損益 '); profit.append(el('strong', `NT$ ${signed(row.meanProfit, 1)}`));
      card.append(served, el('p', `已做未取平均 ${number(check.meanUncollectedPrepared, 2)} 杯，仍有材料費 NT$ ${number(check.meanExtraMaterialCost)}。`), profit,
        el('span', `${check.reachesSimpleThreshold ? '達簡式杯數門檻' : '未達簡式杯數門檻'} · ${check.actualNonnegativeProfit ? '實際平均已兩平' : '實際平均仍虧損'}`, `break-verdict${check.actualNonnegativeProfit ? ' good' : ''}`));
      comparison.append(card);
    }
    const marginal = marginalAnalysis(reference.advanced); const best = chooseBestAdvancedStrategy(reference);
    const insight = $('analysis-marginal-insight'); insight.replaceChildren();
    const bestMarginal = marginal.find((row) => row.strategyId === best.strategyId);
    if (bestMarginal) {
      insight.append(el('strong', `${scenario.title}：${best.label} 的平均損益最高。`), ` 相對 P0 平均增加 NT$ ${number(bestMarginal.meanProfitDelta, 3)}，在 ${bestMarginal.winCount}／${bestMarginal.sampleCount} 組客群勝出（${percent(bestMarginal.winRate)}）。`, bestMarginal.winRate < 0.6 ? ' 勝出比例接近一半，這個平均優勢很小，不宜說成每局都值得招募。' : ' 招募改善瓶頸後，仍須把新增成本完整扣回。');
    } else insight.append(el('strong', `${scenario.title}：這批結果中 P0 不招募平均最高。`), ' 增加人手沒有帶來足夠的額外貢獻。');
    const marginalCards = $('analysis-marginal'); marginalCards.replaceChildren();
    for (const row of marginal) {
      const card = el('article', undefined, `marginal-card${row.meanProfitDelta > 0 ? ' positive-delta' : ''}`); card.append(el('h3', row.label)); const dl = el('dl');
      for (const [label, value] of [['邊際貢獻', row.meanContributionDelta], ['減：邊際人事成本', row.meanLaborDelta], ['平均損益差', row.meanProfitDelta]]) { const wrap = el('div'); wrap.append(el('dt', label), el('dd', signed(value, 3), label === '平均損益差' && value < 0 ? 'negative-text' : undefined)); dl.append(wrap); }
      const track = el('div', undefined, 'win-track'); track.setAttribute('aria-hidden', 'true'); const bar = el('i'); bar.style.width = `${100 * row.winRate}%`; track.append(bar);
      card.append(dl, el('p', `新增工資 ${number(row.meanWageDelta)} ＋ 招募 ${number(row.meanHiringDelta)} ＋ 解僱 ${number(row.meanDismissalDelta)}（NT$）。`, 'cost-parts'), el('p', row.meanProfitDelta > 0 ? '以這批平均結果來看，新增人事費有賺回來。' : row.meanProfitDelta < 0 ? '以這批平均結果來看，新增人事費沒有賺回來。' : '以這批平均結果來看，損益沒有增加。', 'marginal-verdict'), track, el('p', `同種子勝過 P0：${percent(row.winRate)}（${row.winCount}／${row.sampleCount}）`, 'marginal-win')); marginalCards.append(card);
    }
    const provenance = $('analysis-provenance'); provenance.replaceChildren();
    provenance.append(el('p', `參考資料：三情境 ×（15 種基礎配工＋5 種進階策略）× ${ref.sampleCount} 組種子，共 ${number(ref.totalRuns, 0)} 局。當前情境：${scenario.title}。工資與各項費用皆取自原引擎報告。`));
    const hash = el('p', '引擎 SHA-256：'); hash.append(el('code', ANALYSIS_DATA.provenance.engineSha256)); provenance.append(hash);
  } catch (error) { $('analysis-content').hidden = true; $('analysis-error').hidden = false; $('analysis-error').textContent = `分析暫時無法顯示：${error.message}。請重新整理後再試。`; }
}
$('analysis-scenario').addEventListener('change', render);
$('analysis-allocation').addEventListener('change', render);
render();
