# ◈ Dungeon Fall — Descent of Wands

An arcade **Noita-like** dungeon descent for **Android + browser**.

Fight down endless procedural floors. Loot strange wands and spells, hoard
**amber**, and spend it in the shop that appears between levels — armour,
weapons, potions and spells. Tinker your wand there. Then descend deeper,
where everything is faster,meaner and richer. Death is permanent (permadeath);
your best depth is saved.

## Play

**Browser / PWA:** serve the folder and open it:

```bash
npm start          # tiny no-cache static server on :8000 (scripts/serve.mjs)
# → http://localhost:8000
```

**Download / play over Wi-Fi (Anbernic, phone, tablet):** `npm start` listens on
all network interfaces and prints your machine's LAN URL, e.g.
`http://192.168.1.237:8000`. Open that URL in the handheld's browser to play
directly, or download the whole game as one file from the title screen
(**⤓ Download game (.zip)**) or directly at
`http://<your-ip>:8000/dungeon-fall.zip` (`/download` works too). Unzip on the
device or another machine to get a ready-to-serve copy. `npm run build:web`
also writes `dist/dungeon-fall.zip` so the same download button works on the
hosted/GitHub Pages build. (PWA *installation* still requires HTTPS or
localhost, which the live site provides; over plain LAN HTTP use the zip or
play in the browser.)

**Install it as an app (PWA):** visit the game over HTTPS (GitHub Pages,
Netlify, localhost), then use the browser's **Install app** action or tap the
**⤓ Install app** button on the title screen. It runs fullscreen, works
offline via the service worker (`sw.js`), and appears in your home screen /
app drawer like a native app. Works on Android Chrome (add to home screen /
install prompt), desktop Chrome/Edge, and iOS Safari (Share → Add to Home
Screen; apple-touch-icon + standalone meta included).

Works from any static host (itch.io, Netlify, GitHub Pages…). No build step,
no dependencies at runtime — just HTML/CSS/JS modules + service worker.

**Anbernic RG Rotate / square-screen handhelds:** the layout automatically
reframes to a 1:1 square: tighter world framing, compact corner HUD, boss bar
kept clear of the HUD, square-friendly menus/shop/inventory, and virtual
touch controls auto-hide when the built-in gamepad is used. Fully playable
with **D-pad + A/B/X/Y + L1/L2/R1/R2** — no sticks or Start/Select required.

**Android APK release (automatic):** every push to `main` runs
`.github/workflows/android-release.yml`, builds the APK with Capacitor +
Gradle, and refreshes the rolling **`latest-apk`** GitHub Release; pushing a
`v*` tag creates a versioned release. Download the APK from the repo's
**Releases** page and sideload it on the handheld. The APK is debug-signed, so
no secrets are required.

**Android local build (Capacitor wrapper around the same web build):**

```bash
npm install
npm run build:web         # copies the game into dist/ (Capacitor's webDir)
npx cap add android       # once only
npx cap sync              # after every web change: build:web && sync
npx cap open android      # build/run in Android Studio → generate signed .aab
```

A Bluetooth/USB gamepad works on Android Chrome & in the app; without one,
on-screen touch controls appear automatically (toggle with 🎮 in the HUD).

## Controls

Fully playable with **D-pad + A/B/X/Y + L1/L2/R1/R2 alone** — aiming is
automatic (nearest monster, or facing direction), so no right stick, mouse or
Start/Select buttons are required. This is the RG Rotate layout.

| Action | Gamepad (RG Rotate / standard) | Keyboard / mouse | Touch |
|---|---|---|---|
| Move | D-pad / left stick | A D / ← → | Virtual D-pad |
| Jump · **fly (hold mid-air)** | A (hold) | Space / W (hold) | JUMP (hold) |
| **Cast wand** | **R2 / RT** | Mouse hold / J | CAST |
| Melee weapon | X | F | ATK |
| Swap wand (×2) | R1 / RB or Y | Q | SWAP |
| Dash (i-frames) | B or L1 / LB | Shift / K | DASH |
| **Potion** | **L2 / LT** | R | POT |
| Interact / open / descend | A (context) | E | USE |
| Pause | Start or **R1+R2** | Esc / P | ⏸ |
| **Inventory** (pauses) | Select / Back or **L1+L2** | Tab / I | INV button |

Menus (title, mage select, shop, Frank, inventory, pause, death) all work with
D-pad + **A confirm / B back**; pause also resumes with B/Start. A held from
opening a menu is ignored so it can't misfire in gameplay. Optional manual aim:
hold the **right stick** or **mouse** while casting; otherwise D-pad ↑↓ tilts
aim when there is no target.
Shop: **D-pad ↑↓ / ←→** + **A** to buy, **B** backs out; mouse/touch too.

### Android Chrome / RG Rotate gamepad diagnostics

Gamepad discovery is handled by `src/gamepad.js` (`GamepadManager`), modeled on
Greggman's HTML5 Gamepad Test: it **polls `navigator.getGamepads()` every
animation frame from startup**, regardless of game state, and also listens for
`gamepadconnected` / `gamepaddisconnected` events. It keeps fresh Gamepad
object references each frame (Chrome replaces the object every frame), merges
every enumerated pad, handles nonzero / sparse controller indices, accepts
`mapping: ""` nonstandard pads, supports numeric button values, and works for
controllers with no analog sticks (missing/empty `axes`). A conservative
legacy axes-4/5 trigger fallback covers nonstandard pads without trigger
buttons. No framework or WASM layer sits in the game input path — the web build
is vanilla ES modules (`main.js` + `gamepad.js`); only Capacitor is present as
the optional native wrapper.

**Temporary diagnostic overlay:** open the title-screen **Gamepad
diagnostic** button, the in-game **DBG** HUD button, press **F9**, or add
`?paddiag=1` (or `#paddiag`) to the URL. It shows Gamepad API availability +
secure-context status, poll count, detected pad slots/indices, exact `id` and
`mapping`, button count/states/values, axes, and the connection/polling event
log. If the controller is missing: confirm the Chrome tab is focused, press a
button, and check whether `navigator.getGamepads` is available and whether the
log reports `poll-found`. Android back / B navigation during a run is trapped
as pause/close instead of leaving the page.

## How it plays

1. **Descend** — a guaranteed-traversable chain of ridges jutting from the
   walls of a massive cavern drops to a
   portal at the bottom — guarded by the floor's **boss**: slay it to open
   the way and claim its signature wand, themed on its power (the Amberlord
   every 5th floor). Bosses drop either their wand or (50%) a **wand spell
   slot** — equip a wand and press USE on it to permanently add a slot (max 6). Greedy side-alcoves hide chests (amber, potions,
   wands, spells).
   Your spells chip away at ridge rock a little with every hit — sustained
   fire digs tunnels through ridges; the cavern's side walls, roof and the
   boss's floor are bedrock and cannot be dug. Lava pools are liquid: dig
   their supports away and the lava flows out and finds new pools below.
2. **Fight** — Crawlers patrol & hop at you, Gloom Bats dive, Spitter Maws
   shoot, and Crackle Imps bounce relentlessly toward you. Powder barrels
   explode on contact (spell, blade, body, hard fall) carving ~3× a classic
   Fireball's worth of rock — and they chain. Green acid barrels
   rupture into pools of acid that flow downhill and burn anything standing
   in them. Ordinary monsters explode when they die, hurting you and their
   friends — dash through the blast (i-frames) or kill from range. Elites (👑) are worth triple amber.
3. **Loot wands** — every wand has damage ×, cast rate, mana cost, spread and
   2–4 spell slots. Found spells can be **level II/III** — stronger versions
   (more damage, heartier modifiers) that get more common the deeper you go. Spells: Ember Bolt, Fireball (explosive!), Frost Shard, Digging Bolt (weak vs monsters, tears rock at ~75% of a classic Fireball blast)
   (slow), Arc Lightning (chains) + modifiers Scatter / Homing / Pierce / Heavy.
   You carry **two** wands; swap with RB/Q.
4. **Shop between floors** — the portal leads to a real cavern shop room: walk to a pedestal, press USE to buy (armour / weapons / wands / potions / spells / shrine heal), talk to **Frank the Keeper** behind the counter to buy **level-ups of spells you own** (e.g. your Fireball
   → Fireball II). From Depth 5 Frank also sells a **Sparkwisp** pet that
   follows you, shoots foes, phases through rock and can't be harmed. Then
   take the shaft down. Next-tier
   **armour** (+HP, % reduction), **melee weapons**, fresh **wands**, **potions**
   (LT uses heal, then shield), **spells**, and a shrine heal. **Tinker** there:
   slot any spell you've learned into either wand (Noita-style).
5. **Go deeper** — depth ↑ ⇒ monsters ↑HP/↑damage/↑speed/↑count, floors get
   longer, palettes change, lava pools appear. How deep can you get?

## Project layout

```
index.html        shell: HUD, touch controls, title/shop/pause/death overlays
styles.css        all UI styling (gamepad-focus rings in shop, touch layout)
src/main.js       engine: game loop, input (kbd/mouse/gamepad/touch), physics,
                  combat, AI, rendering (Canvas 2D, procedural pixel-art)
src/data.js       spells / wands / enemy defs / armour & weapon tiers / scaling
src/world.js      seeded RNG, procedural floor generation, shop stock
src/audio.js      WebAudio synth SFX + generative dungeon soundtrack (zero audio assets)
sw.js             service worker: precached app shell + offline network-first fallback
manifest.webmanifest + icon-*.png   installable PWA metadata + any/maskable icons
tests/            node:test unit tests for the pure logic (world/wands/shop)
```

Pure logic (`data.js`, `world.js`) has no DOM and is unit-tested:

```bash
npm test
```

## Deploying to GitHub Pages (automatic)

Every push to `main` runs `.github/workflows/build.yml`: it syntax-checks,
tests, builds `dist/`, keeps it as a workflow artifact, then sends a
`workflow_dispatch` call to
[`1simusray/1simusray.github.io`](https://github.com/1simusray/1simusray.github.io),
whose workflow rebuilds the live site pulling this repo's latest `main`.
Result: <https://1simusray.github.io/ambernic/>

That cross-repo poke needs a token, because a workflow's built-in
`GITHUB_TOKEN` only works inside its own repo. One-time setup (create a
fine-grained PAT limited to the Pages repo with Actions read/write, then add
it here as the `PAGES_DISPATCH_TOKEN` secret) is documented in
`1simusray.github.io`'s README. Until the secret exists, builds still pass —
the deploy step just warns and skips.

## Roadmap ideas

- More spell combos (trigger/wrap spells), burning & wet status, destructible terrain
- Mini-map / depth "what's below" peek, boss every 5th depth guarding double loot
- Daily-seed runs + localStorage unlocks between runs (roguelite meta)
- Native Godot port *only if* we outgrow the web build — the web build already
  covers browser + Android from one codebase
