import {DEFAULT_CONFIG, getStrategies, validateExperimentConfig, runExperiment, toCsv, toJson} from './lab-core.mjs';

const $ = (id) => document.getElementById(id);
const names = {'weekday-warmup':'平日暖身場','lunch-rush':'午休人潮爆發','equipment-surprise':'設備突發狀況'};
const number = new Intl.NumberFormat('zh-TW', {minimumFractionDigits:1, maximumFractionDigits:1});
const integer = new Intl.NumberFormat('zh-TW', {maximumFractionDigits:0});
const money = (value, signed = false) => `${value < 0 ? '−' : signed && value > 0 ? '+' : ''}${number.format(Math.abs(value))}`;
const percent = (value) => `${number.format(value * 100)}%`;
const node = (tag, className, text) => { const item = document.createElement(tag); if (className) item.className = className; if (text !== undefined) item.textContent = text; return item; };
let result = null;
let controller = null;
let lastChartWidth = 0;
let lastChartDpr = 0;
let lastProgressUpdate = 0;

function formConfig() {
  const count = $('lab-count').value.trim();
  const seed = $('lab-seed').value.trim();
  return {scenarioId:$('lab-scenario').value, mode:$('lab-mode').value, sampleCount:count === '' ? NaN : Number(count), startSeed:seed === '' ? NaN : Number(seed)};
}

function strategyLabel(strategy, mode) {
  return mode === 'basic' ? `[${strategy.allocation.join(', ')}]` : strategy.label;
}

function updatePlan() {
  const config = formConfig();
  const checked = validateExperimentConfig(config);
  const advanced = config.mode === 'advanced';
  const count = advanced ? 5 : 15;
  $('lab-baseline-note').textContent = advanced
    ? '基準：P0 不招募。五種策略皆從 [1,2,1] 開局，依序為點單、調飲、取餐。'
    : '基準：網站原配工 [2,1,1]。依序為點單、調飲、取餐；15 種包含某站 0 人的配置。';
  $('lab-strategy-note').textContent = advanced
    ? 'P1 招 1 人調飲；P2 招調飲＋點單；P3 招 2 人調飲；P4 招 1 人調飲，36 秒解僱新進員工。'
    : '每局固定 4 人，整局不調站。這裡比較不同分工，不改變原遊戲設定。';
  $('lab-planned-runs').textContent = checked.valid ? `${count} 種策略 × ${integer.format(config.sampleCount)} 組客群` : `${count} 種策略 · 設定待確認`;
  $('lab-seed-hint').textContent = checked.valid ? `本批種子：${config.startSeed}～${config.startSeed + config.sampleCount - 1}` : '最後種子須在 0～4294967295 內';
  $('lab-work-note').textContent = checked.valid ? `預計 ${integer.format(count * config.sampleCount)} 局，分批計算，可隨時停止。` : '請填入有效設定後開始比較。';
  if (result && !controller) {
    const same = checked.valid && Object.keys(result.config).every((key) => config[key] === result.config[key]);
    $('lab-result-state').textContent = same ? '計算完成' : '前次結果 · 設定已變更';
    $('lab-result-state').classList.toggle('stale', !same);
  }
}

function setBusy(busy) {
  $('lab-fields').disabled = busy;
  $('lab-run').disabled = busy;
  $('lab-run').textContent = busy ? '計算中…' : '開始比較';
  $('lab-cancel').disabled = !busy;
  $('lab-csv').disabled = busy || !result;
  $('lab-json').disabled = busy || !result;
  $('lab-config').setAttribute('aria-busy', String(busy));
}

function progressUpdate(progress) {
  const now = performance.now();
  if (progress.completed !== 0 && progress.completed !== progress.total && now - lastProgressUpdate < 80) return;
  lastProgressUpdate = now;
  $('lab-progress').max = progress.total;
  $('lab-progress').value = progress.completed;
  $('lab-progress-number').textContent = `${integer.format(progress.completed)} / ${integer.format(progress.total)}`;
  $('lab-progress-label').textContent = progress.completed === progress.total ? '全部模擬完成' : `分批計算中 · ${Math.floor(progress.completed / progress.total * 100)}%`;
}

async function startExperiment(event) {
  event.preventDefault();
  if (controller) return;
  const checked = validateExperimentConfig(formConfig());
  $('lab-error').hidden = checked.valid;
  if (!checked.valid) {
    $('lab-error').textContent = checked.errors.join(' ');
    $('lab-status').textContent = '尚未開始計算，請修正設定。';
    return;
  }
  controller = new AbortController();
  const activeController = controller;
  const total = getStrategies(checked.config.mode).length * checked.config.sampleCount;
  setBusy(true);
  $('lab-progress-wrap').hidden = false;
  progressUpdate({completed:0, total});
  $('lab-status').textContent = '正在用相同種子逐一比較。可繼續捲動畫面，或停止這次計算。';
  if (result) {
    $('lab-result-state').textContent = '前次結果 · 新實驗計算中';
    $('lab-result-state').classList.add('stale');
  }
  try {
    const completed = await runExperiment(checked.config, {batchSize:1, signal:activeController.signal, onProgress:progressUpdate});
    if (activeController.signal.aborted) throw new DOMException('已停止這次計算。', 'AbortError');
    result = completed;
    renderResults();
    $('lab-status').textContent = `已完成 ${integer.format(result.totalRuns)} 局；每種策略各 ${result.config.sampleCount} 組相同種子。結果可匯出保存。`;
  } catch (error) {
    if (error?.name === 'AbortError') {
      $('lab-progress-label').textContent = '已停止';
      $('lab-status').textContent = result ? '已停止這次計算，下方保留前次完整結果。' : '已停止這次計算，未產生不完整排名。可重新開始。';
    } else {
      $('lab-error').hidden = false;
      $('lab-error').textContent = `這次實驗未完成：${error?.message || '發生無法辨識的錯誤。'}`;
      $('lab-status').textContent = '沒有產生新的結果，請確認設定後再試。';
      $('lab-progress-label').textContent = '計算未完成';
    }
  } finally {
    if (controller === activeController) controller = null;
    setBusy(false);
    updatePlan();
  }
}

function renderResults() {
  const {config, summaries, strategies, baselineStrategyId} = result;
  const byId = new Map(strategies.map((strategy) => [strategy.id, strategy]));
  const best = summaries[0];
  const bestDefinition = byId.get(best.strategyId);
  const baseline = byId.get(baselineStrategyId);
  const self = best.strategyId === baselineStrategyId;
  $('lab-empty').hidden = true;
  $('lab-results').hidden = false;
  $('lab-result-context').textContent = `${names[config.scenarioId]} · ${config.mode === 'basic' ? '基礎模式' : '進階模式'} · 種子 ${config.startSeed}～${config.startSeed + config.sampleCount - 1}`;
  $('lab-result-state').textContent = '計算完成';
  $('lab-result-state').classList.remove('stale');
  $('lab-best-profit').textContent = money(best.meanProfit, true);
  $('lab-best-name').textContent = strategyLabel(bestDefinition, config.mode);
  $('lab-best-delta').textContent = money(best.meanDeltaProfit, true);
  $('lab-base-name').textContent = `基準：${strategyLabel(baseline, config.mode)}`;
  $('lab-best-win').textContent = self ? '—' : percent(best.winRate);
  $('lab-best-win-count').textContent = self ? '本批平均最高就是基準策略' : `${best.winCount} 勝 / ${best.tieCount} 平 / ${best.lossCount} 負`;
  $('lab-run-count').textContent = integer.format(result.totalRuns);
  $('lab-seed-count').textContent = `${strategies.length} 種策略 × ${config.sampleCount} 組客群`;
  if (self) {
    $('lab-interpretation').textContent = '這批結果中，基準策略的平均損益最高。增加人力仍要支付費用，更多人不一定帶來更高損益。';
  } else {
    const meanTies = summaries.filter((summary) => summary.meanProfit === best.meanProfit).length;
    const prefix = meanTies > 1 ? `有 ${meanTies} 種策略並列最高平均；同分依策略代碼排序。` : `${strategyLabel(bestDefinition, config.mode)} 在這批已測策略中平均最高。`;
    const comparison = best.winRate <= 0.6
      ? `但它只在 ${percent(best.winRate)} 的種子勝過基準，不能只憑平均較高就說每批客群都較好。`
      : `它在 ${percent(best.winRate)} 的種子勝過基準；這個比例只適用目前情境與本批客群。`;
    $('lab-interpretation').textContent = `${prefix}${comparison}`;
  }
  const labels = ['排名 / 策略','平均損益','樣本標準差','5% 分位數','95% 分位數','平均完成杯數','平均流失人數','勝過基準'];
  const rows = summaries.map((summary, index) => {
    const strategy = byId.get(summary.strategyId);
    const isBaseline = summary.strategyId === baselineStrategyId;
    const row = node('tr', `${index === 0 ? 'best' : ''}${isBaseline ? ' baseline' : ''}`.trim());
    row.dataset.strategyId = summary.strategyId;
    const titleCell = node('td');
    const title = node('div','lab-row-title');
    title.append(node('span','lab-rank-number',String(index+1)),node('span','',strategyLabel(strategy,config.mode)));
    if (isBaseline) title.append(node('span','lab-baseline-label','基準'));
    titleCell.append(title);
    const detail = config.mode === 'basic' ? (strategy.allocation.includes(0) ? '含 0 人工作站' : '點單 / 調飲 / 取餐') : (summary.strategyId === 'P4' ? '12 秒到職，36 秒解僱' : '起始配置 [1,2,1]');
    titleCell.append(node('small','lab-row-description',detail));
    row.append(titleCell);
    const values = [money(summary.meanProfit,true),number.format(summary.sampleSdProfit),money(summary.quantiles.p05),money(summary.quantiles.p95),number.format(summary.meanServed),number.format(summary.meanLost),isBaseline ? '—（基準）' : percent(summary.winRate)];
    values.forEach((value, i) => { const cell = node('td',i === 0 ? 'lab-number-strong' : '',value); cell.dataset.label = labels[i+1]; row.append(cell); });
    return row;
  });
  $('lab-table-body').replaceChildren(...rows);
  $('lab-pair-grid').replaceChildren(...summaries.filter((summary) => summary.strategyId !== baselineStrategyId).map((summary) => {
    const card = node('article','lab-pair-card');
    card.append(node('h4','',strategyLabel(byId.get(summary.strategyId),config.mode)),node('p','',`勝 ${summary.winCount} · 平 ${summary.tieCount} · 負 ${summary.lossCount}`),node('p','',`平均差 ${money(summary.meanDeltaProfit,true)} 元；差值樣本標準差 ${number.format(summary.pairedDeltaSampleSd)}`),node('p','',`差值 5%～95%：${money(summary.deltaQuantiles.p05)} ～ ${money(summary.deltaQuantiles.p95)} 元`));
    return card;
  }));
  lastChartWidth = 0;
  requestAnimationFrame(drawChart);
}

function drawChart() {
  if (!result || $('lab-results').hidden) return;
  const canvas = $('lab-chart');
  const width = Math.floor(canvas.getBoundingClientRect().width);
  if (width < 120) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (width === lastChartWidth && dpr === lastChartDpr) return;
  lastChartWidth = width; lastChartDpr = dpr;
  const rowHeight = width < 450 ? 45 : 43;
  const height = result.summaries.length * rowHeight + 65;
  canvas.style.height = `${height}px`;
  canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,width,height);
  const left = width < 450 ? 75 : 108, right = 25, top = 27, plotWidth = width - left - right;
  let minimum = Math.min(0,...result.summaries.map((summary) => summary.quantiles.p05));
  let maximum = Math.max(0,...result.summaries.map((summary) => summary.quantiles.p95));
  if (minimum === maximum) { minimum -= 1; maximum += 1; }
  const raw = (maximum - minimum) / (width < 450 ? 3 : 5);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = ([1,2,2.5,5,10].find((value) => value * magnitude >= raw) || 10) * magnitude;
  minimum = Math.floor(minimum / step) * step; maximum = Math.ceil(maximum / step) * step;
  const x = (value) => left + (value - minimum) / (maximum - minimum) * plotWidth;
  ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let tick = minimum; tick <= maximum + step * 0.001; tick += step) {
    const pos = x(tick); ctx.strokeStyle = Math.abs(tick) < step * 0.001 ? '#92a895' : '#e7ece3';
    ctx.lineWidth = 1; ctx.setLineDash(Math.abs(tick) < step * 0.001 ? [3,4] : []);
    ctx.beginPath(); ctx.moveTo(pos,top-10); ctx.lineTo(pos,height-40); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#62796b'; ctx.fillText(integer.format(tick),pos,height-19);
  }
  const basic = result.config.mode === 'basic';
  result.summaries.forEach((summary,index) => {
    const y = top + index * rowHeight + rowHeight / 2;
    const isBaseline = summary.strategyId === result.baselineStrategyId;
    const color = isBaseline ? '#b48b3e' : '#5b9275';
    if (index === 0) { ctx.fillStyle = '#e8f1e3'; ctx.fillRect(0,y-rowHeight/2+2,width,rowHeight-4); }
    ctx.textAlign = 'left'; ctx.fillStyle = isBaseline ? '#886528' : '#254f3d';
    ctx.font = `${index === 0 ? '650' : '500'} 14px system-ui, sans-serif`;
    ctx.fillText(basic ? `[${summary.allocation.join(',')}]` : summary.strategyId,4,y-(isBaseline ? 5 : 0));
    if (isBaseline) { ctx.font = '11px system-ui, sans-serif'; ctx.fillText('基準',5,y+12); }
    const {p05,q1,median,q3,p95} = summary.quantiles;
    ctx.strokeStyle = color; ctx.lineWidth = 2;
    ctx.beginPath();ctx.moveTo(x(p05),y);ctx.lineTo(x(p95),y);ctx.stroke();
    for (const edge of [p05,p95]) {ctx.beginPath();ctx.moveTo(x(edge),y-6);ctx.lineTo(x(edge),y+6);ctx.stroke();}
    ctx.globalAlpha = 0.3; ctx.fillStyle = color;ctx.fillRect(x(q1),y-9,Math.max(1,x(q3)-x(q1)),18);ctx.globalAlpha = 1;
    ctx.strokeStyle = isBaseline ? '#79551d' : '#244f3d';ctx.lineWidth = 1.5;
    ctx.beginPath();ctx.moveTo(x(median),y-10);ctx.lineTo(x(median),y+10);ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;ctx.beginPath();ctx.arc(x(summary.meanProfit),y,3.4,0,Math.PI*2);ctx.fill();
  });
  canvas.setAttribute('aria-label',`${names[result.config.scenarioId]}，${result.summaries.length} 種策略的每局損益分布。端點為5%及95%分位，方塊為25%至75%，圓點為平均。精確數字見下方排名表。`);
}

function download(format) {
  if (!result || controller) return;
  const content = format === 'csv' ? toCsv(result) : toJson(result);
  const blob = new Blob([content], {type:format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const {scenarioId, mode, startSeed, sampleCount} = result.config;
  link.href = url;link.download = `pop-up-48-lab-${scenarioId}-${mode}-${startSeed}-${startSeed+sampleCount-1}.${format}`;
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);
  $('lab-status').textContent = `已建立 ${format.toUpperCase()} 下載，包含完整設定、摘要與逐種子結果。`;
}

$('lab-scenario').value = DEFAULT_CONFIG.scenarioId;
$('lab-mode').value = DEFAULT_CONFIG.mode;
$('lab-count').value = String(DEFAULT_CONFIG.sampleCount);
$('lab-seed').value = String(DEFAULT_CONFIG.startSeed);
$('lab-config').addEventListener('submit', startExperiment);
for (const id of ['lab-scenario','lab-mode','lab-count','lab-seed']) $(id).addEventListener('input', updatePlan);
$('lab-cancel').addEventListener('click', () => { if (controller) { controller.abort(); $('lab-cancel').disabled = true; $('lab-status').textContent = '正在停止這次計算…'; } });
$('lab-csv').addEventListener('click', () => download('csv'));
$('lab-json').addEventListener('click', () => download('json'));
const chartObserver = new ResizeObserver(drawChart);
chartObserver.observe($('lab-chart'));
window.addEventListener('resize', drawChart);
updatePlan();setBusy(false);
