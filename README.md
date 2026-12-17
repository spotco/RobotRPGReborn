# AEGIS LINE: SECTOR 07 — Tactical Mecha Combat Vignette

**Play live on GitHub Pages:** https://spotco.github.io/RobotRPGReborn/

A deliberate, readable real-time-with-pause low-poly 3D + 2D anime mecha squad tactics encounter built in **Three.js + TypeScript**.

## Core Tactical Loop — Telegraph → Pause → Counterplay → Execution

Every enemy projects crisp, readable 3D spatial telegraphs before striking. Hit **`SPACE`** at any moment to freeze time, inspect live firing preview beams (`CORE 2.5×!`, `SHIELD IMMUNE`, `ARC BYPASS`, `BLOCKED`), queue simultaneous movement and signature abilities for all three mechs, and watch your plan snap into action.

### Your Squad
| Mech / Pilot | Weapon | Signature Action (`[Q]`) |
|---|---|---|
| **Renji — `KESTREL-01`** | Twin Pulse Carbines (`2.5×` backstab crits) | **Booster Dash** — Invulnerable jet-dash through danger zones + point-blank Core Breaker burst |
| **Sora — `BASTION-04`** | Magnetic Coil Railgun | **Intercept Rail** — Raises a 5s **Team Aegis Shield Wall** (blocks sniper beams for allies) & **INTERRUPTS** any charging enemy |
| **Mika — `VALKYRIE-07`** | Cover-ignoring Arcing Micro-Mortar | **Starfall EMP** — High-arcing EMP zone that **shatters Goliath's shield**, stuns/exposes hostiles, and pulses nanite heals |

### Enemy Threats & Counterplay
- **Goliath (`SHIELD SIEGE`)**: Impervious 150° frontal shield (ricochets frontal kinetic fire for 0 damage). Locks its facing to charge a massive red **Siege Beam Corridor** that shatters barricades — creating the golden window to **Booster Dash behind its glowing gold back core** or hit it with **Starfall EMP** for a **CORE SHATTER!**
- **Razor-Mantis (`HUNTER`)**: Stalks the west transit-bus alley and projects crimson **Pounce Rings** — dodge the ring to leave it `EXPOSED`, or **Interrupt** it mid-charge with Sora!
- **Lance-01 & Mortar-02 (`WEAVER PRISMS`)**: Alternate between lethal **Sniper Lock** beams (break LOS behind the Bus/Pylon, block with Sora's Aegis Wall, or Interrupt) and cover-flushing **Mortar Rings**.

## Controls
| Input | Action |
|---|---|
| `SPACE` / `TAB` / Top Phase Pill | Toggle **Tactical Pause** ↔ **Live Execution** |
| `1` / `2` / `3` / Click Mech / Click Portrait Card | Select mech (auto-pauses if live) |
| **Click or Drag** on Ground | Issue Move order (magnetically snaps to cover; live preview beams show firing angles) |
| `Q` / Signature Action Button | Aim & queue mech's Signature Action (`ESC` or right-click cancels) |
| **Click Enemy** | Set Focus-Fire target |
| `WASD` / Arrows / Right-Drag / Mouse Wheel | Pan & zoom camera |
| `R` / `M` | Restart encounter / Toggle audio |

## Run Locally & Test
```powershell
npm install
npm run dev        # http://localhost:5179/
npm run build      # Typecheck + Vite production build
npm run test:e2e   # Focused Playwright E2E smoke suite
```
