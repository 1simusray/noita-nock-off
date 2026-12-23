import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GamepadManager, normalizePad, buttonPressed, buttonValue } from '../src/gamepad.js';

function fakePad(overrides = {}) {
  return {
    index: 0, id: 'Fake Pad', mapping: 'standard', connected: true, timestamp: 1,
    buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
    axes: [0, 0, 0, 0],
    ...overrides,
  };
}

test('normalizePad tolerates missing buttons/axes and nonstandard mappings', () => {
  const p = normalizePad({ index: 4, id: 'Generic', mapping: '', connected: false }, 2);
  assert.equal(p.slot, 2);
  assert.equal(p.index, 4);
  assert.equal(p.mapping, '');
  assert.deepEqual(p.buttons, []);
  assert.deepEqual(p.axes, []);
  assert.equal(buttonPressed({ pressed: false, value: 0.9 }), true);
  assert.equal(buttonPressed(1), true);
  assert.equal(buttonValue({ pressed: true, value: 0.25 }), 0.25);
});

test('poll discovers gapped nonzero-index pads without relying on events', () => {
  const list = [null, fakePad({ index: 1, id: 'Pad One' }), null, fakePad({ index: 3, id: 'Pad Three', buttons: Array.from({ length: 18 }, () => ({ pressed: false, value: 0 })) })];
  list.length = 4;
  const m = new GamepadManager({ nav: { getGamepads: () => list }, target: null, now: () => 0 });
  m.poll();
  assert.equal(m.getPads().length, 2);
  assert.deepEqual(m.getPads().map(p => p.index), [3, 1]);
  assert.equal(m.primary().id, 'Pad Three'); // sorted by button count, then index
  assert.ok(m.events.some(e => e.type === 'poll-found'));
});

test('poll refreshes changing Chrome Gamepad objects and button values every frame', () => {
  let press = false;
  let frame = 0;
  const m = new GamepadManager({
    nav: { getGamepads: () => [fakePad({ buttons: Array.from({ length: 16 }, (_, i) => ({ pressed: press && i === 1, value: press && i === 1 ? 1 : 0 })), timestamp: ++frame })] },
    target: null, now: () => 0,
  });
  m.poll();
  assert.equal(m.anyButton(1), false);
  press = true;
  m.poll();
  assert.equal(m.anyButton(1), true);
  assert.equal(m.primary().timestamp, 2);
  assert.ok(m.pollCount >= 2);
});

test('events are logged but polling works even if no events ever fire', () => {
  const listeners = {};
  const target = { addEventListener: (t, fn) => (listeners[t] = fn), removeEventListener: () => {} };
  const m = new GamepadManager({
    nav: { getGamepads: () => [fakePad({ index: 2 })] },
    target, now: () => 100,
  });
  assert.ok(listeners.gamepadconnected && listeners.gamepaddisconnected);
  m.poll();
  assert.equal(m.getPads().length, 1);
  listeners.gamepadconnected({ gamepad: fakePad({ index: 5, id: 'Plugged' }) });
  assert.ok(m.events.some(e => e.type === 'gamepadconnected' && e.index === 5));
  listeners.gamepaddisconnected({ gamepad: { index: 2 } });
  assert.ok(m.events.some(e => e.type === 'gamepaddisconnected' && e.index === 2));
});

test('aggregates buttons/axes across pads, handles no sticks and legacy trigger axes', () => {
  const noSticks = fakePad({ index: 0, mapping: '', axes: [], buttons: Array.from({ length: 6 }, () => ({ pressed: false, value: 0 })) });
  const triggerPad = fakePad({ index: 1, mapping: '', axes: [0, 0, 0, 0, 0.8, 0], buttons: Array.from({ length: 6 }, () => ({ pressed: false, value: 0 })) });
  const m = new GamepadManager({ nav: { getGamepads: () => [noSticks, triggerPad] }, target: null, now: () => 0 });
  m.poll();
  assert.equal(m.axis(0), 0);
  assert.equal(m.axis(99), 0);
  assert.equal(m.trigger('L'), true);
  assert.equal(m.trigger('R'), false);
  // nonstandard pad with button entries >7 never falls back to trigger axes
  const m2 = new GamepadManager({ nav: { getGamepads: () => [fakePad({ mapping: '', axes: [0, 0, 0, 0, 1, 1] })] }, target: null, now: () => 0 });
  m2.poll();
  assert.equal(m2.trigger('L'), false);
});

test('missing or throwing Gamepad API is handled safely', () => {
  const m = new GamepadManager({ nav: null, target: null, now: () => 0 });
  assert.equal(m.apiAvailable, false);
  assert.doesNotThrow(() => m.poll());
  assert.equal(m.getPads().length, 0);
  const m2 = new GamepadManager({ nav: { getGamepads: () => { throw new Error('nope'); } }, target: null, now: () => 0 });
  assert.doesNotThrow(() => m2.poll());
  assert.match(m2.lastError, /nope/);
});
