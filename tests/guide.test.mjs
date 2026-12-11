import test from 'node:test';
import assert from 'node:assert/strict';
import { createGuide, GUIDE_STORAGE_KEY } from '../dist/guide-core.mjs';

function storage(initial = null) {
  const items = new Map(initial === null ? [] : [[GUIDE_STORAGE_KEY, initial]]);
  return { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) };
}

test('a first visit shows three steps and completing them persists dismissal for the next visit', () => {
  const saved = storage();
  const guide = createGuide({ getStorage: () => saved });
  assert.equal(guide.state().visible, true);
  assert.equal(guide.state().step, 0);
  guide.next();guide.next();
  assert.equal(guide.state().visible, true);
  assert.equal(guide.state().step, 2);
  guide.next();
  assert.equal(guide.state().visible, false);
  assert.equal(saved.getItem(GUIDE_STORAGE_KEY), 'done');
  assert.equal(createGuide({ getStorage: () => saved }).state().visible, false);
});

test('skip persists immediately and reopening is available even after dismissal', () => {
  const saved = storage();
  const guide = createGuide({ getStorage: () => saved });
  guide.skip();
  assert.equal(guide.state().visible, false);
  assert.equal(createGuide({ getStorage: () => saved }).state().visible, false);
  guide.open();
  assert.equal(guide.state().visible, true);
  assert.equal(guide.state().step, 0);
  guide.skip();guide.next();
  assert.equal(guide.state().visible, false);
});

test('show later stays hidden for this visit and is displayed on the next visit', () => {
  const saved = storage();
  const guide = createGuide({ getStorage: () => saved });
  guide.next();guide.later();guide.next();
  assert.equal(guide.state().visible, false);
  assert.equal(saved.getItem(GUIDE_STORAGE_KEY), 'later');
  const nextVisit = createGuide({ getStorage: () => saved });
  assert.equal(nextVisit.state().visible, true);
  assert.equal(nextVisit.state().step, 0);
});

test('blocked localStorage getter and blocked reads or writes never interrupt the guide', () => {
  const providers = [
    () => { throw new Error('SecurityError'); },
    () => ({ getItem() { throw new Error('Read denied'); }, setItem() { throw new Error('Write denied'); } }),
    () => ({ getItem() { return null; }, setItem() { throw new Error('QuotaExceededError'); } }),
    () => undefined,
  ];
  for (const getStorage of providers) {
    const guide = createGuide({ getStorage });
    assert.equal(guide.state().visible, true);
    guide.next();guide.next();guide.next();
    assert.equal(guide.state().visible, false);
    assert.equal(guide.state().persistenceAvailable, false);
    guide.open();guide.later();
    assert.equal(guide.state().visible, false);
    guide.open();guide.skip();
    assert.equal(guide.state().visible, false);
  }
});

test('unknown saved values show a fresh guide and returned state cannot mutate the controller', () => {
  for (const value of ['{}', 'invalid', 'DONE', '']) {
    const guide = createGuide({ getStorage: () => storage(value) });
    const copy = guide.state();copy.visible = false;copy.step = 20;
    assert.equal(guide.state().visible, true);
    assert.equal(guide.state().step, 0);
  }
});
