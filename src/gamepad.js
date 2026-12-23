// ── Central Gamepad API poller ──────────────────────────────────────────────
// Modeled on Greggman's HTML5 Gamepad Test (known to work on Android Chrome /
// Anbernic handhelds): unconditionally poll navigator.getGamepads() every
// animation frame from startup, keep fresh gamepad object references (Chrome
// hands out a new Gamepad object each frame), and ALSO listen for
// gamepadconnected / gamepaddisconnected for immediate updates + diagnostics.
//
// Deliberately tolerant of:
//  - sparse GamepadList arrays + nonzero controller indices
//  - nonstandard mappings (mapping === '') and numeric button entries
//  - controllers with no analog sticks (empty / missing axes)
//  - missing navigator.getGamepads or a throwing implementation

export function buttonValue(b) {
  if (b == null) return 0;
  if (typeof b === 'number') return Math.max(0, Math.min(1, Number.isFinite(b) ? b : 0));
  const v = Number(b.value);
  if (Number.isFinite(v)) return Math.max(0, Math.min(1, v));
  return b.pressed ? 1 : 0;
}

export function buttonPressed(b) {
  if (b == null) return false;
  if (typeof b === 'number') return b > 0.5;
  if (b.pressed) return true;
  const v = Number(b.value);
  return Number.isFinite(v) && v > 0.5;
}

function toArray(x) {
  if (!x) return [];
  if (Array.isArray(x)) return x;
  const out = [];
  const len = Number.isFinite(x.length) ? x.length : 0;
  for (let i = 0; i < len; i++) out.push(x[i]);
  return out;
}

export function normalizePad(raw, slot = 0) {
  if (!raw) return null;
  const index = Number.isInteger(raw.index) ? raw.index : slot;
  return {
    slot,
    index,
    id: typeof raw.id === 'string' ? raw.id : '',
    mapping: typeof raw.mapping === 'string' ? raw.mapping : '',
    connected: raw.connected !== false,
    timestamp: Number(raw.timestamp) || 0,
    buttons: toArray(raw.buttons),
    axes: toArray(raw.axes),
  };
}

export class GamepadManager {
  constructor({
    nav = (typeof navigator !== 'undefined' ? navigator : null),
    target = (typeof window !== 'undefined' ? window : null),
    now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  } = {}) {
    this.nav = nav;
    this.target = target;
    this.now = now;
    this.pads = new Map(); // slot -> normalized pad
    this.events = [];      // recent connection / poll transitions (newest first)
    this.pollCount = 0;
    this.lastError = null;
    this.apiAvailable = !!(nav && typeof nav.getGamepads === 'function');
    this._onConnect = e => this._handleConnect(e);
    this._onDisconnect = e => this._handleDisconnect(e);
    if (target?.addEventListener) {
      target.addEventListener('gamepadconnected', this._onConnect);
      target.addEventListener('gamepaddisconnected', this._onDisconnect);
    }
  }

  dispose() {
    if (this.target?.removeEventListener) {
      this.target.removeEventListener('gamepadconnected', this._onConnect);
      this.target.removeEventListener('gamepaddisconnected', this._onDisconnect);
    }
  }

  _log(type, pad) {
    this.events.unshift({
      t: this.now(),
      type,
      index: pad?.index ?? pad?.slot ?? -1,
      id: pad?.id || '',
      mapping: pad?.mapping || '',
    });
    if (this.events.length > 30) this.events.length = 30;
  }

  _handleConnect(e) {
    this._log('gamepadconnected', e?.gamepad);
    this.poll();
  }

  _handleDisconnect(e) {
    const gp = e?.gamepad;
    this._log('gamepaddisconnected', gp);
    if (gp && Number.isInteger(gp.index)) {
      for (const [slot, p] of this.pads) if (p.index === gp.index) this.pads.delete(slot);
    }
    this.poll();
  }

  // Call once per animation frame (and on focus/connect events).
  poll() {
    this.pollCount++;
    if (!this.apiAvailable) { this.pads.clear(); return; }
    let list;
    try {
      list = this.nav.getGamepads();
    } catch (err) {
      this.lastError = err?.message || String(err);
      return;
    }
    this.lastError = null;
    if (!list) { this._updatePads(new Map()); return; }
    const next = new Map();
    // Index loop, NOT spread/Array.from: sparse GamepadList arrays and
    // implementations where the list isn't iterable both work this way.
    const len = Number.isFinite(list.length) ? list.length : 0;
    for (let slot = 0; slot < len; slot++) {
      let raw;
      try { raw = list[slot]; } catch { continue; }
      if (!raw) continue;
      const pad = normalizePad(raw, slot);
      if (pad) next.set(slot, pad);
    }
    this._updatePads(next);
  }

  _updatePads(next) {
    const prev = this.pads;
    for (const p of next.values()) if (!prev.has(p.slot)) this._log('poll-found', p);
    for (const [slot, p] of prev) if (!next.has(slot)) this._log('poll-lost', p);
    this.pads = next;
  }

  getPads() {
    return [...this.pads.values()].sort((a, b) =>
      (b.buttons.length - a.buttons.length) || (a.index - b.index) || (a.slot - b.slot));
  }

  primary() { return this.getPads()[0] || null; }

  hasActivity() {
    for (const p of this.pads.values()) {
      if (p.buttons.some(buttonPressed)) return true;
      if (p.axes.some(a => Math.abs(Number(a) || 0) > 0.5)) return true;
    }
    return false;
  }

  anyButton(i) {
    for (const p of this.pads.values()) if (buttonPressed(p.buttons[i])) return true;
    return false;
  }

  anyButtonValue(i) {
    let v = 0;
    for (const p of this.pads.values()) v = Math.max(v, buttonValue(p.buttons[i]));
    return v;
  }

  axis(i) {
    let best = 0;
    for (const p of this.pads.values()) {
      const v = Number(p.axes[i]) || 0;
      if (Math.abs(v) > Math.abs(best)) best = v;
    }
    return best;
  }

  // Shoulder triggers: standard buttons 6/7, plus a conservative legacy
  // axes 4/5 fallback for nonstandard pads that expose no trigger buttons.
  trigger(side) {
    const bi = side === 'L' ? 6 : 7;
    if (this.anyButton(bi)) return true;
    for (const p of this.pads.values()) {
      if (p.mapping === 'standard') continue;
      if (p.buttons.length > 7) continue;
      const ai = side === 'L' ? 4 : 5;
      if (p.axes.length > ai && (Number(p.axes[ai]) || 0) > 0.5) return true;
    }
    return false;
  }

  info() {
    return {
      apiAvailable: this.apiAvailable,
      pollCount: this.pollCount,
      lastError: this.lastError,
      pads: this.getPads(),
      events: this.events,
    };
  }
}
