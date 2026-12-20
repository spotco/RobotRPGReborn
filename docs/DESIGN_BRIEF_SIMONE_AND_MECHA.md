# AEGIS LINE — Sector 07
## Design Brief · Four-Pilot Squad & Mecha Art Direction

**Setting** — Minato District, daytime Tokyo  
**Visual direction** — 1990s Japanese real-robot anime meets polished PS1/N64 tactical combat.  
**Design priority** — Preserve the bright Tokyo environment and existing pilot artwork. Give every mech a recognizable silhouette, personality, and battlefield function.

---

## A. Four-Pilot Squad & Combat Roles

**Manami takes Ranged. Simone takes Support.**

Manami's existing indirect-fire artillery and EMP naturally suit the ranged specialist role. Simone becomes a theatrical battlefield medic who delivers repairs through an energy scythe and ribbon-like nanite streams.

### Squad roster

| Key | Pilot | Mech | Callsign | Role |
|---|---|---|---|---|
| 1 | Ren | KESTREL-01 | FLANKER | Attack |
| 2 | Kurumi | BASTION-04 | AEGIS | Defense |
| 3 | Manami | VALKYRIE-07 | ARTILLERY | Ranged |
| 4 | Simone | SERAPH-09 | GRACE | Support |

### Combat statistics

Preserve the existing three pilots' base statistics. Introduce Simone with the following initial balance targets.

| Pilot | HP | Speed | Range | Damage | Fire interval | Q cooldown | Spawn `(x,z)` |
|---|---:|---:|---:|---:|---:|---:|---|
| Ren | 240 | 7.2 | 13.5 | 24 × 2 | 1.55s | 6.5s | `(-9.4, 6.4)` |
| Kurumi | 380 | 4.7 | 20.5 | 58 | 2.35s | 8.0s | `(0.8, 6.3)` |
| Manami | 250 | 5.8 | 22.0 | 42 | 2.65s | 9.0s | `(8.8, 7.1)` |
| Simone | 220 | 6.2 | 15.0 | 18 | 1.40s | 10.0s | `(-4.3, 5.4)` |

Speed in world units/second. Range in world units. Damage per projectile before mitigation. All units initially face `Math.PI` toward the enemy.

### Weapons & signature abilities

| Pilot | Primary weapon | [Q] Signature |
|---|---|---|
| Ren | Twin Pulse Carbines | **BOOSTER DASH** — Dash up to 13.5 units in 0.28s and trigger the existing Core Breaker attack. |
| Kurumi | Magnetic Coil Railgun | **INTERCEPT RAIL** — Interrupt a charging enemy within 22 units and deploy a 5.2s Aegis Wall. |
| Manami | Arcing Micro-Mortar | **STARFALL EMP** — Three 22-damage shells, 24 range, 4.4 radius. Break shields and stun clustered enemies. |
| Simone | Crescent Pulse Scythe | **GRACE BLOOM** — Ground-targeted repair field, 18 range, 4.5 radius. Restore 45 HP immediately and 15 HP/s for 3s. |

### Tactical identity

- **Ren** — High-mobility execution specialist. Take the western street and attack exposed rear cores.
- **Kurumi** — Hold the shopping arcade, absorb frontal pressure and interrupt Goliath's Siege Corridor.
- **Manami** — Fire over the eastern konbini, eliminate distant threats and open shield-break windows.
- **Simone** — Operate between Ren and Kurumi. Fire lavender crescent projectiles and repair allies during committed pushes.
- Grace Bloom affects living allies, including Simone. Cap healing at maximum HP. No revival or overlapping healing stacks.
- Transfer Starfall EMP's existing healing component to Simone's kit. Retain Manami's offensive EMP effects and update her radio dialogue.

### Opening formation

```text
                   NORTH / ENEMY (-Z)
                         GOLIATH

     Commercial Row                  Office Tower

                    Shopping Arcade      Konbini
               SIMONE
       REN             KURUMI             MANAMI

                   SOUTH / CAMERA (+Z)
```

Arena bounds remain `x ∈ [-17.5,17.5]`, `z ∈ [-13.5,13.5]`.

**Opening combo** — Kurumi interrupts → Manami breaks shields → Ren flanks → Simone sustains the advance.

---

## B. Simone Pilot Portrait Generation Spec

**Deliverables**

- `public/assets/pilots/simone.png`
- `public/assets/pilots/simone_action.png`
- Both 512×512, sRGB, RGBA PNG, genuine transparent background.

### Character art direction

| Feature | Direction |
|---|---|
| Identity | Original MBMF Simone, adapted into the AEGIS LINE pilot universe |
| Complexion | Warm medium-deep golden brown, visibly darker than the existing squad |
| Hair | Champagne blonde, two voluminous spiral drill-curls, prominent curled ahoge |
| Eyes | Saturated sapphire blue, expressive upper lashes, luminous catchlights |
| Expression | Playful aristocratic confidence, unmistakable “Simone-sama” energy |
| Suit | Lavender armored flight suit, ivory chest plates, rose piping, gold fasteners |
| Accessories | Pink ribbon hair bow, small gold crescent brooch, dark harness straps |
| Rendering | Fine warm linework, layered cel shading, soft painted highlights, restrained gloss |

Match the existing portraits' head scale, shoulder placement and upper-torso crop. Keep approximately 6–8% top clearance, including the ahoge. Preserve recognizable curls at 64px.

### Neutral portrait — `simone.png`

Use references #1–2 for character identity and #3–5 for rendering and framing.

```text
Create a single Japanese anime tactical RPG pilot portrait of Simone,
an adult woman with warm medium-deep golden-brown skin, bright sapphire
blue eyes, champagne-blonde hair arranged into two large sculpted
spiral drill-curl twin tails, a distinctive curled ahoge and a rose-pink
ribbon bow. She has a playful, aristocratic, self-assured smile,
slightly raised chin and elegant ojou-sama personality.

Wear a fitted futuristic lavender and ivory armored pilot flight suit,
high mechanical collar, dark charcoal shoulder harnesses, gold metal
buckles, rose-pink piping and a small gold crescent-shaped brooch.
Match the supplied Kurumi, Ren and Manami portraits precisely in art
direction, facial proportions, fine dark warm linework, polished anime
cel shading, softly painted hair highlights and material rendering.

Three-quarter upper-torso portrait facing slightly toward viewer-left,
eyes looking at the viewer, both eyes open. Center the face, retain
both drill curls, complete ahoge and shoulder armor. Crop at lower
torso along the bottom edge. Square 512x512 transparent RGBA cutout.
No background, text, border, scenery, glow, weapon or floating effects.
```

### Action cut-in — `simone_action.png`

Use the approved neutral portrait as the primary identity reference.

```text
Create an action cut-in variant of the supplied Simone anime pilot
portrait. Preserve exactly her warm brown complexion, sapphire-blue
eyes, blonde spiral drill-curls, curled ahoge, pink ribbon, facial
identity, lavender and ivory armored pilot suit and gold hardware.

Simone leans forward confidently in a dynamic three-quarter pose,
one blue eye winking, the other bright and focused, mouth open in a
delighted commanding smile. Raise one lavender-gloved hand beside
her face in an elegant theatrical command gesture. Her ribbon tails
and drill curls sweep outward with the motion. Express the playful
confidence of an aristocratic ace declaring her signature ability.

Match the supplied AEGIS LINE pilot action portraits in line weight,
cel shading, painted highlights and head scale. Strong facial
readability at small size. Upper-torso framing, complete ahoge,
clear hand anatomy, square 512x512 transparent RGBA cutout.
No background, typography, speed lines, particles, aura or border.
```

**Acceptance check** — Composite over the dark HUD and bright sky. Reject white fringes, washed-out skin, missing curls, inconsistent suit details or excessive head-size variation.

**Cut-in dialogue** — “Leave it to Simone-sama! You’re all under my protection!”

---

## C. 1990s Japanese Mecha × Low-Poly PS1/N64

### Shared design language

Retain the existing city, daylight, camera composition and terrain scale. Replace the rectangular mech construction with original, purpose-built anime mechanical designs.

- **Head** — Small helmet, angular cheek guards, luminous visor, distinctive antenna crest.
- **Torso** — Broad upper chest tapering into a narrow mechanical waist, paired angled vents.
- **Shoulders** — Sloped, tapered pauldrons with contrasting inset panels.
- **Hips** — Segmented front and side skirt armor over visible dark joints.
- **Legs** — Narrow thighs, pronounced knee guards, flared calves and wedge-shaped feet.
- **Back** — Recognizable thruster backpack, recessed exhausts and role-specific equipment.
- **Geometry** — Chamfer exposed corners, use triangular planes and deliberate negative space.
- **Proportions** — Approximately 6.5 heads tall. Shoulder width around 45% of total height.

The gameplay camera predominantly sees allied backs. **Backpacks, shoulder shapes and weapons must carry pilot recognition from behind.**

### Hero mech specifications

| Mech | Tris | Silhouette & equipment |
|---|---:|---|
| KESTREL-01 | 1,400 | Swept V-fin, narrow waist, swept-back wing thrusters, twin carbines, forearm jet blade |
| BASTION-04 | 1,750 | Heavy split pauldrons, reinforced shins, broad shield gauntlet, shoulder railgun |
| VALKYRIE-07 | 1,500 | Tall swept antennae, twin elevated mortar pods, slim legs, stabilizer fins |
| SERAPH-09 | 1,600 | Crescent crest, curved shoulder shells, twin spiral thruster pods, long energy scythe |

SERAPH's spiral exhaust housings echo Simone's drill-curls. Two rigid pink ribbon-shaped stabilizer fins frame the backpack. The scythe blade projects above one shoulder when idle.

### Exact hero palettes

| Mech | Main armor | Secondary | Accent | Trim | Emissive |
|---|---|---|---|---|---|
| Kestrel | `#294B83` | `#E6E9ED` | `#D9484E` | `#394353` | `#FFB347` |
| Bastion | `#EAE5D4` | `#296867` | `#D7A83E` | `#35464A` | `#38E6D0` |
| Valkyrie | `#303042` | `#59435C` | `#D75283` | `#C9A363` | `#FF6CA8` |
| Seraph | `#A38AD8` | `#F3ECF4` | `#EA85B4` | `#D7AE54` | `#CDB4FF` |

Shared mechanical joints `#202735`. Allocate approximately 55% main armor, 25% secondary, 15% accent/trim and 5% luminous surfaces.

### Blender → GLB → Three.js

- Budget **800–1,800 triangles per hero**, including equipment, and **600–2,200 per enemy**.
- Flat-shaded armor planes, hard normals, selective single-segment bevels.
- Use a shared palette atlas or vertex colors, with separate emissive material where needed.
- Target 2–4 materials per mech. Avoid procedural noise, pixel dithering and dense surface greebles.
- Apply transforms, triangulate before export and preserve named rigid animation nodes.
- Export GLB with Y-up conversion. Verify local `+Z` is forward in Three.js.
- Place root at ground level between feet. Match existing unit heights, collision radii and targeting origins.

```text
root
├── body
│   ├── head
│   ├── leftArm
│   ├── rightArm
│   ├── weaponPivot
│   ├── thruster
│   └── rearCore
├── leftLeg
└── rightLeg
```

`rearCore` is an exposed damage target on Goliath only. Use an empty placeholder elsewhere.

Animate idle torso breathing, opposed leg strides, arm counter-swing, weapon recoil and directional thruster ignition. Preserve procedural animation through the existing `UnitVisual` adapter.

### Enemy visual upgrades

| Enemy | Tris | Redesign |
|---|---:|---|
| Goliath | 2,200 | Hulking wedge-shaped siege chassis, layered frontal shield plates, twin beam cannons, exposed diamond rear reactor |
| Razor-Mantis | 1,200 | Forward-leaning insectoid frame, reverse-jointed legs, oversized hooked forearm blades, narrow predatory visor |
| Weaver | 1,400 | Suspended spider-like chassis, four articulated stabilizers, radial emitter crown, glowing filament projectors |
| Mortar | 800 | Floating armored shell, segmented rotating gyroscope, recessed artillery aperture |

Enemy family palette — obsidian `#211D36`, violet `#55377A`, gunmetal `#41445B`, hostile magenta `#FF368E`, vulnerable core `#FFB43B`.

Use magenta for active threats, amber for exposed weaknesses. Keep attack telegraphs visually separate from armor materials.

---

## D. Four-Card HUD & Gameplay Integration

### 1280×760 layout

Retain a single centered bottom row. Preserve the existing top-left radio panel, combat indicator and upper-right controls.

```text
┌──────────────────────────────────────────────────────────────────┐
│ SECTOR 07                 LIVE COMBAT                HOSTILES 4  │
│ Radio                                                            │
│                                                                  │
│                     UNOBSTRUCTED STREET                          │
│                                                                  │
│      [1 REN]     [2 KURUMI]     [3 MANAMI]     [4 SIMONE]         │
└──────────────────────────────────────────────────────────────────┘
```

| Property | Target |
|---|---|
| Deck width | 984px centered |
| Card dimensions | 240 × 88px |
| Gap / bottom margin | 8px / 12px |
| Portrait | 76 × 84px, bottom-aligned |
| Typography | 13px pilot name, 11px ability, 10px HP |
| Selected state | 2px accent outline, 4px lift |
| Cooldown | Numeric seconds over darkened ability strip |

```css
.squad-deck {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}

.squad-card {
  box-sizing: border-box;
  height: 88px;
  min-width: 0;
}
```

Update the parent deck container to `width: min(984px, calc(100vw - 24px))`.

- Keep key number, portrait, pilot name, HP bar, cover indicator and `[Q]` visible.
- Show role through a small icon. Reserve mech name and detailed stats for hover.
- Use Simone's lavender `#CDB4FF` alongside the existing coral, teal and pink HUD accents.
- Keep the bottom 104px reserved for HUD. Check projected friendly feet and selection rings against this boundary.
- Preserve `SPACE` tactical pause and `[Q]` targeting. Extend direct selection to keys `1–4`.

### Implementation handoff

| File | Required change |
|---|---|
| `types.ts` | Add `ranged` role and `grace_bloom` ability |
| `levelData.ts` | Reclassify Manami, add `ally_simone`, apply roster values |
| `tacticalSim.ts` | Move mortar logic to `ranged`, remove EMP healing, implement Grace Bloom |
| `mechBuilder.ts` | Load GLBs and bind named nodes to `UnitVisual` |
| `gameController.ts` | Enable fourth hotkey, update role-dependent recoil and cut-ins |
| `styles.css` | Implement four-column compact squad deck |

**Definition of done** — All four mechs are identifiable from the default gameplay camera without labels. Simone reads as the original MBMF character alongside the current pilots. Every squad ability has a distinct tactical purpose, and the daytime Minato street remains the visual centerpiece.

*The existing roster values and implementation references were checked against the project. Simone's balance, new mech designs and HUD dimensions are proposed production targets pending playtesting. This brief does not modify the repository.*