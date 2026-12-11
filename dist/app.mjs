import {PRESET_SCENARIOS,EMPLOYMENT_RULES,validateScenario,createSimulation,stepSimulation as engineStepSimulation,assignWorker,hireWorker,dismissWorker,getReport} from './engine.mjs';
import {createScene} from './scene.mjs';
import {DEMO_SPEED,createDemoSession,advanceDemo,abortDemo,getDemoComparison,getDemoCaption} from './demo-core.mjs';
import {createGuide} from './guide-core.mjs';

const $=id=>document.getElementById(id);
const STAGES=['點單','調飲','取餐'];
const COLORS=['#dca471','#719b89','#9a9bb4'];
const HISTORY_KEY='popup48.history.v1';
const fmt=new Intl.NumberFormat('zh-TW',{maximumFractionDigits:2});
const money=n=>`${n<0?'−':''}${fmt.format(Math.abs(n))}`;
const signed=n=>`${n>0?'+':n<0?'−':''}${fmt.format(Math.abs(n))}`;
const el=(tag,cls,text)=>{const x=document.createElement(tag);if(cls)x.className=cls;if(text!==undefined)x.textContent=text;return x;};
let scenarios=PRESET_SCENARIOS.map(x=>structuredClone(x));
let current=scenarios[0];
let staffStations=[0,0,1,2];
let initialAllocation=[2,1,1];
let initialStations=[...staffStations];
let mode='basic';
let phase='ready';
let speed=1;
let demoSession=null,demoRestorePoint=null;
const guide=createGuide({getStorage:()=>window.localStorage});
let sim=createSimulation(current,initialAllocation,{mode,initialStations});
let lastReport=null;
let history=readHistory();
let lastFrame=0,lastDisplay=0,toastTimer=0;
let staffSignature='',employmentSignature='',dismissTarget=null;
let importRevision=0;
const motionQuery=window.matchMedia('(prefers-reduced-motion: reduce)');
const scene=createScene($('shop-canvas'));
const sceneResizeObserver=new ResizeObserver(()=>scene.resize());
sceneResizeObserver.observe($('shop-canvas'));
function keepMobileControlVisible(target){
  if(!window.matchMedia('(max-width:600px)').matches||!(phase==='running'||phase==='paused')||!target?.closest?.('.control-panel'))return;
  const rect=target.getBoundingClientRect();
  if(!target.isConnected||rect.height===0)return;
  const top=rect.top;
  const boundary=document.querySelector('.stage-column').getBoundingClientRect().bottom+12;
  const lower=window.innerHeight-12;
  const offset=top<boundary?top-boundary:rect.bottom>lower?rect.bottom-lower:0;
  if(offset)window.scrollBy({top:offset,behavior:'instant'});
}
document.querySelector('.control-panel').addEventListener('focusin',event=>requestAnimationFrame(()=>keepMobileControlVisible(event.target)));
document.querySelector('.control-panel').addEventListener('change',event=>requestAnimationFrame(()=>keepMobileControlVisible(event.target)));
const mobileStageObserver=new ResizeObserver(()=>{
  document.documentElement.style.setProperty('--live-stage-height',`${document.querySelector('.stage-column').offsetHeight}px`);
  requestAnimationFrame(()=>keepMobileControlVisible(document.activeElement));
});
mobileStageObserver.observe(document.querySelector('.stage-column'));

function demoActive(){return Boolean(demoSession&&demoSession.status==='running');}
// Keep the existing animation frame unchanged; only its actual engine consumer
// routes an active demo through the controller. Ordinary play uses the engine directly.
function stepSimulation(state,deltaSeconds){
  if(demoSession&&demoSession.state===state){return advanceDemo(demoSession,deltaSeconds);}
  return engineStepSimulation(state,deltaSeconds);
}
function isBuiltIn(){return scenarios.slice(0,3).includes(current);}
function clearDemo(){if(demoSession)abortDemo(demoSession);demoSession=null;demoRestorePoint=null;renderDemo();}
function renderDemo(){
  const active=demoActive();
  $('demo-button').disabled=(phase==='running'||phase==='paused')||!isBuiltIn();
  $('demo-button').textContent=lastReport?.demo?'再看一次演示':'一鍵演示';
  $('demo-button').title=isBuiltIn()?'使用本情境預設種子，以 4× 速度演示':'演示僅支援三個內建情境';
  $('demo-stop').hidden=!active;
  $('demo-caption-wrap').hidden=!demoSession;
  $('reset-button').disabled=active;
  document.querySelectorAll('[data-speed]').forEach(b=>{b.disabled=active;const selected=Number(b.dataset.speed)===speed;b.classList.toggle('selected',selected);b.setAttribute('aria-pressed',String(selected));});
  if(!demoSession)return;
  const caption=getDemoCaption(demoSession),plan=demoSession.plan;
  $('demo-caption').textContent=(phase==='paused'?'演示已暫停。':'')+caption.text;
  $('demo-caption').dataset.kind=caption.kind;
  const source=plan.evidence.source;
  $('demo-policy').textContent=source
    ?`${plan.strategy.label} · 依種子 ${source.startSeed}～${source.endSeed}、各 ${source.sampleCount} 局的平均損益選出。這次播放預設種子 ${plan.seed}，不保證這一局也最好。`
    :`基礎演示固定使用 [1,2,1]，與原配工 [2,1,1] 比較。預設種子 ${plan.seed} · 4× 播放。`;
}
function startDemo(){
  if(phase==='running'||phase==='paused')return;
  if(!isBuiltIn()){toast('演示僅支援三個內建情境，請先選擇其中之一。');return;}
  let next;
  try{next=createDemoSession(current.id,mode);}catch(error){toast(error.message||'這次演示無法開始。');return;}
  if(!lastReport?.demo||!demoRestorePoint)demoRestorePoint={sim,staffStations:[...staffStations],initialAllocation:[...initialAllocation],initialStations:[...initialStations],seed:$('seed-input').value,speed,phase,lastReport};
  demoSession=next;sim=next.state;staffStations=[...next.plan.strategy.initialStations];initialStations=[...staffStations];initialAllocation=[...next.plan.strategy.allocation];
  speed=DEMO_SPEED;phase='running';lastReport=null;lastFrame=0;lastDisplay=0;dismissTarget=null;
  $('seed-input').value=String(next.plan.seed);
  if($('result-dialog').open)$('result-dialog').close();
  renderStaff(true);updateControls();renderDisplay();
  requestAnimationFrame(()=>$('workbench').scrollIntoView({behavior:'instant',block:'start'}));
}
function stopDemo(){
  if(!demoActive())return;
  abortDemo(demoSession);const restored=demoRestorePoint;
  demoSession=null;demoRestorePoint=null;dismissTarget=null;
  if(restored){sim=restored.sim;staffStations=restored.staffStations;initialAllocation=restored.initialAllocation;initialStations=restored.initialStations;speed=restored.speed;phase=restored.phase;lastReport=restored.lastReport;$('seed-input').value=restored.seed;}
  lastFrame=0;lastDisplay=0;renderStaff(true);updateControls();renderDisplay();
  toast('演示已中止，已回到演示前的狀態；未完成的演示不留下營運紀錄。');
}
function renderGuide(){
  const state=guide.state();$('first-guide').hidden=!state.visible;
  $('guide-step').textContent=`初次遊玩 · ${state.step+1} / ${state.total}`;
  $('guide-title').textContent=state.title;$('guide-copy').textContent=state.copy;
  $('guide-next').textContent=state.step===state.total-1?'開始體驗':'下一步';
}
function allocation(){return STAGES.map((_,i)=>staffStations.filter(x=>x===i).length);}
function newSimulation(scenario){return createSimulation(scenario,allocation(),{mode,initialStations:[...staffStations]});}
function modeName(value=mode){return value==='advanced'?'進階模式':'基礎模式';}
function metricsOf(report){return report.metrics||report;}
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4200);}
function announceError(message){$('seed-error').textContent=message;$('seed-error').hidden=true;requestAnimationFrame(()=>$('seed-error').hidden=false);}
function selectedSeed(){const raw=$('seed-input').value;if(raw.trim()==='')return null;const n=Number(raw);return Number.isInteger(n)&&n>=0&&n<=4294967295?n:null;}
function scenarioForRun(){return {...structuredClone(current),seed:selectedSeed()};}

const ICONS=[
  '<svg viewBox="0 0 40 40" fill="none" aria-hidden="true"><path d="M13 17h17l-3 17H16z" fill="#fdf4db" stroke="#92724b" stroke-width="1.5"/><path d="M11 16h21v4H11z" fill="#c38b54"/><path d="m23 7-2 13" stroke="#92724b" stroke-width="2"/><path d="M6 8v7M3 11h7" stroke="#b99056" stroke-width="1.4"/><circle cx="20" cy="28" r="1.6" fill="#92724b"/><circle cx="25" cy="31" r="1.6" fill="#92724b"/></svg>',
  '<svg viewBox="0 0 40 40" fill="none" aria-hidden="true"><circle cx="20" cy="11" r="5" fill="#6e8c94"/><circle cx="9" cy="16" r="4" fill="#a6bac0"/><circle cx="31" cy="16" r="4" fill="#a6bac0"/><path d="M13 30v-7a7 7 0 0 1 14 0v7M4 31v-8a5 5 0 0 1 7-4M36 31v-8a5 5 0 0 0-7-4" stroke="#6e8c94" stroke-width="4" stroke-linecap="round"/></svg>',
  '<svg viewBox="0 0 40 40" fill="none" aria-hidden="true"><path d="m25 6-5 12 9-1-13 18 3-14-8 1z" fill="#c98351"/><path d="m8 10 2 3m22 13 3 1M32 8l-2 2" stroke="#b98362" stroke-width="2" stroke-linecap="round"/></svg>'
];
function renderScenarios(){
  const wrap=$('scenario-cards');wrap.replaceChildren();
  scenarios.forEach((s,i)=>{
    const b=el('button','scenario-card'+(s===current?' selected':''));b.type='button';b.setAttribute('aria-pressed',String(s===current));b.disabled=phase==='running'||phase==='paused';
    const icon=el('span','scenario-icon');icon.innerHTML=ICONS[Math.min(i,2)];
    const text=el('div');text.append(el('h3','',s.title),el('p','',s.subtitle));
    const check=el('span','scenario-check','✓');check.setAttribute('aria-hidden','true');b.append(icon,text,check);b.addEventListener('click',()=>selectScenario(s));wrap.append(b);
  });
}
function selectScenario(s){
  if(phase==='running'||phase==='paused')return;
  clearDemo();current=s;$('seed-input').value=String(s.seed);phase='ready';lastReport=null;
  sim=newSimulation(s);renderStaff(true);updateControls();renderScenarios();renderDisplay();
}
function renderStaff(force=false){
  const workers=sim.workers.filter(w=>w.status!=='dismissed');
  const signature=JSON.stringify(workers.map(w=>[w.id,w.status]));
  if(force||signature!==staffSignature){
    staffSignature=signature;$('staff-list').replaceChildren();
    workers.forEach(w=>{
      const row=el('div','staff-row'+(w.status==='pending'?' pending':''));row.dataset.worker=w.id;
      const person=el('label','staff-person');person.htmlFor=`staff-${w.id}`;
      const avatar=el('span','staff-avatar',w.isOwner?'店':w.kind==='temporary'?'+':w.id.slice(1));
      const name=el('span','staff-name',w.name);name.append(el('small','worker-state',''));
      person.append(avatar,name);const controls=el('div','worker-controls');
      const select=el('select');select.id=`staff-${w.id}`;select.setAttribute('aria-label',`${w.name}的工作站`);
      STAGES.forEach((name,j)=>{const opt=el('option','',name);opt.value=String(j);select.append(opt);});select.value=String(w.station);
      select.addEventListener('change',()=>{
        if(demoActive()){select.value=String(w.station);return;}
        const result=assignWorker(sim,w.id,Number(select.value));
        if(!result.ok){select.value=String(sim.workers.find(x=>x.id===w.id).station);toast(result.error||'這次調動未成功。');return;}
        if(phase==='ready')staffStations=sim.workers.slice(0,4).map(x=>x.station);
        renderAllocation();renderDisplay();
      });controls.append(select);
      if(mode==='advanced'&&!w.isOwner){const button=el('button','dismiss-worker','結束排班');button.type='button';button.dataset.dismiss=w.id;button.setAttribute('aria-label',`解僱${w.name}`);button.addEventListener('click',()=>openDismiss(w.id));controls.append(button);}
      row.append(person,controls);$('staff-list').append(row);
    });
  }
  for(const w of workers){
    const row=$('staff-list').querySelector(`[data-worker="${w.id}"]`),select=row.querySelector('select');select.value=String(w.station);select.disabled=demoActive()||phase==='ended'||w.status!=='active';
    const wait=Math.max(0,Math.ceil(w.readyAt-sim.time));
    const remaining=Math.max(0,Math.ceil(EMPLOYMENT_RULES.minServiceSeconds-(sim.time-(w.joinedAt??sim.time))));
    row.querySelector('.worker-state').textContent=w.status==='pending'?`${wait} 秒後到職`:w.isOwner?'店長 · 不可解僱':mode==='advanced'?(remaining>0?`再 ${remaining} 秒可結束排班`:'可調站或結束排班'):'';
    const button=row.querySelector('[data-dismiss]');if(button)button.disabled=demoActive()||!(phase==='running'||phase==='paused')||w.status!=='active'||remaining>0||sim.staffing.remainingBudget<EMPLOYMENT_RULES.dismissFee;
  }
  $('staff-summary').textContent=mode==='advanced'?`在職 ${sim.staffing.activeCount} 人 · 待到職 ${sim.staffing.pendingCount} 人 · 上限 6 人`:'四位夥伴，一起把小店顧好。';
  renderAllocation();
}
function renderAllocation(){const a=sim.allocation;$('allocation-bar').replaceChildren(...a.map((n,i)=>{const x=el('span');x.style.flex=String(n);x.style.background=COLORS[i];return x;}));}
function renderEmployment(){
  $('employment-panel').hidden=mode!=='advanced';if(mode!=='advanced')return;
  const rules=EMPLOYMENT_RULES;
  $('employment-budget').textContent=`NT$ ${money(sim.staffing.remainingBudget)}`;
  $('employment-cost').textContent=`NT$ ${money(sim.metrics.laborCost)}`;
  $('wage-rate').textContent=`NT$ ${money(sim.scenario.wagePerWorker/sim.duration)}`;
  const canAct=!demoActive()&&(phase==='running'||phase==='paused');
  let hint=`招募費 NT$ ${rules.hireFee}，${rules.arrivalDelay} 秒後到職並開始計薪。`;
  if(demoActive())hint='演示會依選定策略自動招募；中止演示後可自行操作。';
  else if(!canAct)hint=phase==='ended'?'這場已打烊，可用相同客群再試一次。':'開始營業後可招募；等待時間依模擬時計算。';
  else if(sim.staffing.activeCount+sim.staffing.pendingCount>=rules.maxWorkers)hint='在職與待到職已達 6 人上限。';
  else if(sim.staffing.remainingBudget<rules.hireFee)hint='剩餘調整預算不足 NT$ 60，無法再招募。';
  else if(sim.time+rules.arrivalDelay>=sim.duration)hint='距離打烊不足以完成到職，停止招募。';
  $('hire-hint').textContent=hint;
  $('hire-button').disabled=!canAct||sim.staffing.activeCount+sim.staffing.pendingCount>=rules.maxWorkers||sim.staffing.remainingBudget<rules.hireFee||sim.time+rules.arrivalDelay>=sim.duration;
  $('hire-station').disabled=!canAct;
  const events=(sim.employmentHistory||[]).filter(e=>['hire','arrive','dismiss'].includes(e.type)).slice(-3);
  const signature=JSON.stringify(events);if(signature!==employmentSignature){employmentSignature=signature;$('employment-log').replaceChildren(...events.map(e=>el('li','',`${Math.floor(e.time/60)}:${String(Math.floor(e.time%60)).padStart(2,'0')} · ${e.name} ${e.type==='hire'?'已招募，等待到職':e.type==='arrive'?`到職支援${STAGES[e.station]}`:'已結束排班'}`)));}
}
function openDismiss(workerId){
  if(demoActive())return;
  if(!(phase==='running'||phase==='paused'))return;
  const w=sim.workers.find(w=>w.id===workerId);if(!w||w.isOwner||w.status!=='active')return;
  if(phase==='running'){phase='paused';updateControls();}
  dismissTarget=w.id;
  $('dismiss-description').textContent=`${w.name}目前支援${STAGES[w.station]}。這次解僱費用為 NT$ 30，會從調整預算扣除，也計入本局人事支出。`;
  const left=sim.allocation[w.station]-1;
  $('dismiss-impact').textContent=left===0?`${STAGES[w.station]}站將變成 0 人並暫停服務。請安排其他夥伴接手。`:`${STAGES[w.station]}站將剩 ${left} 人，未完成的工作由剩餘人力接手。`;
  $('dismiss-dialog').showModal();
}
function updateControls(){
  const active=phase==='running'||phase==='paused';
  $('workbench').classList.toggle('is-operating',active);
  $('start-button').disabled=active;
  $('start-button').textContent=phase==='ended'?'查看本局結果':active?'營業進行中':'▶ 開始營業';
  $('pause-button').disabled=!active;$('pause-button').textContent=phase==='paused'?'繼續營業':'暫停';
  $('seed-input').disabled=phase!=='ready';$('seed-random').disabled=phase!=='ready';
  $('scenario-tools-open').disabled=active;
  document.querySelectorAll('[data-mode]').forEach(b=>{const selected=b.dataset.mode===mode;b.disabled=active;b.classList.toggle('selected',selected);b.setAttribute('aria-pressed',String(selected));});
  $('mode-description').textContent=mode==='advanced'?'進階模式：從四人出發，為招募、到職與結束排班付出成本。':'基礎模式：固定四位夥伴，專心比較三站分工。';
  $('phase-badge').replaceChildren(el('i'),document.createTextNode({ready:'準備開店',running:'營業中',paused:'暫停營業',ended:'今日打烊'}[phase]));
  $('phase-badge').classList.toggle('running',phase==='running');
  $('seed-error').hidden=true;
  $('time-label').textContent=phase==='ended'?'本場已結束':'距離收店';
  $('scene-title').textContent=current.title;
  renderScenarios();
  renderStaff();renderEmployment();renderDemo();
}
function start(){
  if(phase==='ended'){showResults();return;}
  if(phase!=='ready')return;
  const seed=selectedSeed();if(seed===null){announceError('客群種子請輸入 0～4294967295 的整數。');$('seed-input').focus();return;}
  const nextScenario=scenarioForRun();const checked=validateScenario(nextScenario);
  if(!checked.valid){announceError(checked.errors.join(' '));return;}
  clearDemo();initialAllocation=allocation();initialStations=[...staffStations];sim=newSimulation(checked.scenario);lastReport=null;phase='running';lastFrame=0;renderStaff(true);updateControls();renderDisplay();
  if(window.matchMedia('(max-width:900px)').matches)requestAnimationFrame(()=>$('workbench').scrollIntoView({behavior:'instant',block:'start'}));
}
function reset(keepSeed=true){
  clearDemo();
  const seed=selectedSeed();if(seed===null)$('seed-input').value=String(current.seed);
  if(!keepSeed)$('seed-input').value=String(current.seed);
  const checked=validateScenario(scenarioForRun());if(!checked.valid){announceError(checked.errors.join(' '));return;}
  phase='ready';lastReport=null;sim=newSimulation(checked.scenario);lastFrame=0;renderStaff(true);updateControls();renderDisplay();
}
function pause(){if(phase==='running'){phase='paused';}else if(phase==='paused'){phase='running';lastFrame=0;}updateControls();}
function renderDisplay(){
  renderStaff();renderEmployment();
  const m=sim.metrics;const isReady=phase==='ready';
  $('metric-served').textContent=String(m.served);
  $('metric-arrived').textContent=isReady?'尚未開始營業':`共 ${m.arrived} 位顧客到店`;
  $('metric-wait').textContent=m.served?m.avgWait.toFixed(1):'—';
  $('metric-lost').textContent=String(m.lost);
  $('metric-unfinished').textContent=`${phase==='ended'?'收店時未完成':'店內尚有'} ${m.unfinished} 人`;
  $('metric-profit').textContent=isReady?'—':money(m.profit);
  $('metric-profit').closest('.metric').classList.toggle('negative',!isReady&&m.profit<0);
  const remaining=Math.max(0,Math.ceil(sim.duration-sim.time));$('clock').textContent=`${String(Math.floor(remaining/60)).padStart(2,'0')}:${String(remaining%60).padStart(2,'0')}`;
  $('time-progress').style.width=`${100*sim.time/sim.duration}%`;
  $('seed-label').textContent=`SEED ${sim.seed}`;
  const note=$('page-title').closest('section').querySelector('.round-note strong');note.replaceChildren(document.createTextNode(String(Math.round(sim.duration/60)).padStart(2,'0')),el('span','','min'));
  $('flow-strip').replaceChildren(...sim.stations.map((station,i)=>{const box=el('div','flow-card');const h=el('h3');h.append(el('i',`legend-dot ${['order','make','pickup'][i]}`),document.createTextNode(`${STAGES[i]} · ${sim.allocation[i]} 人`));const p=el('p');p.append(document.createTextNode('排隊 '),el('b','',String(station.queue.length)),document.createTextNode(` 位 · 作業中 ${station.active.length} 位`));box.append(h,p);return box;}));
  const events=sim.activeEvents||[];$('event-banner').hidden=events.length===0||isReady;
  if(events.length){$('event-title').textContent=events.map(e=>e.title).join(' ＋ ');$('event-description').textContent=events.map(e=>e.description).join(' ');}
  $('observation-text').textContent=observation();renderDemo();
}
function observation(){
  if(phase==='ready')return '先選擇情境，再安排四位夥伴的工作。營業中也能調動人力；試著讓調飲站獲得足夠支援。';
  if(phase==='ended')return '營業結束。可以查看本局結果，或用相同客群重玩，比較不同的配工方式。';
  if(phase==='paused')return '目前已暫停。可以先觀察三個工作站的隊伍，再決定是否調整人力。';
  const zero=sim.stations.findIndex((s,i)=>sim.allocation[i]===0&&(s.queue.length+s.active.length)>0);
  if(zero>=0)return `${STAGES[zero]}站目前沒有夥伴，服務已暫停。把人力調回來，才能繼續處理等待中的顧客。`;
  const indexed=sim.stations.map((s,i)=>({i,waiting:s.queue.length})).sort((a,b)=>b.waiting-a.waiting);
  if(indexed[0].waiting>=3){const b=indexed[0];return `${STAGES[b.i]}站有 ${b.waiting} 位顧客排隊，是目前最明顯的瓶頸。可以考慮從較空閒的站點調一位夥伴支援。`;}
  if(sim.metrics.lost>0)return '已經有顧客因等待離開。比較平均等待時，也要一起看流失人數，才不會漏掉未完成服務的人。';
  return '目前隊伍尚在可控制範圍。留意下一個事件，以及調飲站是否逐漸累積訂單。';
}
function finish(){
  if(phase==='ended')return;phase='ended';
  const demoComparison=demoSession?.state===sim?getDemoComparison(demoSession):null;
  let baselineReport;
  if(demoComparison)baselineReport=demoComparison.baseline;
  else{const baseline=createSimulation(structuredClone(sim.scenario),initialAllocation,{mode,initialStations:[...initialStations]});while(!baseline.ended)stepSimulation(baseline,1);baselineReport=getReport(baseline);}
  lastReport={schemaVersion:2,mode,createdAt:new Date().toISOString(),scenario:structuredClone(sim.scenario),initialAllocation:[...initialAllocation],initialStations:[...initialStations],finalAllocation:[...sim.allocation],allocationHistory:structuredClone(sim.allocationHistory||[]),employmentHistory:structuredClone(sim.employmentHistory||[]),result:getReport(sim),baseline:baselineReport,...(demoComparison?{demo:{strategyId:demoComparison.plan.strategy.id,evidence:demoComparison.plan.evidence,speed:DEMO_SPEED,baselineAllocation:[2,1,1]}}:{})};
  history.unshift(lastReport);history=history.slice(0,8);saveHistory();renderHistory();updateControls();renderDisplay();showResults();
}
function showResults(){
  if(!lastReport)return;const m=metricsOf(lastReport.result),b=metricsOf(lastReport.baseline);
  $('result-summary').textContent=`${lastReport.demo?'演示結果 · ':''}${current.title} · ${modeName(lastReport.mode)} · 客群種子 ${sim.seed}。這一場共有 ${m.arrived} 位顧客到店，${m.served} 位完成取餐，${m.lost} 位因等待離開，收店時尚有 ${m.unfinished} 位未完成。`;
  const items=[['完成取餐',`${m.served} 杯`,`到店 ${m.arrived} 位`],['平均等待',m.served?`${m.avgWait.toFixed(1)} 秒`:'—','僅計已完成取餐顧客'],['模擬體驗分數',`${Math.round(m.satisfaction)} / 100`,'包含離開與未完成顧客'],['模擬損益',`$${money(m.profit)}`,'教學設定・非真實預測']];
  $('result-metrics').replaceChildren(...items.map(([label,value,note])=>{const card=el('div','result-metric');card.append(el('span','',label),el('strong','',value),el('small','',note));return card;}));
  const finance=[['完成取餐收入',m.revenue],['已製作飲品材料',-m.materialCost],[mode==='advanced'?'實際在職工資':'四位夥伴回合工資',-(m.wageCost??m.laborCost)],...(mode==='advanced'?[['招募費',-m.hiringCost],['解僱費',-m.dismissalCost]]:[]),['固定成本',-m.fixedCost],['本局模擬損益',m.profit]];
  $('finance-breakdown').replaceChildren(...finance.map(([label,value],i)=>{const row=el('div','finance-row'+(i===finance.length-1?' total':''));row.append(el('dt','',label),el('dd','',`NT$ ${money(value)}`));return row;}));
  const comparisonAllocation=lastReport.demo?[2,1,1]:lastReport.initialAllocation;
  document.querySelector('.comparison-box h3').textContent=lastReport.demo?'同一批客群，與原配工比較':'如果維持開店時的團隊？';
  document.querySelector('.comparison-note').textContent=lastReport.demo?'同情境、同種子與同模式；原配工 [2,1,1] 全程不調站、不招募、不解僱。':'相同種子、情境與模式，維持起始四人配工，全程不調人、不招募、不解僱。';
  $('baseline-allocation').textContent=`${modeName(lastReport.mode)}，維持點單 ${comparisonAllocation[0]} 人、調飲 ${comparisonAllocation[1]} 人、取餐 ${comparisonAllocation[2]} 人。`;
  const diffs=[['完成取餐差異',`${signed(m.served-b.served)} 杯`],['模擬損益差異',`NT$ ${signed(m.profit-b.profit)}`],['等待後離開差異',`${signed(m.lost-b.lost)} 人`]];
  const comparisonRows=lastReport.demo?[['演示完成取餐',`${m.served} 杯`],['原配工完成取餐',`${b.served} 杯`],['演示損益',`NT$ ${money(m.profit)}`],['原配工損益',`NT$ ${money(b.profit)}`],...diffs]:diffs;
  $('baseline-comparison').replaceChildren(...comparisonRows.map(([label,value])=>{const row=el('div','comparison-stat');row.append(el('span','',label),el('strong','',value));return row;}));
  const changed=lastReport.allocationHistory.some(x=>x.allocation.some((n,i)=>n!==initialAllocation[i]))||(lastReport.employmentHistory||[]).some(x=>['hire','dismiss'].includes(x.type));
  $('result-insight').textContent=m.served===0?'這一場還沒有顧客完成取餐。檢查是否有工作站全程缺少人力，再用相同客群重玩。':m.served>b.served&&m.profit<b.profit?`完成取餐增加 ${m.served-b.served} 杯，但扣除新增成本後，損益反而少 NT$ ${money(b.profit-m.profit)}。下一場可以比較增加人手的時機與費用。`:m.served>b.served?`人力決策讓完成取餐增加 ${m.served-b.served} 杯，損益差異為 NT$ ${signed(m.profit-b.profit)}。重玩同一客群，試著比較不同的調度時機。`:m.served<b.served?`本次完成取餐比原配置少 ${b.served-m.served} 杯。減少人力也可能讓其他站點缺人，請一起比較成本、排隊與流失。`:!changed?'本局維持開店時的團隊，和對照結果相同。下一場可以改變配工或在進階模式調整人數。':`本次與原配置的完成量相同，損益差異為 NT$ ${signed(m.profit-b.profit)}。可以再比較費用、等待和未完成的人數。`;
  if(lastReport.demo)$('result-insight').textContent=`這一批客群的演示損益為 NT$ ${money(m.profit)}，原配工為 NT$ ${money(b.profit)}，差額 NT$ ${signed(m.profit-b.profit)}。這是預設種子的一局結果；實驗室的平均排名來自另一批 200 組種子，不保證每一局都勝出。`;
  if(!$('result-dialog').open)$('result-dialog').showModal();
}
function readHistory(){
  try{const data=JSON.parse(localStorage.getItem(HISTORY_KEY)||'[]');if(!Array.isArray(data))return [];return data.slice(0,8).filter(r=>[1,2].includes(r?.schemaVersion)&&(!r.mode||['basic','advanced'].includes(r.mode))&&typeof r.createdAt==='string'&&r.createdAt.length<50&&validateScenario(r.scenario).valid&&Array.isArray(r.initialAllocation)&&r.initialAllocation.length===3&&r.initialAllocation.every(Number.isInteger)&&r.initialAllocation.every(n=>n>=0)&&r.initialAllocation.reduce((a,b)=>a+b,0)===4&&r.result&&['served','arrived','lost','unfinished','avgWait','profit','satisfaction'].every(k=>Number.isFinite(metricsOf(r.result)[k])));}
  catch{return [];}
}
function saveHistory(){try{localStorage.setItem(HISTORY_KEY,JSON.stringify(history));}catch{toast('這個瀏覽器無法保存紀錄，仍可用「匯出本局結果」留存。');}}
function renderHistory(){
  $('history-empty').hidden=history.length>0;$('history-table-wrap').hidden=history.length===0;$('export-history').disabled=history.length===0;
  $('history-body').replaceChildren(...history.map(r=>{const m=metricsOf(r.result),tr=el('tr');const title=el('td','',r.scenario.title);const when=new Date(r.createdAt);title.append(el('small','',`${r.demo?'演示 · ':''}${modeName(r.mode||'basic')} · ${Number.isNaN(when.valueOf())?'':when.toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}`));tr.append(title,el('td','',String(r.scenario.seed)),el('td','',r.initialAllocation.join(' / ')),el('td','',`${m.served} 杯`),el('td','',m.served?`${m.avgWait.toFixed(1)} 秒`:'—'),el('td','',`${m.lost} 人`),el('td',m.profit>=0?'positive':'negative-text',`NT$ ${money(m.profit)}`));return tr;}));
}
function downloadJSON(data,filename){const blob=new Blob([JSON.stringify(data,null,2)],{type:'application/json;charset=utf-8'});const url=URL.createObjectURL(blob);const a=el('a');a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}
function showScenario(){
  $('import-feedback').hidden=true;
  const s=current;const values=[['營業長度',`${s.durationSeconds} 秒`],['基準到客間隔',`${s.arrivalIntervalSeconds} 秒`],['排隊耐心上限',`${s.patienceSeconds} 秒`],['每杯售價',`NT$ ${s.price}`],['每杯材料',`NT$ ${s.unitCost}`],['固定成本',`NT$ ${s.fixedCost}`],['每人全程工資',`NT$ ${s.wagePerWorker}`],['三站基本工作量',s.serviceSeconds.map(x=>`${x}s`).join(' / ')],['客群種子',String(selectedSeed()??s.seed)]];
  $('scenario-parameters').replaceChildren(...values.map(([label,value])=>{const x=el('div','parameter');x.append(el('span','',label),el('strong','',value));return x;}));
  const list=$('scenario-event-list');list.replaceChildren(el('h3','',s.title),el('p','',s.description));
  s.events.forEach(e=>{list.append(el('h3','',`${e.at}–${e.at+e.duration} 秒｜${e.title}`),el('p','',e.description));});
  if(!s.events.length)list.append(el('p','','本情境沒有額外事件。'));
  if(!$('scenario-dialog').open)$('scenario-dialog').showModal();
}
async function importScenario(file){
  const revision=++importRevision,sourceSimulation=sim;
  const feedback=$('import-feedback');feedback.hidden=false;feedback.classList.remove('error');
  try{
    if(phase==='running'||phase==='paused')throw new Error('營業中請先結束或重新準備，再匯入新情境。');
    if(!file)throw new Error('尚未選擇檔案。');
    if(file.size>50*1024)throw new Error('檔案大小不可超過 50 KiB（51,200 bytes）。');
    let bytes;try{bytes=await file.arrayBuffer();}catch{throw new Error('無法讀取這個檔案，請重新選擇。');}
    if(revision!==importRevision)return;
    if(phase==='running'||phase==='paused')throw new Error('讀檔期間已開始營業，請先結束或重新準備，再匯入新情境。');
    if(sim!==sourceSimulation)throw new Error('讀檔期間遊戲狀態已變更，請重新選擇檔案。');
    let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new Error('檔案不是有效的 UTF-8 編碼，請另存為 UTF-8 JSON 後再匯入。');}
    let data;try{data=JSON.parse(text);}catch{throw new Error('這份檔案不是有效的 JSON，請確認格式。');}
    const checked=validateScenario(data);if(!checked.valid)throw new Error(checked.errors.join('\n'));
    const next=checked.scenario;scenarios=[...scenarios.slice(0,3),next];selectScenario(next);showScenario();feedback.hidden=false;
    feedback.textContent=`已匯入「${next.title}」。關閉視窗後即可開始這個情境。`;toast('新情境已通過檢查並載入。');
  }catch(error){if(revision!==importRevision)return;feedback.textContent=error.message||'無法讀取這個檔案。';feedback.classList.add('error');}
  if(revision===importRevision)$('scenario-file').value='';
}

$('demo-button').addEventListener('click',startDemo);
$('demo-stop').addEventListener('click',stopDemo);
$('demo-guide-open').addEventListener('click',()=>{guide.open();renderGuide();$('first-guide').scrollIntoView({behavior:'instant',block:'center'});});
$('guide-next').addEventListener('click',()=>{guide.next();renderGuide();});
$('guide-skip').addEventListener('click',()=>{guide.skip();renderGuide();});
$('guide-later').addEventListener('click',()=>{guide.later();renderGuide();});
$('start-button').addEventListener('click',start);
$('pause-button').addEventListener('click',pause);
document.querySelectorAll('[data-mode]').forEach(b=>b.addEventListener('click',()=>{if(phase==='running'||phase==='paused')return;mode=b.dataset.mode;reset();}));
$('hire-button').addEventListener('click',()=>{if(demoActive())return;if(!(phase==='running'||phase==='paused'))return;const result=hireWorker(sim,Number($('hire-station').value));if(!result.ok){toast(result.error||'招募未成功。');return;}renderStaff(true);renderDisplay();toast('招募完成。12 個模擬秒後到職，之後開始計薪。');});
$('confirm-dismiss').addEventListener('click',()=>{if(demoActive())return;if(!dismissTarget||!(phase==='running'||phase==='paused'))return;const result=dismissWorker(sim,dismissTarget);if(!result.ok){toast(result.error||'這次解僱未完成。');return;}$('dismiss-dialog').close();dismissTarget=null;renderStaff(true);renderDisplay();toast('已結束排班並計入 NT$ 30 費用，可按「繼續營業」。');});
$('reset-button').addEventListener('click',()=>{if(demoActive())return;if((phase==='running'||phase==='paused')&&sim.time>0&&!window.confirm('目前這場尚未完成，重新準備後不會留下本局紀錄。確定重新準備嗎？'))return;reset();});
$('replay-button').addEventListener('click',()=>{if(lastReport?.demo){startDemo();return;}const replaySeed=lastReport?.scenario.seed??sim.seed;if(lastReport?.initialStations)staffStations=[...lastReport.initialStations];mode=lastReport?.mode||mode;$('result-dialog').close();$('seed-input').value=String(replaySeed);reset();$('workbench').scrollIntoView({behavior:motionQuery.matches?'instant':'smooth',block:'start'});});
$('seed-random').addEventListener('click',()=>{const a=new Uint32Array(1);crypto.getRandomValues(a);$('seed-input').value=String(a[0]);reset();});
$('seed-input').addEventListener('change',()=>{if(selectedSeed()===null){announceError('客群種子請輸入 0～4294967295 的整數。');return;}if(phase==='ready')reset();});
document.querySelectorAll('[data-speed]').forEach(b=>b.addEventListener('click',()=>{if(demoActive())return;speed=Number(b.dataset.speed);document.querySelectorAll('[data-speed]').forEach(x=>{const selected=Number(x.dataset.speed)===speed;x.setAttribute('aria-pressed',String(selected));x.classList.toggle('selected',selected);});}));
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>$(b.dataset.close).close()));
$('scenario-tools-open').addEventListener('click',showScenario);
$('download-scenario').addEventListener('click',()=>downloadJSON({...structuredClone(current),seed:selectedSeed()??current.seed},'pop-up-48-scenario.json'));
$('scenario-file').addEventListener('change',e=>importScenario(e.target.files[0]));
$('export-result').addEventListener('click',()=>lastReport&&downloadJSON(lastReport,`pop-up-48-result-${sim.seed}.json`));
$('export-history').addEventListener('click',()=>downloadJSON({schemaVersion:2,records:history},'pop-up-48-history.json'));
document.addEventListener('visibilitychange',()=>{if(document.hidden&&phase==='running'){phase='paused';updateControls();toast('切換頁面時已自動暫停，回來後可繼續營業。');}});
function frame(timestamp){
  if(lastFrame===0)lastFrame=timestamp;const delta=Math.min((timestamp-lastFrame)/1000,.25);lastFrame=timestamp;
  if(phase==='running'){stepSimulation(sim,delta*speed);if(sim.ended)finish();}
  if(timestamp-lastDisplay>=100){renderDisplay();lastDisplay=timestamp;}
  scene.render(sim,motionQuery.matches?0:timestamp/1000,{reducedMotion:motionQuery.matches,running:phase==='running'});requestAnimationFrame(frame);
}
$('seed-input').value=String(current.seed);
renderGuide();renderStaff();updateControls();renderDisplay();renderHistory();requestAnimationFrame(frame);
