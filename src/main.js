// ── Dungeon Fall — Descent of Wands ────────────────────────────────────────
// Side-view arcade dungeon descent (Noita-lite): procedural floors, wand &
// spell looting, shop between floors, permadeath. One input abstraction for
// keyboard/mouse, gamepad (D-pad + triggers + sticks) and touch (virtual
// D-pad + buttons). Rendering is plain Canvas — no assets, all procedural.
import { SPELLS, ARMOR_TIERS, WEAPON_TIERS, ENEMIES, BOSSES, MAGES, mageById, depthScale, makeWand, makeBossWand, bossDropKind, BOSS_MANA_BONUS, petPrice, petTier, petUpgradePrice, DEEP_OFFENSE, DEEP_MODIFIERS, wandLoadout, spellBaseId, spellDisplayName, spellEntry, spellLevel, spellUpgrades, SPELL_DMG_MUL, describeWand, paletteForDepth } from './data.js';
import { createFloor, createShopFloor, makeShopStock, mulberry32, surfaceYAt, carveRect } from './world.js';
import { sfx, unlockAudio, setMuted, setMusicDepth } from './audio.js';
import { GamepadManager, buttonPressed, buttonValue } from './gamepad.js';

const $ = id => document.getElementById(id);
function on(id, fn) { const el = $(id); if (el) el.onclick = fn; }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const rr = (rng, lo, hi) => lo + rng() * (hi - lo);

const canvas = $('game'), mctx = canvas.getContext('2d'); // display canvas (full res, for crisp text)
const worldCanvas = document.createElement('canvas'), ctx = worldCanvas.getContext('2d'); // low-res pixel world
let DPR = 1, VW = 0, VH = 0, zoom = 1, RS = 1;
const PIXEL = 4; // render at 1/4 resolution, upscaled chunky (CSS pixelated) = pixel-art look
function resize() {
  const vv = window.visualViewport;
  VW = Math.round(vv?.width || window.innerWidth); VH = Math.round(vv?.height || window.innerHeight);
  // RG-class handhelds / phones in small windows: cap DPR at 1.5 — the
  // full-res pass is the expensive part, and chunky pixels hide it.
  DPR = Math.min(window.devicePixelRatio || 1, (VW < 820 && VH < 820) ? 1.5 : 2);
  RS = DPR / PIXEL;
  canvas.width = Math.ceil(VW * DPR); canvas.height = Math.ceil(VH * DPR);
  worldCanvas.width = Math.ceil(VW * RS); worldCanvas.height = Math.ceil(VH * RS);
  // Fit the world view into BOTH dimensions so portrait, square (RG Rotate,
  // RG Cube) and landscape screens never crop sides. Square screens have
  // spare vertical field, so fit a slightly tighter width (~760 world units)
  // there to keep the mage, monsters and pickups readable.
  const aspect = VW / Math.max(1, VH);
  const designW = aspect <= 1.2 ? 760 : 880;
  zoom = clamp(Math.min(VW / designW, VH / 500), 0.36, 1.15);
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 120));
window.visualViewport?.addEventListener('resize', resize);
resize();

// ── PWA: install prompt (Chromium/Android) + service worker registration ────
let installPrompt = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installPrompt = e;
  $('btn-install')?.classList.remove('hidden');
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  $('btn-install')?.classList.add('hidden');
  toast('✦ Dungeon Fall installed — launch it from your home screen or app drawer.');
});
on('btn-install', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  try { await installPrompt.userChoice; } catch {}
  installPrompt = null;
  $('btn-install')?.classList.add('hidden');
});

// ── Game state ──────────────────────────────────────────────────────────────
let state = 'title'; // title | play | frank | inventory | pause | dead
let floor = null, enemies = [], projectiles = [], particles = [], pickups = [], texts = [];
let cam = { x: 0, y: 0 }, shake = 0, time = 0;
const screenTexts = []; // world-space text queued for the full-res pass
let viewShake = { x: 0, y: 0 };
let player = null, runStats = null, boss = null, barrels = [], pet = null;
let frank = null;
let lastMageId = 'onesimus';
let selectState = { focus: 0, padPrev: {} };

function freshPlayer(mageId = 'onesimus') {
  const mage = mageById(mageId);
  const starter = {
    name: `${SPELLS[mage.startSpell].name.split(' ')[0]} Wand`, rarity: 'Common', color: mage.accent,
    slots: 2, spells: [mage.startSpell],
    damageMul: mage.wand.damageMul, castRate: mage.wand.castRate, manaCost: mage.wand.manaCost, spread: mage.wand.spread,
    castIndex: 0,
  };
  const second = makeWand(Math.random, 1);
  return {
    x: 0, y: 0, w: 26, h: 38, vx: 0, vy: 0, facing: 1, aimAngle: 0, onGround: false, coyote: 0, jumpBuffer: 0,
    mage,
    hp: mage.maxHp, maxHp: mage.maxHp, mana: mage.maxMana, maxMana: mage.maxMana, shield: 0, fly: 100 * mage.flyMul, flyMax: 100 * mage.flyMul,
    dmgMul: mage.dmgMul, dashCdMul: mage.dashCdMul, speedMul: mage.speedMul, slowTimeMul: mage.slowTimeMul, drBonus: mage.drBonus,
    dashCd: 0, dashT: 0, dashDir: 1, iframes: 0, hurtCd: 0, castCd: 0, meleeCd: 0, noManaSfxT: 0,
    wands: [starter, second], wandIndex: 0,
    ownedSpells: [...new Set([...starter.spells, ...second.spells])],
    potionsHeal: 1, potionsShield: 0,
    armorTier: 0, weaponTier: 0, amber: 0, petLevel: 0,
  };
}
function newRunStats() { return { kills:0, amberFound:0, chests:0, bosses:0, startedAt:performance.now() }; }

// ── Floor / entity setup ────────────────────────────────────────────────────
function createEnemy(s, scale) {
  const def = ENEMIES[s.kind];
  const sz = s.elite ? 1.45 : 1;
  return {
    ...s, kind: s.kind, name: def.name, color: def.color,
    w: def.w * sz, h: def.h * sz, x: s.x - def.w / 2, y: s.y - def.h * sz,
    vx: 0, vy: 0, hp: def.hp * scale.hpMul * (s.elite ? 2.2 : 1), maxHp: def.hp * scale.hpMul * (s.elite ? 2.2 : 1),
    damage: def.damage * scale.dmgMul * (s.elite ? 1.4 : 1), speed: def.speed * scale.speedMul,
    amber: [def.amber[0], def.amber[1]], dir: Math.random() < .5 ? -1 : 1,
    shootT: rr(Math.random, 1, 2.5), slowT: 0, flash: 0, t: Math.random() * 10, homeX: s.x, homeY: s.y - def.h * sz, onGround: false,
  };
}
function loadFloor(depth, shopFloor = false) {
  groundLoot = [];
  floor = shopFloor ? createShopFloor(depth) : createFloor(depth);
  if (shopFloor) {
    const stock = makeShopStock(mulberry32((Math.random() * 1e9) | 0), depth, { armorTier: player.armorTier, weaponTier: player.weaponTier, petOwned: !!player.pet });
    floor.shopItems = stock.map((item, i) => ({ x: floor.pedestalXs[i] + 32, y: 590, item }));
  }
  const scale = depthScale(depth);
  enemies = floor.spawns.map(s2 => createEnemy(s2, scale));
  boss = null;
  if (!shopFloor && floor.boss) {
    const def = BOSSES.find(b => b.id === floor.boss.type) || BOSSES[0];
    const loopMul = 1 + Math.floor((depth - 1) / 5) * 0.6; // later cycles of the same boss hit harder
    const hp = Math.round(def.hp * scale.hpMul * loopMul);
    boss = {
      kind: 'boss', bossType: def.id, name: def.name, title: def.title, color: def.color, move: def.move, attacks: def.attacks,
      x: floor.boss.x - 46, y: floor.boss.y - 92, w: 92, h: 92, vx: 0, vy: 0, hp, maxHp: hp,
      damage: def.damage * scale.dmgMul, speed: def.speed * scale.speedMul, amber: [20, 30], dir: -1,
      awake: false, attackIdx: 0, shootT: 2.2, flash: 0, slowT: 0, t: Math.random() * 10,
      homeX: floor.boss.x, homeY: floor.boss.y - 92, onGround: false, elite: false,
    };
    enemies.push(boss);
  }
  setMusicDepth(floor.depth, !!boss); // soundtrack mood follows the floor (boss tension on boss floors)
  projectiles = []; particles = []; texts = [];
  pickups = floor.chests.map(c => ({ ...c, kind:'chest' })); // chests live in pickups list too? no — kept separate below
  pickups = [];
  if (shopFloor) { lavaGrid = null; acidGrid = null; lavaSet.clear(); acidSet.clear(); } else initLiquids();
  barrels = (floor.barrels || []).map(r => ({ x: r.x, y: r.y, w: r.w, h: r.h, vx: 0, vy: 0, rect: r, acid: !!r.acid, fuse: -1, t: Math.random() * 10, dead: false }));
  player.x = floor.spawn.x; player.y = floor.spawn.y; player.vx = 0; player.vy = 0; player.facing = 1;
  if (pet) { pet.x = player.x - 50; pet.y = player.y - 24; pet.vx = 0; pet.vy = 0; }
  cam.x = clamp(player.x - viewW() / 2, 0, Math.max(0, floor.width - viewW()));
  cam.y = clamp(player.y - viewH() / 2, 0, Math.max(0, floor.height - viewH()));
}
const viewW = () => VW / zoom, viewH = () => VH / zoom;

// ── Input: keyboard / mouse / gamepad / touch ───────────────────────────────
const keys = new Set(), touchActs = new Set();
const latch = new Set(); // key-press edges latched on keydown, consumed per-frame (fast taps can't slip between polls)
const mouse = { x:0, y:0, down:false, seen:false };
let padPrev = {}, prevInp = {};
let touchUserToggled = false; // remember manual PAD toggles so gamepad auto-hide respects them
const code = c => keys.has(c);

window.addEventListener('keydown', e => {
  unlockAudio();
  if (['Space','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  latch.add(e.code);
  if (e.code === 'Tab') e.preventDefault();
  if (state === 'select') {
    if (e.code === 'Escape') closeSelect();
    else if (e.code === 'ArrowRight' || e.code === 'KeyD') moveSelectFocus(1, 0);
    else if (e.code === 'ArrowLeft' || e.code === 'KeyA') moveSelectFocus(-1, 0);
    else if (e.code === 'ArrowDown' || e.code === 'KeyS') moveSelectFocus(0, 1);
    else if (e.code === 'ArrowUp' || e.code === 'KeyW') moveSelectFocus(0, -1);
    else if (e.code === 'Enter' || e.code === 'Space') startRun(MAGES[selectState.focus].id);
    return;
  }
  if (state === 'inventory') {
    if (e.code === 'Escape' || e.code === 'Tab' || e.code === 'KeyI') { closeInventory(); return; }
    if (e.code === 'ArrowDown' || e.code === 'KeyS') { moveInvFocus(1); return; }
    if (e.code === 'ArrowUp' || e.code === 'KeyW') { moveInvFocus(-1); return; }
    if (e.code === 'Enter' || e.code === 'Space') { activateInvFocus(); return; }
    if (e.code === 'Digit1') { equipWand(0); return; }
    if (e.code === 'Digit2') { equipWand(1); return; }
    return;
  }
  if (e.code === 'Tab' || e.code === 'KeyI') { if (state === 'play') openInventory(); return; }
  if ((e.code === 'Digit1' || e.code === 'Digit2') && state === 'play') { equipWand(e.code === 'Digit1' ? 0 : 1); return; }
  if (e.code === 'KeyM') toggleMute();
  if (e.code === 'Escape' || e.code === 'KeyP') {
    if (state === 'play') pauseGame(true); else if (state === 'pause') pauseGame(false);
  }
  if (state === 'frank') {
    if (e.code === 'Escape') closeFrank();
    else if (e.code === 'ArrowDown' || e.code === 'KeyS') moveFrankFocus(1);
    else if (e.code === 'ArrowUp' || e.code === 'KeyW') moveFrankFocus(-1);
    else if (e.code === 'Enter' || e.code === 'Space') activateFrankFocus();
  }
});
window.addEventListener('keyup', e => keys.delete(e.code));
canvas.addEventListener('mousemove', e => { mouse.x = e.clientX; mouse.y = e.clientY; mouse.seen = true; });
canvas.addEventListener('mousedown', e => { unlockAudio(); if (e.button === 0) mouse.down = true; });
window.addEventListener('mouseup', () => mouse.down = false);
canvas.addEventListener('contextmenu', e => e.preventDefault());
window.addEventListener('pointerdown', unlockAudio, { passive:true });

// RG/Android handhelds often enumerate several pads (built-in controls,
// virtual pads, a spare Bluetooth pad...). The central GamepadManager polls
// navigator.getGamepads() unconditionally every animation frame from startup
// (like Greggman's gamepad tester) and merges all pads: buttons of ANY pad
// count, sticks take the largest deflection of any pad. It also tolerates
// sparse indices, nonstandard mappings and pads with no analog sticks/axes.
const gamepads = new GamepadManager();
gamepads.poll(); // immediate initial read; frame() polls every rAF from startup
window.addEventListener('focus', () => gamepads.poll());
document.addEventListener('visibilitychange', () => { if (!document.hidden) gamepads.poll(); });
function readPads() { return gamepads.getPads(); }
function readPad() {
  const pad = gamepads.primary();
  if (pad) notePadActivity();
  return pad;
}
// Handhelds like the RG Rotate have built-in controls AND (sometimes) a
// touchscreen: hide the virtual touch overlay once the gamepad is actually
// used, unless the player explicitly toggled it with the PAD button.
function notePadActivity() {
  if (touchUserToggled || !document.body.classList.contains('touch')) return;
  if (!gamepads.hasActivity()) return;
  document.body.classList.remove('touch');
  toast('Gamepad in use — touch controls hidden (PAD toggles)');
}
function padBtn(_pad, i) { return gamepads.anyButton(i); }
function padAxis(index) { return gamepads.axis(index); }

// ── Temporary on-screen gamepad diagnostic overlay ────────────────────────
// Toggle with the title/HUD buttons, F9, or open the page with ?paddiag=1.
const padDiag = { open: false, lastUpdate: 0 };
function htmlEsc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
}
function togglePadDiag(force) {
  padDiag.open = force === undefined ? !padDiag.open : !!force;
  $('paddiag')?.classList.toggle('hidden', !padDiag.open);
  if (padDiag.open) updatePadDiag(true);
}
function updatePadDiag(force = false) {
  if (!padDiag.open) return;
  const t = performance.now();
  if (!force && t - padDiag.lastUpdate < 80) return;
  padDiag.lastUpdate = t;
  const body = $('paddiag-body'); if (!body) return;
  const info = gamepads.info();
  const tnow = performance.now();
  let html = `<div class="pd-line"><b>navigator.getGamepads:</b> ${info.apiAvailable ? 'available' : 'MISSING'} · secure=${window.isSecureContext ? 'yes' : 'no'} · polls=${info.pollCount}${info.lastError ? ` · <span class="pd-bad">error: ${htmlEsc(info.lastError)}</span>` : ''}</div>`;
  html += `<div class="pd-line pd-dim">pads detected: ${info.pads.length} (all enumerated pads are merged)</div>`;
  if (!info.pads.length) html += `<div class="pd-warn">No controller reported yet. Press a button / stick on the controller and watch the event log. On Android Chrome keep the page focused.</div>`;
  for (const p of info.pads) {
    html += `<div class="pd-pad">`;
    html += `<div><b>slot ${p.slot}</b> · index ${p.index} · connected=${p.connected} · mapping=${p.mapping ? htmlEsc(p.mapping) : '"" (nonstandard)'}</div>`;
    html += `<div class="pd-id">${htmlEsc(p.id || '(no id)')}</div>`;
    html += `<div class="pd-dim">buttons=${p.buttons.length} · axes=${p.axes.length} · timestamp=${p.timestamp}</div>`;
    html += `<div class="pd-btns">` + p.buttons.map((b, i) => `<span class="pd-btn${buttonPressed(b) ? ' on' : ''}">${i}:${buttonValue(b).toFixed(2)}</span>`).join('') + `</div>`;
    html += `<div class="pd-axes">axes: [${p.axes.map((a, i) => `${i}:${(Number(a) || 0).toFixed(2)}`).join(', ')}]</div>`;
    html += `</div>`;
  }
  const evHtml = info.events.length
    ? info.events.map(ev => `<div>+${Math.max(0, Math.round(tnow - ev.t))}ms <b>${htmlEsc(ev.type)}</b> idx=${ev.index}${ev.mapping ? ` map=${htmlEsc(ev.mapping)}` : ' map=""'} ${htmlEsc(ev.id)}</div>`).join('')
    : '<div class="pd-dim">(none yet)</div>';
  html += `<div class="pd-events-title"><b>Connection / polling events</b> (latest first)</div><div class="pd-events">${evHtml}</div>`;
  body.innerHTML = html;
}
on('btn-paddiag', () => togglePadDiag());
on('btn-paddiag-title', () => togglePadDiag());
on('btn-paddiag-close', () => togglePadDiag(false));
window.addEventListener('keydown', e => {
  if (e.code === 'F9') { e.preventDefault(); togglePadDiag(); }
});

function readInput() {
  const pad = readPad();
  const ax = padAxis(0), ay = padAxis(1);
  const rax = padAxis(2), ray = padAxis(3);
  const left  = code('KeyA') || code('ArrowLeft')  || touchActs.has('left')  || padBtn(pad,14) || ax < -0.25;
  const right = code('KeyD') || code('ArrowRight') || touchActs.has('right') || padBtn(pad,15) || ax >  0.25;
  const up    = code('KeyW') || code('ArrowUp')    || touchActs.has('up')    || padBtn(pad,12) || ay < -0.45;
  const down  = code('KeyS') || code('ArrowDown')  || touchActs.has('down')  || padBtn(pad,13) || ay >  0.45;
  // RG Rotate / handheld mapping: L1=dash, L2=potion, R1=swap, R2=cast.
  // L1+L2 opens inventory and R1+R2 opens pause on pads without Start/Select
  // (a real Start/Select/Back still works too).
  const l1 = padBtn(pad,4), l2 = gamepads.trigger('L'), r1 = padBtn(pad,5), r2 = gamepads.trigger('R');
  return {
    left, right, up, down,
    moveX: (right ? 1 : 0) - (left ? 1 : 0) || ax,
    jumpHeld: code('Space') || code('KeyW') || code('Enter') || code('NumpadEnter') || touchActs.has('jump') || padBtn(pad,0),
    jumpPressed: false, // filled below via edge compare
    castHeld: mouse.down || code('KeyJ') || code('KeyL') || touchActs.has('cast') || r2, // RT
    meleePressed: false,
    dashPressed: false,
    swapPressed: false,
    potionPressed: false,
    interactPressed: false,
    pausePressed: false,
    invPressed: false,
    _pad: pad, _rax: rax, _ray: ray,
    _raw: {
      jump: code('Space') || code('KeyW') || code('Enter') || code('NumpadEnter') || touchActs.has('jump') || padBtn(pad,0) || latch.has('Space') || latch.has('KeyW') || latch.has('Enter'),
      melee: code('KeyF') || code('KeyX') || code('KeyZ') || touchActs.has('melee') || padBtn(pad,2) || latch.has('KeyF') || latch.has('KeyX') || latch.has('KeyZ'),
      dash: code('ShiftLeft') || code('ShiftRight') || code('KeyK') || touchActs.has('dash') || padBtn(pad,1) || l1 || latch.has('ShiftLeft') || latch.has('ShiftRight') || latch.has('KeyK'),
      swap: code('KeyQ') || touchActs.has('swap') || r1 || padBtn(pad,3) || latch.has('KeyQ'),
      potion: code('KeyR') || touchActs.has('potion') || l2 || latch.has('KeyR'), // LT
      interact: code('KeyE') || code('Enter') || touchActs.has('use') || padBtn(pad,0) || latch.has('KeyE') || latch.has('Enter'),
      pause: padBtn(pad,9),
      pauseCombo: r1 && r2,
      inv: padBtn(pad,8) || latch.has('Tab') || latch.has('KeyI'),
      invCombo: l1 && l2,
    },
  };
}
function finalizeInput(inp) {
  const r = inp._raw;
  inp.jumpPressed = r.jump && !prevInp.jump;
  inp.meleePressed = r.melee && !prevInp.melee;
  inp.dashPressed = r.dash && !prevInp.dash;
  inp.swapPressed = r.swap && !prevInp.swap;
  inp.potionPressed = r.potion && !prevInp.potion;
  inp.interactPressed = r.interact && !prevInp.interact;
  inp.pausePressed = (r.pause && !prevInp.pause) || (r.pauseCombo && !prevInp.pauseCombo);
  inp.invPressed = (r.inv && !prevInp.inv) || (r.invCombo && !prevInp.invCombo);
  // gamepad A doubles as jump + interact: during play, A near an interactable
  // interacts instead (handled in update via nearInteractable()).
  prevInp = { jump:r.jump, melee:r.melee, dash:r.dash, swap:r.swap, potion:r.potion, interact:r.interact,
              pause:r.pause, pauseCombo:r.pauseCombo, inv:r.inv, invCombo:r.invCombo };
  latch.clear();
  return inp;
}
function primePlayInput() {
  // Swallow buttons still held from a menu/confirm so they don't fire a jump,
  // dash, cast or re-open the menu on the first frame back in play.
  if (state === 'play') finalizeInput(readInput());
}

// Touch buttons (virtual D-pad + triggers-as-buttons)
document.querySelectorAll('#touch button').forEach(btn => {
  const act = btn.dataset.act;
  const on = e => { e.preventDefault(); unlockAudio(); touchActs.add(act); btn.classList.add('active'); };
  const off = e => { e.preventDefault(); touchActs.delete(act); btn.classList.remove('active'); };
  btn.addEventListener('pointerdown', on);
  btn.addEventListener('pointerup', off);
  btn.addEventListener('pointercancel', off);
  btn.addEventListener('pointerleave', off);
});
if (window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window) document.body.classList.add('touch');
on('btn-touch', () => { touchUserToggled = true; document.body.classList.toggle('touch'); toast(document.body.classList.contains('touch') ? 'Touch controls on' : 'Touch controls off'); });

// ── Physics helpers ─────────────────────────────────────────────────────────
function tryStepUp(e, p) { // lift onto a ≤18px lip (sloped chunk terrain) if the space above is free
  const lift = (e.y + e.h) - p.y;
  if (lift <= 0 || lift > 18) return false;
  const lifted = { x: e.x, y: p.y - e.h, w: e.w, h: e.h };
  if (floor.platforms.some(o => o !== p && overlap(lifted, o))) return false;
  e.y = p.y - e.h;
  return true;
}
function moveAndCollide(e, dt) {
  // Substepped so fast falls can't tunnel through thin (carved) rock, with
  // previous positions re-captured per axis — after a step-up lift the Y pass
  // must see the lifted position, or gravity accumulates and you sink through.
  const dist = Math.max(Math.abs(e.vx), Math.abs(e.vy)) * dt;
  const steps = clamp(Math.ceil(dist / 8), 1, 5);
  const sdt = dt / steps;
  let wasGround = e.onGround;
  e.onGround = false;
  for (let si = 0; si < steps; si++) {
    // X axis
    const prevX = e.x;
    e.x += e.vx * sdt;
    e.x = clamp(e.x, 0, floor.width - e.w);
    for (const p of floor.platforms) if (overlap(e, p)) {
      if (e.vx > 0 && prevX + e.w <= p.x + 1) { if (tryStepUp(e, p)) e.onGround = true; else e.x = Math.min(e.x, p.x - e.w); }
      else if (e.vx < 0 && prevX >= p.x + p.w - 1) { if (tryStepUp(e, p)) e.onGround = true; else e.x = Math.max(e.x, p.x + p.w); }
    }
    // Y axis (prevY captured after X, so step-ups count as standing on that ledge)
    const prevY = e.y;
    e.y += e.vy * sdt;
    let landY = Infinity, bonkY = -Infinity;
    for (const p of floor.platforms) if (overlap(e, p)) {
      if (e.vy >= 0 && prevY + e.h <= p.y + 1) landY = Math.min(landY, p.y - e.h);
      else if (e.vy < 0 && prevY >= p.y + p.h - 1) bonkY = Math.max(bonkY, p.y + p.h);
    }
    if (e.vy >= 0 && landY !== Infinity) { e.y = landY; e.onGround = true; e.vy = 0; }
    else if (e.vy < 0 && bonkY !== -Infinity) { e.y = bonkY; e.vy = 0; }
    // ground snap: walking downhill keeps contact instead of micro-falling
    if (!e.onGround && wasGround && e.vy >= 0) {
      let snapY = Infinity;
      for (const p of floor.platforms) {
        if (e.x + e.w > p.x && e.x < p.x + p.w && p.y >= e.y + e.h - 1 && p.y <= e.y + e.h + 7) snapY = Math.min(snapY, p.y - e.h);
      }
      if (snapY !== Infinity) { e.y = snapY; e.onGround = true; e.vy = 0; }
    }
    wasGround = e.onGround;
    if (e.y < 0) { e.y = 0; if (e.vy < 0) e.vy = 0; } // cave roof
  }
}
function groundBelow(x, y) { // is there platform at/below point (x,y)?
  return floor.platforms.some(p => x >= p.x && x <= p.x + p.w && y >= p.y - 4 && y <= p.y + 40);
}

// ── Combat ──────────────────────────────────────────────────────────────────
function burst(x, y, n, color, speed = 220, life = 0.5, size = 3) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, s = rr(Math.random, speed * 0.25, speed);
    particles.push({ x, y, vx:Math.cos(a) * s, vy:Math.sin(a) * s - 60, life:rr(Math.random, life * .4, life), max:life, color, size:rr(Math.random, size * .5, size), grav:500 });
  }
}
function addText(x, y, txt, color = '#fff') { texts.push({ x, y, txt, color, life:0.9 }); }
function nearestEnemy(x, y, maxD) {
  let best = null, bd = maxD * maxD;
  for (const e of enemies) { if (e.hp <= 0) continue; const d = dist2(e, {x, y}); const c = { x:e.x + e.w/2, y:e.y + e.h/2 }; const dd = (c.x-x)**2 + (c.y-y)**2; if (dd < bd) { bd = dd; best = e; } }
  return best;
}
function aimAngle(inp) {
  const px = player.x + player.w / 2, py = player.y + player.h / 2;
  if (Math.hypot(inp._rax, inp._ray) > 0.35) return Math.atan2(inp._ray, inp._rax); // right stick
  if (mouse.down && mouse.seen) { const wx = cam.x + mouse.x / zoom, wy = cam.y + mouse.y / zoom; return Math.atan2(wy - py, wx - px); }
  const t = nearestEnemy(px, py, 560);
  if (t) return Math.atan2((t.y + t.h/2) - py, (t.x + t.w/2) - px);
  return (player.facing < 0 ? Math.PI : 0) + (inp.up ? -0.35 : inp.down ? 0.35 : 0);
}

function castWand(inp) {
  const wand = player.wands[player.wandIndex];
  const load = wandLoadout(wand);
  const spell = load.offense[wand.castIndex % load.offense.length];
  const cost = Math.max(1, Math.round((wand.manaCost + spell.mana * 0.5) * load.manaMul));
  if (player.mana < cost) {
    if (player.noManaSfxT <= 0) { sfx.hit(); player.noManaSfxT = 0.35; addText(player.x, player.y - 14, 'No mana!', '#8be9ff'); }
    return 0.18;
  }
  player.mana -= cost;
  wand.castIndex++;
  const base = aimAngle(inp);
  player.aimAngle = base;
  player.facing = Math.cos(base) >= 0 ? 1 : -1;
  const n = load.projectiles;
  for (let i = 0; i < n; i++) {
    const spreadRad = (wand.spread + load.spread - wand.spread) * Math.PI / 180;
    const off = n === 1 ? 0 : (i / (n - 1) - 0.5) * spreadRad * 2 + rr(Math.random, -0.03, 0.03);
    const a = base + off;
    const sp = spell.speed * load.speedMul;
    projectiles.push({
      x: player.x + player.w / 2 + Math.cos(a) * 22, y: player.y + player.h / 2 + Math.sin(a) * 10,
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
      r: spell.radius, dmg: spell.damage * load.damageMul * (player.dmgMul || 1), color: spell.color, id: spell.id,
      gravity: spell.gravity, explosive: spell.explosive || 0, slow: spell.slow || 0, slowTime: spell.slowTime || 0,
      chain: spell.chain || 0, homing: load.homing, homingTurn: load.homingTurn || 0, pierce: load.pierce || spell.pierce, hostile:false, hit:new Set(), life:2.2, digDepth: spell.dig ? spell.dig * load.damageMul * (player.dmgMul || 1) : 0,
    });
  }
  ({ bolt:sfx.cast, fireball:sfx.fire, frost:sfx.cast, lightning:sfx.zap, dig:sfx.hit, meteor:sfx.fire, voidlance:sfx.zap, rime:sfx.cast }[spell.id] || sfx.cast)();
  burst(player.x + player.w/2 + Math.cos(base)*26, player.y + player.h/2 + Math.sin(base)*14, 4, spell.color, 120, 0.25, 2.5);
  shake = Math.max(shake, (spell.id === 'fireball' || spell.id === 'meteor') ? 3 : 1);
  return Math.max(0.13, 1 / wand.castRate);
}

function meleeAttack() {
  const dmg = WEAPON_TIERS[player.weaponTier].damage;
  const cx = player.x + player.w / 2 + player.facing * 34, cy = player.y + player.h / 2;
  const box = { x: cx - 30, y: cy - 30, w: 60, h: 60 };
  let hitAny = false;
  for (const e of enemies) if (e.hp > 0 && overlap(box, e)) { damageEnemy(e, dmg, player.facing * 260); hitAny = true; }
  if (damageTerrain(cx, cy, 5, 26)) hitAny = true; // sword bites stone as well
  for (const b of barrels) if (!b.dead && overlap(box, b)) { triggerBarrel(b, 0.1); hitAny = true; }
  sfx.swing();
  for (let i = 0; i < 6; i++) particles.push({ x:cx + rr(Math.random,-24,24), y:cy + rr(Math.random,-26,26), vx:player.facing * rr(Math.random,80,220), vy:rr(Math.random,-60,60), life:0.25, max:0.25, color:'#fff', size:2.5, grav:0 });
  return hitAny ? 0.32 : 0.28;
}

function damageEnemy(e, amount, kbx = 0) {
  if (e.hp <= 0) return;
  if (e.kind === 'boss' && !e.awake) wakeBoss(e);
  e.hp -= amount; e.flash = 0.12;
  if (e.kind !== 'spitter' && e.kind !== 'boss') e.vx += kbx;
  if (e.kind === 'bat') e.vy -= 60;
  addText(e.x + e.w/2, e.y - 8, String(Math.round(amount)), '#ffd166');
  burst(e.x + e.w/2, e.y + e.h/2, 6, e.color, 180, 0.4, 3);
  sfx.hit();
  if (e.hp <= 0) killEnemy(e);
}
function wakeBoss(e) {
  if (e.awake) return;
  e.awake = true;
  toast(`⚔ ${e.name} — ${e.title} awakens!`);
  sfx.boom(); shake = Math.max(shake, 9);
  burst(e.x + e.w / 2, e.y + e.h / 2, 30, e.color, 320, .7, 4);
}
function bossAlive() { return !!(boss && boss.hp > 0); }
function explodeCorpse(e) {
  if (e.kind === 'boss') return;
  const cx = e.x + e.w / 2, cy = e.y + e.h / 2;
  const R = e.elite ? 74 : 58;
  burst(cx, cy, 16, '#ff9a3d', 280, .5, 3.5); burst(cx, cy, 10, e.color, 220, .45, 3);
  particles.push({ ring: true, x: cx, y: cy, r: R * 0.7, life: .28, max: .28, vx: 0, vy: 0, grav: 0, color: '#ffb84d', size: 2 });
  shake = Math.max(shake, 3); sfx.fire();
  const pd = Math.hypot((player.x + 13) - cx, (player.y + 19) - cy);
  if (pd < R + 14) damagePlayer((e.elite ? 16 : 10) * Math.max(0.3, 1 - pd / (R + 30)) + 3, cx);
  for (const o of enemies) {
    if (o === e || o.hp <= 0) continue;
    const d = Math.hypot((o.x + o.w / 2) - cx, (o.y + o.h / 2) - cy);
    if (d < R + o.w / 2) damageEnemy(o, 24 * Math.max(0.3, 1 - d / (R + o.w)), ((o.x + o.w / 2) - cx) * 2.2);
  }
}
function killEnemy(e) {
  runStats.kills++;
  if (e.kind === 'boss') {
    runStats.bosses++;
    setMusicDepth(floor.depth, false); // boss down: the tension lifts
    player.maxMana += BOSS_MANA_BONUS; // guaranteed blessing, independent of the loot roll below
    player.mana = Math.min(player.maxMana, player.mana + BOSS_MANA_BONUS);
    const bw = makeBossWand(e.bossType, floor.depth);
    burst(e.x + e.w / 2, e.y + e.h / 2, 60, e.color, 460, 1, 5);
    burst(e.x + e.w / 2, e.y + e.h / 2, 30, '#ffd166', 340, .8, 4);
    shake = Math.max(shake, 12); sfx.boom(); sfx.portal();
    const n = 26 + floor.depth * 5;
    for (let i = 0; i < n; i++) pickups.push({ kind: 'amber', x: e.x + e.w / 2, y: e.y + e.h / 2, vx: rr(Math.random, -260, 260), vy: rr(Math.random, -420, -80), val: 1, t: Math.random() * 10 });
    pickups.push({ kind: 'heart', x: e.x + e.w / 2 - 30, y: e.y + e.h / 2, vx: -60, vy: -240, val: 30, t: 0 });
    pickups.push({ kind: 'potion-heal', x: e.x + e.w / 2 + 30, y: e.y + e.h / 2, vx: 60, vy: -240, val: 1, t: 0 });
    if (bossDropKind(Math.random) === 'spellslot') {
      groundLoot.push({ kind: 'spellslot', boss: true, x: e.x + e.w / 2 - 16, y: e.y + e.h - 44, t: 0 });
      toast(`👑 ${e.name} defeated! A wand spell slot drops — equip a wand and press USE on it! · ✦ Max mana +15!`);
    } else {
      groundLoot.push({ kind: 'wand', boss: true, x: e.x + e.w / 2 - 16, y: e.y + e.h - 44, wand: bw, t: 0 });
      toast(`👑 ${e.name} defeated! Its power lives on — claim the ${bw.name}! · ✦ Max mana +15!`);
    }
    return;
  }
  explodeCorpse(e);
  burst(e.x + e.w/2, e.y + e.h/2, 22, e.color, 320, 0.7, 4);
  shake = Math.max(shake, e.elite ? 6 : 2);
  const n = Math.round(rr(Math.random, e.amber[0], e.amber[1]) * (e.elite ? 3 : 1));
  for (let i = 0; i < n; i++) pickups.push({ kind:'amber', x:e.x + e.w/2, y:e.y + e.h/2, vx:rr(Math.random,-160,160), vy:rr(Math.random,-320,-60), val:1, t:Math.random()*10 });
  const roll = Math.random();
  if (roll < 0.10) pickups.push({ kind:'heart', x:e.x+e.w/2, y:e.y+e.h/2, vx:0, vy:-160, val:22, t:0 });
  else if (roll < 0.16) pickups.push({ kind:'potion-heal', x:e.x+e.w/2, y:e.y+e.h/2, vx:0, vy:-160, val:1, t:0 });
}

/** Spells (and your sword) chip away at the cavern: each hit carves a few
 * pixels off the struck face, so sustained fire digs tunnels through walls. */
function damageTerrain(x, y, depth, radius = 10) {
  let carved = false;
  for (const p of floor.platforms) {
    const nx = clamp(x, p.x, p.x + p.w), ny = clamp(y, p.y, p.y + p.h);
    if (Math.hypot(x - nx, y - ny) <= radius && carveRect(p, x, y, depth)) carved = true;
  }
  if (carved) {
    if (floor.platforms.some(p2 => p2.dead)) floor.platforms = floor.platforms.filter(p2 => !p2.dead);
    solidDirty = true;
    burst(x, y, 7, '#9a744a', 170, .35, 2.5); shake = Math.max(shake, 1.5);
  }
  return carved;
}
function explode(x, y, radius, dmg, hostile) {
  burst(x, y, 30, '#ff9a3d', 420, 0.6, 5); burst(x, y, 14, '#ffd166', 260, 0.4, 4);
  shake = Math.max(shake, 7); sfx.boom();
  particles.push({ ring:true, x, y, r:radius, life:0.3, max:0.3, vx:0, vy:0, grav:0, color:'#ffb84d', size:3 });
  if (!hostile) damageTerrain(x, y, clamp(dmg * 0.45, 8, 18) * 0.25, Math.round(radius * 0.3) + 4); // crater — Fireball vs terrain: 75% shallower, tighter bite (enemy damage unchanged)
  for (const b of barrels) if (!b.dead && Math.hypot((b.x + b.w / 2) - x, (b.y + b.h / 2) - y) < radius + 28) triggerBarrel(b, 0.16);
  if (!hostile) {
    for (const e of enemies) if (e.hp > 0) {
      const d = Math.hypot((e.x+e.w/2)-x, (e.y+e.h/2)-y);
      if (d < radius + e.w/2) damageEnemy(e, dmg * (1 - d / (radius + e.w) * 0.4), ((e.x+e.w/2)-x) * 4);
    }
  } else if (overlap(player, {x:x-radius, y:y-radius, w:radius*2, h:radius*2})) damagePlayer(dmg * 0.7, x);
}

function damagePlayer(amount, fromX = player.x) {
  if (player.iframes > 0 || player.dashT > 0 || state !== 'play') return;
  const dr = Math.min(0.6, ARMOR_TIERS[player.armorTier].dr + (player.drBonus || 0));
  let dmg = amount * (1 - dr);
  if (player.shield > 0) { const absorbed = Math.min(player.shield, dmg); player.shield -= absorbed; dmg -= absorbed; burst(player.x+13, player.y+19, 8, '#9be7ff', 180, .35, 3); }
  player.hp -= dmg; player.iframes = 0.7; player.hurtCd = 0.7;
  player.vx = (player.x < fromX ? -1 : 1) * 240; player.vy = -220;
  shake = Math.max(shake, 5); sfx.hurt();
  burst(player.x + 13, player.y + 19, 12, '#ff5a6e', 240, 0.5, 3.5);
  if (player.hp <= 0) { player.hp = 0; die(); }
}

function usePotion() {
  if (player.hp < player.maxHp - 4 && player.potionsHeal > 0) {
    player.potionsHeal--; player.hp = Math.min(player.maxHp, player.hp + 45);
    addText(player.x, player.y - 16, '+45 HP', '#7ee08a'); sfx.potion(); burst(player.x+13, player.y+19, 14, '#7ee08a', 140, .5, 3);
  } else if (player.potionsShield > 0) {
    player.potionsShield--; player.shield = Math.min(80, player.shield + 40);
    addText(player.x, player.y - 16, '⛨ +40 shield', '#9be7ff'); sfx.potion();
  } else toast(player.potionsHeal + player.potionsShield === 0 ? 'No potions! Buy one at a shop or loot chests.' : 'Already healthy — shield potion needs LT/R again when hurt less fires heal first.');
}

// ── Enemy AI ────────────────────────────────────────────────────────────────
function bossShoot(e, kind, scale) {
  const ecx = e.x + e.w / 2, ecy = e.y + e.h / 2, pcx = player.x + 13, pcy = player.y + 19;
  const base = Math.atan2(pcy - ecy, pcx - ecx);
  const shot = (a, sp, id, color, r, dmg, grav, explosive = 0) => projectiles.push({
    x: ecx + Math.cos(a) * 34, y: ecy + Math.sin(a) * 22, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
    r, dmg, color, id, gravity: grav, explosive, slow: 0, slowTime: 0, chain: 0, homing: false, pierce: false, hostile: true, hit: new Set(), life: 3.2,
  });
  if (kind === 'breath') { for (const off of [-0.18, 0, 0.18]) shot(base + off, 330, 'fireball', '#ff7b3d', 9, 16 * scale.dmgMul, 120, 70); sfx.fire(); }
  else if (kind === 'shards') { for (let i = 0; i < 10; i++) shot(i / 10 * Math.PI * 2 + e.t, 250, 'frost', '#8be9ff', 6, 12 * scale.dmgMul, 0); sfx.cast(); }
  else if (kind === 'zap') { shot(base, 720, 'lightning', '#c9a7ff', 7, 18 * scale.dmgMul, 0); sfx.zap(); }
  else if (kind === 'ring') { for (let i = 0; i < 14; i++) shot(i / 14 * Math.PI * 2 + e.t * 0.7, 235, 'bolt', '#ffb84d', 6, 13 * scale.dmgMul, 0); sfx.cast(); }
  else if (kind === 'spread') { for (let i = -2; i <= 2; i++) shot(base + i * 0.13, 430, 'bolt', '#ffb84d', 6, 14 * scale.dmgMul, 0); sfx.cast(); }
  else if (kind === 'summon') {
    for (let i = 0; i < 3; i++) {
      const m = createEnemy({ kind: Math.random() < 0.3 ? 'bat' : 'crawler', x: ecx + (i - 1) * 80, y: e.y + e.h, elite: false }, scale);
      enemies.push(m); burst(m.x + 16, m.y + 10, 10, '#c9a7ff', 200, .5, 3);
    }
    toast(`${e.name} calls minions!`); sfx.portal();
  }
  burst(ecx, ecy, 8, e.color, 200, .4, 3);
}
const BOSS_ATTACK_CD = { breath: 2.6, shards: 2.4, zap: 1.7, ring: 3.2, spread: 2.1, summon: 6 };
function updateBoss(e, dt, pcx, pcy, ecx, ecy, d, slowMul, scale) {
  if (!e.awake) {
    if (d < 560) wakeBoss(e);
    else { if (e.move !== 'fly') { e.vy += 1500 * dt; moveAndCollide(e, dt); } return; }
  }
  if (e.move === 'fly') {
    e.vx = lerp(e.vx, clamp((pcx - ecx) * 1.4, -e.speed, e.speed) * slowMul, dt * 2.2);
    e.vy = lerp(e.vy, clamp(((pcy - 120) - ecy) * 1.4, -e.speed * 0.85, e.speed * 0.85) * slowMul, dt * 2.2);
    e.x += e.vx * dt; e.y += e.vy * dt;
    e.x = clamp(e.x, 4, floor.width - e.w - 4); e.y = clamp(e.y, 44, floor.height - e.h - 4);
    for (const pl of floor.platforms) if (pl.type !== 'wallC' && pl.type !== 'wallL' && pl.type !== 'wallR' && overlap(e, pl)) { e.y = pl.y - e.h; e.vy = -80; }
  } else {
    e.vy += 1500 * dt;
    const want = d < 620 ? Math.sign(pcx - ecx) * e.speed * slowMul * (d < 280 ? 1.35 : 1) : e.dir * e.speed * 0.4 * slowMul;
    if (d >= 620) e.dir = e.x < e.homeX - 40 ? 1 : e.x > e.homeX + 40 ? -1 : e.dir;
    e.vx = lerp(e.vx, want, 1 - Math.pow(0.001, dt));
    const wasGround = e.onGround;
    moveAndCollide(e, dt);
    const aheadX = want > 0 ? e.x + e.w + 8 : e.x - 8;
    if (wasGround && !groundBelow(aheadX, e.y + e.h + 8) && d < 620) e.vy = -560; // leap gaps toward prey
    if (e.onGround && Math.random() < dt * 0.5 && d < 220 && pcy < ecy - 30) e.vy = -620;
  }
  e.shootT -= dt;
  if (e.shootT <= 0) {
    const kind = e.attacks[e.attackIdx % e.attacks.length]; e.attackIdx++;
    bossShoot(e, kind, scale);
    e.shootT = (BOSS_ATTACK_CD[kind] || 2.4) / scale.speedMul;
  }
}
function updateEnemy(e, dt) {
  e.t += dt; e.flash = Math.max(0, e.flash - dt); e.slowT = Math.max(0, e.slowT - dt);
  const scale = depthScale(floor.depth);
  const slowMul = e.slowT > 0 ? (1 - 0.45) : 1;
  const pcx = player.x + 13, pcy = player.y + 19, ecx = e.x + e.w/2, ecy = e.y + e.h/2;
  const d = Math.hypot(pcx - ecx, pcy - ecy);
  if (e.kind === 'boss') {
    updateBoss(e, dt, pcx, pcy, ecx, ecy, d, slowMul, scale);
    if (e.awake && e.hp > 0 && overlap(player, e)) damagePlayer(e.damage, ecx);
    return;
  }
  if (e.kind === 'hopper') {
    // Crackle Imp: relentless bouncing — hops toward you, steers mid-air, lands, hops again.
    e.vy += 1650 * dt;
    const wasGround = e.onGround;
    if (wasGround) {
      e.hopT = (e.hopT ?? 0) - dt;
      e.vx = lerp(e.vx, 0, 1 - Math.pow(0.0001, dt));
      if (e.hopT <= 0) {
        e.hopT = rr(Math.random, 0.2, 0.5);
        if (d < 460) e.dir = Math.sign(pcx - ecx) || e.dir;
        else if (Math.random() < 0.3) e.dir *= -1;
        e.vy = -rr(Math.random, 680, 880);
        e.vx = e.dir * rr(Math.random, 150, 310) * slowMul;
        burst(e.x + e.w / 2, e.y + e.h, 4, '#e8e34d', 110, .25, 2);
      }
    } else {
      e.vx = lerp(e.vx, e.dir * e.speed * slowMul, dt * 1.4); // eager mid-air steering
    }
    moveAndCollide(e, dt);
    if (e.onGround && !wasGround) burst(e.x + e.w / 2, e.y + e.h, 3, '#b9a888', 90, .25, 2); // landing dust
  } else if (e.kind === 'brute') { // Ember Brute (Depth 5+): slow patrol, devastating charge
    e.vy += 1500 * dt;
    const aligned = d < 420 && Math.abs(pcy - ecy) < 80;
    if (aligned) e.dir = Math.sign(pcx - ecx) || e.dir;
    let want = (aligned ? e.dir * e.speed * 2.1 : d < 340 ? Math.sign(pcx - ecx) * e.speed * 0.7 : e.dir * e.speed * 0.35) * slowMul;
    const wasGround = e.onGround;
    e.vx = lerp(e.vx, want, 1 - Math.pow(aligned ? 0.01 : 0.001, dt));
    const aheadX = e.dir > 0 ? e.x + e.w + 8 : e.x - 8;
    if (wasGround && !groundBelow(aheadX, e.y + e.h + 8)) { // brake at the edge instead of charging into the void
      if (aligned) e.vx = lerp(e.vx, 0, 1 - Math.pow(0.0001, dt));
      else e.dir *= -1;
    }
    if (wasGround && Math.random() < dt * 0.4 && d < 200 && pcy < ecy - 40) e.vy = -480; // heavy hop at you
    moveAndCollide(e, dt);
  } else if (e.kind === 'stalker') { // Gloom Stalker (Depth 5+): hovers, then stoops in a dive
    e.diveT = Math.max(0, (e.diveT || 0) - dt);
    e.shootT -= dt;
    if (d < 460 && e.shootT <= 0 && e.diveT <= 0) { // lock on and dive at you
      e.diveT = 0.55; e.shootT = rr(Math.random, 2.2, 3.2) / scale.speedMul;
      const a = Math.atan2(pcy - ecy, pcx - ecx), sp = e.speed * 3.1;
      e.vx = Math.cos(a) * sp; e.vy = Math.sin(a) * sp;
      e.dir = Math.sign(pcx - ecx) || e.dir;
      burst(ecx, ecy, 8, '#6fb7ff', 160, .35, 2.5);
    } else if (e.diveT <= 0) {
      const tx = d < 420 ? pcx : e.homeX + Math.sin(e.t * 0.9) * 120;
      const ty = d < 420 ? pcy - 14 : e.homeY + Math.sin(e.t * 2.6) * 22;
      e.vx = lerp(e.vx, clamp((tx - ecx) * 1.8, -e.speed * 1.15, e.speed * 1.15) * slowMul, dt * 3);
      e.vy = lerp(e.vy, clamp((ty - ecy) * 1.8, -e.speed, e.speed) * slowMul, dt * 3);
    }
    e.x += e.vx * dt; e.y += e.vy * dt;
    e.x = clamp(e.x, 4, floor.width - e.w - 4); e.y = clamp(e.y, 4, floor.height - e.h - 4);
    for (const p of floor.platforms) if (overlap(e, p)) { e.y = p.y - e.h; e.vy = -120; if (e.diveT > 0) e.vx *= 0.4; }
  } else if (e.kind === 'crawler') {
    e.vy += 1400 * dt;
    let want = 0;
    if (d < 340 && Math.abs(pcy - ecy) < 120) want = Math.sign(pcx - ecx) * e.speed * slowMul * 1.25;
    else want = e.dir * e.speed * 0.55 * slowMul;
    const wasGround = e.onGround;
    e.vx = lerp(e.vx, want, 1 - Math.pow(0.0001, dt));
    // turn at platform edge / wall when patrolling
    const aheadX = want > 0 ? e.x + e.w + 6 : e.x - 6;
    if (wasGround && !groundBelow(aheadX, e.y + e.h + 6) && Math.abs(pcy - ecy) >= 120) e.dir *= -1;
    if (wasGround && Math.random() < dt * 0.7 && d < 170 && pcy < ecy - 20) e.vy = -520; // hop at player
    moveAndCollide(e, dt);
  } else if (e.kind === 'bat') {
    const tx = d < 420 ? pcx : e.homeX + Math.sin(e.t * 0.7) * 130;
    const ty = d < 420 ? pcy - 10 : e.homeY + Math.sin(e.t * 2.2) * 26;
    e.vx = lerp(e.vx, clamp((tx - ecx) * 1.6, -e.speed, e.speed) * slowMul, dt * 3);
    e.vy = lerp(e.vy, clamp((ty - ecy) * 1.6, -e.speed, e.speed) * slowMul, dt * 3);
    e.x += e.vx * dt; e.y += e.vy * dt;
    e.x = clamp(e.x, 4, floor.width - e.w - 4); e.y = clamp(e.y, 4, floor.height - e.h - 4);
    for (const p of floor.platforms) if (overlap(e, p)) { e.y = p.y - e.h; e.vy = -120; }
  } else { // spitter
    e.vy += 1400 * dt; e.vx = 0; moveAndCollide(e, dt);
    e.shootT -= dt * (e.slowT > 0 ? 0.55 : 1);
    if (e.shootT <= 0 && d < 480 && Math.abs(pcy - ecy) < 320) {
      e.shootT = rr(Math.random, 2.0, 3.0) / scale.speedMul;
      const a = Math.atan2(pcy - (e.y + 8), pcx - ecx);
      projectiles.push({ x:ecx, y:e.y + 6, vx:Math.cos(a) * 300, vy:Math.sin(a) * 300, r:7, dmg:12 * scale.dmgMul, color:'#ffb84d', id:'spit', gravity:60, explosive:0, slow:0, slowTime:0, chain:0, homing:false, pierce:false, hostile:true, hit:new Set(), life:3 });
      burst(ecx, e.y + 6, 5, '#ffb84d', 120, .3, 3);
    }
  }
  // touch damage
  if (e.hp > 0 && overlap(player, e)) damagePlayer(e.damage, ecx);
}

// ── Projectiles / pickups / particles ───────────────────────────────────────
function updateProjectiles(dt) {
  for (const p of projectiles) {
    p.life -= dt;
    if (p.homing && !p.hostile) {
      const t = nearestEnemy(p.x, p.y, 255); // homing is deliberately weak
      if (t) {
        const want = Math.atan2((t.y+t.h/2)-p.y, (t.x+t.w/2)-p.x), cur = Math.atan2(p.vy, p.vx);
        let diff = want - cur; while (diff > Math.PI) diff -= 2*Math.PI; while (diff < -Math.PI) diff += 2*Math.PI;
        const turn = (p.homingTurn || 2.3) * dt; const sp = Math.hypot(p.vx, p.vy), na = cur + clamp(diff, -turn, turn);
        p.vx = Math.cos(na) * sp; p.vy = Math.sin(na) * sp;
      }
    }
    p.vy += (p.gravity || 0) * dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    if (Math.random() < 0.5) particles.push({ x:p.x, y:p.y, vx:rr(Math.random,-30,30), vy:rr(Math.random,-30,30), life:0.3, max:0.3, color:p.color, size:p.r * 0.8, grav:0 });
    // solid hit
    const hitPlat = floor.platforms.find(pl => p.x > pl.x - p.r && p.x < pl.x + pl.w + p.r && p.y > pl.y - p.r && p.y < pl.y + pl.h + p.r);
    const hitBarrel = barrels.find(b => !b.dead && p.x > b.x - p.r && p.x < b.x + b.w + p.r && p.y > b.y - p.r && p.y < b.y + b.h + p.r);
    const hitSolid = !!hitPlat;
    if (hitSolid || p.x < 0 || p.x > floor.width || p.y > floor.height + 80) {
      if (p.explosive) explode(p.x, p.y, p.explosive, p.dmg, p.hostile);
      else { burst(p.x, p.y, 5, p.color, 140, .3, 2.5); if (hitBarrel) triggerBarrel(hitBarrel, 0.12); else if (!p.hostile) { if (p.digDepth) damageTerrain(p.x, p.y, p.digDepth, 80); else damageTerrain(p.x, p.y, clamp(p.dmg * 0.35, 3, 9), 9); } }
      p.life = 0; continue;
    }
    if (p.hostile) {
      if (overlap({x:p.x-p.r, y:p.y-p.r, w:p.r*2, h:p.r*2}, player)) { damagePlayer(p.dmg, p.x); p.life = 0; }
    } else {
      for (const e of enemies) {
        if (e.hp <= 0 || p.hit.has(e)) continue;
        const cx = e.x + e.w/2, cy = e.y + e.h/2;
        if (Math.hypot(p.x - cx, p.y - cy) < p.r + Math.max(e.w, e.h) * 0.55) {
          p.hit.add(e);
          if (p.slow) e.slowT = Math.max(e.slowT, p.slowTime * (player.slowTimeMul || 1));
          damageEnemy(e, p.dmg, p.vx * 0.18);
          if (p.digDepth && !p.hostile) damageTerrain(p.x, p.y, p.digDepth * 0.7, 56); // digs under the victim too
          if (p.chain && e.hp > 0) { // arc to the next-nearest foes (chain count from the spell)
            for (let c = 0; c < p.chain; c++) {
              const t2 = enemies.filter(o => o.hp > 0 && !p.hit.has(o)).sort((a,b) => dist2(o,{x:p.x,y:p.y}) - dist2(b,{x:p.x,y:p.y}))[0];
              if (!t2 || Math.hypot((t2.x+t2.w/2)-p.x, (t2.y+t2.h/2)-p.y) >= 240) break;
              p.hit.add(t2);
              burst((t2.x+t2.w/2), (t2.y+t2.h/2), 12, p.color, 240, .4, 3.5);
              damageEnemy(t2, p.dmg * 0.5 * Math.pow(0.8, c), 0); sfx.zap();
            }
          }
          if (p.explosive) { explode(p.x, p.y, p.explosive, p.dmg, p.hostile); p.life = 0; }
          else if (!p.pierce) p.life = 0;
          break;
        }
      }
    }
  }
  projectiles = projectiles.filter(p => p.life > 0);
}

function updatePickups(dt) {
  for (const p of pickups) {
    p.t += dt;
    p.vy += 700 * dt; p.x += p.vx * dt; p.y += p.vy * dt;
    p.vx *= Math.pow(0.05, dt);
    const feet = p.y + 8;
    for (const pl of floor.platforms) if (p.x > pl.x && p.x < pl.x + pl.w && feet >= pl.y && feet <= pl.y + 26 && p.vy > 0) { p.y = pl.y - 8; p.vy *= -0.35; if (Math.abs(p.vy) < 40) p.vy = 0; }
    const pcx = player.x + 13, pcy = player.y + 19;
    const d = Math.hypot(p.x - pcx, p.y - pcy);
    if ((p.kind === 'amber' || p.kind === 'heart') && d < 120) { const pull = 900 * dt; p.vx += ((pcx - p.x) / (d || 1)) * pull; p.vy += ((pcy - p.y) / (d || 1)) * pull; }
    if (d < 30) {
      if (p.kind === 'amber') { player.amber += p.val; runStats.amberFound += p.val; sfx.coin(); }
      else if (p.kind === 'heart') { player.hp = Math.min(player.maxHp, player.hp + p.val); addText(pcx, player.y - 12, `+${p.val} HP`, '#7ee08a'); sfx.pickup(); }
      else if (p.kind === 'potion-heal') { player.potionsHeal = Math.min(9, player.potionsHeal + 1); addText(pcx, player.y - 12, '+ Heal potion', '#7ee08a'); sfx.pickup(); }
      else if (p.kind === 'potion-shield') { player.potionsShield = Math.min(9, player.potionsShield + 1); addText(pcx, player.y - 12, '+ Aegis draught', '#9be7ff'); sfx.pickup(); }
      p.dead = true;
    }
  }
  pickups = pickups.filter(p => !p.dead);
  // Special ground loot (wands / spells) — physics-light, bob in place
  for (const p of groundLoot) {
    p.t += dt;
    if (Math.hypot((p.x+16) - (player.x+13), (p.y+16) - (player.y+19)) < 38) { p.vx = (player.x - p.x) * 3; }
  }
}

function updateFx(dt) {
  for (const p of particles) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += (p.grav || 0) * dt; }
  particles = particles.filter(p => p.life > 0);
  for (const t of texts) { t.life -= dt; t.y -= 42 * dt; }
  texts = texts.filter(t => t.life > 0);
  shake = Math.max(0, shake - dt * 26);
}

// ── Interactables ───────────────────────────────────────────────────────────
let groundLoot = []; // {kind:'wand'|'spell', x,y, wand?, spell?, t}
function nearPortal() { if (floor.isShop) return false; const p = floor.portal; return overlap(player, { x:p.x - 16, y:p.y - 20, w:p.w + 32, h:p.h + 30 }); }
function nearChest() { return floor.chests.find(c => !c.opened && overlap(player, { x:c.x - 14, y:c.y - 20, w:c.w + 28, h:c.h + 30 })); }
function nearLoot() { return groundLoot.find(l => Math.hypot((l.x+16)-(player.x+13), (l.y+16)-(player.y+19)) < 58); }

function tryInteract() {
  if (floor.isShop) {
    if (nearShaft()) { descendFromShop(); return true; }
    const it = nearShopItem();
    if (it) { buyShopItem(it); return true; }
    if (nearKeeper()) { openFrank(); return true; }
    return false;
  }
  if (nearPortal()) {
    if (bossAlive()) { toast(`👑 ${boss.name} guards the portal — defeat it first!`); sfx.hit(); return true; }
    enterShop(); return true;
  }
  const c = nearChest();
  if (c) { openChest(c); return true; }
  const l = nearLoot();
  if (l) { takeLoot(l); return true; }
  return false;
}
function openChest(c) {
  c.opened = true; runStats.chests++; sfx.pickup();
  burst(c.x + 22, c.y + 10, 18, '#ffd166', 240, .6, 3.5);
  const depth = floor.depth, rng = Math.random;
  const amberN = Math.round(rr(rng, 14, 30) + depth * 4);
  for (let i = 0; i < amberN; i++) pickups.push({ kind:'amber', x:c.x+22, y:c.y, vx:rr(rng,-220,220), vy:rr(rng,-380,-80), val:1, t:0 });
  const roll = Math.random();
  if (roll < 0.18) groundLoot.push({ kind:'wand', x:c.x + 60, y:c.y - 8, wand:makeWand(rng, depth + 1), t:0 });
  else if (roll < 0.42) {
    const pool = ['bolt','fireball','frost','lightning','dig','scatter','homing','pierce','heavy'];
    if (depth >= 5) pool.push(...DEEP_OFFENSE, ...DEEP_MODIFIERS); // Deep catalog haunts deep chests
    const spell = spellEntry(Math.random, depth, pool[Math.floor(Math.random() * pool.length)]);
    groundLoot.push({ kind:'spell', x:c.x + 60, y:c.y - 8, spell, t:0 });
  } else if (roll < 0.62) pickups.push({ kind:'potion-heal', x:c.x+22, y:c.y-6, vx:60, vy:-200, val:1, t:0 });
  else pickups.push({ kind:'heart', x:c.x+22, y:c.y-6, vx:-40, vy:-200, val:22, t:0 });
  addText(c.x + 22, c.y - 24, 'Chest!', '#ffd166');
}
function takeLoot(l) {
  if (l.kind === 'wand') {
    const taken = l.wand;
    const old = player.wands[player.wandIndex];
    player.wands[player.wandIndex] = taken;
    l.wand = old; // what you leave behind stays for the taking
    for (const s of taken.spells) if (!player.ownedSpells.includes(s)) player.ownedSpells.push(s);
    toast(`${l.boss ? '👑 Boss power claimed! ' : ''}Picked up ${taken.name} (${taken.rarity}) — ${describeWand(taken)}`);
    sfx.pickup();
  } else if (l.kind === 'spellslot') {
    const w = player.wands[player.wandIndex];
    if (w.slots >= 6) { toast(`${w.name} already has the max 6 spell slots — equip your other wand (Q) and try again.`); sfx.hit(); return; }
    w.slots++;
    groundLoot = groundLoot.filter(x => x !== l);
    burst(l.x + 16, l.y + 16, 18, '#ffd166', 220, .6, 3.5);
    toast(`✦ ${w.name} gained a spell slot! (${w.slots} slots) — slot a spell into it anytime with Tab (inventory).`);
    sfx.pickup();
  } else {
    if (!player.ownedSpells.includes(l.spell)) player.ownedSpells.push(l.spell);
    const w = player.wands[player.wandIndex];
    if (w.spells.length < w.slots && !w.spells.some(e2 => spellBaseId(e2) === spellBaseId(l.spell))) { w.spells.push(l.spell); toast(`Learned ${spellDisplayName(l.spell)} — slotted into ${w.name}!`); }
    else toast(`Learned ${spellDisplayName(l.spell)}! Slot it into a wand in your inventory (Tab) or at Frank's.`);
    groundLoot = groundLoot.filter(x => x !== l);
    sfx.pickup();
  }
}
function currentPrompt() {
  if (floor.isShop) {
    if (nearShaft()) return '▼ A / E / USE — Take the shaft down to the next depth';
    const it = nearShopItem();
    if (it) return `✦ A / E / USE — Buy ${it.item.title} · ◈${it.item.price} — ${it.item.desc}`;
    if (nearKeeper()) return '✦ A / E / USE — Talk to Frank: buy spell upgrades';
    return null;
  }
  if (nearPortal() && bossAlive()) return `👑 ${boss.name} guards the portal — defeat it to descend!`;
  if (nearPortal()) return '▼ A / E / USE — Enter the between-floors shop';
  if (nearChest()) return '✦ A / E / USE — Open chest';
  const l = nearLoot();
  if (l) return l.kind === 'wand' ? `✦ A / E / USE — Take ${l.wand.name}` : l.kind === 'spellslot' ? `✦ A / E / USE — Add a spell slot to equipped ${player.wands[player.wandIndex].name}` : `✦ A / E / USE — Learn ${spellDisplayName(l.spell)}`;
  return null;
}

// ── Liquids: lava and acid share a little cellular flow sim. Pools hold
// still while their rock supports them; dig the support away and they fall,
// run downhill and re-pool below. ──
const CELL = 12;
let lavaGrid = null, acidGrid = null, solidGrid = null, lavaSet = new Set(), acidSet = new Set(), lavaCols = 0, lavaRows = 0, solidDirty = true, lavaAcc = 0;
function buildSolidGrid() {
  solidGrid = new Uint8Array(lavaCols * lavaRows);
  for (const p of floor.platforms) {
    const x0 = Math.max(0, Math.floor(p.x / CELL)), x1 = Math.min(lavaCols - 1, Math.floor((p.x + p.w - 1) / CELL));
    const y0 = Math.max(0, Math.floor(p.y / CELL)), y1 = Math.min(lavaRows - 1, Math.floor((p.y + p.h - 1) / CELL));
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      const cx = tx * CELL + CELL / 2, cy = ty * CELL + CELL / 2;
      if (cx >= p.x && cx < p.x + p.w && cy >= p.y && cy < p.y + p.h) solidGrid[ty * lavaCols + tx] = 1;
    }
  }
  solidDirty = false;
}
function setCell(grid, set, tx, ty, on) {
  if (tx < 0 || tx >= lavaCols || ty < 0 || ty >= lavaRows) return;
  const idx = ty * lavaCols + tx;
  grid[idx] = on ? 1 : 0;
  if (on) set.add(idx); else set.delete(idx);
}
const cellAt = (grid, tx, ty) => !!grid && tx >= 0 && tx < lavaCols && ty >= 0 && ty < lavaRows && grid[ty * lavaCols + tx] === 1;
const lavaAt = (tx, ty) => cellAt(lavaGrid, tx, ty);
const acidAt = (tx, ty) => cellAt(acidGrid, tx, ty);
const solidAt = (tx, ty) => ty < 0 || tx < 0 || tx >= lavaCols || ty >= lavaRows || solidGrid[ty * lavaCols + tx] === 1;
const cellFree = (tx, ty) => !solidAt(tx, ty) && !lavaAt(tx, ty) && !acidAt(tx, ty);
function supportRow(tx, ty) { // first solid row at/below ty+1 in this column (for downhill checks)
  for (let r = ty + 1; r < Math.min(lavaRows, ty + 80); r++) if (solidAt(tx, r)) return r;
  return lavaRows;
}
function initLiquids() {
  lavaCols = Math.ceil(floor.width / CELL); lavaRows = Math.ceil(floor.height / CELL);
  lavaGrid = new Uint8Array(lavaCols * lavaRows); acidGrid = new Uint8Array(lavaCols * lavaRows);
  lavaSet = new Set(); acidSet = new Set(); lavaAcc = 0;
  solidDirty = true; buildSolidGrid();
  for (const pool of floor.lava || []) {
    const x0 = Math.floor(pool.x / CELL), x1 = Math.floor((pool.x + pool.w - 1) / CELL);
    const y0 = Math.floor(pool.y / CELL), y1 = Math.floor((pool.y + pool.h - 1) / CELL);
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      const cx = tx * CELL + CELL / 2, cy = ty * CELL + CELL / 2;
      if (cx >= pool.x && cx < pool.x + pool.w && cy >= pool.y && cy < pool.y + pool.h) setCell(lavaGrid, lavaSet, tx, ty, true);
    }
  }
}
function stepLiquid(grid, set) {
  const order = [...set].sort((a, b) => ((b / lavaCols) | 0) - ((a / lavaCols) | 0)); // lower cells first
  for (const idx of order) {
    if (!grid[idx]) continue;
    const tx = idx % lavaCols, ty = (idx / lavaCols) | 0;
    if (cellFree(tx, ty + 1)) { setCell(grid, set, tx, ty, false); setCell(grid, set, tx, ty + 1, true); continue; }
    const dir0 = Math.random() < 0.5 ? 1 : -1;
    let moved = false;
    for (const d of [dir0, -dir0]) {
      if (cellFree(tx + d, ty + 1) && cellFree(tx + d, ty)) { setCell(grid, set, tx, ty, false); setCell(grid, set, tx + d, ty + 1, true); moved = true; break; }
    }
    if (moved) continue;
    for (const d of [dir0, -dir0]) { // sideways dispersion: over an edge, levelling over own liquid, or downhill along a slope
      for (const st of [3, 2, 1]) {
        const nx = tx + d * st;
        if (!cellFree(nx, ty)) continue;
        if (cellFree(nx, ty + 1) || cellAt(grid, nx, ty + 1) || supportRow(nx, ty) > supportRow(tx, ty)) { setCell(grid, set, tx, ty, false); setCell(grid, set, nx, ty, true); moved = true; break; }
      }
      if (moved) break;
    }
  }
}
function updateLiquids(dt) {
  if (!lavaGrid) return;
  if (solidDirty) buildSolidGrid();
  lavaAcc += dt;
  while (lavaAcc >= 0.025) { lavaAcc -= 0.025; if (lavaSet.size) stepLiquid(lavaGrid, lavaSet); if (acidSet.size) stepLiquid(acidGrid, acidSet); }
}
function entityInLiquid(e, grid) {
  if (!grid) return false;
  const pts = [[e.x + 3, e.y + e.h + 2], [e.x + e.w / 2, e.y + e.h + 2], [e.x + e.w - 3, e.y + e.h + 2], [e.x + e.w / 2, e.y + e.h - 4]];
  return pts.some(([x, y]) => cellAt(grid, Math.floor(x / CELL), Math.floor(y / CELL)));
}
function applyAcidToMonsters(dt) {
  if (!acidGrid) return;
  for (const e of enemies) {
    if (e.hp <= 0) continue;
    if (entityInLiquid(e, acidGrid)) {
      e.acidTick = (e.acidTick || 0) + dt;
      if (e.acidTick >= 0.25) {
        e.acidTick = 0;
        damageEnemy(e, 5, 0);
        burst(e.x + e.w / 2, e.y + e.h - 2, 3, '#7ee08a', 90, .3, 2);
      }
    } else e.acidTick = 0;
  }
}
function drawLiquid(grid, set, surfCol, deepCol, hiCol) {
  if (!grid) return;
  for (const idx of set) {
    const tx = idx % lavaCols, ty = (idx / lavaCols) | 0;
    const x = tx * CELL, y = ty * CELL;
    if (x + CELL < cam.x - 20 || x > cam.x + viewW() + 20 || y + CELL < cam.y - 20 || y > cam.y + viewH() + 20) continue;
    const surf = !cellAt(grid, tx, ty - 1);
    ctx.fillStyle = surf ? surfCol : deepCol;
    ctx.fillRect(x, y, CELL, CELL);
    if (surf) { ctx.fillStyle = hiCol; ctx.fillRect(x, y, CELL, 4); }
  }
}
function drawLiquids() {
  drawLiquid(lavaGrid, lavaSet, '#ff8a2e', '#d94f16', '#ffd166');
  drawLiquid(acidGrid, acidSet, '#7ee08a', '#3fae4a', '#d8ffb0');
}

// ── Powder barrels: explode on contact (spell, blade, body, or a hard fall).
// Blast carves ~3x the terrain of a classic Fireball and chains to neighbours. ──
function triggerBarrel(b, fuse = 0.3) { if (b && !b.dead && b.fuse < 0) b.fuse = fuse; }
function triggerBarrelByRect(rect, fuse = 0.15) { const b = barrels.find(x => x.rect === rect); if (b) triggerBarrel(b, fuse); }
function explodeBarrel(b) {
  const x = b.x + b.w / 2, y = b.y + b.h / 2, R = 165;
  b.dead = true; b.rect.dead = true;
  burst(x, y, 44, '#ff8a2e', 460, .8, 5); burst(x, y, 26, '#ffd166', 340, .6, 4); burst(x, y, 20, '#9a8a7a', 240, 1, 4);
  particles.push({ ring: true, x, y, r: R * 0.8, life: .35, max: .35, vx: 0, vy: 0, grav: 0, color: '#ffb84d', size: 3 });
  shake = Math.max(shake, 14); sfx.boom();
  damageTerrain(x, y, 40, 150); // ~3x the classic (pre-nerf) Fireball crater depth
  for (const e of enemies) {
    if (e.hp <= 0) continue;
    const d = Math.hypot((e.x + e.w / 2) - x, (e.y + e.h / 2) - y);
    if (d < R + e.w / 2) damageEnemy(e, 95 * Math.max(0.25, 1 - d / (R + e.w)), ((e.x + e.w / 2) - x) * 3);
  }
  const pd = Math.hypot((player.x + 13) - x, (player.y + 19) - y);
  if (pd < R) damagePlayer(38 * (1 - pd / R) + 6, x);
  for (const ob of barrels) {
    if (ob !== b && !ob.dead && Math.hypot((ob.x + ob.w / 2) - x, (ob.y + ob.h / 2) - y) < R + 40) triggerBarrel(ob, 0.14 + Math.random() * 0.22);
  }
}
function updateBarrels(dt) {
  for (const b of barrels) {
    if (b.dead) continue;
    b.t += dt;
    const idx = floor.platforms.indexOf(b.rect);
    if (idx >= 0) floor.platforms.splice(idx, 1); // don't collide with itself
    const ent = { x: b.x, y: b.y, w: b.w, h: b.h, vx: 0, vy: b.vy, onGround: false };
    ent.vy = Math.min(900, ent.vy + 1600 * dt);
    const fallV = ent.vy;
    moveAndCollide(ent, dt);
    b.x = ent.x; b.y = ent.y; b.vy = ent.vy;
    b.rect.x = b.x; b.rect.y = b.y;
    floor.platforms.push(b.rect);
    if (ent.onGround && fallV > 540) triggerBarrel(b, 0.14); // slammed down hard
    if (b.fuse < 0 && (overlap(player, b) || enemies.some(e => e.hp > 0 && overlap(e, b)))) triggerBarrel(b, 0.35);
    if (b.fuse >= 0) {
      b.fuse -= dt;
      if (Math.random() < dt * 40) particles.push({ x: b.x + b.w / 2, y: b.y - 2, vx: rr(Math.random, -60, 60), vy: rr(Math.random, -150, -40), life: .3, max: .3, color: '#ffb84d', size: 2, grav: 200 });
      if (b.fuse <= 0) { if (b.acid) burstAcid(b); else explodeBarrel(b); }
    }
  }
  if (barrels.some(b => b.dead)) {
    barrels = barrels.filter(b => !b.dead);
    floor.platforms = floor.platforms.filter(p2 => !p2.dead);
    solidDirty = true;
  }
}
function burstAcid(b) { // acid barrel ruptures: spews liquid that pools and flows downhill
  const x = b.x + b.w / 2, y = b.y + b.h / 2;
  b.dead = true; b.rect.dead = true;
  burst(x, y, 22, '#7ee08a', 260, .6, 3.5); burst(x, y, 10, '#3fae4a', 180, .5, 3);
  shake = Math.max(shake, 3); sfx.fire();
  if (!acidGrid) return;
  if (solidGrid) { // clear the barrel's own cells so the acid can occupy them
    const bx0 = Math.floor(b.x / CELL), bx1 = Math.floor((b.x + b.w - 1) / CELL), by0 = Math.floor(b.y / CELL), by1 = Math.floor((b.y + b.h - 1) / CELL);
    for (let ty = by0; ty <= by1; ty++) for (let tx = bx0; tx <= bx1; tx++) if (tx >= 0 && tx < lavaCols && ty >= 0 && ty < lavaRows) solidGrid[ty * lavaCols + tx] = 0;
  }
  const x0 = Math.floor((x - 24) / CELL), x1 = Math.floor((x + 24) / CELL), y0 = Math.floor((y - 18) / CELL), y1 = Math.floor((y + 18) / CELL);
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
    const cx = tx * CELL + CELL / 2, cy = ty * CELL + CELL / 2;
    if (Math.hypot(cx - x, cy - y) < 24 && !solidAt(tx, ty)) setCell(acidGrid, acidSet, tx, ty, true);
  }
}
function drawBarrels() {
  for (const b of barrels) {
    if (b.dead || b.x + b.w < cam.x - 30 || b.x > cam.x + viewW() + 30) continue;
    const lit = b.fuse >= 0;
    const flash = lit && Math.floor(time * 18) % 2 === 0;
    ctx.fillStyle = flash ? '#ff5a3d' : b.acid ? '#6f9a3d' : '#8a5a2b';
    ctx.fillRect(b.x + 2, b.y + 3, b.w - 4, b.h - 3);
    ctx.fillStyle = '#4a2f16'; ctx.fillRect(b.x, b.y + 11, b.w, 3); ctx.fillRect(b.x, b.y + b.h - 13, b.w, 3);
    ctx.fillStyle = flash ? '#ffd166' : b.acid ? '#baff9e' : '#c22e0e'; ctx.fillRect(b.x + 2, b.y + 4, b.w - 4, 5); // warning band
    if (b.acid) { ctx.fillStyle = '#d8ffb0'; ctx.beginPath(); ctx.moveTo(b.x + b.w / 2, b.y + 13); ctx.lineTo(b.x + b.w / 2 + 4, b.y + 21); ctx.arc(b.x + b.w / 2, b.y + 22, 4, 0, 7); ctx.closePath(); ctx.fill(); } // acid drop mark
    ctx.fillStyle = '#e8d9b0'; ctx.fillRect(b.x + b.w / 2 - 1, b.y - 3, 2, 6); // fuse stub
    if (lit) { ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(b.x + b.w / 2, b.y - 4, 3 + Math.sin(time * 30) * 1.2, 0, 7); ctx.fill(); }
  }
}

// ── Sparkwisp pet: follows you, shoots foes, phases through rock, unkillable.
// Bought from Frank once you reach Depth 5. ──
function updatePet(dt) {
  if (!pet) return;
  pet.t += dt;
  pet.flash = Math.max(0, (pet.flash || 0) - dt);
  const tx = player.x + 13 - player.facing * 54, ty = player.y - 24 + Math.sin(time * 3.2) * 6;
  pet.vx = lerp(pet.vx, clamp((tx - pet.x) * 4.2, -540, 540), 1 - Math.pow(0.0001, dt));
  pet.vy = lerp(pet.vy, clamp((ty - pet.y) * 4.2, -440, 440), 1 - Math.pow(0.0001, dt));
  pet.x = clamp(pet.x + pet.vx * dt, 8, floor.width - 40);
  pet.y = clamp(pet.y + pet.vy * dt, 8, floor.height - 40);
  if (Math.random() < dt * 7) particles.push({ x: pet.x - player.facing * 14, y: pet.y + 6, vx: -player.facing * rr(Math.random, 10, 50), vy: rr(Math.random, -20, 30), life: .45, max: .45, color: '#ffd166', size: 2.5, grav: 0 });
  const tier = petTier(player.petLevel);
  pet.shootT -= dt;
  if (pet.shootT <= 0) {
    const t = nearestEnemy(pet.x, pet.y, tier.range);
    if (t) {
      pet.shootT = tier.rate; pet.flash = 0.15;
      const baseA = Math.atan2((t.y + t.h / 2) - pet.y, (t.x + t.w / 2) - pet.x);
      for (let i = 0; i < tier.shots; i++) {
        const a = baseA + (tier.shots === 1 ? 0 : (i - (tier.shots - 1) / 2) * 0.16);
        projectiles.push({
          x: pet.x + Math.cos(a) * 16, y: pet.y + Math.sin(a) * 10, vx: Math.cos(a) * tier.projSpeed, vy: Math.sin(a) * tier.projSpeed,
          r: 5, dmg: (9 + floor.depth * 1.2) * tier.dmgMul, color: tier.color, id: 'bolt', gravity: 0, explosive: 0, slow: 0, slowTime: 0,
          chain: 0, homing: false, homingTurn: 0, pierce: false, hostile: false, hit: new Set(), life: 1.6, digDepth: 0,
        });
      }
      sfx.cast();
    } else pet.shootT = 0.25;
  }
}
function drawPet() {
  if (!pet) return;
  const x = pet.x, y = pet.y + Math.sin(time * 3.2) * 3;
  const look = player.facing || 1;
  const tier = petTier(player.petLevel), lvl = player.petLevel || 1;
  const pscale = [1, 1.08, 1.16, 1.3][lvl - 1] || 1; // grows with tier
  ctx.save(); ctx.translate(x, y); ctx.scale(pscale, pscale);
  if (lvl >= 4) { // Phoenixheart: orbiting embers
    for (let i = 0; i < 2; i++) { const a = time * 4 + i * Math.PI; ctx.fillStyle = tier.color; ctx.beginPath(); ctx.arc(Math.cos(a) * 22, -4 + Math.sin(a) * 10, 2.2, 0, 7); ctx.fill(); }
  }
  ctx.fillStyle = tier.color; // tail flame
  ctx.beginPath(); ctx.moveTo(-look * 10, 8);
  ctx.quadraticCurveTo(-look * 22, 2 + Math.sin(time * 9) * 3, -look * 26, -6 + Math.sin(time * 11) * 3);
  ctx.quadraticCurveTo(-look * 14, -4, -look * 10, 2); ctx.closePath(); ctx.fill();
  const g = ctx.createRadialGradient(0, -4, 2, 0, 0, 20);
  g.addColorStop(0, '#fff6dd'); g.addColorStop(.55, tier.color); g.addColorStop(1, '#ff8c2e');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.ellipse(0, 0, 15, 13, 0, 0, 7); ctx.fill();
  ctx.fillStyle = tier.color; // ears
  for (const sgn of [-1, 1]) { ctx.beginPath(); ctx.moveTo(sgn * 9, -9); ctx.lineTo(sgn * 13, -20); ctx.lineTo(sgn * 3, -13); ctx.closePath(); ctx.fill(); }
  ctx.fillStyle = '#231300'; // eyes
  ctx.beginPath(); ctx.arc(look * 5 - 4, -2, 2, 0, 7); ctx.arc(look * 5 + 4, -2, 2, 0, 7); ctx.fill();
  ctx.strokeStyle = '#8a5a2b'; ctx.lineWidth = 2.5; // tiny wand
  ctx.beginPath(); ctx.moveTo(look * 10, 4); ctx.lineTo(look * 20, -4); ctx.stroke();
  ctx.fillStyle = pet.flash > 0 ? '#ffffff' : '#ffd166';
  ctx.beginPath(); ctx.arc(look * 21, -5, pet.flash > 0 ? 4 : 2.6, 0, 7); ctx.fill();
  ctx.restore();
}
function spawnPet() {
  pet = { x: floor.keeper.x + 95, y: floor.keeper.y - 105, vx: 0, vy: 0, shootT: 0.4, t: 0, flash: 0 };
  burst(pet.x, pet.y, 24, '#ffd166', 220, .7, 4);
}
function buyPet(price) {
  if (player.amber < price) { toast(`Not enough amber (◈ ${player.amber}/${price})`); sfx.hit(); return; }
  player.amber -= price;
  player.pet = true; player.petLevel = 1;
  spawnPet(); sfx.portal();
  toast('✦ Sparkwisp adopted! It shoots your foes and cannot be harmed. Frank can upgrade it later.');
  renderFrank();
}
function buyPetUpgrade() {
  const lvl = player.petLevel || 1, price = petUpgradePrice(lvl, floor.depth);
  if (!isFinite(price)) return;
  if (player.amber < price) { toast(`Not enough amber (◈ ${player.amber}/${price})`); sfx.hit(); return; }
  player.amber -= price;
  player.petLevel = lvl + 1;
  const tier = petTier(player.petLevel);
  if (pet) burst(pet.x, pet.y, 30, tier.color, 260, .8, 4);
  sfx.portal();
  toast(`✦ Your pet evolved into ${tier.name}! ${tier.blurb}.`);
  renderFrank();
}

// ── Player update ───────────────────────────────────────────────────────────
function updatePlayer(dt, inp) {
  const p = player;
  p.coyote = p.onGround ? 0.1 : Math.max(0, p.coyote - dt);
  p.jumpBuffer = inp.jumpPressed ? 0.12 : Math.max(0, p.jumpBuffer - dt);
  p.dashCd = Math.max(0, p.dashCd - dt); p.iframes = Math.max(0, p.iframes - dt);
  p.hurtCd = Math.max(0, p.hurtCd - dt); p.castCd = Math.max(0, p.castCd - dt);
  p.meleeCd = Math.max(0, p.meleeCd - dt); p.noManaSfxT = Math.max(0, p.noManaSfxT - dt);
  p.mana = Math.min(p.maxMana, p.mana + 24 * dt);

  // Interact takes priority over jump when standing at something.
  if (inp.interactPressed && tryInteract()) { /* consumed */ }
  else if (p.jumpBuffer > 0 && (p.onGround || p.coyote > 0)) {
    p.vy = -665; p.onGround = false; p.coyote = 0; p.jumpBuffer = 0; sfx.jump();
    burst(p.x+13, p.y+p.h, 6, '#b9a888', 120, .3, 2.5);
  }
  if (!inp._raw.jump && p.vy < -240) p.vy = -240; // variable jump height

  if (inp.dashPressed && p.dashCd <= 0) {
    p.dashT = 0.16; p.dashCd = 0.85 * (p.dashCdMul || 1);
    p.dashDir = inp.moveX !== 0 ? Math.sign(inp.moveX) : p.facing;
    p.facing = p.dashDir; sfx.dash();
  }
  if (p.dashT > 0) {
    p.dashT -= dt; p.vy = 0; p.vx = p.dashDir * 920;
    particles.push({ x:p.x+13, y:p.y+19, vx:0, vy:0, life:0.3, max:0.3, color:'#8be9ff', size:14, grav:0, ghost:true });
  } else {
    const speed = 345 * (p.speedMul || 1);
    p.vx = lerp(p.vx, inp.moveX * speed, p.onGround ? 1 - Math.pow(0.00001, dt) : 1 - Math.pow(0.001, dt));
    if (inp.moveX) p.facing = Math.sign(inp.moveX);
    // Noita flight: holding jump in mid-air rises gently, draining stamina.
    const flying = inp._raw.jump && !p.onGround && p.fly > 0 && p.vy > -235;
    if (flying) {
      p.vy = lerp(p.vy, -205, 1 - Math.pow(0.0005, dt));
      p.fly = Math.max(0, p.fly - 36 * dt);
      if (Math.random() < dt * 26) particles.push({ x:p.x + 13 + rr(Math.random, -9, 9), y:p.y + p.h + 3, vx:rr(Math.random, -45, 45), vy:rr(Math.random, 30, 95), life:0.35, max:0.35, color:'#bfe9ff', size:2.5, grav:0 });
      if (Math.random() < dt * 1.6) sfx.swing();
    } else {
      p.vy += 1650 * dt;
      p.vy = Math.min(p.vy, 900);
    }
  }
  moveAndCollide(p, dt);
  if (p.onGround) p.fly = Math.min(p.flyMax || 100, p.fly + 170 * dt); // stamina refills on any solid ground

  if (p.castCd <= 0 && inp.castHeld) p.castCd = castWand(inp);
  if (inp.meleePressed && p.meleeCd <= 0) p.meleeCd = meleeAttack();
  if (inp.swapPressed) {
    p.wandIndex = 1 - p.wandIndex; p.castCd = Math.max(p.castCd, 0.18); sfx.swap();
    toast(`Wand: ${p.wands[p.wandIndex].name}`);
  }
  if (inp.potionPressed) usePotion();

  // Liquids: lava burns hot and bounces you out; acid stings and hops you clear
  if (entityInLiquid(p, lavaGrid) && p.hurtCd <= 0) { damagePlayer(16, p.x); p.vy = -560; }
  else if (entityInLiquid(p, acidGrid) && p.hurtCd <= 0) { damagePlayer(9, p.x); p.vy = -380; }
  if (p.y > floor.height + 120) { p.y = floor.height - 200; p.vy = 0; damagePlayer(10, p.x); }

  p.aimAngle = aimAngle(inp);
  if (p.castCd <= 0) p.facing = Math.cos(p.aimAngle) < -0.2 || Math.cos(p.aimAngle) > 0.2 ? Math.sign(Math.cos(p.aimAngle)) || p.facing : p.facing;
}

// ── Shop: a real room — Frank, her counter, pedestals of wares, a shaft ──
function enterShop() {
  loadFloor(floor.depth, true);
  sfx.portal();
  toast('The Between-Floors Shop! Walk to a pedestal and press USE (A / E) to buy. Frank sells upgrades for spells you own; the shaft on the right goes deeper.');
}
function descendFromShop() {
  const next = floor.depth + 1;
  player.hp = Math.min(player.maxHp, player.hp + 20);
  loadFloor(next);
  sfx.portal();
  toast(`Depth ${next} — the walls turn darker, the monsters meaner…`);
}
function nearShaft() {
  if (!floor.isShop) return false;
  const sh = floor.shaft;
  return overlap(player, { x: sh.x - 18, y: sh.y - 26, w: sh.w + 36, h: sh.h + 34 });
}
function nearShopItem() {
  if (!floor.isShop) return null;
  const pcx = player.x + 13, pcy = player.y + 19;
  let best = null, bd = Infinity;
  for (const e of floor.shopItems) {
    if (e.item.sold) continue;
    const d = Math.hypot(e.x - pcx, (e.y - 28) - pcy);
    if (d < bd) { bd = d; best = e; }
  }
  return bd < 108 ? best : null;
}
function nearKeeper() {
  return floor.isShop && Math.abs((player.x + 13) - floor.keeper.x) < 100 && Math.abs(player.y - floor.keeper.y) < 180;
}
function buyShopItem(entry) {
  const item = entry.item;
  if (player.amber < item.price) { toast(`Not enough amber for ${item.title} (◈ ${player.amber}/${item.price})`); sfx.hit(); return; }
  player.amber -= item.price; item.sold = true; sfx.buy();
  burst(entry.x, entry.y - 30, 16, '#ffd166', 200, .5, 3);
  switch (item.kind) {
    case 'armor': {
      const oldMax = player.maxHp;
      player.armorTier = item.tier;
      player.maxHp = 100 + ARMOR_TIERS[item.tier].hp;
      player.hp += player.maxHp - oldMax;
      toast(`${item.title} equipped! (${Math.round(ARMOR_TIERS[item.tier].dr * 100)}% damage reduction)`); break; }
    case 'weapon': player.weaponTier = item.tier; toast(`${item.title} equipped — melee ${WEAPON_TIERS[item.tier].damage} dmg (X)`); break;
    case 'wand': {
      const old = player.wands[player.wandIndex];
      player.wands[player.wandIndex] = item.wand;
      for (const sp of item.wand.spells) if (!player.ownedSpells.includes(sp)) player.ownedSpells.push(sp);
      toast(`Bought ${item.wand.name}! Your old ${old.name} sits on the pedestal.`);
      groundLoot.push({ kind: 'wand', x: entry.x - 16, y: 536, wand: old, t: 0 });
      break; }
    case 'potion-heal': player.potionsHeal++; toast('Heal potion +1 (LT / R)'); break;
    case 'potion-shield': player.potionsShield++; toast('Aegis draught +1'); break;
    case 'spell': {
      if (!player.ownedSpells.includes(item.spell)) player.ownedSpells.push(item.spell);
      const w = player.wands[player.wandIndex];
      const slotted = w.spells.length < w.slots && !w.spells.some(e2 => spellBaseId(e2) === spellBaseId(item.spell));
      if (slotted) w.spells.push(item.spell);
      toast(item.upgradeFrom
        ? `✦ Upgraded! ${spellDisplayName(item.spell)} added to your collection${slotted ? ` and slotted into ${w.name}!` : ' — swap levels anytime with Tab (inventory).'}`
        : `Learned ${spellDisplayName(item.spell)}! Slot it in your inventory (Tab) or talk to Frank.`);
      break; }
    case 'pet': player.pet = true; player.petLevel = 1; spawnPet(); sfx.portal(); toast('✦ Sparkwisp adopted! It shoots your foes and cannot be harmed. Frank can upgrade it later.'); break;
    case 'heal': player.hp = player.maxHp; toast('Fully rested at the shrine. ❤'); break;
  }
}
function openFrank() {
  if (state !== 'play') return;
  state = 'frank'; frank = { focus: 0, padPrev: null };
  keys.clear(); latch.clear();
  $('shop-screen').classList.remove('hidden');
  sfx.swap(); renderFrank();
}
function closeFrank() {
  if (state !== 'frank') return;
  $('shop-screen').classList.add('hidden');
  frank = null; state = 'play';
  keys.clear(); latch.clear(); sfx.swap();
  primePlayInput();
}
on('btn-frank-close', closeFrank);
function frankButtons() { return [...document.querySelectorAll('#shop-screen button')]; }
function applyFrankFocus() {
  const btns = frankButtons();
  if (frank) frank.focus = clamp(frank.focus, 0, Math.max(0, btns.length - 1));
  btns.forEach((b, i) => b.classList.toggle('focused', !!frank && i === frank.focus));
}
function moveFrankFocus(d) {
  if (!frank) return;
  const btns = frankButtons(); if (!btns.length) return;
  frank.focus = (frank.focus + d + btns.length) % btns.length;
  sfx.swap(); applyFrankFocus();
  btns[frank.focus]?.scrollIntoView({ block: 'nearest' });
}
function activateFrankFocus() { frankButtons()[frank?.focus ?? 0]?.click(); }
function buyUpgrade(o) {
  if (player.amber < o.price) { toast(`Not enough amber (◈ ${player.amber}/${o.price})`); sfx.hit(); return; }
  player.amber -= o.price;
  if (!player.ownedSpells.includes(o.to)) player.ownedSpells.push(o.to);
  const w = player.wands[player.wandIndex];
  const slotted = w.spells.length < w.slots && !w.spells.some(e2 => spellBaseId(e2) === spellBaseId(o.to));
  if (slotted) w.spells.push(o.to);
  sfx.buy();
  toast(`✦ Upgraded! ${spellDisplayName(o.to)} added to your collection${slotted ? ` and slotted into ${w.name}!` : ' — swap levels anytime with Tab (inventory).'}`);
  renderFrank();
}
function renderFrank() {
  const wrap = $('frank-offers'); wrap.innerHTML = '';
  const pPrice = petPrice(floor.depth);
  if (!player.pet && pPrice !== Infinity) {
    const pb = document.createElement('button');
    pb.className = 'shop-item';
    const cantP = player.amber < pPrice;
    pb.innerHTML = `<span><span class="si-title">✦ Adopt a Sparkwisp</span><div class="si-desc">A plucky spirit companion: follows you, shoots your foes, phases through rock — and cannot be harmed.</div></span><span class="si-price${cantP ? ' cant' : ''}">◈ ${pPrice}</span>`;
    pb.onclick = () => buyPet(pPrice);
    wrap.appendChild(pb);
  } else if (player.pet) {
    const lvl = player.petLevel || 1, tier = petTier(lvl), upPrice = petUpgradePrice(lvl, floor.depth);
    if (isFinite(upPrice)) {
      const next = petTier(lvl + 1);
      const ub = document.createElement('button');
      ub.className = 'shop-item';
      const cantU = player.amber < upPrice;
      ub.innerHTML = `<span><span class="si-title">✦ Upgrade ${tier.name} → ${next.name}</span><div class="si-desc">${next.blurb} (now: ${tier.blurb})</div></span><span class="si-price${cantU ? ' cant' : ''}">◈ ${upPrice}</span>`;
      ub.onclick = () => buyPetUpgrade();
      wrap.appendChild(ub);
    } else {
      const note = document.createElement('p');
      note.className = 'hint'; note.style.textAlign = 'center';
      note.textContent = `Your ${tier.name} blazes at full power — it cannot be harmed.`;
      wrap.appendChild(note);
    }
  }
  const offers = spellUpgrades(player.ownedSpells, floor.depth);
  if (!offers.length) { // append (not innerHTML) so the pet button above survives
    const p = document.createElement('p');
    p.className = 'hint'; p.style.textAlign = 'center';
    p.textContent = 'Nothing left to upgrade — bring me new spells from deeper down, and I will make them sing.';
    wrap.appendChild(p);
  }
  for (const o of offers) {
    const base = SPELLS[spellBaseId(o.to)];
    const lvl = spellLevel(o.to);
    const b = document.createElement('button');
    b.className = 'shop-item';
    const cant = player.amber < o.price;
    b.innerHTML = `<span><span class="si-title">${spellDisplayName(o.from)} → ${spellDisplayName(o.to)}</span><div class="si-desc">${base.desc} · Damage ×${SPELL_DMG_MUL[lvl - 1]}</div></span><span class="si-price${cant ? ' cant' : ''}">◈ ${o.price}</span>`;
    b.onclick = () => buyUpgrade(o);
    wrap.appendChild(b);
  }
  applyFrankFocus();
}
function updateFrankPad() { // gamepad: D-pad/stick nav + A buy, B/Back/Start close
  if (!frank) return;
  const pad = readPad(); if (!pad) return;
  const ay = pad.axes?.[1] || 0, ax = pad.axes?.[0] || 0;
  const dn = padBtn(pad, 13) || ay > 0.6 || padBtn(pad, 15) || ax > 0.6;
  const up = padBtn(pad, 12) || ay < -0.6 || padBtn(pad, 14) || ax < -0.6;
  const a = padBtn(pad, 0), back = padBtn(pad, 1) || padBtn(pad, 8) || padBtn(pad, 9);
  const now = { dn, up, a, back };
  // OpenFrank is triggered by A: eat that held press instead of buying.
  if (!frank.padPrev) { frank.padPrev = now; return; }
  if (dn && !frank.padPrev.dn) moveFrankFocus(1);
  if (up && !frank.padPrev.up) moveFrankFocus(-1);
  if (a && !frank.padPrev.a) activateFrankFocus();
  if (back && !frank.padPrev.back) closeFrank();
  frank.padPrev = now;
}

// ── Inventory: anytime menu, pauses the game ────────────────────────────────
let inventory = null;
function invButtons() { return [...document.querySelectorAll('#inventory-screen button')]; }
function applyInvFocus() {
  const btns = invButtons();
  if (inventory) inventory.focus = clamp(inventory.focus, 0, Math.max(0, btns.length - 1));
  btns.forEach((b, i) => b.classList.toggle('focused', !!inventory && i === inventory.focus));
}
function moveInvFocus(d) {
  if (!inventory) return;
  const btns = invButtons(); if (!btns.length) return;
  inventory.focus = (inventory.focus + d + btns.length) % btns.length;
  sfx.swap(); applyInvFocus();
  btns[inventory.focus]?.scrollIntoView({ block: 'nearest' });
}
function activateInvFocus() { invButtons()[inventory?.focus ?? 0]?.click(); }
function openInventory() {
  if (state !== 'play') return;
  state = 'inventory'; inventory = { focus: 0, padPrev: null };
  keys.clear(); latch.clear();
  $('inventory-screen').classList.remove('hidden');
  sfx.swap(); renderInventory();
}
function closeInventory() {
  if (state !== 'inventory') return;
  $('inventory-screen').classList.add('hidden');
  inventory = null; state = 'play';
  keys.clear(); latch.clear(); sfx.swap();
  primePlayInput();
}
on('btn-inv-close', closeInventory);
on('btn-inv', () => { if (state === 'play') openInventory(); else if (state === 'inventory') closeInventory(); });
function equipWand(i) {
  if (player.wandIndex !== i) {
    player.wandIndex = i;
    player.castCd = Math.max(player.castCd, 0.18);
    sfx.swap();
    if (state !== 'inventory') toast(`Wand: ${player.wands[i].name}`);
  }
  if (state === 'inventory') renderInventory();
}
function useConsumable(kind) {
  if (kind === 'heal') {
    if (player.potionsHeal <= 0) { toast('No heal potions — buy some at the shop.'); sfx.hit(); return; }
    if (player.hp >= player.maxHp) { toast('Already at full HP.'); return; }
    player.potionsHeal--; player.hp = Math.min(player.maxHp, player.hp + 45);
    addText(player.x, player.y - 16, '+45 HP', '#7ee08a'); sfx.potion();
  } else {
    if (player.potionsShield <= 0) { toast('No aegis draughts — buy some at the shop.'); sfx.hit(); return; }
    if (player.shield >= 80) { toast('Shield already full.'); return; }
    player.potionsShield--; player.shield = Math.min(80, player.shield + 40);
    addText(player.x, player.y - 16, '⛨ +40 shield', '#9be7ff'); sfx.potion();
  }
  renderInventory();
}
function renderInventory() {
  const p = player;
  $('inv-stats').innerHTML =
    `❤ ${Math.ceil(p.hp)}/${p.maxHp} · ◆ ${Math.floor(p.mana)}/${p.maxMana} mana · ▲ ${Math.round(p.fly)}% fly<br>` +
    `◈ ${p.amber} amber · Depth ${floor.depth} · ☠ ${runStats.kills} kills · 👑 ${runStats.bosses} bosses · 🧰 ${runStats.chests} chests<br>` +
    `${ARMOR_TIERS[p.armorTier].name} (${Math.round(ARMOR_TIERS[p.armorTier].dr * 100)}% reduction) · ${WEAPON_TIERS[p.weaponTier].name} (${WEAPON_TIERS[p.weaponTier].damage} dmg melee)${p.pet ? `<br>✦ ${petTier(p.petLevel).name} companion (Lv ${p.petLevel || 1}) — ${petTier(p.petLevel).blurb} · cannot be harmed` : ''}`;
  const wandsEl = $('inv-wands'); wandsEl.innerHTML = '';
  p.wands.forEach((w, i) => {
    const b = document.createElement('button');
    b.className = 'shop-item wand-card' + (i === p.wandIndex ? ' equipped' : '');
    b.innerHTML = `<span><span class="si-title">${i === p.wandIndex ? '▸ ' : ''}${i + 1}. ${w.name} <span style="color:${w.color}">(${w.rarity}${w.bossPower ? ' · boss power' : ''})</span></span><div class="si-desc">${describeWand(w)} · slots ${w.spells.length}/${w.slots}</div></span><span class="si-price">${i === p.wandIndex ? 'ACTIVE' : 'equip'}</span>`;
    b.onclick = () => equipWand(i);
    wandsEl.appendChild(b);
  });
  const active = p.wands[p.wandIndex];
  $('inv-active-note').innerHTML = `Active wand: <b>${active.name}</b> — click a spell to slot it in, click a slotted spell to remove it (${active.spells.length}/${active.slots} slots used)`;
  const owned = $('inv-spells'); owned.innerHTML = '';
  for (const sid of p.ownedSpells) {
    const chip = document.createElement('button');
    const baseId = spellBaseId(sid);
    const exact = active.spells.includes(sid);
    const byBase = active.spells.find(e2 => spellBaseId(e2) === baseId);
    chip.className = 'spell-chip' + (exact ? ' equipped' : '');
    chip.textContent = `${exact ? '✓ ' : ''}${spellDisplayName(sid)}${SPELLS[baseId].kind === 'modifier' ? ' (mod)' : ''}`;
    chip.title = SPELLS[baseId].desc;
    chip.onclick = () => {
      if (exact) {
        if (active.spells.length <= 1) { toast('A wand needs at least one spell.'); return; }
        active.spells = active.spells.filter(sp => sp !== sid);
      } else if (byBase) { toast(`A different level of ${spellDisplayName(byBase)} is slotted — remove it first to swap levels.`); sfx.hit(); return; }
      else {
        if (active.spells.length >= active.slots) { toast(`${active.name} has no free slots — remove a spell first.`); sfx.hit(); return; }
        active.spells.push(sid);
      }
      active.castIndex = 0; sfx.swap(); renderInventory();
    };
    owned.appendChild(chip);
  }
  const cons = $('inv-consumables'); cons.innerHTML = '';
  const hb = document.createElement('button');
  hb.className = 'spell-chip'; hb.textContent = `♥ Heal potion ×${p.potionsHeal} — use`;
  hb.onclick = () => useConsumable('heal'); cons.appendChild(hb);
  const sb = document.createElement('button');
  sb.className = 'spell-chip'; sb.textContent = `⛨ Aegis draught ×${p.potionsShield} — use`;
  sb.onclick = () => useConsumable('shield'); cons.appendChild(sb);
  applyInvFocus();
}
function updateInventoryPad() { // gamepad: D-pad/stick nav + A activate, Back/Start/+L1+L2 close
  if (!inventory) return;
  const pad = readPad(); if (!pad) return;
  const ay = pad.axes?.[1] || 0, ax = pad.axes?.[0] || 0;
  const next = padBtn(pad, 13) || padBtn(pad, 15) || ay > 0.6 || ax > 0.6;
  const prev = padBtn(pad, 12) || padBtn(pad, 14) || ay < -0.6 || ax < -0.6;
  const a = padBtn(pad, 0), back = padBtn(pad, 8) || padBtn(pad, 9) || (padBtn(pad, 4) && padBtn(pad, 6));
  const now = { next, prev, a, back };
  if (!inventory.padPrev) { inventory.padPrev = now; return; } // eat held button from opening
  if (next && !inventory.padPrev.next) moveInvFocus(1);
  if (prev && !inventory.padPrev.prev) moveInvFocus(-1);
  if (a && !inventory.padPrev.a) activateInvFocus();
  if (back && !inventory.padPrev.back) closeInventory();
  inventory.padPrev = now;
}

// ── Character select: pick your mage at the start of a run ──────────────────
function drawMagePortrait(cv, mg) {
  const c = cv.getContext('2d');
  c.clearRect(0, 0, cv.width, cv.height);
  c.save(); c.translate(cv.width / 2, cv.height - 6);
  c.fillStyle = mg.cloak;
  c.beginPath(); c.moveTo(-24, 0); c.lineTo(-19, -46); c.quadraticCurveTo(0, -58, 19, -46); c.lineTo(24, 0); c.quadraticCurveTo(0, 6, -24, 0); c.fill();
  c.fillStyle = mg.cloakLight; c.globalAlpha = .5;
  c.beginPath(); c.moveTo(-19, 0); c.lineTo(-8, -48); c.lineTo(0, 0); c.closePath(); c.fill(); c.globalAlpha = 1;
  c.fillStyle = '#e05252'; c.fillRect(-13, -44, 26, 5); c.fillRect(-24, -40, 10, 4); // scarf
  c.fillStyle = '#170b2a'; c.beginPath(); c.ellipse(0, -52, 11, 12, 0, 0, 7); c.fill();
  c.fillStyle = '#ffd166'; c.beginPath(); c.arc(-4, -52, 2, 0, 7); c.arc(4, -52, 2, 0, 7); c.fill();
  c.fillStyle = mg.hat; c.beginPath(); c.ellipse(0, -62, 20, 5, 0, 0, 7); c.fill();
  c.fillStyle = mg.hatTip; c.beginPath(); c.moveTo(-9, -62); c.lineTo(4, -84); c.lineTo(12, -62); c.closePath(); c.fill();
  c.fillStyle = mg.accent; c.fillRect(-9, -66, 21, 4);
  c.strokeStyle = '#8a5a2b'; c.lineWidth = 4; c.beginPath(); c.moveTo(10, -34); c.lineTo(27, -51); c.stroke();
  c.fillStyle = mg.accent; c.beginPath(); c.arc(28, -53, 4.5, 0, 7); c.fill();
  c.fillRect(-3, -16, 6, 5);
  c.restore();
}
function applySelectFocus() {
  [...$('mage-cards').children].forEach((el, i) => el.classList.toggle('focused', i === selectState.focus));
}
function renderSelect() {
  const wrap = $('mage-cards'); wrap.innerHTML = '';
  MAGES.forEach((mg, i) => {
    const card = document.createElement('button');
    card.className = 'mage-card' + (i === selectState.focus ? ' focused' : '');
    card.innerHTML = `<canvas width="72" height="96"></canvas><div class="mage-name">${mg.name}</div><div class="mage-title">${mg.title}</div><div class="mage-blurb">${mg.blurb}</div><div class="mage-trait">✦ ${mg.trait}</div><div class="mage-wand">Starts with ${SPELLS[mg.startSpell].name} Wand</div>`;
    card.onclick = () => startRun(mg.id);
    card.onmouseenter = () => { selectState.focus = i; applySelectFocus(); };
    wrap.appendChild(card);
    drawMagePortrait(card.querySelector('canvas'), mg);
  });
}
function moveSelectFocus(dx, dy) {
  const cols = window.innerWidth <= 640 ? 2 : 4;
  selectState.focus = clamp(selectState.focus + dx + dy * cols, 0, MAGES.length - 1);
  sfx.swap(); applySelectFocus();
  $('mage-cards')?.children[selectState.focus]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function openSelect() {
  if (state !== 'title' && state !== 'dead') return;
  state = 'select';
  $('title-screen').classList.add('hidden');
  $('death-screen').classList.add('hidden');
  $('select-screen').classList.remove('hidden');
  selectState.focus = Math.max(0, MAGES.findIndex(m => m.id === lastMageId));
  selectState.padPrev = null;
  keys.clear(); latch.clear();
  sfx.swap(); renderSelect();
}
function closeSelect() {
  if (state !== 'select') return;
  $('select-screen').classList.add('hidden');
  $('title-screen').classList.remove('hidden');
  state = 'title';
  keys.clear(); latch.clear(); sfx.swap();
}
on('btn-select-back', closeSelect);
function updateSelectPad() {
  const pad = readPad(); if (!pad) return;
  const ax = pad.axes?.[0] || 0, ay = pad.axes?.[1] || 0;
  const dn = padBtn(pad, 13) || ay > 0.6, up = padBtn(pad, 12) || ay < -0.6;
  const lf = padBtn(pad, 14) || ax < -0.6, rt = padBtn(pad, 15) || ax > 0.6;
  const a = padBtn(pad, 0), b = padBtn(pad, 1) || padBtn(pad, 8);
  const now = { dn, up, lf, rt, a, b };
  if (!selectState.padPrev) { selectState.padPrev = now; return; } // A opened select; require release
  if (dn && !selectState.padPrev.dn) moveSelectFocus(0, 1);
  if (up && !selectState.padPrev.up) moveSelectFocus(0, -1);
  if (lf && !selectState.padPrev.lf) moveSelectFocus(-1, 0);
  if (rt && !selectState.padPrev.rt) moveSelectFocus(1, 0);
  if (a && !selectState.padPrev.a) startRun(MAGES[selectState.focus].id);
  if (b && !selectState.padPrev.b) closeSelect();
  selectState.padPrev = now;
}

// ── Flow: start / pause / death ─────────────────────────────────────────────
let backGuardArmed = false;
function armBackGuard() {
  // Keep Android Chrome's back navigation from leaving mid-run if a
  // controller/system button emits Back; trap the first Back as pause/close.
  if (backGuardArmed) return;
  try { history.pushState({ ...(history.state || {}), dfBackGuard: true }, '', location.href); backGuardArmed = true; } catch {}
}
window.addEventListener('popstate', () => {
  if (state === 'play' || state === 'inventory' || state === 'frank' || state === 'pause') {
    try { history.pushState({ ...(history.state || {}), dfBackGuard: true }, '', location.href); } catch {}
    if (state === 'inventory') closeInventory();
    else if (state === 'frank') closeFrank();
    else if (state === 'pause') pauseGame(false);
    else pauseGame(true);
  }
});
function startRun(mageId = lastMageId) {
  unlockAudio();
  lastMageId = mageId;
  player = freshPlayer(mageId); runStats = newRunStats(); groundLoot = []; pet = null;
  loadFloor(1);
  state = 'play';
  armBackGuard();
  $('title-screen').classList.add('hidden');
  $('select-screen').classList.add('hidden');
  $('death-screen').classList.add('hidden');
  $('pause-screen').classList.add('hidden');
  $('shop-screen').classList.add('hidden');
  $('hud').classList.remove('hidden');
  primePlayInput();
  toast('Descend! ▼ Reach the portal at the bottom. CAST (R2 / RT / mouse) fires your wand.');
}
let pauseMenu = null;
function pauseButtons() { return [$('btn-resume'), $('btn-quit')].filter(Boolean); }
function applyPauseFocus() {
  if (!pauseMenu) return;
  const btns = pauseButtons();
  pauseMenu.focus = clamp(pauseMenu.focus, 0, Math.max(0, btns.length - 1));
  btns.forEach((b, i) => b.classList.toggle('focused', i === pauseMenu.focus));
}
function activatePauseFocus() { pauseButtons()[pauseMenu?.focus ?? 0]?.click(); }
function pauseGame(on) {
  if (on && state === 'play') {
    state = 'pause'; pauseMenu = { focus: 0, padPrev: null };
    $('pause-screen').classList.remove('hidden');
    $('pause-stats').textContent = `Depth ${floor.depth} · ☠ ${runStats.kills} · ◈ ${player.amber} amber`;
    applyPauseFocus();
  } else if (!on && state === 'pause') {
    state = 'play'; pauseMenu = null;
    $('pause-screen').classList.add('hidden');
    primePlayInput();
  }
}
function updatePausePad() { // gamepad: D-pad/stick select, A confirm, B/Start/Select resume
  if (!pauseMenu) return;
  const pad = readPad(); if (!pad) return;
  const ax = pad.axes?.[0] || 0, ay = pad.axes?.[1] || 0;
  const next = padBtn(pad, 13) || padBtn(pad, 15) || ay > 0.6 || ax > 0.6;
  const prev = padBtn(pad, 12) || padBtn(pad, 14) || ay < -0.6 || ax < -0.6;
  const a = padBtn(pad, 0), b = padBtn(pad, 1) || padBtn(pad, 8) || padBtn(pad, 9);
  const now = { next, prev, a, b };
  if (!pauseMenu.padPrev) { pauseMenu.padPrev = now; return; } // Start/combo is still held
  if (next && !pauseMenu.padPrev.next) { pauseMenu.focus = (pauseMenu.focus + 1) % 2; sfx.swap(); applyPauseFocus(); }
  if (prev && !pauseMenu.padPrev.prev) { pauseMenu.focus = (pauseMenu.focus + 1) % 2; sfx.swap(); applyPauseFocus(); }
  if (a && !pauseMenu.padPrev.a) activatePauseFocus();
  if (b && !pauseMenu.padPrev.b) pauseGame(false);
  pauseMenu.padPrev = now;
}
function die() {
  state = 'dead'; sfx.die(); padPrev.menuA = true; // don't let a held jump button skip the death screen
  burst(player.x+13, player.y+19, 40, '#ff5a6e', 380, .9, 4);
  let best = 0;
  try { best = +(localStorage.getItem('ambernicBest') || 0); if (floor.depth > best) { localStorage.setItem('ambernicBest', floor.depth); best = floor.depth; } } catch {}
  const secs = Math.round((performance.now() - runStats.startedAt) / 1000);
  $('death-stats').innerHTML = `You reached <b>Depth ${floor.depth}</b> · ☠ ${runStats.kills} kills · ✦ ${runStats.chests} chests<br>👑 ${runStats.bosses} bosses slain · ◈ ${runStats.amberFound} amber found · ${Math.floor(secs/60)}:${String(secs%60).padStart(2,'0')}<br><span class="amber-txt">Best depth: ${best}</span>`;
  setTimeout(() => { if (state === 'dead') $('death-screen').classList.remove('hidden'); }, 700);
  $('hud').classList.add('hidden');
}
on('btn-start', openSelect);
on('btn-retry', openSelect);
on('btn-pause', () => state === 'pause' ? pauseGame(false) : pauseGame(true));
on('btn-resume', () => pauseGame(false));
on('btn-quit', () => { $('pause-screen').classList.add('hidden'); $('hud').classList.add('hidden'); $('title-screen').classList.remove('hidden'); state = 'title'; pauseMenu = null; padPrev.menuA = true; player = freshPlayer(); runStats = newRunStats(); loadFloor(1); showBest(); });
let muted = false;
function toggleMute() { muted = !muted; setMuted(muted); $('btn-mute').textContent = muted ? '✕' : '♪'; }
on('btn-mute', toggleMute);
function showBest() {
  let best = 0; try { best = +(localStorage.getItem('ambernicBest') || 0); } catch {}
  $('best-line').textContent = best > 0 ? `🏆 Deepest descent so far: Depth ${best}` : '';
}
// Start / retry with keyboard or gamepad A on menus
window.addEventListener('keydown', e => {
  if ((state === 'title' || state === 'dead') && (e.code === 'Enter' || e.code === 'Space')) {
    if (!$('death-screen').classList.contains('hidden') || state === 'title') openSelect();
  }
});
setInterval(() => { // gamepad confirm on title/death screens
  if (state === 'title' || state === 'dead') {
    const a = padBtn(readPad(), 0);
    if (a && !padPrev.menuA && (state === 'title' || !$('death-screen').classList.contains('hidden'))) openSelect();
    padPrev.menuA = a;
  }
}, 120);

// Toast / HUD
let toastTimer = null;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}
function updateHUD() {
  $('hp-fill').style.width = clamp(player.hp / player.maxHp * 100, 0, 100) + '%';
  $('hp-text').textContent = `${Math.ceil(player.hp)} / ${player.maxHp}`;
  $('mana-fill').style.width = clamp(player.mana / player.maxMana * 100, 0, 100) + '%';
  $('mana-text').textContent = `${Math.floor(player.mana)} mana`;
  $('fly-fill').style.width = clamp(player.fly / (player.flyMax || 100) * 100, 0, 100) + '%';
  $('shield-row').classList.toggle('hidden', player.shield <= 0);
  $('shield-fill').style.width = clamp(player.shield / 80 * 100, 0, 100) + '%';
  $('amber').textContent = `◈ ${player.amber} Amber`;
  $('depth-label').textContent = `Depth ${floor.depth}`;
  const w = player.wands[player.wandIndex];
  $('wand-info').innerHTML = player.wands.map((ww, i) =>
    `<span class="${i === player.wandIndex ? '' : 'slot-off'}">${i === player.wandIndex ? '▸' : '·'} ${ww.name} <span style="color:${ww.color}">[${ww.spells.map(s => spellDisplayName(s)).join(' + ')}]</span></span>`).join('<br>');
  $('potion-info').textContent = `♥ heal ×${player.potionsHeal} · ⛨ ×${player.potionsShield} · ${ARMOR_TIERS[player.armorTier].name} · ${WEAPON_TIERS[player.weaponTier].name}`;
  const bb = $('boss-bar');
  if (bossAlive() && boss.awake) {
    bb.classList.remove('hidden');
    $('boss-name').textContent = `👑 ${boss.name} — ${boss.title}`;
    $('boss-fill').style.width = clamp(boss.hp / boss.maxHp * 100, 0, 100) + '%';
  } else bb.classList.add('hidden');
  const prog = clamp(player.y / Math.max(1, floor.portal.y + floor.height - floor.portal.y), 0, 1);
  $('progress-fill').style.width = (clamp(player.y / floor.height, 0, 1) * 100) + '%';
  const pr = currentPrompt();
  const pel = $('prompt');
  if (pr && state === 'play') { pel.textContent = pr; pel.classList.remove('hidden'); } else pel.classList.add('hidden');
}

// ── Rendering ───────────────────────────────────────────────────────────────
function drawBackground() {
  const pal = paletteForDepth(floor.depth);
  const g = ctx.createLinearGradient(0, 0, 0, VH);
  g.addColorStop(0, pal.top); g.addColorStop(1, pal.mid);
  ctx.fillStyle = g; ctx.fillRect(0, 0, VW, VH);
  // parallax stalactite silhouettes (two layers, seeded by index)
  for (const [par, alpha, col, spacing] of [[0.35, 0.5, pal.far, 130], [0.6, 0.75, pal.far, 210]]) {
    ctx.globalAlpha = alpha; ctx.fillStyle = col;
    const off = cam.x * par, startI = Math.floor(off / spacing) - 1, count = Math.ceil(viewW() / spacing) + 3;
    for (let i = startI; i < startI + count; i++) {
      const hsh = mulberry32(i * 7919 + floor.depth * 131)();
      const x = i * spacing - off, h = 60 + hsh * 190;
      ctx.beginPath(); ctx.moveTo(x, -10); ctx.lineTo(x + spacing * 0.75, -10); ctx.lineTo(x + spacing * (0.3 + hsh * 0.3), h); ctx.closePath(); ctx.fill();
    }
  }
  // distant cave pillars hanging from far above + drifting rock dust
  ctx.globalAlpha = 0.32; ctx.fillStyle = pal.far;
  {
    const spacing = 380, off = cam.x * 0.5, startI = Math.floor(off / spacing) - 1, count = Math.ceil(viewW() / spacing) + 3;
    for (let i = startI; i < startI + count; i++) {
      const h1 = mulberry32(i * 31 + floor.depth * 7)(), h2 = mulberry32(i * 57 + floor.depth * 13)();
      const x = i * spacing - off, wdt = 44 + h1 * 84, len = VH * (0.22 + h2 * 0.42);
      ctx.fillRect(x, -6, wdt, len);
      ctx.beginPath(); ctx.moveTo(x, len - 6); ctx.lineTo(x + wdt, len - 6); ctx.lineTo(x + wdt * (0.35 + h1 * 0.3), len + 34 + h2 * 40); ctx.closePath(); ctx.fill();
    }
  }
  ctx.globalAlpha = 0.16; ctx.fillStyle = '#e9dcff';
  {
    const spacing = 54, ox = cam.x * 0.45, oy = cam.y * 0.45;
    const sx = Math.floor(ox / spacing) - 1, sy = Math.floor(oy / spacing) - 1;
    const nx = Math.ceil(viewW() / spacing) + 3, ny = Math.ceil(viewH() / spacing) + 3;
    for (let i = sx; i < sx + nx; i++) for (let j = sy; j < sy + ny; j++) {
      const h = mulberry32(i * 101 + j * 1009)();
      if (h < 0.45) continue;
      ctx.fillRect(i * spacing - ox + h * 30, j * spacing - oy + h * 22, 3, 3);
    }
  }
  ctx.globalAlpha = 1;
}
function drawPlatforms() {
  const pal = paletteForDepth(floor.depth);
  for (const p of floor.platforms) {
    if (p.x + p.w < cam.x - 40 || p.x > cam.x + viewW() + 40) continue;
    if (p.type === 'counter') continue; // drawn in drawShopScene, over the keeper's legs
    const isWall = p.type === 'wallL' || p.type === 'wallR' || p.type === 'wallC';
    ctx.fillStyle = p.type === 'pedestal' ? '#6b4a2a' : pal.rock;
    ctx.fillRect(p.x, p.y, p.w, p.h);
    if (isWall || p.type === 'bottom') { ctx.fillStyle = isWall ? 'rgba(0,0,0,.34)' : 'rgba(0,0,0,.18)'; ctx.fillRect(p.x, p.y, p.w, p.h); } // walls/floor sit deeper in shadow
    // top surface catches light only where air is above (segments stacked under another are covered)
    const covered = floor.platforms.some(o => o !== p && Math.abs(o.y + o.h - p.y) <= 2 && o.x < p.x + p.w && o.x + o.w > p.x);
    if (!covered) { ctx.fillStyle = p.type === 'pedestal' ? '#a5763f' : pal.rockTop; ctx.fillRect(p.x, p.y, p.w, 6); ctx.fillStyle = 'rgba(255,255,255,.20)'; ctx.fillRect(p.x, p.y, p.w, 2); }
    // cave-wall dressing: strata bands + lit inner face where the wall meets open air
    if (isWall) {
      ctx.fillStyle = 'rgba(0,0,0,.20)';
      for (let sy2 = p.y + 26; sy2 < p.y + p.h - 8; sy2 += 26) ctx.fillRect(p.x, sy2, p.w, 3);
      ctx.fillStyle = pal.rockTop; ctx.globalAlpha = 0.65;
      if (p.type === 'wallL') ctx.fillRect(p.x + p.w - 5, p.y, 5, p.h); else ctx.fillRect(p.x, p.y, 5, p.h);
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = 'rgba(0,0,0,.28)';
    const n = Math.floor(p.w / 90);
    for (let i = 0; i < n; i++) { const hsh = mulberry32(p.x * 3 + p.y + i * 97)(); ctx.fillRect(p.x + 14 + i * 90 + hsh * 30, p.y + 13, 18 + hsh * 22, 4); }
    // pixel-art tiles: seams every 16px, speckled stone pixels, dark base row
    if (!isWall) { ctx.fillStyle = 'rgba(0,0,0,.22)'; for (let tx = p.x + 14; tx < p.x + p.w - 6; tx += 16) ctx.fillRect(tx, p.y + 7, 2, Math.min(11, p.h - 7)); }
    const speck = Math.min(70, Math.floor((p.w * p.h) / 1700));
    for (let i = 0; i < speck; i++) {
      const h1 = mulberry32(p.x * 11 + p.y * 5 + i * 57)(), h2 = mulberry32(p.x * 3 + i * 91 + p.y)();
      ctx.fillStyle = h1 > 0.5 ? pal.rockTop : 'rgba(0,0,0,.4)'; ctx.globalAlpha = 0.55;
      ctx.fillRect(p.x + 6 + h1 * Math.max(4, p.w - 12), p.y + 9 + h2 * Math.max(4, p.h - 18), 5, 4);
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fillRect(p.x, p.y + p.h - 5, p.w, 5);
    // glowing crystal cluster growing off some platforms
    const ch = mulberry32(p.x * 7 + p.y * 13)();
    if (ch > 0.52 - Math.min(0.3, floor.depth * 0.02) && !isWall && p.type !== 'bottom' && p.w > 150) {
      const cxp = p.x + 24 + ch * (p.w - 48);
      const cols = ['#5eead4', '#c9a7ff', '#8be9ff', '#ffb84d'];
      const col = cols[Math.floor(mulberry32(p.x + p.y)() * 4)];
      const pulse = 0.75 + Math.sin(time * 2.5 + cxp) * 0.25;
      ctx.globalAlpha = pulse; ctx.fillStyle = col;
      for (const [dx, hh, ww] of [[-7, 11, 6], [0, 18, 8], [8, 13, 6]]) {
        ctx.beginPath(); ctx.moveTo(cxp + dx - ww / 2, p.y); ctx.lineTo(cxp + dx, p.y - hh); ctx.lineTo(cxp + dx + ww / 2, p.y); ctx.closePath(); ctx.fill();
      }
      ctx.fillStyle = '#ffffff'; ctx.fillRect(cxp - 1, p.y - 20, 3, 3);
      ctx.globalAlpha = 1;
    }
    // tiny crystal shards sparkle along ridge chunks (denser deeper down)
    if ((p.type === 'ridge' || p.type === 'bottom') && !covered) {
      const sh = mulberry32(p.x * 13 + p.y * 17)();
      if (sh > 0.8 - Math.min(0.3, floor.depth * 0.02)) {
        const cols2 = ['#5eead4', '#c9a7ff', '#8be9ff', '#ffb84d'];
        ctx.fillStyle = cols2[Math.floor(mulberry32(p.x + p.y * 3)() * 4)];
        ctx.globalAlpha = 0.7 + Math.sin(time * 3 + p.x) * 0.3;
        const cx2 = p.x + p.w / 2, hh2 = 7 + sh * 8;
        ctx.beginPath(); ctx.moveTo(cx2 - 4, p.y); ctx.lineTo(cx2, p.y - hh2); ctx.lineTo(cx2 + 4, p.y); ctx.closePath(); ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    // decorative stalactite teeth hanging from the flat cave roof (visual only)
    if (p.type === 'wallC') {
      ctx.fillStyle = pal.rock;
      for (let tx = p.x + 10; tx < p.x + p.w - 20; tx += 64) {
        const th = 14 + mulberry32(tx * 3 + floor.depth)() * 30;
        ctx.beginPath(); ctx.moveTo(tx, p.y + p.h); ctx.lineTo(tx + 22, p.y + p.h); ctx.lineTo(tx + 11, p.y + p.h + th); ctx.closePath(); ctx.fill();
      }
    }
  }
  if (floor.spawnMeta && !floor.isShop) { const sm = floor.spawnMeta; screenTexts.push({ wx: sm.slopeFrom.x + 36, wy: sm.slopeFrom.y - 10, txt: '▼ DESCEND ▼', size: 12, color: '#ffd166', bold: true, align: 'left' }); }
  drawLiquids();
  // torches
  for (const t of floor.torches) {
    if (t.x < cam.x - 30 || t.x > cam.x + viewW() + 30) continue;
    const fl = 0.75 + Math.sin(time * 11 + t.x) * 0.2;
    const g = ctx.createRadialGradient(t.x, t.y + 16, 2, t.x, t.y + 16, 90 * fl);
    g.addColorStop(0, 'rgba(255,190,90,.5)'); g.addColorStop(1, 'rgba(255,150,50,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(t.x, t.y + 16, 90 * fl, 0, 7); ctx.fill();
    ctx.fillStyle = '#6b4a2a'; ctx.fillRect(t.x - 2, t.y + 12, 4, 18);
    ctx.fillStyle = '#ffca6a'; ctx.beginPath(); ctx.ellipse(t.x, t.y + 9, 4.5 * fl, 8 * fl, 0, 0, 7); ctx.fill();
  }
  // chests
  for (const c of floor.chests) {
    if (c.x + c.w < cam.x || c.x > cam.x + viewW()) continue;
    ctx.fillStyle = c.opened ? '#5a4632' : '#8a5a2b'; ctx.fillRect(c.x, c.y + 12, c.w, c.h - 12);
    ctx.fillStyle = c.opened ? '#4a3a28' : '#a76f35'; ctx.fillRect(c.x, c.y, c.w, 14);
    ctx.fillStyle = '#ffd166'; ctx.fillRect(c.x + c.w/2 - 4, c.y + 12, 8, 11);
    if (!c.opened && Math.sin(time * 3 + c.x) > 0.55) { ctx.fillStyle = 'rgba(255,209,102,.85)'; ctx.font = '14px monospace'; ctx.fillText('✦', c.x + 16, c.y - 8); }
  }
  // portal
  const po = floor.portal;
  if (!(po.x + po.w < cam.x || po.x > cam.x + viewW())) {
    const cx = po.x + po.w/2, cy = po.y + po.h/2;
    const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, 110);
    g.addColorStop(0, 'rgba(201,167,255,.55)'); g.addColorStop(1, 'rgba(140,90,255,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, 110, 0, 7); ctx.fill();
    for (let i = 0; i < 3; i++) {
      ctx.strokeStyle = ['#c9a7ff','#8be9ff','#ffb84d'][i]; ctx.lineWidth = 3; ctx.globalAlpha = 0.85 - i * 0.2;
      ctx.beginPath(); ctx.ellipse(cx, cy, 22 + i * 9 + Math.sin(time * 3 + i) * 3, 34 + i * 11, Math.sin(time + i) * 0.16, 0, 7); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    screenTexts.push({ wx: cx, wy: po.y - 14, txt: floor.isShop ? '« ARRIVAL' : 'SHOP ↓', size: 13, color: '#e9dcff', bold: true });
  }
}
function drawShopScene() {
  if (!floor.isShop) return;
  const k = floor.keeper;
  // wall shelves stacked with bottled goods (decor)
  ctx.fillStyle = '#6b4a2a';
  for (const [sx, sy] of [[96, 300], [96, 432], [1320, 300], [1320, 432]]) {
    ctx.fillRect(sx, sy, 184, 8);
    const cols = ['#7ee08a', '#5ec8ff', '#ff7b3d', '#c9a7ff', '#ffd166'];
    for (let i = 0; i < 6; i++) {
      const bh = 16 + ((i * 7 + sy) % 3) * 4;
      ctx.fillStyle = cols[(i + Math.floor(sx / 100)) % 5];
      ctx.fillRect(sx + 12 + i * 30, sy - bh, 10, bh);
      ctx.fillStyle = '#2b1c47'; ctx.fillRect(sx + 15 + i * 30, sy - bh - 5, 4, 5);
    }
    ctx.fillStyle = '#6b4a2a';
  }
  // descend shaft at the right end: dark hole, falling chevrons, sign
  const sh = floor.shaft;
  ctx.fillStyle = '#05030a'; ctx.fillRect(sh.x, sh.y + 34, sh.w, 630 - (sh.y + 34));
  ctx.strokeStyle = '#c9a7ff'; ctx.lineWidth = 3; ctx.globalAlpha = .8;
  ctx.strokeRect(sh.x, sh.y + 34, sh.w, 630 - (sh.y + 34));
  ctx.globalAlpha = 1; ctx.fillStyle = '#c9a7ff';
  for (let i = 0; i < 3; i++) {
    const cy2 = sh.y + 40 + ((time * 46 + i * 20) % 44);
    ctx.beginPath(); ctx.moveTo(sh.x + 14, cy2); ctx.lineTo(sh.x + sh.w / 2, cy2 + 12); ctx.lineTo(sh.x + sh.w - 14, cy2); ctx.lineTo(sh.x + sh.w - 14, cy2 + 5); ctx.lineTo(sh.x + sh.w / 2, cy2 + 17); ctx.lineTo(sh.x + 14, cy2 + 5); ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = '#6b4a2a'; ctx.fillRect(sh.x - 26, sh.y - 30, sh.w + 52, 26);
  screenTexts.push({ wx: sh.x + sh.w / 2, wy: sh.y - 12, txt: 'DESCEND ▼', size: 13, color: '#ffe1a8', bold: true });

  // Frank the keeper — torso/head/hat above the counter line (legs hidden behind it)
  const bob = Math.sin(time * 2) * 1.5;
  const cTop = (floor.platforms.find(p2 => p2.type === 'counter')?.y ?? 560);
  ctx.save(); ctx.translate(k.x, cTop + 4 + bob);
  ctx.fillStyle = '#6e3b2a'; // rusty robe torso
  ctx.beginPath(); ctx.moveTo(-18, 4); ctx.lineTo(-13, -34); ctx.lineTo(13, -34); ctx.lineTo(18, 4); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#8a5540'; ctx.fillRect(-13, -30, 26, 30);
  ctx.fillStyle = '#e8b98a'; ctx.beginPath(); ctx.arc(0, -46, 11, 0, 7); ctx.fill(); // head
  ctx.fillStyle = '#ddd6c8'; ctx.beginPath(); ctx.moveTo(-8, -40); ctx.lineTo(8, -40); ctx.lineTo(0, -22); ctx.closePath(); ctx.fill(); // beard
  ctx.fillStyle = '#120c1e'; ctx.beginPath(); ctx.arc(-4, -48, 1.8, 0, 7); ctx.arc(4, -48, 1.8, 0, 7); ctx.fill(); // eyes
  ctx.fillStyle = '#ffb84d'; ctx.fillRect(-12, -58, 24, 5); // hat band
  ctx.fillStyle = '#5a3d99'; ctx.beginPath(); ctx.moveTo(-10, -58); ctx.lineTo(2, -76); ctx.lineTo(10, -58); ctx.closePath(); ctx.fill(); // hat
  ctx.strokeStyle = '#e8b98a'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(11, -28); ctx.lineTo(21, -16); ctx.stroke(); // arm
  ctx.strokeStyle = '#8a5a2b'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(21, -16); ctx.lineTo(29, -30); ctx.stroke(); // her wand
  ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(30, -32, 3 + Math.sin(time * 5) * .8, 0, 7); ctx.fill();
  ctx.restore();
  screenTexts.push({ wx: k.x, wy: cTop - 86 + bob, txt: 'Frank the Keeper', size: 20, color: '#ffe1a8', bold: true });
  if (nearKeeper()) screenTexts.push({ wx: k.x, wy: cTop - 102 + bob + Math.sin(time * 5) * 2, txt: '▼', size: 16, color: '#ffd166', bold: true });

  // counter front
  const c = floor.platforms.find(p2 => p2.type === 'counter');
  if (c) {
    ctx.fillStyle = '#7a5230'; ctx.fillRect(c.x, c.y, c.w, c.h);
    ctx.fillStyle = '#a5763f'; ctx.fillRect(c.x - 4, c.y, c.w + 8, 10);
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    for (let px = c.x + 52; px < c.x + c.w - 10; px += 55) ctx.fillRect(px, c.y + 14, 4, c.h - 20);
    ctx.fillStyle = '#4a3521'; ctx.fillRect(c.x + c.w / 2 - 46, c.y + 26, 92, 24);
    screenTexts.push({ wx: c.x + c.w / 2, wy: c.y + 43, txt: '◈ SHOP', size: 14, color: '#ffb84d', bold: true });
  }

  // wares displayed on their pedestals
  const near = nearShopItem();
  for (const e of floor.shopItems) {
    const it = e.item, topY = e.y;
    ctx.textAlign = 'center';
    if (it.sold) {
      ctx.globalAlpha = .45;
      ctx.fillStyle = '#8a94a6'; ctx.save(); ctx.translate(e.x, topY - 26); ctx.rotate(Math.PI / 4); ctx.fillRect(-8, -8, 16, 16); ctx.restore();
      screenTexts.push({ wx: e.x, wy: topY - 44, txt: 'SOLD', size: 15, color: '#ff8a97', bold: true });
      ctx.globalAlpha = 1;
    } else {
      drawItemIcon(it, e.x, topY - 26);
      if (near === e) screenTexts.push({ wx: e.x, wy: topY - 54, txt: it.title, size: 20, color: '#f2e9d8', bold: true }); // name for the item you're at (prompt bar has details too)
      screenTexts.push({ wx: e.x, wy: topY + 24, txt: '◈ ' + it.price, size: 17, color: near === e ? '#ffe1a8' : '#ffb84d', bold: true });
    }
    if (near === e) {
      ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 2; ctx.globalAlpha = .6 + Math.sin(time * 6) * .3;
      ctx.beginPath(); ctx.arc(e.x, topY - 26, 24 + Math.sin(time * 5) * 2, 0, 7); ctx.stroke(); ctx.globalAlpha = 1;
      screenTexts.push({ wx: e.x, wy: topY - 72 + Math.sin(time * 5) * 2, txt: '▼', size: 16, color: '#ffd166', bold: true });
    }
    ctx.textAlign = 'left';
  }
}
function drawItemIcon(it, cx, cy) {
  ctx.save(); ctx.translate(cx, cy);
  if (it.kind === 'armor') {
    ctx.fillStyle = '#9fb4c8'; ctx.beginPath(); ctx.moveTo(0, -14); ctx.lineTo(12, -10); ctx.lineTo(12, 4); ctx.quadraticCurveTo(12, 12, 0, 16); ctx.quadraticCurveTo(-12, 12, -12, 4); ctx.lineTo(-12, -10); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffb84d'; ctx.fillRect(-2, -8, 4, 14); ctx.fillRect(-7, -3, 14, 4);
  } else if (it.kind === 'weapon') {
    ctx.rotate(-0.7); ctx.fillStyle = '#dfe9f2'; ctx.fillRect(-3, -18, 6, 28); ctx.fillStyle = '#ffb84d'; ctx.fillRect(-9, 8, 18, 5); ctx.fillStyle = '#6b4a2a'; ctx.fillRect(-2, 13, 4, 10);
  } else if (it.kind === 'wand') {
    ctx.rotate(0.6); ctx.strokeStyle = '#8a5a2b'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(-4, 14); ctx.lineTo(4, -14); ctx.stroke();
    ctx.fillStyle = it.wand.color; ctx.beginPath(); ctx.arc(5, -16 - Math.sin(time * 4) * 1.5, 5, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(5, -16, 2, 0, 7); ctx.fill();
  } else if (it.kind === 'potion-heal' || it.kind === 'potion-shield') {
    ctx.fillStyle = it.kind === 'potion-heal' ? '#7ee08a' : '#5ec8ff';
    ctx.fillRect(-7, -6, 14, 17); ctx.fillRect(-3, -13, 6, 8);
    ctx.fillStyle = '#fff'; ctx.fillRect(-1, -2, 2, 9);
    if (it.kind === 'potion-shield') ctx.fillRect(-4, 1, 8, 2);
  } else if (it.kind === 'spell') {
    const col = SPELLS[spellBaseId(it.spell)]?.color || '#c9a7ff';
    ctx.fillStyle = col; ctx.fillRect(-11, -13, 22, 26);
    ctx.fillStyle = '#f2e9d8'; ctx.fillRect(-8, -9, 16, 18);
    ctx.fillStyle = col; ctx.font = 'bold 13px serif'; ctx.textAlign = 'center'; ctx.fillText('✦', 0, 4); ctx.textAlign = 'left';
  } else if (it.kind === 'pet') { // mini Sparkwisp
    const bob2 = Math.sin(time * 3) * 2; ctx.translate(0, bob2);
    ctx.fillStyle = '#ffb84d'; ctx.beginPath(); ctx.moveTo(-8, 6); ctx.quadraticCurveTo(-18, 0, -20, -8); ctx.quadraticCurveTo(-10, -4, -7, 1); ctx.closePath(); ctx.fill();
    const pg = ctx.createRadialGradient(0, -2, 2, 0, 0, 15);
    pg.addColorStop(0, '#fff6dd'); pg.addColorStop(.55, '#ffd166'); pg.addColorStop(1, '#ff8c2e');
    ctx.fillStyle = pg; ctx.beginPath(); ctx.ellipse(0, 0, 12, 10.5, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#ffb84d';
    for (const sgn of [-1, 1]) { ctx.beginPath(); ctx.moveTo(sgn * 7, -7); ctx.lineTo(sgn * 10, -16); ctx.lineTo(sgn * 2, -10); ctx.closePath(); ctx.fill(); }
    ctx.fillStyle = '#231300'; ctx.beginPath(); ctx.arc(-3.5, -1, 1.7, 0, 7); ctx.arc(3.5, -1, 1.7, 0, 7); ctx.fill();
  } else { // shrine of rest
    ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(0, 0, 13, 0, 7); ctx.fill();
    ctx.fillStyle = '#c22e0e'; ctx.fillRect(-2, -8, 4, 16); ctx.fillRect(-8, -2, 16, 4);
  }
  ctx.restore();
}

function drawPickups() {
  for (const p of pickups) {
    if (p.x < cam.x - 20 || p.x > cam.x + viewW() + 20) continue;
    const bob = Math.sin(p.t * 5) * 3;
    if (p.kind === 'amber') {
      ctx.fillStyle = '#ffb84d'; ctx.save(); ctx.translate(p.x, p.y + bob); ctx.rotate(time * 3 + p.x);
      ctx.fillRect(-4, -6, 8, 12); ctx.restore();
    } else if (p.kind === 'heart') { ctx.fillStyle = '#ff5a6e'; ctx.font = '19px serif'; ctx.textAlign = 'center'; ctx.fillText('♥', p.x, p.y + bob + 7); ctx.textAlign = 'left'; }
    else if (p.kind === 'potion-heal') { // little green bottle with a cross
      ctx.fillStyle = '#7ee08a'; ctx.fillRect(p.x - 5, p.y + bob - 2, 10, 13); ctx.fillRect(p.x - 2, p.y + bob - 7, 4, 6);
      ctx.fillStyle = '#0d2b12'; ctx.fillRect(p.x - 1, p.y + bob + 2, 2, 7); ctx.fillRect(p.x - 3, p.y + bob + 4, 6, 2);
    }
    else if (p.kind === 'potion-shield') { // blue shield
      ctx.fillStyle = '#5ec8ff'; ctx.beginPath(); ctx.moveTo(p.x, p.y + bob - 8); ctx.lineTo(p.x + 8, p.y + bob - 5); ctx.lineTo(p.x + 8, p.y + bob + 2); ctx.quadraticCurveTo(p.x + 8, p.y + bob + 8, p.x, p.y + bob + 11); ctx.quadraticCurveTo(p.x - 8, p.y + bob + 8, p.x - 8, p.y + bob + 2); ctx.lineTo(p.x - 8, p.y + bob - 5); ctx.closePath(); ctx.fill();
    }
  }
  for (const l of groundLoot) {
    const bob = Math.sin(time * 3 + l.x) * 4;
    const g = ctx.createRadialGradient(l.x+16, l.y+16+bob, 2, l.x+16, l.y+16+bob, 44);
    g.addColorStop(0, 'rgba(255,209,102,.5)'); g.addColorStop(1, 'rgba(255,209,102,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(l.x+16, l.y+16+bob, 44, 0, 7); ctx.fill();
    ctx.textAlign = 'center';
    if (l.kind === 'wand') { // floating wand with sparkles
      ctx.strokeStyle = '#c98a4b'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(l.x + 6, l.y + 26 + bob); ctx.lineTo(l.x + 24, l.y + 8 + bob); ctx.stroke();
      ctx.fillStyle = '#ffd166'; ctx.font = '17px serif'; ctx.fillText('✦', l.x + 27, l.y + 12 + bob);
      ctx.font = '12px serif'; ctx.fillText('✦', l.x + 6, l.y + 10 + bob);
    } else if (l.kind === 'spellslot') { // little wand with a + badge
      ctx.strokeStyle = '#c98a4b'; ctx.lineWidth = 4; ctx.beginPath(); ctx.moveTo(l.x + 6, l.y + 27 + bob); ctx.lineTo(l.x + 23, l.y + 9 + bob); ctx.stroke();
      ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(l.x + 24, l.y + 9 + bob, 8, 0, 7); ctx.fill();
      ctx.fillStyle = '#231300'; ctx.fillRect(l.x + 23, l.y + 3 + bob, 2, 12); ctx.fillRect(l.x + 18, l.y + 8 + bob, 12, 2);
    } else { // parchment scroll
      ctx.fillStyle = '#e8d9b0'; ctx.fillRect(l.x + 6, l.y + 8 + bob, 20, 22); ctx.fillStyle = '#8be9ff'; ctx.fillRect(l.x + 6, l.y + 8 + bob, 20, 5);
      ctx.fillStyle = '#6b5636'; ctx.fillRect(l.x + 9, l.y + 18 + bob, 14, 2); ctx.fillRect(l.x + 9, l.y + 23 + bob, 14, 2);
    }
    screenTexts.push({ wx: l.x + 16, wy: l.y + 44 + bob, txt: l.kind === 'wand' ? l.wand.name : l.kind === 'spellslot' ? 'Spell Slot +1' : spellDisplayName(l.spell), size: 13, color: '#ffd166', bold: true });
  }
}
function drawEnemy(e) {
  if (e.x + e.w < cam.x - 40 || e.x > cam.x + viewW() + 40) return;
  const f = e.flash > 0;
  ctx.fillStyle = f ? '#ffffff' : e.color;
  if (e.kind === 'boss') {
    const cx = e.x + e.w / 2, cy = e.y + e.h / 2;
    if (e.move === 'fly') {
      const flap = Math.sin(e.t * 10) * 0.4;
      for (const sgn of [-1, 1]) {
        ctx.save(); ctx.translate(cx, cy - 12); ctx.scale(sgn, 1); ctx.rotate(-flap);
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(60, -18); ctx.lineTo(46, 14); ctx.lineTo(16, 7); ctx.closePath(); ctx.fill(); ctx.restore();
      }
    }
    ctx.beginPath(); ctx.ellipse(cx, cy + 8, e.w / 2, e.h / 2 - 6, 0, 0, 7); ctx.fill();
    ctx.fillRect(e.x + 8, e.y + e.h * 0.55, e.w - 16, e.h * 0.4);
    ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.beginPath(); ctx.ellipse(cx, cy + 24, e.w * 0.25, e.h * 0.2, 0, 0, 7); ctx.fill();
    ctx.fillStyle = f ? '#fff' : '#e8d9b0';
    for (const sgn of [-1, 1]) { ctx.beginPath(); ctx.moveTo(cx + sgn * 26, e.y + 16); ctx.lineTo(cx + sgn * 42, e.y - 8); ctx.lineTo(cx + sgn * 34, e.y + 20); ctx.closePath(); ctx.fill(); }
    if (e.bossType === 'amberlord') {
      ctx.fillStyle = '#ffd166'; ctx.fillRect(cx - 20, e.y - 14, 40, 12);
      for (let i = -1; i <= 1; i++) { ctx.beginPath(); ctx.moveTo(cx + i * 14 - 6, e.y - 14); ctx.lineTo(cx + i * 14, e.y - 26); ctx.lineTo(cx + i * 14 + 6, e.y - 14); ctx.closePath(); ctx.fill(); }
    }
    ctx.fillStyle = f ? '#fff' : 'rgba(0,0,0,.35)';
    ctx.fillRect(e.x + 12, e.y + e.h - 8, 20, 8); ctx.fillRect(e.x + e.w - 32, e.y + e.h - 8, 20, 8);
    const look = e.awake ? (Math.sign((player.x + 13) - cx) || 1) : e.dir;
    if (e.awake) {
      ctx.fillStyle = '#ff3b30';
      ctx.beginPath(); ctx.arc(cx + look * 12 - 10, cy - 6, 5, 0, 7); ctx.arc(cx + look * 12 + 10, cy - 6, 5, 0, 7); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(cx + look * 12 - 10, cy - 6, 2, 0, 7); ctx.arc(cx + look * 12 + 10, cy - 6, 2, 0, 7); ctx.fill();
      ctx.fillStyle = '#120c1e'; ctx.beginPath(); ctx.ellipse(cx + look * 12, cy + 13, 13, 7, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#fff';
      for (const dx of [-8, 0, 8]) { ctx.beginPath(); ctx.moveTo(cx + look * 12 + dx - 3, cy + 8); ctx.lineTo(cx + look * 12 + dx + 3, cy + 8); ctx.lineTo(cx + look * 12 + dx, cy + 16); ctx.closePath(); ctx.fill(); }
    } else {
      ctx.fillStyle = '#120c1e'; ctx.fillRect(cx - 17, cy - 8, 12, 3); ctx.fillRect(cx + 5, cy - 8, 12, 3);
      screenTexts.push({ wx: cx + 34, wy: e.y + 8 + Math.sin(time * 2) * 2, txt: 'Z z', size: 16, color: '#e9dcff', bold: true });
    }
  } else if (e.kind === 'crawler') {
    const cx = e.x + e.w / 2, cy = e.y + e.h * 0.62, dir = e.dir || 1;
    ctx.fillStyle = 'rgba(0,0,0,.30)'; ctx.beginPath(); ctx.ellipse(cx, e.y + e.h + 2, e.w * 0.42, 3.5, 0, 0, 7); ctx.fill();
    // legs
    ctx.strokeStyle = f ? '#fff' : 'rgba(16,38,18,.9)'; ctx.lineWidth = 3; ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) { const lx = e.x + 6 + i * (e.w/3), sw = Math.sin(e.t * 14 + i * 1.7) * 4; ctx.beginPath(); ctx.moveTo(lx, e.y + e.h * 0.85); ctx.lineTo(lx + sw, e.y + e.h + 3); ctx.stroke(); }
    ctx.lineCap = 'butt';
    // domed body, shell highlight + shaded belly
    ctx.fillStyle = f ? '#fff' : e.color;
    ctx.beginPath(); ctx.ellipse(cx, cy, e.w/2, e.h * 0.42, 0, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.22)'; ctx.beginPath(); ctx.ellipse(cx - e.w * 0.12, cy - e.h * 0.16, e.w * 0.3, e.h * 0.18, -0.3, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.beginPath(); ctx.ellipse(cx, cy + e.h * 0.22, e.w * 0.42, e.h * 0.2, 0, 0, 7); ctx.fill();
    // shell plates + back spikes
    ctx.strokeStyle = 'rgba(18,36,16,.5)'; ctx.lineWidth = 2;
    for (const px of [-0.22, 0, 0.22]) { ctx.beginPath(); ctx.ellipse(cx + e.w * px, cy - e.h * 0.04, e.w * 0.16, e.h * 0.36, 0, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke(); }
    ctx.fillStyle = f ? '#fff' : 'rgba(18,36,16,.85)';
    for (const px of [-0.26, -0.05, 0.16]) { const sx = cx + e.w * px; ctx.beginPath(); ctx.moveTo(sx - 4, cy - e.h * 0.34); ctx.lineTo(sx + 1, cy - e.h * 0.54); ctx.lineTo(sx + 5, cy - e.h * 0.3); ctx.closePath(); ctx.fill(); }
    // antennae swaying toward travel direction
    ctx.strokeStyle = f ? '#fff' : 'rgba(16,38,18,.9)'; ctx.lineWidth = 2;
    for (const s of [-1, 1]) { const sway = Math.sin(e.t * 6 + s) * 2; ctx.beginPath(); ctx.moveTo(cx + dir * e.w * 0.36, cy - e.h * 0.18 + s * 2); ctx.quadraticCurveTo(cx + dir * e.w * 0.55, cy - e.h * 0.4, cx + dir * e.w * 0.52, cy - e.h * 0.55 + sway); ctx.stroke(); }
    // pincers at the leading edge, snapping open/shut
    const snap = 3 + Math.abs(Math.sin(e.t * 5)) * 4;
    ctx.fillStyle = f ? '#fff' : e.color;
    for (const s of [-1, 1]) { const px0 = cx + dir * e.w * 0.48, py0 = cy + s * 4; ctx.beginPath(); ctx.moveTo(px0, py0 - s * 2); ctx.lineTo(px0 + dir * 8, py0 + s * snap); ctx.lineTo(px0 + dir * 2, py0 + s * 5); ctx.closePath(); ctx.fill(); }
    // eyes: big front eye + small trailing eye
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx + dir * 6, cy - e.h * 0.12, 4.5, 0, 7); ctx.fill();
    ctx.fillStyle = '#ff3b30'; ctx.beginPath(); ctx.arc(cx + dir * 7.5, cy - e.h * 0.12, 2.4, 0, 7); ctx.arc(cx - dir * 4, cy - e.h * 0.2, 1.8, 0, 7); ctx.fill();
    // mottled spots
    ctx.fillStyle = 'rgba(0,0,0,.30)';
    ctx.beginPath(); ctx.arc(e.x + e.w * 0.25, e.y + e.h * 0.68, 3, 0, 7); ctx.arc(e.x + e.w * 0.68, e.y + e.h * 0.74, 2.4, 0, 7); ctx.arc(e.x + e.w * 0.45, e.y + e.h * 0.82, 2.4, 0, 7); ctx.fill();
  } else if (e.kind === 'brute') { // Ember Brute: rocky dome, bone horns, glowing cracks
    const cx = e.x + e.w / 2, cy = e.y + e.h * 0.62, dir = e.dir || 1;
    ctx.fillStyle = 'rgba(0,0,0,.32)'; ctx.beginPath(); ctx.ellipse(cx, e.y + e.h + 2, e.w * 0.44, 4, 0, 0, 7); ctx.fill();
    ctx.strokeStyle = f ? '#fff' : 'rgba(74,28,10,.9)'; ctx.lineWidth = 6; ctx.lineCap = 'round';
    for (let i = 0; i < 2; i++) { const lx = cx + (i ? e.w * 0.24 : -e.w * 0.24), lift = Math.max(0, Math.sin(e.t * 7 + i * Math.PI)) * 4; ctx.beginPath(); ctx.moveTo(lx, e.y + e.h * 0.8); ctx.lineTo(lx + dir * 2, e.y + e.h + 2 - lift); ctx.stroke(); }
    ctx.lineCap = 'butt';
    ctx.fillStyle = f ? '#fff' : e.color;
    ctx.beginPath(); ctx.ellipse(cx, cy, e.w / 2, e.h * 0.42, 0, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.20)'; ctx.beginPath(); ctx.ellipse(cx - e.w * 0.14, cy - e.h * 0.16, e.w * 0.28, e.h * 0.16, -0.3, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.30)'; ctx.beginPath(); ctx.ellipse(cx, cy + e.h * 0.22, e.w * 0.42, e.h * 0.2, 0, 0, 7); ctx.fill();
    // rocky back plates
    ctx.fillStyle = f ? '#fff' : 'rgba(74,28,10,.85)';
    for (const px of [-0.3, -0.1, 0.1, 0.3]) { const sx = cx + e.w * px, topY = cy - e.h * 0.34 + Math.abs(px) * e.h * 0.12; ctx.beginPath(); ctx.moveTo(sx - 7, topY + 7); ctx.lineTo(sx, topY - 6); ctx.lineTo(sx + 7, topY + 7); ctx.closePath(); ctx.fill(); }
    // glowing lava cracks
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 2; ctx.globalAlpha = 0.55 + Math.sin(e.t * 5) * 0.3;
    ctx.beginPath(); ctx.moveTo(cx - e.w * 0.22, cy - e.h * 0.08); ctx.lineTo(cx - e.w * 0.06, cy + e.h * 0.06); ctx.lineTo(cx + e.w * 0.08, cy - e.h * 0.02); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx + e.w * 0.18, cy + e.h * 0.1); ctx.lineTo(cx + e.w * 0.3, cy + e.h * 0.2); ctx.stroke();
    ctx.globalAlpha = 1;
    // shoulder horns
    ctx.fillStyle = f ? '#fff' : '#e8d9b0';
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.moveTo(cx + s * e.w * 0.38, cy - e.h * 0.28); ctx.quadraticCurveTo(cx + s * e.w * 0.55, cy - e.h * 0.5, cx + s * e.w * 0.48, cy - e.h * 0.62); ctx.quadraticCurveTo(cx + s * e.w * 0.34, cy - e.h * 0.52, cx + s * e.w * 0.3, cy - e.h * 0.34); ctx.closePath(); ctx.fill(); }
    // brow slab + angry eyes
    ctx.fillStyle = f ? '#fff' : 'rgba(40,14,4,.9)'; ctx.fillRect(cx + dir * e.w * 0.16 - 11, cy - e.h * 0.24, 24, 5);
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx + dir * 7 - 6, cy - e.h * 0.1, 3.6, 0, 7); ctx.arc(cx + dir * 7 + 6, cy - e.h * 0.1, 3.6, 0, 7); ctx.fill();
    ctx.fillStyle = '#ff3b30'; ctx.beginPath(); ctx.arc(cx + dir * 8.5 - 6, cy - e.h * 0.1, 1.9, 0, 7); ctx.arc(cx + dir * 8.5 + 6, cy - e.h * 0.1, 1.9, 0, 7); ctx.fill();
    // jaw with fangs
    ctx.fillStyle = '#2a0e04'; ctx.beginPath(); ctx.ellipse(cx + dir * e.w * 0.2, cy + e.h * 0.18, 8, 4, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff8ec';
    for (const dx of [-5, 0, 5]) { ctx.beginPath(); ctx.moveTo(cx + dir * e.w * 0.2 + dx - 2, cy + e.h * 0.18 - 3); ctx.lineTo(cx + dir * e.w * 0.2 + dx, cy + e.h * 0.18 + 2); ctx.lineTo(cx + dir * e.w * 0.2 + dx + 2, cy + e.h * 0.18 - 3); ctx.closePath(); ctx.fill(); }
  } else if (e.kind === 'bat') {
    const flap = Math.sin(e.t * 18) * 0.55;
    ctx.save(); ctx.translate(e.x + e.w/2, e.y + e.h/2);
    // scalloped wings with finger bones
    for (const s of [-1, 1]) {
      ctx.save(); ctx.scale(s, 1); ctx.rotate(-flap * 0.5);
      ctx.beginPath(); ctx.moveTo(0, -2);
      ctx.quadraticCurveTo(e.w * 0.35, -e.h * 0.42, e.w * 0.72, -e.h * 0.18);
      ctx.quadraticCurveTo(e.w * 0.62, e.h * 0.08, e.w * 0.5, e.h * 0.02);
      ctx.quadraticCurveTo(e.w * 0.42, e.h * 0.28, e.w * 0.3, e.h * 0.08);
      ctx.quadraticCurveTo(e.w * 0.2, e.h * 0.24, e.w * 0.08, e.h * 0.1);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.18)'; ctx.beginPath(); ctx.moveTo(0, -2); ctx.quadraticCurveTo(e.w * 0.3, -e.h * 0.3, e.w * 0.55, -e.h * 0.12); ctx.quadraticCurveTo(e.w * 0.3, e.h * 0.02, 0, e.h * 0.06); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(30,16,52,.55)'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(0, -2); ctx.lineTo(e.w * 0.68, -e.h * 0.16); ctx.moveTo(0, -2); ctx.lineTo(e.w * 0.48, e.h * 0.04); ctx.stroke();
      ctx.fillStyle = f ? '#fff' : e.color;
      ctx.restore();
    }
    // tail + feet
    ctx.beginPath(); ctx.moveTo(-3, e.h * 0.38); ctx.lineTo(0, e.h * 0.62); ctx.lineTo(3, e.h * 0.38); ctx.closePath(); ctx.fill();
    ctx.fillRect(-7, e.h * 0.34, 3, 5); ctx.fillRect(4, e.h * 0.34, 3, 5);
    // body + pale belly
    ctx.beginPath(); ctx.ellipse(0, 0, e.w * 0.3, e.h * 0.42, 0, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.beginPath(); ctx.ellipse(0, e.h * 0.12, e.w * 0.17, e.h * 0.26, 0, 0, 7); ctx.fill();
    ctx.fillStyle = f ? '#fff' : e.color;
    // pointed ears
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.moveTo(s * 8, -e.h * 0.3); ctx.lineTo(s * 10, -e.h * 0.62); ctx.lineTo(s * 3, -e.h * 0.4); ctx.closePath(); ctx.fill(); }
    // glowing eyes + fanged mouth
    ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(-4.5, -2, 2.4, 0, 7); ctx.arc(4.5, -2, 2.4, 0, 7); ctx.fill();
    ctx.fillStyle = '#160a24'; ctx.beginPath(); ctx.arc(-4.5, -2, 1.1, 0, 7); ctx.arc(4.5, -2, 1.1, 0, 7); ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 3.5, 4.5, 2.6, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff';
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.moveTo(s * 3.4 - 1.4, 2); ctx.lineTo(s * 3.4, 5.6); ctx.lineTo(s * 3.4 + 1.4, 2); ctx.closePath(); ctx.fill(); }
    ctx.restore();
  } else if (e.kind === 'stalker') { // Gloom Stalker: long tattered wings, one huge eye, swept-back fins
    const flap = Math.sin(e.t * 20) * (e.diveT > 0 ? 0.18 : 0.5);
    const look = Math.sign(e.vx) || e.dir || 1;
    ctx.save(); ctx.translate(e.x + e.w / 2, e.y + e.h / 2); ctx.rotate(clamp(e.vy * 0.0012, -0.5, 0.5));
    for (const s of [-1, 1]) {
      ctx.save(); ctx.scale(s, 1); ctx.rotate(-flap * 0.5);
      ctx.beginPath(); ctx.moveTo(0, -2);
      ctx.quadraticCurveTo(e.w * 0.45, -e.h * 0.5, e.w * 0.95, -e.h * 0.28);
      ctx.quadraticCurveTo(e.w * 0.72, e.h * 0.28, e.w * 0.52, e.h * 0.02);
      ctx.quadraticCurveTo(e.w * 0.4, e.h * 0.38, e.w * 0.28, e.h * 0.06);
      ctx.quadraticCurveTo(e.w * 0.16, e.h * 0.3, 0, e.h * 0.12);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.16)'; ctx.beginPath(); ctx.moveTo(0, -2); ctx.quadraticCurveTo(e.w * 0.4, -e.h * 0.36, e.w * 0.72, -e.h * 0.16); ctx.quadraticCurveTo(e.w * 0.4, e.h * 0.04, 0, e.h * 0.06); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(16,30,52,.55)'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(0, -2); ctx.lineTo(e.w * 0.9, -e.h * 0.24); ctx.moveTo(0, -2); ctx.lineTo(e.w * 0.5, e.h * 0.04); ctx.stroke();
      ctx.fillStyle = f ? '#fff' : e.color;
      ctx.restore();
    }
    // swept-back ear fins
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.moveTo(s * 7, -e.h * 0.28); ctx.lineTo(s * 17, e.h * 0.06); ctx.lineTo(s * 5, -e.h * 0.04); ctx.closePath(); ctx.fill(); }
    // body + belly
    ctx.beginPath(); ctx.ellipse(0, 0, e.w * 0.3, e.h * 0.44, 0, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.22)'; ctx.beginPath(); ctx.ellipse(0, e.h * 0.14, e.w * 0.16, e.h * 0.26, 0, 0, 7); ctx.fill();
    ctx.fillStyle = f ? '#fff' : e.color;
    // tail barb
    ctx.strokeStyle = f ? '#fff' : e.color; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, e.h * 0.4); ctx.quadraticCurveTo(-look * 3, e.h * 0.58, -look * 5, e.h * 0.68); ctx.stroke();
    // one huge eye, tracking you
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(0, -e.h * 0.08, 6.5, 0, 7); ctx.fill();
    ctx.fillStyle = '#ff3b30'; ctx.beginPath(); ctx.arc(look * 2, -e.h * 0.08 + clamp(e.vy * 0.004, -2, 2), 3.2, 0, 7); ctx.fill();
    ctx.fillStyle = '#160a24'; ctx.beginPath(); ctx.arc(look * 2, -e.h * 0.08 + clamp(e.vy * 0.004, -2, 2), 1.4, 0, 7); ctx.fill();
    // fanged mouth
    ctx.beginPath(); ctx.ellipse(look * 2, e.h * 0.24, 5, 2.8, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff';
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.moveTo(look * 2 + s * 3 - 1.4, e.h * 0.24 - 1.6); ctx.lineTo(look * 2 + s * 3, e.h * 0.24 + 2.2); ctx.lineTo(look * 2 + s * 3 + 1.4, e.h * 0.24 - 1.6); ctx.closePath(); ctx.fill(); }
    ctx.restore();
  } else if (e.kind === 'hopper') { // Crackle Imp: round, horned, sparks off its hide
    const cx = e.x + e.w / 2, dir = e.dir || 1;
    const squash = e.onGround ? 1 + Math.sin(e.t * 12) * 0.06 : clamp(1 - e.vy * 0.0003, 0.84, 1.12);
    ctx.fillStyle = 'rgba(0,0,0,.30)'; ctx.beginPath(); ctx.ellipse(cx, e.y + e.h + 2, e.w * 0.4, 3, 0, 0, 7); ctx.fill();
    // lightning-bolt tail, trailing opposite the facing
    ctx.strokeStyle = f ? '#fff' : '#c9a227'; ctx.lineWidth = 2.5; ctx.lineJoin = 'round';
    const wag = Math.sin(e.t * 9) * 2;
    ctx.beginPath(); ctx.moveTo(cx - dir * e.w * 0.42, e.y + e.h * 0.55);
    ctx.lineTo(cx - dir * e.w * 0.62, e.y + e.h * 0.42 + wag); ctx.lineTo(cx - dir * e.w * 0.52, e.y + e.h * 0.42 + wag);
    ctx.lineTo(cx - dir * e.w * 0.68, e.y + e.h * 0.24 + wag); ctx.stroke();
    ctx.save(); ctx.translate(cx, e.y + e.h); ctx.scale(1 / Math.sqrt(squash), squash); ctx.translate(-cx, -(e.y + e.h));
    // feet
    ctx.fillStyle = f ? '#fff' : 'rgba(90,64,8,.9)';
    ctx.beginPath(); ctx.ellipse(cx - 6, e.y + e.h - 1, 5, 2.6, 0, 0, 7); ctx.ellipse(cx + 6, e.y + e.h - 1, 5, 2.6, 0, 0, 7); ctx.fill();
    // round body + pale belly
    ctx.fillStyle = f ? '#fff' : e.color;
    ctx.beginPath(); ctx.ellipse(cx, e.y + e.h * 0.52, e.w * 0.46, e.h * 0.46, 0, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.35)'; ctx.beginPath(); ctx.ellipse(cx, e.y + e.h * 0.66, e.w * 0.26, e.h * 0.24, 0, 0, 7); ctx.fill();
    // horns
    ctx.fillStyle = f ? '#fff' : '#e8d9b0';
    for (const s of [-1, 1]) { ctx.beginPath(); ctx.moveTo(cx + s * 6, e.y + 5); ctx.quadraticCurveTo(cx + s * 13, e.y - 6, cx + s * 11, e.y - 2); ctx.lineTo(cx + s * 4, e.y + 2); ctx.closePath(); ctx.fill(); }
    // big eyes, pupils tracking travel + vertical drift
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx - 4.5, e.y + e.h * 0.4, 3.6, 0, 7); ctx.arc(cx + 4.5, e.y + e.h * 0.4, 3.6, 0, 7); ctx.fill();
    ctx.fillStyle = '#160a24'; const py = e.y + e.h * 0.4 + clamp(e.vy * 0.004, -1.4, 1.4);
    ctx.beginPath(); ctx.arc(cx - 4.5 + dir * 1.4, py, 1.8, 0, 7); ctx.arc(cx + 4.5 + dir * 1.4, py, 1.8, 0, 7); ctx.fill();
    // jagged grin
    ctx.beginPath(); ctx.ellipse(cx + dir * 2, e.y + e.h * 0.66, 5.5, 3, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff';
    for (const dx of [-3.6, 0, 3.6]) { ctx.beginPath(); ctx.moveTo(cx + dir * 2 + dx - 1.6, e.y + e.h * 0.66 - 2.4); ctx.lineTo(cx + dir * 2 + dx, e.y + e.h * 0.66 + 0.6); ctx.lineTo(cx + dir * 2 + dx + 1.6, e.y + e.h * 0.66 - 2.4); ctx.closePath(); ctx.fill(); }
    ctx.restore();
    // crackle sparks arcing off the body
    ctx.strokeStyle = '#fff3a6'; ctx.lineWidth = 2.2;
    for (let i = 0; i < 3; i++) {
      const a = -0.7 + i * 1.1 + Math.sin(e.t * 17 + i * 2) * 0.25, r1 = e.w * 0.5, r2 = r1 + 7 + Math.sin(e.t * 23 + i * 3) * 2;
      ctx.globalAlpha = 0.55 + Math.sin(e.t * 19 + i * 2.4) * 0.35;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r1, e.y + e.h * 0.5 + Math.sin(a) * r1 * 0.7);
      ctx.lineTo(cx + Math.cos(a + 0.5) * (r1 + 3), e.y + e.h * 0.5 + Math.sin(a + 0.5) * (r1 + 3) * 0.7);
      ctx.lineTo(cx + Math.cos(a) * r2, e.y + e.h * 0.5 + Math.sin(a) * r2 * 0.7);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  } else { // spitter: stalked maw-plant
    const cx = e.x + e.w / 2, baseY = e.y + e.h, headY = e.y + e.h * 0.42;
    ctx.fillStyle = 'rgba(0,0,0,.30)'; ctx.beginPath(); ctx.ellipse(cx, baseY + 2, e.w * 0.46, 4, 0, 0, 7); ctx.fill();
    // leaves + root base
    ctx.fillStyle = f ? '#fff' : '#3f7a34';
    for (const s of [-1, 1]) { ctx.save(); ctx.translate(cx + s * e.w * 0.4, baseY - 4); ctx.rotate(s * 0.5); ctx.beginPath(); ctx.ellipse(0, 0, e.w * 0.28, e.h * 0.1, 0, 0, 7); ctx.fill(); ctx.restore(); }
    // tapered stalk with band stripes
    ctx.fillStyle = f ? '#fff' : e.color;
    ctx.beginPath(); ctx.moveTo(cx - e.w * 0.3, baseY); ctx.lineTo(cx - e.w * 0.18, e.y + e.h * 0.55); ctx.lineTo(cx + e.w * 0.18, e.y + e.h * 0.55); ctx.lineTo(cx + e.w * 0.3, baseY); ctx.closePath(); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.25)';
    for (let i = 0; i < 3; i++) ctx.fillRect(cx - e.w * 0.16, e.y + e.h * (0.62 + i * 0.12), e.w * 0.32, 3);
    // bulbous head + highlight + warts
    ctx.fillStyle = f ? '#fff' : e.color;
    ctx.beginPath(); ctx.arc(cx, headY, e.w * 0.42, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.25)'; ctx.beginPath(); ctx.ellipse(cx - e.w * 0.14, headY - e.h * 0.16, e.w * 0.18, e.h * 0.14, -0.4, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,.28)';
    ctx.beginPath(); ctx.arc(cx - e.w * 0.24, headY + e.h * 0.12, 3, 0, 7); ctx.arc(cx + e.w * 0.28, headY - e.h * 0.05, 2.4, 0, 7); ctx.arc(cx + e.w * 0.1, headY + e.h * 0.22, 2, 0, 7); ctx.fill();
    // crown spikes
    ctx.fillStyle = f ? '#fff' : '#8a4d16';
    for (let i = -1; i <= 1; i++) { ctx.beginPath(); ctx.moveTo(cx + i * 9 - 4, headY - e.w * 0.34); ctx.lineTo(cx + i * 9, headY - e.w * 0.34 - 11); ctx.lineTo(cx + i * 9 + 4, headY - e.w * 0.34); ctx.closePath(); ctx.fill(); }
    // mouth gapes and glows orange as a shot charges (shootT < 0.35)
    const charging = e.shootT < 0.35, open = charging ? 8 + Math.sin(e.t * 30) * 1.5 : 3.5;
    ctx.fillStyle = '#3a1408'; ctx.beginPath(); ctx.ellipse(cx, headY + 2, 9, open, 0, 0, 7); ctx.fill();
    if (charging) { ctx.fillStyle = '#ff9a3d'; ctx.beginPath(); ctx.ellipse(cx, headY + 2, 5, open * 0.55, 0, 0, 7); ctx.fill(); }
    ctx.fillStyle = '#fff8ec';
    for (const dx of [-7, -2.5, 2.5, 7]) { ctx.beginPath(); ctx.moveTo(cx + dx - 2, headY + 3 - open); ctx.lineTo(cx + dx, headY + 3 - open + 4); ctx.lineTo(cx + dx + 2, headY + 3 - open); ctx.closePath(); ctx.fill(); }
    for (const dx of [-4.5, 0, 4.5]) { ctx.beginPath(); ctx.moveTo(cx + dx - 1.8, headY + 1 + open); ctx.lineTo(cx + dx, headY + 1 + open - 3.5); ctx.lineTo(cx + dx + 1.8, headY + 1 + open); ctx.closePath(); ctx.fill(); }
    // angry eyes under a brow ridge
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx - 7, headY - e.w * 0.18, 3.4, 0, 7); ctx.arc(cx + 7, headY - e.w * 0.18, 3.4, 0, 7); ctx.fill();
    ctx.fillStyle = '#160a24'; ctx.beginPath(); ctx.arc(cx - 7, headY - e.w * 0.18 + 1, 1.7, 0, 7); ctx.arc(cx + 7, headY - e.w * 0.18 + 1, 1.7, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(58,20,8,.8)'; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(cx - 11, headY - e.w * 0.18 - 6); ctx.lineTo(cx - 3, headY - e.w * 0.18 - 3.5); ctx.moveTo(cx + 11, headY - e.w * 0.18 - 6); ctx.lineTo(cx + 3, headY - e.w * 0.18 - 3.5); ctx.stroke();
  }
  if (e.elite) { ctx.fillStyle = '#ffd166'; ctx.font = '13px serif'; ctx.fillText('♛', e.x + e.w/2 - 7, e.y - 6); }
  if (e.hp < e.maxHp) {
    ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(e.x, e.y - 10, e.w, 5);
    ctx.fillStyle = '#ff5a6e'; ctx.fillRect(e.x, e.y - 10, e.w * clamp(e.hp / e.maxHp, 0, 1), 5);
  }
  if (e.slowT > 0) { ctx.fillStyle = 'rgba(139,233,255,.7)'; ctx.font = '10px monospace'; ctx.fillText('❄', e.x + e.w/2 - 5, e.y - 14); }
}
function drawPlayer() {
  const p = player, blink = p.iframes > 0 && Math.floor(time * 20) % 2 === 0;
  ctx.save(); ctx.translate(p.x + p.w/2, p.y + p.h/2);
  if (blink) ctx.globalAlpha = 0.45;
  // cloak (per-mage colours)
  const mc = p.mage || MAGES[0];
  ctx.fillStyle = mc.cloak;
  ctx.beginPath(); ctx.moveTo(-11, 19); ctx.lineTo(-9, -8); ctx.quadraticCurveTo(0, -20, 9, -8); ctx.lineTo(11, 19); ctx.quadraticCurveTo(0, 24, -11, 19); ctx.fill();
  ctx.fillStyle = mc.cloakLight; ctx.beginPath(); ctx.moveTo(-11, 19); ctx.lineTo(-9, -8); ctx.quadraticCurveTo(0, -20, 9, -8); ctx.lineTo(11, 19); ctx.closePath(); ctx.globalAlpha *= 0.5; ctx.fill(); ctx.globalAlpha = blink ? 0.45 : 1;
  // pixel scarf (flutters behind) + belt studs
  ctx.fillStyle = '#e05252';
  const flutter = Math.sin(time * 9) * 2;
  ctx.fillRect(-p.facing * 8 - 7, -5 + flutter * 0.3, 8, 4);
  ctx.fillRect(-p.facing * 8 - 10, -3 + flutter, 5, 3);
  ctx.fillRect(-6, -3, 12, 4);
  ctx.fillStyle = mc.accent; ctx.fillRect(-2, -3, 4, 4); ctx.fillRect(-9, 9, 3, 3); ctx.fillRect(6, 9, 3, 3);
  // face shadow + eyes
  ctx.fillStyle = '#170b2a'; ctx.beginPath(); ctx.ellipse(p.facing * 2, -10, 7, 7.5, 0, 0, 7); ctx.fill();
  ctx.fillStyle = '#ffd166';
  ctx.beginPath(); ctx.arc(p.facing * 2 - 3, -10, 1.5, 0, 7); ctx.arc(p.facing * 2 + 3, -10, 1.5, 0, 7); ctx.fill();
  // hat brim
  ctx.fillStyle = mc.hat; ctx.beginPath(); ctx.ellipse(0, -16, 13, 3.5, 0, 0, 7); ctx.fill();
  ctx.fillStyle = mc.hatTip; ctx.beginPath(); ctx.moveTo(-6, -16); ctx.lineTo(3, -30); ctx.lineTo(8, -16); ctx.closePath(); ctx.fill();
  ctx.fillStyle = mc.accent; ctx.fillRect(-6, -19, 14, 3);
  // wand in aim direction
  const wa = p.aimAngle;
  ctx.strokeStyle = '#8a5a2b'; ctx.lineWidth = 3.5;
  ctx.beginPath(); ctx.moveTo(Math.cos(wa) * 6, 2 + Math.sin(wa) * 6); ctx.lineTo(Math.cos(wa) * 24, 2 + Math.sin(wa) * 24); ctx.stroke();
  ctx.fillStyle = p.wands[p.wandIndex].color;
  ctx.beginPath(); ctx.arc(Math.cos(wa) * 25, 2 + Math.sin(wa) * 25, 3.2 + Math.sin(time * 6) * 0.7, 0, 7); ctx.fill();
  ctx.restore();
  if (p.shield > 0) {
    ctx.strokeStyle = 'rgba(155,231,255,.85)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(p.x + 13, p.y + 19, 24, 28, 0, 0, 7); ctx.stroke();
  }
  if (p.dashCd <= 0) { /* dash ready pip */ ctx.fillStyle = 'rgba(139,233,255,.8)'; ctx.fillRect(p.x + 6, p.y - 6, 14, 3); }
}
function drawProjectiles() {
  for (const p of projectiles) {
    if (p.x < cam.x - 30 || p.x > cam.x + viewW() + 30) continue;
    const g = ctx.createRadialGradient(p.x, p.y, 1, p.x, p.y, p.r * 3.2);
    g.addColorStop(0, '#ffffff'); g.addColorStop(0.35, p.color); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 3.2, 0, 7); ctx.fill();
    ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
  }
}
function drawFx() {
  for (const p of particles) {
    const a = clamp(p.life / p.max, 0, 1);
    ctx.globalAlpha = a;
    if (p.ring) { ctx.strokeStyle = p.color; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (1 - a * 0.4), 0, 7); ctx.stroke(); }
    else if (p.ghost) { ctx.fillStyle = p.color; ctx.beginPath(); ctx.ellipse(p.x, p.y, 11, 16, 0, 0, 7); ctx.fill(); }
    else { ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, p.size * a + 0.5, 0, 7); ctx.fill(); }
  }
  ctx.globalAlpha = 1;
  for (const t of texts) screenTexts.push({ wx: t.x, wy: t.y, txt: t.txt, size: 14, color: t.color, bold: true, alpha: clamp(t.life * 1.6, 0, 1) });
}
function drawScreenTexts() {
  // Text is drawn at full device resolution (after the pixel-art world pass)
  // so words stay crisp even though the sprites are chunky 4x pixels.
  if (!screenTexts.length) return;
  mctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  for (const t of screenTexts) {
    const sx = (t.wx - cam.x + viewShake.x) * zoom, sy = (t.wy - cam.y + viewShake.y) * zoom;
    if (sx < -280 || sx > VW + 280 || sy < -60 || sy > VH + 60) continue;
    mctx.globalAlpha = t.alpha ?? 1;
    mctx.font = `${t.bold ? 'bold ' : ''}${Math.max(11, t.size * zoom)}px monospace`;
    mctx.textAlign = t.align || 'center';
    if (t.shadow !== false) { mctx.fillStyle = 'rgba(0,0,0,.55)'; mctx.fillText(t.txt, sx + 1.5, sy + 1.5); }
    mctx.fillStyle = t.color; mctx.fillText(t.txt, sx, sy);
  }
  mctx.globalAlpha = 1; mctx.textAlign = 'left';
}
function render() {
  if (!floor || !player) return;
  screenTexts.length = 0;
  ctx.setTransform(RS, 0, 0, RS, 0, 0);
  drawBackground();
  const sx = shake ? rr(Math.random, -shake, shake) : 0, sy = shake ? rr(Math.random, -shake, shake) : 0;
  viewShake = { x: sx, y: sy };
  ctx.setTransform(RS * zoom, 0, 0, RS * zoom, (-cam.x + sx) * RS * zoom, (-cam.y + sy) * RS * zoom);
  drawPlatforms();
  drawBarrels();
  drawShopScene();
  drawPickups();
  for (const e of enemies) if (e.hp > 0) drawEnemy(e);
  drawPet();
  drawPlayer();
  drawProjectiles();
  drawFx();
  ctx.setTransform(RS, 0, 0, RS, 0, 0);
  // vignette
  const g = ctx.createRadialGradient(VW/2, VH/2, Math.min(VW, VH) * 0.45, VW/2, VH/2, Math.max(VW, VH) * 0.75);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.42)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, VW, VH);
  // blit: upscale the pixel world chunky onto the display canvas, then crisp text
  mctx.setTransform(1, 0, 0, 1, 0, 0);
  mctx.imageSmoothingEnabled = false;
  mctx.drawImage(worldCanvas, 0, 0, canvas.width, canvas.height);
  drawScreenTexts();
  // low HP warning
  if (state === 'play' && player.hp / player.maxHp < 0.28) {
    mctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    mctx.fillStyle = `rgba(255,40,60,${0.10 + Math.sin(time * 6) * 0.05})`;
    mctx.fillRect(0, 0, VW, VH);
  }
}

// ── Main loop ───────────────────────────────────────────────────────────────
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  // Unconditional Gamepad API poll every animation frame from startup —
  // independent of game state/events (matches Greggman's gamepad tester).
  gamepads.poll();
  updatePadDiag();
  const dt = Math.min(0.033, (now - last) / 1000); last = now;
  if (state !== 'pause') time += dt;

  if (state === 'play') {
    const inp = finalizeInput(readInput());
    if (inp.invPressed) { openInventory(); }
    else if (inp.pausePressed) { pauseGame(true); }
    else {
      updatePlayer(dt, inp);
      for (const e of enemies) if (e.hp > 0) updateEnemy(e, dt);
      enemies = enemies.filter(e => e.hp > 0);
      updateProjectiles(dt);
      updatePickups(dt);
      updateLiquids(dt);
      applyAcidToMonsters(dt);
      updateBarrels(dt);
      updatePet(dt);
      updateFx(dt);
      // camera follow (no x overshoot beyond walls)
      const tx = clamp(player.x + player.w/2 - viewW()/2, 0, Math.max(0, floor.width - viewW()));
      const ty = clamp(player.y + player.h/2 - viewH()/2, 0, Math.max(0, floor.height - viewH()));
      const k = 1 - Math.pow(0.0001, dt);
      cam.x = lerp(cam.x, tx, k); cam.y = lerp(cam.y, ty, k * 1.35);
      updateHUD();
    }
  } else if (state === 'frank') {
    updateFrankPad();
  } else if (state === 'inventory') {
    updateInventoryPad();
  } else if (state === 'pause') {
    updatePausePad();
  } else if (state === 'title' || state === 'dead' || state === 'select') {
    if (state === 'select') updateSelectPad();
    updateFx(dt);
    if (floor && player) { // slow ambient pan behind menus
      cam.y = clamp(player.y - viewH()/2 + Math.sin(time * 0.25) * 120, 0, Math.max(0, floor.height - viewH()));
      cam.x = clamp(player.x - viewW()/2 + Math.sin(time * 0.18) * 160, 0, Math.max(0, floor.width - viewW()));
      player.aimAngle = Math.sin(time * 0.7) * 0.4 + (player.facing < 0 ? Math.PI : 0);
    }
  }
  render();
}

// QA/debug hook (used by automated smoke tests; harmless in play)
window.__ambernic = {
  get player() { return player; },
  get floor() { return floor; },
  get state() { return state; },
  teleportToPortal() { player.x = floor.portal.x + 10; player.y = floor.portal.y; player.vx = 0; player.vy = 0; },
  giveAmber(n) { player.amber += n; },
  damageTerrain,
  damageEnemy,
  carveRect,
  get boss() { return boss; },
  get enemies() { return enemies; },
  get groundLoot() { return groundLoot; },
  get barrels() { return barrels; },
  get pet() { return pet; },
  get gamepads() { return gamepads.info(); },
  togglePadDiag,
  lavaInfo() { if (!lavaGrid) return null; let mn = 1e9, mx = -1; for (const i of lavaSet) { const r = (i / lavaCols) | 0; mn = Math.min(mn, r); mx = Math.max(mx, r); } return { count: lavaSet.size, minRow: mn, maxRow: mx }; },
  lavaCells() { return lavaGrid ? [...lavaSet].map(i => [i % lavaCols, (i / lavaCols) | 0]) : []; },
  acidCells() { return acidGrid ? [...acidSet].map(i => [i % lavaCols, (i / lavaCols) | 0]) : []; },
};

// Boot: ambient floor behind the title screen
player = freshPlayer(); runStats = newRunStats(); loadFloor(1);
showBest();
if (new URLSearchParams(location.search).has('paddiag') || location.hash === '#paddiag') togglePadDiag(true);
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(err => console.warn('Service worker registration failed:', err));
  });
}
requestAnimationFrame(frame);
