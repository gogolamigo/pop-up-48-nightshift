/** First-visit guide state; unavailable storage never blocks the simulation. */
export const GUIDE_STORAGE_KEY = 'popup48.guide.v1';
export const GUIDE_STEPS = Object.freeze([
  Object.freeze({ title: '先看隊伍，再看數字。', copy: '店面下方會顯示點單、調飲、取餐各站的排隊與作業人數。哪一站持續排長隊，就是值得注意的地方。' }),
  Object.freeze({ title: '讓人力去需要的地方。', copy: '在夥伴旁選擇工作站，就能調動人力。進階模式還能付費招募或結束排班；也可以先按「一鍵演示」看一次。' }),
  Object.freeze({ title: '結算同時看服務量與損益。', copy: '多完成幾杯，不一定多賺錢。用相同客群比較完成杯數、流失與損益，再到策略實驗室或營運分析找原因。' }),
]);

export function createGuide({ getStorage = () => globalThis.localStorage } = {}) {
  let persisted = null;
  let persistenceAvailable = true;
  const read = () => {
    try { return getStorage()?.getItem(GUIDE_STORAGE_KEY) ?? null; }
    catch { persistenceAvailable = false; return null; }
  };
  const write = value => {
    try {
      const storage = getStorage();
      if (!storage || typeof storage.setItem !== 'function') { persistenceAvailable = false; return; }
      storage.setItem(GUIDE_STORAGE_KEY, value);
    } catch { persistenceAvailable = false; }
  };
  persisted = read();
  let visible = persisted !== 'done';
  let step = 0;
  const state = () => ({ visible, step, total: GUIDE_STEPS.length, persistenceAvailable,
    ...GUIDE_STEPS[step] });
  return Object.freeze({
    state,
    next() {
      if (!visible) return state();
      if (step < GUIDE_STEPS.length - 1) step += 1;
      else { visible = false; write('done'); }
      return state();
    },
    skip() { visible = false; write('done'); return state(); },
    later() { visible = false; write('later'); return state(); },
    open() { step = 0; visible = true; return state(); },
  });
}
