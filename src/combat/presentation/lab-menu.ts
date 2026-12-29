import defaultScenarioJson from '../../../content/combat/scenario.json';
import defaultTuningJson from '../../../content/combat/tuning.json';
import {
  canonicalStringify,
  CombatReplay,
  Observation,
  ObjectiveConfig,
  ScenarioConfig,
  SkillConfig,
  TuningConfig,
  UnitConfig,
  VerificationResult,
  WaveConfig,
} from '../core';
import {
  LevelCatalog,
  LevelCatalogEntry,
  LevelPackageManifest,
  LevelReplayRef,
  LevelVariantSpec,
  ResolvedLevelPackage,
  resolveLevelPackage,
  SharedAssetLibrary,
} from '../levels';
import { getSkillGlyph } from './medallion-overlay';

export interface ActiveLevelInfo {
  id: string;
  version: string;
  displayName: string;
  variantId: string | null;
  schemaVersion: 5 | 6;
  ruleset: string;
  manifest: Readonly<LevelPackageManifest> | null;
}

export interface LabMenuCallbacks {
  getCurrentLevel(): ActiveLevelInfo;
  getCurrentContent(): { tuning: Readonly<TuningConfig>; scenario: Readonly<ScenarioConfig> };
  getCurrentObservation(): Observation;
  onLaunchLevel(levelId: string, variantId?: string | null): Promise<Observation>;
  onApplyVariant(variantId: string): Promise<Observation>;
  onExportReplay(): CombatReplay;
  onVerifyReplay(replay: CombatReplay): VerificationResult;
  onLoadReplay(replay: CombatReplay): Observation;
  onRunDslScript(source: string): { ok: boolean; message: string };
  onClose(): void;
}

export const FALLBACK_FIRST_BREACH_ENTRY: LevelCatalogEntry = {
  id: 'first_breach',
  manifestPath: '',
  displayName: 'First Breach',
  category: 'reference',
  version: '5.0.0',
  tags: ['reference', 'v5', 'tokyo', 'squad'],
  summary: 'Canonical 4-pilot Tokyo tactical breach against Sentinel, Mortar, and Hound.',
};

export const FALLBACK_FIRST_BREACH_MANIFEST: LevelPackageManifest = {
  packageVersion: 1,
  id: 'first_breach',
  version: '5.0.0',
  displayName: 'First Breach',
  subtitle: 'Canonical Reference Encounter',
  category: 'reference',
  tags: ['reference', 'v5', 'tokyo', 'squad'],
  author: 'RobotRPGReborn',
  description:
    'Canonical 4-pilot tactical encounter in daytime Tokyo. Break the Sentinel, neutralize the Mortar and Hound, and preserve the squad.',
  tuningFile: 'tuning.json',
  scenarioFile: 'scenario.json',
  variants: {},
  replays: [
    {
      id: 'win_replay',
      label: 'Reference Victory Replay',
      path: 'content/combat/replays/win.replay.json',
      kind: 'replay',
    },
    {
      id: 'win_script',
      label: 'Reference Victory Script',
      path: 'content/combat/replays/strategy_win.txt',
      kind: 'dsl',
    },
  ],
};

const VALID_CATEGORIES = new Set<string>(['reference', 'assault', 'defense', 'custom']);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeContentUrl(relPath: string): string {
  const clean = relPath.replace(/^\/+/, '');
  if (clean.startsWith('content/')) return `./${clean}`;
  return `./content/levels/${clean}`;
}

function dirnameRel(p: string): string {
  const clean = p.replace(/^\/+/, '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(0, idx) : '';
}

function formatObjectiveDesc(obj: ObjectiveConfig): string {
  switch (obj.kind) {
    case 'eliminateAll':
      return `Eliminate all hostiles${obj.requireClearWaves ? ' (including reinforcement waves)' : ''} · min ${obj.minimumSurvivingAllies} surviving ally`;
    case 'defeatTargets':
      return `Defeat priority targets: ${obj.targetIds.join(', ')}`;
    case 'captureZone':
      return `Capture & hold ${obj.zoneIds.join(', ')} for ${(obj.holdTicks / 10).toFixed(1)}s${obj.requireUncontested ? ' (uncontested)' : ''}`;
    case 'defendTarget':
      return `Defend ${obj.targetUnitId ?? obj.zoneId ?? 'objective'} for ${(obj.surviveTicks / 10).toFixed(1)}s${obj.requireClearWaves ? ' + clear waves' : ''}`;
    case 'survive':
      return `Survive for ${(obj.surviveTicks / 10).toFixed(1)}s (min ${obj.minimumSurvivingAllies} allies)`;
    case 'destroyObstacles':
      return `Destroy target structures: ${obj.obstacleIds.join(', ')}`;
    case 'compound':
      return `${obj.mode === 'all' ? 'Complete ALL' : 'Complete ANY'}: ${obj.subObjectives.map(formatObjectiveDesc).join(' + ')}`;
  }
}

function formatWaveTrigger(w: WaveConfig): string {
  const t = w.trigger;
  switch (t.kind) {
    case 'tick':
      return `At T=${t.atTick} (${(t.atTick / 10).toFixed(1)}s)`;
    case 'enemies_remaining':
      return `Enemies remaining ≤ ${t.count}`;
    case 'unit_dead':
      return `When ${t.unitId} is defeated`;
    case 'unit_hp_pct':
      return `When ${t.unitId} HP ≤ ${Math.round(t.maxBps / 100)}%`;
    case 'zone_entered':
      return `When ${t.team} enters ${t.zoneId}`;
    case 'obstacle_destroyed':
      return `When ${t.obstacleId} is destroyed`;
    case 'objective_progress':
      return `Objective progress ≥ ${t.minPct}%`;
  }
}

function summarizeSkillStats(sk: SkillConfig): string[] {
  const bits: string[] = [];
  bits.push(`Kind: ${sk.kind}`);
  bits.push(`Cost: ${sk.energy} NRG`);
  bits.push(`CD: ${(sk.cooldownTicks / 10).toFixed(1)}s`);
  if (sk.range > 0) bits.push(`Range: ${(sk.range / 1000).toFixed(1)}m`);
  if (sk.damage) bits.push(`DMG: ${sk.damage}`);
  if (sk.rearDamage) bits.push(`Rear: ${sk.rearDamage}`);
  if (sk.break) bits.push(`BRK: ${sk.break}`);
  if (sk.heal) bits.push(`Heal: +${sk.heal}`);
  if (sk.shieldAmount) bits.push(`Shield: +${sk.shieldAmount}`);
  if (sk.radius) bits.push(`Radius: ${(sk.radius / 1000).toFixed(1)}m`);
  if (sk.lineWidthMm) bits.push(`Width: ${(sk.lineWidthMm / 1000).toFixed(1)}m`);
  if (sk.pullMm) bits.push(`Pull: ${(sk.pullMm / 1000).toFixed(1)}m`);
  if (sk.knockbackMm) bits.push(`KB: ${(sk.knockbackMm / 1000).toFixed(1)}m`);
  if (sk.statusId) bits.push(`Status: ${sk.statusId.toUpperCase()}`);
  if (sk.pierceCover) bits.push('Pierces Cover');
  if (sk.pierceUnits) bits.push('Pierces Units');
  return bits;
}

export class BrowserLevelRepository {
  private catalogCache: LevelCatalogEntry[] | null = null;
  private sharedAssetsCache: SharedAssetLibrary | null = null;

  async listLevels(forceRefresh = false): Promise<LevelCatalogEntry[]> {
    if (this.catalogCache && !forceRefresh) {
      return this.catalogCache.map((e) => ({ ...e, tags: [...e.tags] }));
    }
    let entries: LevelCatalogEntry[] = [];
    try {
      const res = await fetch('./content/levels/index.json', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as Partial<LevelCatalog>;
        if (Array.isArray(data.levels)) {
          entries = data.levels.filter((e) => e && typeof e.id === 'string');
        }
      }
    } catch {
      // Fallback to First Breach entry below
    }

    if (!entries.some((e) => e.id === 'first_breach')) {
      entries = [FALLBACK_FIRST_BREACH_ENTRY, ...entries];
    }
    this.catalogCache = entries;
    return entries.map((e) => ({ ...e, tags: [...e.tags] }));
  }

  async loadSharedAssets(): Promise<SharedAssetLibrary | null> {
    if (this.sharedAssetsCache) return this.sharedAssetsCache;
    try {
      const res = await fetch('./content/shared/assets.json', { cache: 'no-store' });
      if (res.ok) {
        this.sharedAssetsCache = (await res.json()) as SharedAssetLibrary;
        return this.sharedAssetsCache;
      }
    } catch {
      // Optional if level doesn't extend shared assets
    }
    return null;
  }

  async loadLegacyFirstBreach(): Promise<ResolvedLevelPackage> {
    let tuning: TuningConfig = defaultTuningJson as unknown as TuningConfig;
    let scenario: ScenarioConfig = defaultScenarioJson as unknown as ScenarioConfig;
    try {
      const [tRes, sRes] = await Promise.all([
        fetch('./content/combat/tuning.json', { cache: 'no-store' }),
        fetch('./content/combat/scenario.json', { cache: 'no-store' }),
      ]);
      if (tRes.ok && sRes.ok) {
        tuning = (await tRes.json()) as TuningConfig;
        scenario = (await sRes.json()) as ScenarioConfig;
      }
    } catch {
      // Fallback to bundled JSON
    }
    return {
      manifest: FALLBACK_FIRST_BREACH_MANIFEST,
      variantId: null,
      tuning,
      scenario,
      warnings: [],
    };
  }

  async loadLevelPackage(levelId: string, variantId?: string | null): Promise<ResolvedLevelPackage> {
    const entries = await this.listLevels(false);
    const entry = entries.find((e) => e.id === levelId);
    if (!entry) {
      throw new Error(`Level "${levelId}" not found in catalog`);
    }
    if (!entry.manifestPath && levelId === 'first_breach') {
      return this.loadLegacyFirstBreach();
    }

    const manifestUrl = normalizeContentUrl(entry.manifestPath);
    const mRes = await fetch(manifestUrl, { cache: 'no-store' });
    if (!mRes.ok) {
      if (levelId === 'first_breach') return this.loadLegacyFirstBreach();
      throw new Error(`Failed to fetch manifest for "${levelId}" (${mRes.status})`);
    }
    const manifest = (await mRes.json()) as LevelPackageManifest;
    const baseDir = dirnameRel(entry.manifestPath);
    const joinRel = (file: string) => (baseDir ? `${baseDir}/${file}` : file);

    const [tRes, sRes, sharedAssets] = await Promise.all([
      fetch(normalizeContentUrl(joinRel(manifest.tuningFile)), { cache: 'no-store' }),
      fetch(normalizeContentUrl(joinRel(manifest.scenarioFile)), { cache: 'no-store' }),
      this.loadSharedAssets(),
    ]);

    if (!tRes.ok) {
      throw new Error(`Failed to fetch tuning "${manifest.tuningFile}" for "${levelId}" (${tRes.status})`);
    }
    if (!sRes.ok) {
      throw new Error(`Failed to fetch scenario "${manifest.scenarioFile}" for "${levelId}" (${sRes.status})`);
    }

    const rawTuning = await tRes.json();
    const rawScenario = await sRes.json();

    return resolveLevelPackage({
      manifest,
      rawTuning,
      rawScenario,
      sharedAssets,
      variantId: variantId ?? null,
    });
  }

  async fetchLevelResourceText(ref: LevelReplayRef, manifestPath?: string): Promise<string> {
    let url: string;
    if (ref.path.startsWith('content/') || ref.path.startsWith('/content/')) {
      url = normalizeContentUrl(ref.path);
    } else if (manifestPath) {
      const dir = dirnameRel(manifestPath);
      url = normalizeContentUrl(dir ? `${dir}/${ref.path}` : ref.path);
    } else {
      url = normalizeContentUrl(ref.path);
    }
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Failed to fetch ${ref.label} (${res.status})`);
    }
    return await res.text();
  }
}

type LabTab = 'gallery' | 'loadouts' | 'variants';

export class LabMenuUI {
  private readonly modal: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly repo: BrowserLevelRepository;
  private readonly callbacks: LabMenuCallbacks;
  private open = false;
  private activeTab: LabTab = 'gallery';
  private catalog: LevelCatalogEntry[] = [];
  private statusMessage = '';
  private statusTone: 'ok' | 'err' | 'muted' = 'muted';
  private inFlightLoad = false;

  constructor(
    modal: HTMLElement,
    repo: BrowserLevelRepository,
    callbacks: LabMenuCallbacks
  ) {
    this.modal = modal;
    this.repo = repo;
    this.callbacks = callbacks;

    this.modal.innerHTML = `
      <div class="lab-dialog" role="dialog" aria-modal="true" aria-label="Level Design Lab">
        <div class="lab-head">
          <div class="lab-head-left">
            <span class="lab-badge">LEVEL DESIGN LAB</span>
            <h2 class="lab-title" id="lab-modal-title">ENCOUNTER GALLERY &amp; INSPECTOR</h2>
          </div>
          <div class="lab-tabs" role="tablist">
            <button type="button" class="lab-tab active" role="tab" data-lab-tab="gallery" data-testid="lab-tab-gallery" aria-selected="true">ENCOUNTERS</button>
            <button type="button" class="lab-tab" role="tab" data-lab-tab="loadouts" data-testid="lab-tab-loadouts" aria-selected="false">LOADOUTS &amp; BRIEF</button>
            <button type="button" class="lab-tab" role="tab" data-lab-tab="variants" data-testid="lab-tab-variants" aria-selected="false">VARIANTS &amp; REPLAYS</button>
          </div>
          <button type="button" class="lab-close-btn" id="lab-close-btn" data-testid="lab-close-btn" aria-label="Close Lab Menu">✕</button>
        </div>
        <div class="lab-status hidden" id="lab-status-bar"></div>
        <div class="lab-body" id="lab-modal-body"></div>
      </div>
    `;

    this.bodyEl = this.modal.querySelector('#lab-modal-body') as HTMLElement;
    this.statusEl = this.modal.querySelector('#lab-status-bar') as HTMLElement;

    // Close when clicking backdrop outside dialog
    this.modal.addEventListener('click', (e) => {
      if (e.target === this.modal) {
        this.close();
      }
    });

    this.modal.querySelector('#lab-close-btn')?.addEventListener('click', () => this.close());
    this.modal.querySelectorAll<HTMLButtonElement>('[data-lab-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.getAttribute('data-lab-tab') as LabTab;
        if (tab) {
          this.activeTab = tab;
          this.syncTabButtons();
          this.renderTab();
        }
      });
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  async openMenu(tab?: LabTab): Promise<void> {
    if (tab) this.activeTab = tab;
    this.open = true;
    this.statusMessage = '';
    this.syncStatus();
    this.modal.classList.remove('hidden');
    this.syncTabButtons();
    this.catalog = await this.repo.listLevels(false);
    this.renderTab();
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.modal.classList.add('hidden');
    this.callbacks.onClose();
  }

  refresh(): void {
    if (!this.open) return;
    this.renderTab();
  }

  private setStatus(msg: string, tone: 'ok' | 'err' | 'muted'): void {
    this.statusMessage = msg;
    this.statusTone = tone;
    this.syncStatus();
  }

  private syncStatus(): void {
    if (!this.statusMessage) {
      this.statusEl.classList.add('hidden');
      this.statusEl.textContent = '';
      return;
    }
    this.statusEl.classList.remove('hidden', 'ok', 'err', 'muted');
    this.statusEl.classList.add(this.statusTone);
    this.statusEl.textContent = this.statusMessage;
  }

  private syncTabButtons(): void {
    this.modal.querySelectorAll<HTMLButtonElement>('[data-lab-tab]').forEach((btn) => {
      const isAct = btn.getAttribute('data-lab-tab') === this.activeTab;
      btn.classList.toggle('active', isAct);
      btn.setAttribute('aria-selected', String(isAct));
    });
  }

  private setLoadButtonsDisabled(disabled: boolean): void {
    this.bodyEl
      .querySelectorAll<HTMLButtonElement>('[data-launch-level], #lab-apply-variant-btn')
      .forEach((b) => {
        b.disabled = disabled;
      });
  }

  private renderTab(): void {
    if (this.activeTab === 'gallery') {
      this.renderGalleryTab();
    } else if (this.activeTab === 'loadouts') {
      this.renderLoadoutsTab();
    } else {
      this.renderVariantsTab();
    }
  }

  private renderGalleryTab(): void {
    const active = this.callbacks.getCurrentLevel();
    const cardsHtml = this.catalog
      .map((entry) => {
        const isCurrent = entry.id === active.id;
        const safeCat = VALID_CATEGORIES.has(entry.category) ? entry.category : 'custom';
        const catCls = `cat-${safeCat}`;
        const tagsHtml = entry.tags
          .map((t) => `<span class="lab-tag">${escapeHtml(t)}</span>`)
          .join('');
        return `
          <article class="lab-level-card${isCurrent ? ' active' : ''}" data-testid="level-card-${escapeHtml(entry.id)}">
            <div class="lab-card-top">
              <div class="lab-card-title-row">
                <h3 class="lab-card-title">${escapeHtml(entry.displayName)}</h3>
                <span class="lab-ver">v${escapeHtml(entry.version)}</span>
              </div>
              <div class="lab-card-badges">
                <span class="lab-cat ${escapeHtml(catCls)}">${escapeHtml(safeCat.toUpperCase())}</span>
                ${isCurrent ? '<span class="lab-active-pill">ACTIVE</span>' : ''}
              </div>
            </div>
            <p class="lab-card-summary">${escapeHtml(entry.summary)}</p>
            <div class="lab-card-tags">${tagsHtml}</div>
            <div class="lab-card-foot">
              <span class="lab-card-id">${escapeHtml(entry.id)}</span>
              <button
                type="button"
                class="lab-launch-btn"
                data-launch-level="${escapeHtml(entry.id)}"
                data-testid="launch-level-${escapeHtml(entry.id)}"
                ${this.inFlightLoad ? 'disabled' : ''}
              >${isCurrent ? 'RELAUNCH' : 'PLAY / LAUNCH'}</button>
            </div>
          </article>
        `;
      })
      .join('');

    this.bodyEl.innerHTML = `
      <div class="lab-section-note">
        Select an isolated level package to launch directly in the live 3D/2D tactical engine. Current: <strong>${escapeHtml(active.displayName)}</strong> (${escapeHtml(active.ruleset)}${active.variantId ? ` · variant: ${escapeHtml(active.variantId)}` : ''}).
      </div>
      <div class="lab-gallery-grid">${cardsHtml}</div>
    `;

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-launch-level]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (this.inFlightLoad) return;
        const lid = btn.getAttribute('data-launch-level')!;
        this.inFlightLoad = true;
        this.setLoadButtonsDisabled(true);
        try {
          this.setStatus(`Loading level "${lid}"...`, 'muted');
          await this.callbacks.onLaunchLevel(lid, null);
          this.setStatus('', 'muted');
          this.close();
        } catch (err) {
          this.setStatus(`Failed to launch "${lid}": ${err instanceof Error ? err.message : String(err)}`, 'err');
        } finally {
          this.inFlightLoad = false;
          this.setLoadButtonsDisabled(false);
        }
      });
    });
  }

  private renderLoadoutsTab(): void {
    const active = this.callbacks.getCurrentLevel();
    const { tuning, scenario } = this.callbacks.getCurrentContent();
    const obs = this.callbacks.getCurrentObservation();

    const plats = scenario.platforms ?? [];
    const ramps = scenario.ramps ?? [];
    const zones = scenario.terrainZones ?? [];
    const waves = scenario.waves ?? [];

    const renderUnitCard = (unitId: string, spawnId: string, uCfg: UnitConfig) => {
      const qId = uCfg.skills.Q;
      const eId = uCfg.skills.E;
      const qSk = tuning.skills[qId];
      const eSk = tuning.skills[eId];

      const mkSkillBox = (slot: 'Q' | 'E', sk: SkillConfig | undefined, skId: string) => {
        if (!sk) return '';
        const glyph = getSkillGlyph(skId, uCfg.role, sk.kind);
        const stats = summarizeSkillStats(sk)
          .map((s) => `<span class="lab-stat-pill">${escapeHtml(s)}</span>`)
          .join('');
        return `
          <div class="lab-skill-card" data-testid="loadout-skill-${escapeHtml(spawnId)}-${slot}">
            <div class="lab-skill-head">
              <span class="lab-skill-slot">${slot}</span>
              <span class="lab-skill-glyph">${glyph}</span>
              <span class="lab-skill-name">${escapeHtml(sk.displayName)}</span>
              <span class="lab-skill-tgt">${escapeHtml(sk.target.toUpperCase())}</span>
            </div>
            <div class="lab-skill-stats">${stats}</div>
          </div>
        `;
      };

      return `
        <div class="lab-unit-card ${uCfg.team === 'ally' ? 'team-ally' : 'team-enemy'}">
          <div class="lab-unit-head">
            <div>
              <div class="lab-unit-name">${escapeHtml(uCfg.displayName)} <span class="lab-unit-frame">${escapeHtml(uCfg.frame)}</span></div>
              <div class="lab-unit-meta">ID: ${escapeHtml(spawnId)} (${escapeHtml(unitId)}) · Role: ${escapeHtml(uCfg.role)}</div>
            </div>
            <div class="lab-unit-nums">
              <span>HP <b>${uCfg.maxHp}</b></span>
              <span>NRG <b>${uCfg.maxEnergy}</b></span>
              <span>BRK <b>${uCfg.maxBreak}</b></span>
              <span>SPD <b>${uCfg.speed}</b></span>
              <span>WT <b>${uCfg.weight}</b></span>
            </div>
          </div>
          <div class="lab-auto-row">
            Auto: <strong>${escapeHtml(uCfg.auto.displayName)}</strong> · ${uCfg.auto.damage} DMG / ${uCfg.auto.break} BRK · Range ${(uCfg.auto.range / 1000).toFixed(1)}m · Interval ${(uCfg.auto.intervalTicks / 10).toFixed(1)}s
          </div>
          <div class="lab-skills-pair">
            ${mkSkillBox('Q', qSk, qId)}
            ${mkSkillBox('E', eSk, eId)}
          </div>
        </div>
      `;
    };

    const allyCards = scenario.allies
      .map((sp) => {
        const uCfg = tuning.units[sp.unit];
        return uCfg ? renderUnitCard(sp.unit, sp.id, uCfg) : '';
      })
      .join('');

    // Collect distinct enemy spawns + wave spawns
    const seenEnemySpawns = new Set<string>();
    const enemyCardsList: string[] = [];
    for (const sp of scenario.enemies) {
      seenEnemySpawns.add(sp.id);
      const uCfg = tuning.units[sp.unit];
      if (uCfg) enemyCardsList.push(renderUnitCard(sp.unit, sp.id, uCfg));
    }
    for (const w of waves) {
      for (const sp of w.spawns) {
        if (seenEnemySpawns.has(sp.id)) continue;
        seenEnemySpawns.add(sp.id);
        const uCfg = tuning.units[sp.unit];
        if (uCfg) enemyCardsList.push(renderUnitCard(sp.unit, `${sp.id} [Wave ${w.id}]`, uCfg));
      }
    }

    const terrainItems: string[] = [
      `Arena: ${(scenario.arena.width / 1000).toFixed(1)}m × ${(scenario.arena.depth / 1000).toFixed(1)}m`,
      `Obstacles: ${scenario.obstacles.length} (${scenario.obstacles.filter((o) => o.kind === 'high').length} walls, ${scenario.obstacles.filter((o) => o.kind === 'low').length} low cover)`,
    ];
    if (plats.length > 0) {
      terrainItems.push(
        `Platforms (${plats.length}): ${plats.map((p) => `${p.label ?? p.id} (+${(p.elevationMm / 1000).toFixed(1)}m)`).join(', ')}`
      );
    }
    if (ramps.length > 0) {
      terrainItems.push(`Ramps (${ramps.length}): sloped elevation connectors`);
    }
    if (zones.length > 0) {
      const byKind = (k: string) => zones.filter((z) => z.kind === k).length;
      const zBits = [
        byKind('slow') ? `${byKind('slow')} Slow` : '',
        byKind('boost') ? `${byKind('boost')} Boost` : '',
        byKind('hazard') ? `${byKind('hazard')} Hazard` : '',
        byKind('capture') ? `${byKind('capture')} Capture/Defend` : '',
      ].filter(Boolean);
      terrainItems.push(`Terrain Zones: ${zBits.join(' · ')}`);
    }

    const wavesHtml =
      waves.length > 0
        ? `<div class="lab-brief-block">
            <h4 class="lab-subhead">REINFORCEMENT WAVES (${waves.length})</h4>
            <div class="lab-wave-list">
              ${waves
                .map(
                  (w) => `
                <div class="lab-wave-row">
                  <strong>${escapeHtml(w.label ?? w.id)}</strong>
                  <span>Trigger: ${escapeHtml(formatWaveTrigger(w))}</span>
                  <span>Spawns: ${escapeHtml(w.spawns.map((s) => `${s.unit} (${s.id})`).join(', '))}</span>
                </div>`
                )
                .join('')}
            </div>
          </div>`
        : '';

    this.bodyEl.innerHTML = `
      <div class="lab-brief-block">
        <div class="lab-brief-top">
          <div>
            <h3 class="lab-brief-title">${escapeHtml(active.displayName)}</h3>
            <div class="lab-brief-sub">${escapeHtml(active.manifest?.description ?? `${scenario.displayName} (${active.ruleset})`)}</div>
          </div>
          <div class="lab-brief-meta">
            <span>Schema v${active.schemaVersion}</span>
            <span>Time Limit: ${(scenario.timeLimitTicks / 10).toFixed(0)}s</span>
            ${active.variantId ? `<span>Variant: ${escapeHtml(active.variantId)}</span>` : ''}
          </div>
        </div>
        <div class="lab-obj-box">
          <strong>OBJECTIVE:</strong> ${escapeHtml(obs.objectiveState?.summary ?? formatObjectiveDesc(scenario.objective))}
        </div>
        <div class="lab-terrain-legend">
          ${terrainItems.map((it) => `<span class="lab-legend-chip">${escapeHtml(it)}</span>`).join('')}
        </div>
      </div>

      ${wavesHtml}

      <div class="lab-brief-block">
        <h4 class="lab-subhead">ALLY SQUAD LOADOUT (${scenario.allies.length})</h4>
        <div class="lab-units-grid">${allyCards}</div>
      </div>

      <div class="lab-brief-block">
        <h4 class="lab-subhead">HOSTILE ARCHETYPES (${enemyCardsList.length})</h4>
        <div class="lab-units-grid">${enemyCardsList.join('')}</div>
      </div>
    `;
  }

  private renderVariantsTab(): void {
    const active = this.callbacks.getCurrentLevel();
    const variants: Record<string, LevelVariantSpec> = active.manifest?.variants ?? {};
    const variantKeys = Object.keys(variants);
    const currentVariant = active.variantId ?? 'default';

    const variantOptionsHtml = [
      `<option value="default"${currentVariant === 'default' ? ' selected' : ''}>default — Baseline Level Tuning</option>`,
      ...variantKeys.map(
        (vid) =>
          `<option value="${escapeHtml(vid)}"${currentVariant === vid ? ' selected' : ''}>${escapeHtml(vid)} — ${escapeHtml(variants[vid].displayName)}</option>`
      ),
    ].join('');

    const bundledReplays = active.manifest?.replays ?? [];
    const bundledHtml =
      bundledReplays.length > 0
        ? bundledReplays
            .map(
              (r) => `
            <div class="lab-replay-row">
              <div>
                <strong>${escapeHtml(r.label)}</strong>
                <span class="lab-replay-kind">${r.kind === 'replay' ? 'VERIFIED REPLAY' : 'DSL SCRIPT'}</span>
              </div>
              <button type="button" class="lab-btn-sm" data-bundled-replay="${escapeHtml(r.id)}">
                ${r.kind === 'replay' ? 'LOAD REPLAY' : 'RUN SCRIPT'}
              </button>
            </div>`
            )
            .join('')
        : '<div class="lab-empty-note">No bundled replays or scripts declared in this level package.</div>';

    this.bodyEl.innerHTML = `
      <div class="lab-brief-block">
        <h4 class="lab-subhead">LOCAL TUNING VARIANT SWITCHER</h4>
        <div class="lab-variant-row">
          <select id="lab-variant-select" class="lab-select" data-testid="variant-select">
            ${variantOptionsHtml}
          </select>
          <button type="button" class="lab-launch-btn" id="lab-apply-variant-btn" data-testid="apply-variant-btn"${this.inFlightLoad ? ' disabled' : ''}>
            APPLY VARIANT &amp; RESTART
          </button>
        </div>
        <div id="lab-variant-desc" class="lab-variant-desc"></div>
      </div>

      <div class="lab-brief-block">
        <h4 class="lab-subhead">REPLAY EXPORT &amp; VERIFIED IMPORT</h4>
        <div class="lab-replay-actions">
          <button type="button" class="lab-btn-sm accent" id="lab-export-replay-btn" data-testid="replay-export-btn">
            EXPORT CURRENT REPLAY JSON
          </button>
          <label class="lab-btn-sm file-label">
            LOAD REPLAY FILE
            <input type="file" id="lab-replay-file-input" accept=".json,application/json" style="display:none" />
          </label>
          <button type="button" class="lab-btn-sm" id="lab-load-replay-btn" data-testid="replay-load-btn">
            VERIFY &amp; LOAD PASTED JSON
          </button>
        </div>
        <textarea
          id="lab-replay-textarea"
          class="lab-textarea"
          data-testid="replay-paste-input"
          rows="7"
          placeholder="Paste a CombatReplay JSON here or click Export Current Replay JSON..."
        ></textarea>
      </div>

      <div class="lab-brief-block">
        <h4 class="lab-subhead">BUNDLED LEVEL REPLAYS &amp; SCRIPTS</h4>
        <div class="lab-bundled-list">${bundledHtml}</div>
      </div>
    `;

    const sel = this.bodyEl.querySelector('#lab-variant-select') as HTMLSelectElement;
    const descEl = this.bodyEl.querySelector('#lab-variant-desc') as HTMLElement;
    const updateDesc = () => {
      const v = sel.value;
      descEl.textContent =
        v === 'default'
          ? 'Standard baseline tuning and scenario configuration for this level.'
          : variants[v]?.description ?? '';
    };
    updateDesc();
    sel.addEventListener('change', updateDesc);

    this.bodyEl.querySelector('#lab-apply-variant-btn')?.addEventListener('click', async () => {
      if (this.inFlightLoad) return;
      const v = sel.value;
      this.inFlightLoad = true;
      this.setLoadButtonsDisabled(true);
      try {
        this.setStatus(`Applying variant "${v}"...`, 'muted');
        await this.callbacks.onApplyVariant(v);
        this.setStatus(`Loaded variant "${v}" cleanly!`, 'ok');
        this.renderVariantsTab();
      } catch (err) {
        this.setStatus(`Failed to apply variant: ${err instanceof Error ? err.message : String(err)}`, 'err');
      } finally {
        this.inFlightLoad = false;
        this.setLoadButtonsDisabled(false);
      }
    });

    const textarea = this.bodyEl.querySelector('#lab-replay-textarea') as HTMLTextAreaElement;

    this.bodyEl.querySelector('#lab-export-replay-btn')?.addEventListener('click', () => {
      try {
        const rep = this.callbacks.onExportReplay();
        const json = canonicalStringify(rep);
        textarea.value = json;
        try {
          const blob = new Blob([json], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${active.id}_t${rep.endTick}.replay.json`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        } catch {
          // Ignore download errors in headless environments
        }
        this.setStatus(`Exported verified replay (${rep.commands.length} commands, endTick=${rep.endTick}).`, 'ok');
      } catch (err) {
        this.setStatus(`Export failed: ${err instanceof Error ? err.message : String(err)}`, 'err');
      }
    });

    const verifyAndLoadText = (raw: string) => {
      try {
        const parsed = JSON.parse(raw) as CombatReplay;
        const ver = this.callbacks.onVerifyReplay(parsed);
        if (!ver.ok) {
          this.setStatus(`Replay verification FAILED at ${ver.mismatchPath ?? 'unknown'} (tick ${ver.tick})`, 'err');
          return;
        }
        this.callbacks.onLoadReplay(parsed);
        this.setStatus(`Replay verified & loaded cleanly at T=${parsed.endTick}!`, 'ok');
        this.close();
      } catch (err) {
        this.setStatus(`Replay load failed: ${err instanceof Error ? err.message : String(err)}`, 'err');
      }
    };

    this.bodyEl.querySelector('#lab-load-replay-btn')?.addEventListener('click', () => {
      const raw = textarea.value.trim();
      if (!raw) {
        this.setStatus('Paste a replay JSON first.', 'err');
        return;
      }
      verifyAndLoadText(raw);
    });

    const fileInput = this.bodyEl.querySelector('#lab-replay-file-input') as HTMLInputElement;
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const text = await file.text();
      textarea.value = text;
      verifyAndLoadText(text);
    });

    this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-bundled-replay]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rid = btn.getAttribute('data-bundled-replay')!;
        const ref = bundledReplays.find((r) => r.id === rid);
        if (!ref) return;
        const entry = this.catalog.find((e) => e.id === active.id);
        try {
          this.setStatus(`Loading "${ref.label}"...`, 'muted');
          const text = await this.repo.fetchLevelResourceText(ref, entry?.manifestPath);
          if (ref.kind === 'replay') {
            verifyAndLoadText(text);
          } else {
            const res = this.callbacks.onRunDslScript(text);
            if (!res.ok) {
              this.setStatus(`Script error: ${res.message}`, 'err');
            } else {
              this.setStatus(`Executed script "${ref.label}" successfully!`, 'ok');
              this.close();
            }
          }
        } catch (err) {
          this.setStatus(`Failed: ${err instanceof Error ? err.message : String(err)}`, 'err');
        }
      });
    });
  }
}
