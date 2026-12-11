import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createScene } from '../dist/scene.mjs';
import { PRESET_SCENARIOS, createSimulation, stepSimulation, assignWorker } from '../dist/engine.mjs';

// Exercise the real app frame call and real renderer together. The canvas
// recorder observes drawing commands; it does not reimplement the running gate.
const appSource = readFileSync(new URL('../dist/app.mjs', import.meta.url), 'utf8');
const frameStart = appSource.indexOf('function frame(timestamp){');
const frameEnd = appSource.indexOf("\n$('seed-input').value=", frameStart);
assert.ok(frameStart >= 0 && frameEnd > frameStart, 'the actual app frame boundary must be unambiguous');
assert.equal(appSource.indexOf('function frame(timestamp){', frameStart + 1), -1);
const frameSource = appSource.slice(frameStart, frameEnd);
const observations = [];

function recordingCanvas() {
  const commands = [];
  const styles = {};
  const stack = [];
  const methods = new Set(['arc', 'beginPath', 'bezierCurveTo', 'clearRect', 'clip', 'closePath',
    'ellipse', 'fill', 'fillRect', 'fillText', 'lineTo', 'moveTo', 'quadraticCurveTo', 'rotate',
    'scale', 'setLineDash', 'setTransform', 'stroke', 'strokeRect', 'transform', 'translate']);
  const ctx = new Proxy({}, {
    get(_target, name) {
      if (name === 'createRadialGradient') return () => ({ addColorStop() {} });
      if (name === 'save') return () => { stack.push({ ...styles }); commands.push({ method: 'save', args: [] }); };
      if (name === 'restore') return () => {
        const saved = stack.pop();
        assert.ok(saved, 'balanced canvas save/restore');
        for (const key of Object.keys(styles)) delete styles[key];
        Object.assign(styles, saved); commands.push({ method: 'restore', args: [] });
      };
      if (methods.has(name)) return (...args) => commands.push({ method: name, args, strokeStyle: styles.strokeStyle });
      if (name in styles) return styles[name];
      throw new Error(`Unobserved Canvas operation: ${String(name)}`);
    },
    set(_target, name, value) { styles[name] = value; return true; },
  });
  return {
    commands,
    canvas: { width: 1000, height: 650, getContext: type => type === '2d' ? ctx : null,
      getBoundingClientRect: () => ({ width: 1000, height: 650 }) },
  };
}

function makeAppFrame(renderer, phase, sim, reducedMotion = false) {
  // Only app-owned clocks, rendering hooks and scheduling are supplied. The
  // frame function itself is copied verbatim from the consumer's final bytes.
  return new Function('scene', 'phase', 'sim', 'motionQuery', 'stepSimulation', `
    let lastFrame=0,lastDisplay=0,speed=1;
    const requestAnimationFrame=()=>{};
    const renderDisplay=()=>{};
    const finish=()=>{phase='ended';};
    ${frameSource}
    return frame;
  `)(renderer, phase, sim, { matches: reducedMotion }, stepSimulation);
}

function equipmentCommands(commands) {
  // Identify the shaker by its scene-space location, then read the rotation
  // actually emitted. Steam strokes have a unique stroke style in this scene.
  const shakerIndices = commands.flatMap((c, i) => c.method === 'translate'
    && Math.abs(c.args[0] - 487.32) < 1e-9 && Math.abs(c.args[1] - 302.416) < 1e-9 ? [i] : []);
  assert.equal(shakerIndices.length, 1, 'exactly one observed shaker per frame');
  const rotation = commands[shakerIndices[0] + 1];
  assert.equal(rotation.method, 'rotate');
  const steamCurves = commands.filter(c => c.method === 'bezierCurveTo' && c.strokeStyle === '#fffef2c9');
  const steamStrokes = commands.filter(c => c.method === 'stroke' && c.strokeStyle === '#fffef2c9');
  assert.equal(steamCurves.length, steamStrokes.length, 'steam curve/stroke evidence agrees');
  return { shakerRotation: rotation.args[0], steamCurves: steamCurves.map(c => c.args), steamStrokeCount: steamStrokes.length };
}

function workingState() {
  const state = createSimulation(PRESET_SCENARIOS[0], [1, 2, 1],
    { mode: 'advanced', initialStations: [0, 1, 1, 2] });
  stepSimulation(state, 7.8);
  assert.ok(state.stations[1].active.length > 0, 'fixture must come from actual active engine work');
  return state;
}

function observe(name, state, phase = 'running', reducedMotion = false) {
  const recorder = recordingCanvas();
  const scene = createScene(recorder.canvas);
  const frame = makeAppFrame(scene, phase, state, reducedMotion);
  const snapshots = [];
  for (const timestamp of [1000, 1250]) {
    recorder.commands.length = 0;
    frame(timestamp);
    snapshots.push(equipmentCommands(recorder.commands));
  }
  scene.destroy();
  observations.push({ name, phase, reducedMotion, allocation: [...state.allocation],
    activeMakeJobs: state.stations[1].active.length, ended: state.ended, snapshots });
  return snapshots;
}

function assertStopped(frames) {
  for (const frame of frames) {
    assert.equal(frame.shakerRotation, 0, 'inactive shaker must not rotate');
    assert.equal(frame.steamStrokeCount, 0, 'inactive station must not emit working steam');
  }
}

test('running staffed work animates the real shaker and steam through the app frame', () => {
  const frames = observe('running-staffed', workingState());
  for (const frame of frames) {
    assert.notEqual(frame.shakerRotation, 0);
    assert.equal(frame.steamStrokeCount, 2);
  }
  assert.notEqual(frames[0].shakerRotation, frames[1].shakerRotation);
  assert.notDeepEqual(frames[0].steamCurves, frames[1].steamCurves);
});

test('pausing stops equipment draw motion while preserving actual simulation state', () => {
  const state = workingState();
  const before = JSON.stringify(state);
  assertStopped(observe('paused-staffed', state, 'paused'));
  assert.equal(JSON.stringify(state), before);
});

test('a zero-worker station with retained active work draws no shaker or steam motion', () => {
  const state = workingState();
  assert.equal(assignWorker(state, 'w1', 0).ok, true);
  assert.equal(assignWorker(state, 'w2', 0).ok, true);
  assert.equal(state.allocation[1], 0);
  const work = state.customers.find(c => c.id === state.stations[1].active[0]).remainingWork;
  assertStopped(observe('running-zero-workers', state));
  assert.equal(state.customers.find(c => c.id === state.stations[1].active[0]).remainingWork, work);
});

test('ready or running stations without active work do not show equipment production', () => {
  for (const phase of ['ready', 'running']) {
    const state = createSimulation(PRESET_SCENARIOS[0], [1, 2, 1]);
    assert.equal(state.stations[1].active.length, 0);
    assertStopped(observe(`no-work-${phase}`, state, phase));
  }
});

test('reduced-motion preference keeps staffed equipment geometry stable across frames', () => {
  const frames = observe('reduced-motion-staffed', workingState(), 'running', true);
  for (const frame of frames) {
    assert.equal(frame.shakerRotation, 0);
    assert.equal(frame.steamStrokeCount, 2);
  }
  assert.deepEqual(frames[0], frames[1]);
});

test('ending a round suppresses equipment motion even when unfinished work remains', () => {
  const state = workingState();
  stepSimulation(state, 180);
  assert.equal(state.ended, true);
  assert.ok(state.stations[1].active.length > 0);
  assertStopped(observe('ended-with-work', state, 'ended'));
});

after(() => {
  if (!process.env.POPUP48_SCENE_TRACE_PATH) return;
  const sceneSource = readFileSync(new URL('../dist/scene.mjs', import.meta.url));
  const sha256 = value => createHash('sha256').update(value).digest('hex');
  writeFileSync(process.env.POPUP48_SCENE_TRACE_PATH, JSON.stringify({
    appSha256: sha256(appSource), sceneSha256: sha256(sceneSource),
    appFrameSha256: sha256(frameSource), observations,
  }, null, 2));
});
