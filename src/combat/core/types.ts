export type SchemaVersion = 5 | 6;

export type RulesetId = 'tactical-v5' | 'tactical-lab-v6';

export type Team = 'ally' | 'enemy';

export type CanonicalRole =
  | 'attacker'
  | 'defender'
  | 'ranged'
  | 'support'
  | 'sentinel'
  | 'mortar'
  | 'hound';

export type Role = string;

export type Slot = 'Q' | 'E';

export type Trajectory = 'ground' | 'direct' | 'arc' | 'none';

export type TrajectoryResult = 'clear' | 'covered' | 'blocked' | 'none';

export type TargetMode = 'enemy' | 'ally' | 'point' | 'direction' | 'self';

export type SkillKind =
  | 'positionalMelee'
  | 'dash'
  | 'aegis'
  | 'interrupt'
  | 'damage'
  | 'area'
  | 'heal'
  | 'vulnerability'
  | 'cone'
  | 'selfArea'
  | 'shield'
  | 'buff'
  | 'debuff'
  | 'pull'
  | 'line'
  | 'placeHazard'
  | 'cleanse'
  | 'areaHeal';

export type ActionPhase = 'cast' | 'channel' | 'recover';

export type StatusId =
  | 'broken'
  | 'vulnerable'
  | 'haste'
  | 'fortify'
  | 'empower'
  | 'slow'
  | 'weaken'
  | 'marked';

export type PositionClass = 'front' | 'flank' | 'rear';

export type BattleResult = 'running' | 'victory' | 'defeat' | 'timeout';

export interface Vec2 {
  x: number;
  z: number;
}

export interface Vec3 extends Vec2 {
  y: number;
}

export interface Heading {
  x: number;
  z: number;
}

export interface Body {
  x: number;
  z: number;
  y: number;
  radius: number;
  height: number;
}

export interface Resources {
  hp: number;
  maxHp: number;
  energy: number;
  maxEnergy: number;
  break: number;
  maxBreak: number;
}

export type DeliveryFilter = 'all_bodies' | 'ally_only' | 'enemy_only';

export type DeliveryConfig =
  | { type: 'swing'; travelTicks: number; activeTicks: number; obstacleDamage: number }
  | { type: 'lunge'; stepMm: number; travelTicks: number; activeTicks: number; obstacleDamage: number }
  | { type: 'wave'; travelTicks: number; activeTicks: number; obstacleDamage: number }
  | {
      type: 'direct';
      speedMmPerTick: number;
      radius: number;
      filter: DeliveryFilter;
      splashRadius: number;
      obstacleDamage: number;
    }
  | { type: 'arc'; speedMmPerTick: number }
  | { type: 'dash' }
  | { type: 'aegis' }
  | { type: 'instant' };

export type ContactKind = 'unit' | 'obstacle' | 'shield' | 'ground' | 'boundary' | 'range';

export interface DeliveryOrigin {
  actorId: string;
  team: Team;
  source: 'auto' | 'autoHeal' | 'skill';
  skillId: string | null;
  actionId: number | null;
  pulseIndex: number | null;
  targetId: string | null;
  launchTick: number;
}

export interface ProjectileState extends DeliveryOrigin {
  id: number;
  type: 'direct' | 'arc';
  filter: DeliveryFilter;
  start: Vec3;
  aim: Vec2;
  aimY?: number;
  prevPos: Vec3;
  pos: Vec3;
  radius: number;
  splashRadius: number;
  speedMmPerTick: number;
  maxDistance: number;
  flightTicks: number;
  remainingTicks: number;
  coveredBy: string[];
  arcOverWalls: string[];
}

export interface ActiveZoneState extends DeliveryOrigin {
  id: number;
  footprint: Extract<Footprint, { kind: 'cone' | 'circle' | 'capsule' }>;
  activeTick: number;
  endTick: number;
  remainingTicks: number;
  hitIds: string[];
  empoweredCharges?: number;
}

export interface DeliveryState {
  nextProjectileId: number;
  nextZoneId: number;
  projectiles: ProjectileState[];
  activeZones: ActiveZoneState[];
}

export interface DeliveryForecast extends DeliveryOrigin {
  type: DeliveryConfig['type'];
  projectileId: number | null;
  zoneId: number | null;
  path3: Vec3[];
  impactTick: number;
  lastCheckTick: number;
  impactPos: Vec3;
  contact: ContactKind | null;
  contactId: string | null;
  footprint: Footprint;
  coveredBy: string[];
  arcOverWalls: string[];
  affectedIds: string[];
  obstacleIds: string[];
  positionClasses: Record<string, PositionClass>;
  damage: Record<string, number>;
  break: Record<string, number>;
  healing: Record<string, number>;
  vulnerableUntil: Record<string, number>;
}

export interface AutoAttackConfig {
  displayName: string;
  visual: 'slash' | 'shot';
  trajectory: 'ground' | 'direct';
  range: number;
  coneDegrees?: 90 | 120 | 150;
  intervalTicks: number;
  damage: number;
  break: number;
  knockbackMm: number;
  castPushbackTicks: number;
  delivery: Extract<DeliveryConfig, { type: 'swing' | 'direct' }>;
}

export interface AutoHealConfig {
  displayName: string;
  range: number;
  heal: number;
  thresholdBps: number;
  delivery: Extract<DeliveryConfig, { type: 'direct' }>;
}

export type TacticTargetPriority =
  | 'nearest'
  | 'lowest_hp'
  | 'broken_then_nearest'
  | 'backline_first'
  | 'threat_to_allies';

export type TacticPositionMode =
  | 'advance_front'
  | 'flank_sides'
  | 'ranged_line'
  | 'follow_frontline'
  | 'hold_ground'
  | 'objective';

export interface TacticProfile {
  displayName: string;
  description: string;
  decisionIntervalTicks: number;
  positionMode: TacticPositionMode;
  preferredGapMm: number;
  targetPriority: TacticTargetPriority;
  useQ: boolean;
  useE: boolean;
  qMinEnergy: number;
  eMinEnergy: number;
  healHpThresholdBps: number;
  interruptOnlyOnCast: boolean;
  dodgeTelegraphs: boolean;
}

export interface UnitVisualConfig {
  model?: string;
  portrait?: string;
  accentColor?: string;
  roleIcon?: string;
}

export type EnemyAiBehavior =
  | 'melee_bruiser'
  | 'flanker'
  | 'ranged_sniper'
  | 'artillery'
  | 'warden'
  | 'objective_hunter'
  | 'boss'
  | 'sentinel'
  | 'mortar'
  | 'hound';

export type EnemyAggroMode =
  | 'threat'
  | 'nearest'
  | 'lowest_hp'
  | 'backline'
  | 'vip_target';

export interface UnitAiProfile {
  behavior: EnemyAiBehavior;
  aggroMode?: EnemyAggroMode;
  preferredRangeMm?: number;
  kiteGapMm?: number;
  targetUnitId?: string;
  targetZoneId?: string;
  skillPriority?: Slot[];
}

export interface UnitConfig {
  displayName: string;
  frame: string;
  team: Team;
  role: Role;
  defaultTactic?: string;
  visual?: UnitVisualConfig;
  aiProfile?: UnitAiProfile;
  maxHp: number;
  maxEnergy: number;
  maxBreak: number;
  radius: number;
  height: number;
  weight: number;
  speed: number;
  leash: number;
  auto: AutoAttackConfig;
  autoHeal?: AutoHealConfig;
  skills: Record<Slot, string>;
}

export interface SkillConfig {
  displayName: string;
  kind: SkillKind;
  target: TargetMode;
  trajectory: Trajectory;

  range: number;
  energy: number;
  cooldownTicks: number;
  initialReadyTick: number;

  castTicks: number;
  channelTicks: number | null;
  recoverTicks: number;
  pulseTicks: number[];

  damage?: number;
  break?: number;
  flankDamage?: number;
  flankBreak?: number;
  rearDamage?: number;
  rearBreak?: number;

  knockbackMm: number;
  castPushbackTicks: number;
  rearKnockbackMm?: number;
  rearCastPushbackTicks?: number;
  chargeBonusDamage?: number;
  chargeBonusBreak?: number;
  chargeBonusKnockbackMm?: number;

  heal?: number;
  radius?: number;
  obstacleDamage?: number;

  durationTicks?: number;
  magnitudeBps?: number;

  dashStep?: number;
  maxDisplacement?: number;
  minGap?: number;
  hitRadius?: number;

  activationThreat?: number;
  pulseThreat?: number;
  pulseIntervalTicks?: number;

  pulseRange?: number;
  shieldRadius?: number;
  shieldHeight?: number;
  reorientEnergy?: number;
  reorientCooldownTicks?: number;
  moveSpeedBps?: number;
  frontDamageBps?: number;
  frontBreakBps?: number;
  blockReduceECooldownTicks?: number;
  maxAegisCharges?: number;

  coneDegrees?: 90 | 120 | 150;
  effectRange?: number;
  minVictims?: number;

  // v6 composable skill primitive fields
  shieldAmount?: number;
  statusId?: StatusId;
  pullMm?: number;
  lineWidthMm?: number;
  pierceCover?: boolean;
  pierceUnits?: boolean;
  telegraphTicks?: number;
  statusDurationTicks?: number;
  statusMagnitudeBps?: number;
  affectsTeams?: 'enemy' | 'ally' | 'all';
  breakCleanse?: number;

  delivery: DeliveryConfig;
}

export interface TuningConstants {
  tickHz: 10;
  headingScale: 10000;
  navigationClearance: number;
  movementFailureTicks: number;
  kiteTolerance: number;
  energyRegenInterval: number;
  energyRegenAmount: number;
  brokenDurationTicks: number;
  brokenDamageBps: number;
  breakDecayDelayTicks: number;
  breakDecayIntervalTicks: number;
  breakDecayRateBps: number;
  coverDamageBps: number;
  directGroundHeight: number;
  arcHeight: number;
  healThreatDivisor: number;
  maxQueue: number;
  baseWeight: number;
  brokenKnockbackBps: number;
  knockbackDrThresholdMm: number;
  knockbackDrWindowTicks: number;
  wallSlamMinRawKbMm: number;
  wallSlamMinStoppedMm: number;
  wallSlamDamageBase: number;
  wallSlamBreakBase: number;
  wallSlamObstacleDamage: number;
  castPushbackCapBps: number;
  relentlessAdvanceTicks: number;
  relentlessAdvanceSpeedBps: number;
  relentlessAdvanceKbBps: number;
  // v6 optional terrain & elevation combat constants
  maxStepHeightMm?: number;
  highGroundThresholdMm?: number;
  highGroundDamageBps?: number;
  highGroundRangeBonusMm?: number;
}

export interface TuningConfig {
  schemaVersion: SchemaVersion;
  ruleset: RulesetId;
  constants: TuningConstants;
  tactics: Record<string, TacticProfile>;
  units: Record<string, UnitConfig>;
  skills: Record<string, SkillConfig>;
}

export interface PlatformConfig {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  elevationMm: number;
  label?: string;
}

export interface RampConfig {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  fromElevationMm: number;
  toElevationMm: number;
  axis: 'x' | 'z';
  ascendingDir: 1 | -1;
  label?: string;
}

export type TerrainZoneKind = 'slow' | 'boost' | 'hazard' | 'capture';
export type TerrainZoneShape = 'rect' | 'circle';

export interface TerrainZoneConfig {
  id: string;
  kind: TerrainZoneKind;
  shape: TerrainZoneShape;
  minX?: number;
  maxX?: number;
  minZ?: number;
  maxZ?: number;
  x?: number;
  z?: number;
  radius?: number;
  moveCostBps?: number;
  damagePerPulse?: number;
  breakPerPulse?: number;
  pulseIntervalTicks?: number;
  initialDelayTicks?: number;
  activeDurationTicks?: number;
  inactiveDurationTicks?: number;
  telegraphTicks?: number;
  affectsTeams?: 'all' | 'ally' | 'enemy';
  statusId?: StatusId;
  statusDurationTicks?: number;
  statusMagnitudeBps?: number;
  knockbackMm?: number;
  activationTrigger?: WaveTriggerConfig;
  label?: string;
}

export interface TerrainZoneState extends TerrainZoneConfig {
  phase: 'dormant' | 'idle' | 'telegraph' | 'active' | 'cooldown';
  phaseStartedTick: number;
  nextPulseTick: number | null;
  phaseEndsTick: number | null;
  captureProgressTicks: number;
  breachProgressTicks: number;
  owner: 'none' | 'ally' | 'enemy' | 'contested';
}

export interface DynamicHazardState {
  id: number;
  actorId: string;
  team: Team;
  skillId: string;
  displayName: string;
  center: Vec2;
  radius: number;
  createdTick: number;
  activeTick: number;
  expireTick: number;
  pulseIntervalTicks: number;
  nextPulseTick: number;
  damage: number;
  break: number;
  affectsTeams: 'enemy' | 'ally' | 'all';
  statusId: StatusId | null;
  statusDurationTicks: number;
  statusMagnitudeBps: number;
  knockbackMm: number;
}

export type ObjectiveConfig =
  | { kind: 'eliminateAll'; minimumSurvivingAllies: number; requireClearWaves?: boolean }
  | { kind: 'defeatTargets'; targetIds: string[]; minimumSurvivingAllies: number }
  | {
      kind: 'captureZone';
      zoneIds: string[];
      holdTicks: number;
      requireUncontested?: boolean;
      unitIds?: string[];
      minimumSurvivingAllies: number;
    }
  | {
      kind: 'defendTarget';
      targetUnitId?: string;
      zoneId?: string;
      surviveTicks: number;
      breachTicks?: number;
      requireClearWaves?: boolean;
      minimumSurvivingAllies: number;
    }
  | { kind: 'survive'; surviveTicks: number; minimumSurvivingAllies: number }
  | { kind: 'destroyObstacles'; obstacleIds: string[]; minimumSurvivingAllies: number }
  | { kind: 'compound'; mode: 'all' | 'any'; subObjectives: ObjectiveConfig[]; minimumSurvivingAllies: number };

export interface ObjectiveRuntimeState {
  kind: ObjectiveConfig['kind'];
  summary: string;
  progressPct: number;
  completed: boolean;
  failed: boolean;
  surviveTicksElapsed: number;
  surviveTicksTarget: number;
  zoneProgressTicks: Record<string, number>;
  zoneTargetTicks: number;
  zoneBreachTicks: Record<string, number>;
  remainingTargetIds: string[];
  remainingObstacleIds: string[];
  wavesSpawned: number;
  wavesTotal: number;
  subObjectives?: ObjectiveRuntimeState[];
}

export type WaveTriggerConfig =
  | { kind: 'tick'; atTick: number }
  | { kind: 'enemies_remaining'; count: number }
  | { kind: 'unit_dead'; unitId: string }
  | { kind: 'unit_hp_pct'; unitId: string; maxBps: number }
  | { kind: 'zone_entered'; zoneId: string; team: Team; unitIds?: string[] }
  | { kind: 'obstacle_destroyed'; obstacleId: string }
  | { kind: 'objective_progress'; minPct: number };

export interface WaveConfig {
  id: string;
  label?: string;
  trigger: WaveTriggerConfig;
  telegraphTicks?: number;
  spawns: SpawnConfig[];
}

export interface WaveRuntimeState {
  id: string;
  label: string;
  status: 'pending' | 'telegraphing' | 'spawned';
  triggeredTick: number | null;
  spawnTick: number | null;
  trigger?: WaveTriggerConfig;
  telegraphTicks?: number;
  expectedSpawnTick?: number | null;
  spawnPoints: Array<{ id: string; unit: string; x: number; z: number }>;
}

export interface ObstacleConfig {
  id: string;
  kind: 'low' | 'high';
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
  maxHp: number;
}

export interface SpawnConfig {
  id: string;
  unit: string;
  x: number;
  z: number;
  facing: Heading;
  startHp?: number;
  startEnergy?: number;
  startBreak?: number;
  tactic?: string;
  aiControlled?: boolean;
  aiProfile?: Partial<UnitAiProfile>;
}

export interface ScenarioConfig {
  schemaVersion: SchemaVersion;
  ruleset: RulesetId;
  id: string;
  displayName: string;
  arena: {
    width: number;
    depth: number;
  };
  timeLimitTicks: number;
  objective: ObjectiveConfig;
  allies: SpawnConfig[];
  enemies: SpawnConfig[];
  obstacles: ObstacleConfig[];
  anchors: Record<string, Vec2>;
  // v6 optional greybox terrain & waves
  platforms?: PlatformConfig[];
  ramps?: RampConfig[];
  terrainZones?: TerrainZoneConfig[];
  waves?: WaveConfig[];
}

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface SimulationOptions {
  disableSkills?: boolean;
  teamAutoMode?: boolean;
}

export type MovementIntent =
  | { kind: 'guard'; post: Vec2 }
  | { kind: 'hold' }
  | { kind: 'move'; destination: Vec2 }
  | { kind: 'focus'; targetId: string }
  | { kind: 'flank'; targetId: string; destination: Vec2 }
  | { kind: 'kite'; targetId: string; gap: number };

export type Footprint =
  | { kind: 'none' }
  | { kind: 'unit'; targetId: string; range: number }
  | { kind: 'circle'; center: Vec2; radius: number; originRadius: number }
  | { kind: 'cone'; origin: Vec2; heading: Heading; range: number; originRadius: number; degrees: 90 | 120 | 150 }
  | { kind: 'capsule'; from: Vec2; to: Vec2; radius: number }
  | {
      kind: 'aura';
      center: Vec2;
      radius: number;
      originRadius: number;
      affectedIds: string[];
      heading?: Heading;
      shieldRadius?: number;
      pulseRange?: number;
      degrees?: 120;
    };

export interface ActionState {
  instanceId: number;
  skillId: string;
  displayName: string;
  phase: ActionPhase;

  startedTick: number;
  phaseStartedTick: number;
  elapsedTicks: number;
  totalTicks: number | null;
  remainingTicks: number | null;

  targetId: string | null;
  targetPos: Vec2 | null;
  lockedHeading: Heading | null;
  footprint: Footprint;

  nextPulseTick: number | null;
  pulsesCompleted: number;

  hitIds: string[];
  dashStopped: boolean;
  castPushbackHits: number;
  castPushbackTotal: number;
}

export interface ActionLanes {
  foreground: ActionState | null;
  aura: ActionState | null;
}

export interface StatusState {
  id: StatusId;
  sourceId: string;
  startTick: number;
  untilTick: number;
  magnitudeBps: number;
}

export type CommandTarget =
  | { kind: 'unit'; id: string }
  | { kind: 'point'; pos: Vec2 }
  | { kind: 'self' };

export type QueuableCommand =
  | { kind: 'move'; actorId: string; pos: Vec2 }
  | { kind: 'focus' | 'flank'; actorId: string; targetId: string }
  | { kind: 'kite'; actorId: string; targetId: string; gap: number }
  | { kind: 'hold' | 'stop'; actorId: string }
  | { kind: 'cast'; actorId: string; slot: Slot; target: CommandTarget };

export type CombatCommand =
  | QueuableCommand
  | { kind: 'cancel'; actorId: string; lane: 'foreground' | 'aura' | 'queue' }
  | { kind: 'queue'; actorId: string; command: QueuableCommand }
  | { kind: 'set_team_auto'; enabled: boolean }
  | { kind: 'set_tactic'; actorId: string; tacticId: string };

export type CommandError =
  | 'BATTLE_ENDED'
  | 'UNKNOWN_ACTOR'
  | 'NOT_CONTROLLABLE'
  | 'ACTOR_DEAD'
  | 'ACTOR_BROKEN'
  | 'SKILLS_DISABLED'
  | 'UNKNOWN_SKILL'
  | 'NOT_CHANNEL'
  | 'BUSY'
  | 'COOLDOWN'
  | 'NO_ENERGY'
  | 'INVALID_TARGET'
  | 'TARGET_DEAD'
  | 'OUT_OF_RANGE'
  | 'BLOCKED'
  | 'INVALID_POINT'
  | 'ZERO_DIRECTION'
  | 'NO_FLANK_POSITION'
  | 'QUEUE_FULL'
  | 'NOT_ACTIVE'
  | 'UNKNOWN_TACTIC'
  | 'SYNTAX_ERROR'
  | 'ASSERTION_FAILED';

export interface UnitState {
  id: string;
  unit: string;
  team: Team;
  role: Role;
  alive: boolean;
  weight: number;
  tacticId: string | null;
  aiControlled: boolean;
  manualOverrideUntilTick: number;

  body: Body;
  heading: Heading;
  resources: Resources;

  movement: MovementIntent;
  velocity: Vec2;
  blockedTicks: number;

  knockbackStacks: number;
  knockbackWindowUntilTick: number;
  chaseTicks: number;
  relentlessActive: boolean;
  aegisCharges: number;
  lastBreakDamageTick: number;

  targetId: string | null;
  forcedTargetId: string | null;
  basicAction: 'attack' | 'heal' | null;

  nextAutoTick: number;
  readyTicks: Record<Slot, number>;
  actions: ActionLanes;
  statuses: StatusState[];

  threat: Record<string, number>;
  queue: CombatCommand[];

  // v6-only optional fields (strictly omitted / undefined on v5)
  shieldHp?: number;
  shieldUntilTick?: number;
  elevationMm?: number;
  aiProfile?: UnitAiProfile;
}

export interface ObstacleState extends ObstacleConfig {
  hp: number;
  destroyed: boolean;
}

export interface UnitMetrics {
  damageDealt: number;
  autoDamage: number;
  skillDamage: number;
  damageTaken: number;

  healingDone: number;
  autoHealing: number;
  skillHealing: number;

  breakDealt: number;
  breaksCaused: number;
  interrupts: number;
  knockbacksDealt: number;
  wallSlamsDealt: number;
  castPushbackTicksDealt: number;
  aegisBlocks: number;

  skillStarts: number;
  autoAttacks: number;
  rearHits: number;
  flankHits: number;

  distanceMoved: number;
  tauntActiveTicks: number;
  forcedAggroEnemyTicks: number;

  energySpent: number;
  deaths: number;

  // v6-only optional metrics (strictly omitted on v5)
  shieldAbsorbed?: number;
  hazardHitsTaken?: number;
}

export interface CombatMetrics {
  units: Record<string, UnitMetrics>;
  acceptedCommands: number;
  manualMovementCommands: number;
  manualSkillCommands: number;
  obstaclesDestroyed: number;

  // v6-only optional metrics (strictly omitted on v5)
  hazardHits?: number;
  wavesSpawned?: number;
}

export interface CombatState extends DeliveryState {
  tick: number;
  result: BattleResult;
  teamAutoMode: boolean;

  units: UnitState[];
  obstacles: ObstacleState[];

  nextActionId: number;
  nextEventId: number;
  nextCommandSequence: number;

  options: SimulationOptions;
  metrics: CombatMetrics;

  // v6-only optional runtime fields (strictly omitted on v5)
  terrainZones?: TerrainZoneState[];
  dynamicHazards?: DynamicHazardState[];
  nextDynamicHazardId?: number;
  waves?: WaveRuntimeState[];
  objectiveState?: ObjectiveRuntimeState;
}

export type TargetingKind =
  | 'auto'
  | 'heal'
  | 'focus'
  | 'aggro'
  | 'forcedAggro'
  | 'skill'
  | 'taunt';

export interface TargetingEdge {
  fromId: string;
  toId: string;
  kind: TargetingKind;
  skillId: string | null;
  actionId: number | null;
  inRange: boolean;
  trajectory: TrajectoryResult;
}

export type VisualKind =
  | 'melee_slash'
  | 'ranged_tracer'
  | 'heal_beam'
  | 'dash_trail'
  | 'area_impact'
  | 'cone_impact'
  | 'damage_number'
  | 'heal_number'
  | 'break_flash'
  | 'death_burst'
  | 'taunt_ring'
  | 'interrupt_flash'
  | 'shield_flash'
  | 'buff_pulse'
  | 'hazard_pulse'
  | 'wave_spawn';

export type CombatEventType =
  | 'command'
  | 'order_started'
  | 'order_completed'
  | 'order_failed'
  | 'movement_blocked'
  | 'target_changed'
  | 'taunt_enter'
  | 'taunt_exit'
  | 'taunt_pulse'
  | 'aegis_reorient'
  | 'aegis_block'
  | 'aegis_pulse'
  | 'knockback'
  | 'wall_slam'
  | 'cast_pushback'
  | 'team_auto_changed'
  | 'tactic_changed'
  | 'skill_start'
  | 'phase_changed'
  | 'skill_pulse'
  | 'skill_cancel'
  | 'skill_interrupt'
  | 'skill_end'
  | 'target_lost'
  | 'auto_attack'
  | 'auto_heal'
  | 'projectile_launch'
  | 'projectile_impact'
  | 'zone_spawn'
  | 'zone_hit'
  | 'zone_expire'
  | 'dash_step'
  | 'hit'
  | 'miss'
  | 'heal'
  | 'energy_spent'
  | 'energy_regen'
  | 'status_applied'
  | 'status_expired'
  | 'break_start'
  | 'break_end'
  | 'break_decay'
  | 'obstacle_damage'
  | 'obstacle_destroyed'
  | 'death'
  | 'battle_end'
  | 'shield_applied'
  | 'shield_absorbed'
  | 'shield_expired'
  | 'pull'
  | 'cleanse'
  | 'hazard_telegraph'
  | 'hazard_pulse'
  | 'hazard_hit'
  | 'dynamic_hazard_spawn'
  | 'dynamic_hazard_expire'
  | 'wave_telegraph'
  | 'wave_spawn'
  | 'objective_progress';

export interface CombatEvent {
  id: number;
  tick: number;
  type: CombatEventType;

  actorId: string | null;
  targetId: string | null;
  obstacleId: string | null;

  skillId: string | null;
  displayName: string | null;
  actionId: number | null;
  pulseIndex: number | null;
  projectileId: number | null;
  zoneId: number | null;
  phase: ActionPhase | null;

  from: Vec3 | null;
  to: Vec3 | null;
  footprint: Footprint | null;
  contact: ContactKind | null;
  contactId: string | null;
  coveredBy: string[];
  arcOverWalls: string[];

  amount: number | null;
  damage: number | null;
  breakDamage: number | null;
  healing: number | null;

  hpAfter: number | null;
  breakAfter: number | null;
  energyAfter: number | null;

  statusId: StatusId | null;
  untilTick: number | null;

  positionClass: PositionClass | null;
  trajectory: TrajectoryResult | null;

  visual: VisualKind | null;
  durationTicks: number | null;
  reason: string | null;
  relatedIds: string[];
}

export interface VisualEvent {
  eventId: number;
  tick: number;
  kind: VisualKind;

  actorId: string | null;
  targetId: string | null;
  skillId: string | null;
  actionId: number | null;
  pulseIndex: number | null;
  projectileId: number | null;
  zoneId: number | null;
  contact: ContactKind | null;
  contactId: string | null;
  coveredBy: string[];
  arcOverWalls: string[];

  from: Vec3 | null;
  to: Vec3 | null;
  footprint: Footprint | null;

  amount: number | null;
  durationTicks: number;
}

export interface SkillObservation {
  slot: Slot;
  skillId: string;
  displayName: string;
  readyTick: number;
  cooldownRemainingTicks: number;
  energyCost: number;
  affordable: boolean;
  ready: boolean;
  active: boolean;
  range: number;
  castTicks: number;
  channelTicks: number | null;
  recoverTicks: number;
  trajectory: Trajectory;
}

export interface UnitObservation extends UnitState {
  displayName: string;
  frame: string;
  visual?: UnitVisualConfig;
  aiProfile?: UnitAiProfile;
  auto: AutoAttackConfig;
  autoHeal: AutoHealConfig | null;

  autoRemainingTicks: number;
  skills: Record<Slot, SkillObservation>;

  currentPath: Vec2[];
  attackableIds: string[];
  threatenedBy: string[];
  positionClasses: Record<string, PositionClass>;
}

export interface Observation extends DeliveryState {
  schemaVersion: SchemaVersion;
  ruleset: RulesetId;
  teamAutoMode: boolean;

  scenarioId: string;
  scenarioName: string;

  tick: number;
  tickHz: 10;
  timeLimitTicks: number;
  remainingTicks: number;
  result: BattleResult;

  arena: {
    width: number;
    depth: number;
  };

  anchors: Record<string, Vec2>;
  obstacles: ObstacleState[];
  units: UnitObservation[];
  deliveries: DeliveryForecast[];

  targeting: TargetingEdge[];
  events: CombatEvent[];
  visualEvents: VisualEvent[];

  metrics: CombatMetrics;
  options: SimulationOptions;

  // v6-only optional fields (strictly omitted on v5)
  platforms?: PlatformConfig[];
  ramps?: RampConfig[];
  terrainZones?: TerrainZoneState[];
  dynamicHazards?: DynamicHazardState[];
  waves?: WaveRuntimeState[];
  objectiveState?: ObjectiveRuntimeState;
}

export interface CommandResult {
  ok: boolean;
  tick: number;
  sequence: number | null;
  code: CommandError | null;
  message: string;
  events: CombatEvent[];
}

export interface StepResult {
  tick: number;
  result: BattleResult;
  events: CombatEvent[];
}

export interface AdvanceResult {
  startTick: number;
  endTick: number;
  advancedTicks: number;
  reason: 'terminal' | 'condition' | 'autopause' | 'budget';
  triggerIds: number[];
  events: CombatEvent[];
}

export interface PreviewTerrainObstacle {
  id: string;
  hpBefore: number;
  hpAfter: number;
  destroyedTick: number | null;
}

export interface PreviewTerrain {
  trajectoryKind: Trajectory;
  blockedBy: string | null;
  coveredBy: string[];
  arcOverWalls: string[];
  coverDamageBps: number;
  obstacles: PreviewTerrainObstacle[];
}

export interface PreviewImpactWindow {
  id: StatusId;
  untilTick: number;
  activeAtFirstImpact: boolean;
  activeEffectTicks: number[];
}

export interface PreviewImpact {
  targetId: string;
  effectTicks: number[];
  firstImpactTick: number;
  breakTick: number | null;
  lethalTick: number | null;
  windows: PreviewImpactWindow[];
}

export interface PreviewInterrupt {
  actionId: number | null;
  skillId: string | null;
  hitTick: number;
  channelEndTick: number | null;
  nextEnemyImpactTick: number | null;
  preventedTicks: number[];
  verdict: 'none' | 'tooLate' | 'interrupt' | 'break' | 'kill';
}

export interface PreviewResult {
  ok: boolean;
  code: CommandError | null;
  actorId: string;
  skillId: string | null;

  targetId: string | null;
  targetPos: Vec2 | null;

  range: number | null;
  currentGap: number | null;
  trajectory: TrajectoryResult;

  footprint: Footprint;
  affectedIds: string[];

  positionClass: PositionClass | null;

  energyAfter: number | null;
  readyTick: number | null;
  castEndTick: number | null;
  pulseTicks: number[];
  recoverEndTick: number | null;

  predictedDamage: Record<string, number>;
  predictedBreak: Record<string, number>;
  predictedHealing: Record<string, number>;

  path: Vec2[];
  pathLength: number | null;
  arrivalTicks: number | null;
  pathReachable?: boolean;
  pathReason?: 'DESTINATION_OCCUPIED' | 'BLOCKED_BY_TERRAIN' | 'NO_CURRENT_PATH';

  predictedShield?: Record<string, number>;
  predictedStatuses?: Record<string, Array<{ id: StatusId; untilTick: number; magnitudeBps: number }>>;
  predictedPull?: Record<string, { from: Vec2; to: Vec2; distanceMm: number }>;
  predictedHazard?: {
    center: Vec2;
    radius: number;
    activeTick: number;
    expireTick: number;
    damage: number;
    break: number;
    affectsTeams: 'enemy' | 'ally' | 'all';
  };
  predictedObstacleDamage?: Record<string, number>;

  terrain?: PreviewTerrain;
  impacts?: PreviewImpact[];
  interrupt?: PreviewInterrupt;

  deliveries: DeliveryForecast[];
  stopPos: Vec2 | null;
  positionClasses: Record<string, PositionClass>;
  interrupts: Record<string, PreviewInterrupt>;
}

export interface ReplayCommand {
  tick: number;
  sequence: number;
  command: CombatCommand;
}

export interface CombatReplay {
  schemaVersion: SchemaVersion;
  ruleset: RulesetId;
  replayVersion: 2;

  tuning: TuningConfig;
  scenario: ScenarioConfig;
  options: SimulationOptions;

  commands: ReplayCommand[];
  endTick: number;

  expectedState: CombatState;
  expectedEvents: CombatEvent[];
}

export interface VerificationResult {
  ok: boolean;
  tick: number;
  mismatchPath: string | null;
  expected: unknown;
  actual: unknown;
}

export interface DslExecutionResult {
  ok: boolean;
  tick: number;
  output: string;
  results: unknown[];
  error: {
    line: number;
    code: string;
    message: string;
  } | null;
}

export interface BaselineReport {
  policy: 'idle' | 'rush' | 'spam' | 'team-auto' | 'script';
  skillsDisabled: boolean;
  scenarioId: string;
  result: BattleResult;
  endTick: number;

  survivingAllies: string[];
  survivingEnemies: string[];

  remainingAllyHp: number;
  remainingEnemyHp: number;

  totalAutoDamage: number;
  totalSkillDamage: number;
  totalHealing: number;
  totalInterrupts: number;
  totalBreaks: number;
  totalRearHits: number;

  metrics: CombatMetrics;
  replayVerified: boolean;
}

export interface CombatSession {
  version: SchemaVersion;
  replay: CombatReplay;
  controller: {
    selectedActorId: string;
    autopause: {
      id: number;
      predicate: string;
      previousValue: boolean;
    }[];
    nextTriggerId: number;
  };
}

export interface ObserveOptions {
  includePaths?: boolean;
}

export interface CombatEngine {
  readonly tuning: Readonly<TuningConfig>;
  readonly scenario: Readonly<ScenarioConfig>;

  getState(): Readonly<CombatState>;
  getAllEvents(): ReadonlyArray<CombatEvent>;

  issue(command: CombatCommand): CommandResult;
  step(): StepResult;
  advance(ticks: number): AdvanceResult;

  observe(options?: ObserveOptions): Observation;
  preview(command: CombatCommand): PreviewResult;

  exportReplay(): CombatReplay;
  reset(): void;
}
