# My Best (Magical) Friend (MBMF) — Historical Archive & Provenance

This directory is a **historical reference archive** preserving original character artwork, layered backgrounds, title layers, prologue artwork/components, UI assets, and the complete final December 2015 game-jam-era story script from [`spotco/MBMF_VN`](https://github.com/spotco/MBMF_VN).

> **Runtime Bundle Exclusion:** This directory lives outside `public/` and `src/` and is **never** imported, copied, or shipped in the Vite/GitHub Pages runtime bundle (`dist/`).

---

## Sources & Snapshots

1. **Primary Art & Layered Components (`art/`)**
   - **Repository:** `https://github.com/spotco/MBMF_VN`
   - **Commit:** `53396b47297963a36b22ec92aa9b51f198ef872f` (`master`, 2016-12-27)
   - **Scope (223 unique files; 1 byte-duplicate recorded in `inventory.json` without duplicating bytes):**
     - `art/img/character/` — Kurumi (school/casual/festival), Mana (school/casual/festival/hero), Naoko (school/casual), Yuuto (school/casual/hero), Simone (hero), and `old/` earlier sprites (Raichi normal/demon, earlier Mana hero).
     - `art/img/bg/` — Layered backgrounds and props (apartments day/night, city day/afternoon layers, road day/night, school classroom/hallway/courtyard/roof/shrine, festival, moon hill endings, taxi).
     - `art/img/title/` — Commissioned/polished title illustration layers (`title_kurumi.png`, `title_mana.png`, `title_raichi.png`, `title_simone.png`, `title_bg.png`, `new_logo.png`, `logo_particle.png`).
     - `art/img/prologue_frames/` — Illustrated prologue frames 1–11 and layered components.
     - `art/AnimationSprites/` — Layered prologue animation sprites for Mana (`Character_Mana/`), `battle_bg.png`, and `magic_circle*.png`.
     - `art/img/ui/`, `art/img/item/`, `art/img/effects/`, `art/img/grid/cursor_char/` — Dialogue frames, icons, effects, and map sprites.

2. **Recovered Earlier Historical Snapshots (`art_historical/<commit>/`)**
   - Audited all 249 commits in `MBMF_VN` for art paths deleted or superseded before `53396b47`.
   - **Scope (28 unique byte-distinct files; 60 identical-byte historical duplicates recorded in `inventory.json` and skipped):**
     - `28e526a5` & `c213a1a7`: `bg_title_and_logo.png`, `bg_city_late.png`, `bg_city_monster.png`, `bg_city_monster_2.png`, `bg_city_monster_fight.png`, earlier composite `bg_apartment*.png`, `bg_road.png`, `bg_school_classroom.png`.
     - `5df497ef`: `char_kurumi_normal_gasp.png`, `char_kurumi_festival_gasp.png`, `char_raichi_normal_evil.png`, `char_raichi_normal_sad.png`, `char_raichi_evilsilhouette.png`, `char_raichi_normal_silouhette.png`.
     - `b099e78f`: Earlier Naoko expression set (`char_naoko_*.png`).
     - `ee5f1d34` & `1dfe108a`: Earlier character-specific dialogue bubble frames.

3. **Complete Final December 2015 Game-Jam-Era Script (`script_2015_12/nodescripts/`)**
   - **Repository:** `https://github.com/spotco/MBMF_VN`
   - **Commit:** `df23e922844659d7df9b86fb45205507f5a7a836` (2015-12-18)
   - **Scope (48 `.txt` files, byte-for-byte unchanged):** Complete nodescripts including all branching nodes (`node15-a-115`, `node15-b-116`, `node25-b-125`, `node29-a-129`, etc.) and both expanded endings (`node50.txt` / `node53.txt`). No later 2016/2017 story drafts are archived here. Historical preservation only.

---

## Historical Cast Lineage Note (Do Not Conflate Revisions)

In the original MBMF materials:
- **Raichi** (`img/title/title_raichi.png`, `img/character/old/char_raichi_*.png`, and earlier snapshots) is an earlier character iteration with glasses and silver-slate hair.
- **Yuuto** (`img/character/yuuto/`, `yuuto_casual/`, `yuuto_hero/`, and `prologue_frames/`) is a later 2016 revision without glasses.
- **Kurumi**, **Mana**, **Naoko**, and **Simone** appear across multiple art styles (commissioned title art vs. in-game sprite passes).

This archive preserves all original filenames, commit SHAs, and revisions accurately without inventing equivalence between older Raichi and later Yuuto. In **RobotRPGReborn**, newly generated original pilot artwork reinterprets the three returning silhouettes (keeping **Kurumi** recognizable and named Kurumi, while giving the glasses-wearing male lead and long pink-haired pilot natural new in-game names **Haru** and **Saya**).

---

## Rights & Redistribution Warning

> **IMPORTANT — UNCERTAIN THIRD-PARTY / COMMISSION RIGHTS:**
> Several illustrations, character sprites, title layers, and backgrounds in `art/` and `art_historical/` were commissioned or contributed by third-party artists during MBMF's 2015–2016 development. Original redistribution licenses and transfer-of-rights documentation have **not** been independently verified for public commercial or third-party redistribution.
>
> - Do **not** ship these raw archive files in the public runtime bundle or copy them for public redistribution without verifying rights with the original contributors.
> - `RobotRPGReborn` uses freshly generated original game assets in `public/assets/` inspired by these archived references.

---

## Verification

Full per-file provenance (`archive_path`, `source_commit`, `source_path`, `bytes`, `sha256`, `category`, `rights_status`) and all 61 skipped duplicate-byte references are recorded in [`inventory.json`](./inventory.json).
