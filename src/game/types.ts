export type Phase = 'paused' | 'live' | 'victory' | 'defeat';

export type Cell = {
  x: number;
  z: number;
};

export type Facing = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

export type AllyId = 'ally_ren' | 'ally_kurumi' | 'ally_manami' | 'ally_simone';

export type EnemyArchetype = 'sentinel' | 'mortar' | 'hound';

export type Archetype = AllyId | EnemyArchetype;

export type SkillId =
  | 'ren_cut'
  | 'ren_vault'
  | 'ren_sever'
  | 'kurumi_challenge'
  | 'kurumi_ram'
  | 'kurumi_bulwark'
  | 'manami_lance'
  | 'manami_spike'
  | 'manami_salvo'
  | 'simone_mend'
  | 'simone_relay'
  | 'simone_expose'
  | 'sentinel_hammer'
  | 'sentinel_quake'
  | 'mortar_shell'
  | 'hound_rend';

export type AttackKind = 'melee' | 'direct' | 'blast';

export type ArcKind = 'front' | 'side' | 'rear';

export type RearSide = 'left' | 'right' | 'center';

export type StatusKind = 'brace' | 'expose' | 'taunt';

export type AutoMode = 'free' | 'off' | 'focus';

export type CastMode = 'now' | 'hold' | 'seek' | 'rear' | 'rear_left' | 'rear_right';

export type FlankSide = 'either' | 'left' | 'right';

export type OutputFormat = 'compact' | 'json' | 'full';

export type StopCondition =
  | 'telegraph'
  | 'enemy_cast'
  | 'ally_cast'
  | 'break'
  | 'ally_broken'
  | 'enemy_broken'
  | 'death'
  | 'ally_death'
  | 'enemy_death'
  | 'interrupt'
  | 'skill_ready'
  | 'order_done'
  | 'impact';

export type ErrorCode =
  | 'E_PARSE'
  | 'E_JSON'
  | 'E_VERSION'
  | 'E_SCHEMA'
  | 'E_RANGE'
  | 'E_DUPLICATE'
  | 'E_REFERENCE'
  | 'E_ACTOR'
  | 'E_DEAD'
  | 'E_TARGET'
  | 'E_SKILL'
  | 'E_MODE'
  | 'E_BOUNDS'
  | 'E_BLOCKED'
  | 'E_OCCUPIED'
  | 'E_DISTANCE'
  | 'E_LOS'
  | 'E_ENERGY'
  | 'E_COOLDOWN'
  | 'E_BUSY'
  | 'E_BROKEN'
  | 'E_QUEUE_FULL'
  | 'E_DURATION'
  | 'E_PHASE'
  | 'E_TERMINAL'
  | 'E_ASSERT'
  | 'E_IO'
  | 'E_REPLAY'
  | 'E_INTERNAL';

export interface CommandError {
  code: ErrorCode;
  message: string;
  commandIndex: number | null;
  line: number | null;
  path: string | null;
}

export interface GlobalTuning {
  ticksPerSecond: 10;
  movementTopology: 'cardinal4';
  losCornerPolicy: 'closed';
  resourcePulseTicks: number;
  breakQuietTicks: number;
  breakDecay: number;
  coverDamagePct: number;
  braceDamagePct: number;
  exposeDamagePct: number;
  brokenDamagePct: number;
  threatPerDamage: number;
  threatPerBreak: number;
  healThreatPct: number;
  threatDecay: number;
  distanceThreatPenalty: number;
}

export interface AutoTuning {
  kind: 'melee' | 'direct';
  range: number;
  damage: number;
  break: number;
  period: number;
}

export interface UnitTuning {
  maxHp: number;
  maxEnergy: number;
  initialEnergy: number;
  energyRegen: number;
  maxBreak: number;
  breakDuration: number;
  stride: number;
  frontDamagePct: number;
  auto: AutoTuning;
  skills: SkillId[];
}

export interface SkillCommon {
  cost: number;
  cooldown: number;
  windup: number;
  recovery: number;
  range: number;
}

export interface SkillTuningMap {
  ren_cut: SkillCommon & { damage: number; break: number; rearBonus: number };
  ren_vault: SkillCommon;
  ren_sever: SkillCommon & { damage: number; break: number; rearBonus: number };
  kurumi_challenge: SkillCommon & { tauntTicks: number; braceTicks: number; threat: number };
  kurumi_ram: SkillCommon & { damage: number; break: number };
  kurumi_bulwark: SkillCommon & { radius: number; braceTicks: number };
  manami_lance: SkillCommon & { damage: number; break: number };
  manami_spike: SkillCommon & { damage: number; break: number };
  manami_salvo: SkillCommon & { damage: number; break: number; radius: number; obstacleDamage: number };
  simone_mend: SkillCommon & { heal: number };
  simone_relay: SkillCommon & { energyGrant: number };
  simone_expose: SkillCommon & { exposeTicks: number };
  sentinel_hammer: SkillCommon & { damage: number; break: number; radius: number };
  sentinel_quake: SkillCommon & { damage: number; break: number; radius: number; minTargets: number };
  mortar_shell: SkillCommon & { damage: number; break: number; radius: number };
  hound_rend: SkillCommon & { damage: number; break: number };
}

export type SkillTuning = SkillTuningMap[SkillId];

export interface EnemyAITuning {
  priority: SkillId[];
  approach: 'melee' | 'ranged';
  distanceThreatPenalty: number | null;
}

export interface Tuning {
  schemaVersion: 2;
  ruleset: 'tactical-v2';
  global: GlobalTuning;
  units: Record<Archetype, UnitTuning>;
  skills: SkillTuningMap;
  ai: Record<EnemyArchetype, EnemyAITuning>;
}

export interface ObstacleConfig {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  kind: 'low' | 'high';
  maxHp: number | null;
}

export interface ZoneConfig {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface SpawnInitial {
  hp?: number;
  energy?: number;
  breakValue?: number;
  autoReadyAt?: number;
  moveReadyAt?: number;
  actionReadyAt?: number;
  cooldowns?: Partial<Record<SkillId, number>>;
}

export interface SpawnOverrides {
  maxHp?: number;
  maxEnergy?: number;
  initialEnergy?: number;
  energyRegen?: number;
  maxBreak?: number;
  breakDuration?: number;
  stride?: number;
  frontDamagePct?: number;
  auto?: Partial<AutoTuning>;
}

export interface AllySpawn {
  id: AllyId;
  x: number;
  z: number;
  facing: Facing;
  overrides?: SpawnOverrides;
  initial?: SpawnInitial;
}

export interface EnemySpawn {
  id: string;
  archetype: EnemyArchetype;
  x: number;
  z: number;
  facing: Facing;
  overrides?: SpawnOverrides;
  initial?: SpawnInitial;
  initialThreat?: Partial<Record<AllyId, number>>;
}

export interface Scenario {
  schemaVersion: 2;
  id: string;
  name: string;
  description: string;
  arena: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  };
  obstacles: ObstacleConfig[];
  anchors: Record<string, Cell>;
  zones: ZoneConfig[];
  allies: AllySpawn[];
  enemies: EnemySpawn[];
  objective: {
    type: 'eliminate';
    timeLimitTicks: number;
    minSurvivingAllies: number;
    requiredSurvivors: AllyId[];
  };
}

export interface Status {
  kind: StatusKind;
  sourceId: string;
  until: number;
}

export interface CastState {
  skillId: SkillId;
  startAt: number;
  resolveAt: number;
  targetId: string | null;
  center: Cell | null;
  origin: Cell;
  facing: Facing;
}

export type Order =
  | { kind: 'move'; destination: Cell }
  | { kind: 'zone'; zoneId: string }
  | { kind: 'engage'; targetId: string }
  | { kind: 'flank'; targetId: string; side: FlankSide }
  | { kind: 'cast'; skillId: SkillId; targetId: string | null; center: Cell | null; mode: CastMode }
  | { kind: 'wait'; remainingTicks: number }
  | { kind: 'face'; facing: Facing };

export interface RuntimeUnit {
  id: string;
  archetype: Archetype;
  team: 'ally' | 'enemy';
  alive: boolean;
  x: number;
  z: number;
  facing: Facing;
  hp: number;
  maxHp: number;
  energy: number;
  maxEnergy: number;
  energyRegen: number;
  breakValue: number;
  maxBreak: number;
  breakDuration: number;
  brokenUntil: number;
  lastBreakAt: number | null;
  stride: number;
  frontDamagePct: number;
  auto: AutoTuning;
  skills: SkillId[];
  moveReadyAt: number;
  actionReadyAt: number;
  autoReadyAt: number;
  cooldowns: Partial<Record<SkillId, number>>;
  cast: CastState | null;
  statuses: Status[];
  queue: Order[];
  autoMode: AutoMode;
  focusId: string | null;
  blockedTicks: number;
  aggroTargetId: string | null;
  threat: Partial<Record<AllyId, number>>;
}

export interface RuntimeObstacle extends ObstacleConfig {
  hp: number | null;
  destroyed: boolean;
}

export interface Outcome {
  result: 'victory' | 'defeat';
  reason: 'eliminated' | 'required_ally_dead' | 'insufficient_survivors' | 'timeout';
  atTick: number;
  rank: 'S' | 'A' | 'B' | 'C' | 'F';
}

export interface UnitMetrics {
  damageDealt: number;
  autoDamage: number;
  skillDamage: number;
  damageTaken: number;
  breakDealt: number;
  breakTaken: number;
  breaksCaused: number;
  timesBroken: number;
  healingDone: number;
  healingReceived: number;
  energySpent: number;
  energyGranted: number;
  autosCommitted: number;
  autosHit: number;
  skillsStarted: number;
  skillsResolved: number;
  skillsInterrupted: number;
  skillsFizzled: number;
  rearSkillHits: number;
  damageAgainstBroken: number;
  cellsWalked: number;
  vaults: number;
  blockedTicks: number;
  brokenTicks: number;
  kills: number;
  deathAt: number | null;
}

export interface Metrics {
  elapsedTicks: number;
  alliedDamage: number;
  alliedAutoDamage: number;
  alliedSkillDamage: number;
  enemyDamage: number;
  enemyBreaks: number;
  alliedBreaks: number;
  enemyCastsInterruptedByBreak: number;
  survivingAllies: number;
  survivingEnemies: number;
  units: Record<string, UnitMetrics>;
}

export interface Snapshot {
  schemaVersion: 2;
  ruleset: 'tactical-v2';
  tick: number;
  phase: Phase;
  units: RuntimeUnit[];
  obstacles: RuntimeObstacle[];
  metrics: Metrics;
  outcome: Outcome | null;
}

export interface Telegraph {
  actorId: string;
  skillId: SkillId;
  startAt: number;
  resolveAt: number;
  remainingTicks: number;
  targetId: string | null;
  origin: Cell;
  center: Cell | null;
  tracking: 'unit' | 'ground' | 'self';
  footprint: Cell[];
  hpDamage: number;
  breakDamage: number;
  interruptible: true;
}

export interface DamageDetails {
  attackKind: AttackKind;
  baseDamage: number;
  rearBonus: number;
  armorPct: number;
  coverPct: number;
  bracePct: number;
  exposePct: number;
  brokenPct: number;
  calculatedDamage: number;
  actualDamage: number;
  arc: ArcKind;
}

export type EventType =
  | 'move'
  | 'vault'
  | 'cast_start'
  | 'cast_impact'
  | 'interrupt'
  | 'fizzle'
  | 'auto_commit'
  | 'damage'
  | 'heal'
  | 'energy'
  | 'break_gain'
  | 'broken'
  | 'recover'
  | 'status_apply'
  | 'status_expire'
  | 'obstacle_damage'
  | 'obstacle_destroy'
  | 'death'
  | 'order_done'
  | 'order_failed'
  | 'outcome';

export interface CombatEvent {
  tick: number;
  sequence: number;
  type: EventType;
  actorId: string | null;
  targetId: string | null;
  skillId: SkillId | null;
  amount: number | null;
  from: Cell | null;
  to: Cell | null;
  detail: string | null;
  damageDetails?: DamageDetails;
}

export interface SkillObservation {
  skillId: SkillId;
  energyCost: number;
  cooldownRemaining: number;
  energyReady: boolean;
  cooldownReady: boolean;
  actionReady: boolean;
  earliestCooldownTick: number;
  energyDeficit: number;
  readyExceptTarget: boolean;
}

export interface EnemyDecisionPreview {
  targetId: string | null;
  action: 'cast' | 'approach' | 'hold' | 'locked' | 'broken';
  skillId: SkillId | null;
  destination: Cell | null;
  scores: Partial<Record<AllyId, number>>;
}

export interface UnitObservation {
  id: string;
  broken: boolean;
  brokenRemaining: number;
  actionRemaining: number;
  moveRemaining: number;
  autoRemaining: number;
  nextBreakDecayAt: number | null;
  skillStates: SkillObservation[];
  occupiedZones: string[];
  nextPath: Cell[] | null;
  nextGoal: Cell | null;
  nextEnemyDecision: EnemyDecisionPreview | null;
}

export interface Relation {
  from: string;
  to: string;
  dx: number;
  dz: number;
  distanceSquared: number;
  manhattan: number;
  los: boolean;
  meleeAdjacent: boolean;
  targetCovered: boolean;
  attackerArc: ArcKind;
  rearSide: RearSide | null;
  autoLegal: boolean;
  legalSkillIds: SkillId[];
}

export interface Observation {
  snapshot: Snapshot;
  scenario: Scenario;
  tuning: Tuning;
  timeRemainingTicks: number;
  nextResourcePulseAt: number;
  units: UnitObservation[];
  relations: Relation[];
  telegraphs: Telegraph[];
  events: CombatEvent[];
  warnings: string[];
}

export interface Preview {
  legalNow: boolean;
  reasons: ErrorCode[];
  path: Cell[] | null;
  destination: Cell | null;
  earliestMoveAt: number;
  earliestActionAt: number;
  distanceSquared: number | null;
  los: boolean | null;
  cover: boolean | null;
  arc: ArcKind | null;
  predictedImpactAt: number | null;
  predictedDamage: number | null;
  predictedBreak: number | null;
  footprint: Cell[];
}

export type ControlCommand =
  | { kind: 'replace' | 'append'; actorId: AllyId; orders: Order[] }
  | { kind: 'auto'; actorId: AllyId; mode: AutoMode; targetId: string | null }
  | { kind: 'stop' | 'cancel'; actorId: AllyId };

export interface CommandResult {
  ok: boolean;
  error: CommandError | null;
  events: CombatEvent[];
}

export interface TickResult {
  ok: boolean;
  tick: number;
  phase: Phase;
  events: CombatEvent[];
  triggeredStops: StopCondition[];
  error: CommandError | null;
}

export interface AdvanceResult {
  ok: boolean;
  executedTicks: number;
  tick: number;
  phase: Phase;
  events: CombatEvent[];
  triggeredStops: StopCondition[];
  error: CommandError | null;
}

export type ReplayOperation =
  | { kind: 'control'; tick: number; command: ControlCommand }
  | {
      kind: 'advance';
      tick: number;
      ticks: number;
      expectedEvents: CombatEvent[];
      expectedSnapshot: Snapshot;
    };

export interface Replay {
  format: 'robot-rpg-replay';
  version: 2;
  ruleset: 'tactical-v2';
  tuning: Tuning;
  scenario: Scenario;
  operations: ReplayOperation[];
  finalSnapshot: Snapshot;
}

export interface VerificationResult {
  ok: boolean;
  operationsVerified: number;
  ticksVerified: number;
  firstMismatch: {
    operation: number;
    tick: number;
    path: string;
    expected: unknown;
    actual: unknown;
  } | null;
}

export interface SessionFile {
  format: 'robot-rpg-session';
  version: 2;
  tuning: Tuning;
  scenario: Scenario;
  replay: Replay;
  snapshot: Snapshot;
}

export interface BaselineReport {
  policy: 'idle' | 'rush' | 'spam' | 'script';
  disabledSkills: AllyId[];
  outcome: Outcome | null;
  elapsedTicks: number;
  survivingAllies: number;
  survivingEnemies: number;
  remainingAlliedHp: number;
  remainingEnemyHp: number;
  alliedSkillDamagePct: number;
  metrics: Metrics;
  completed: boolean;
  replayVerified: boolean;
}

export interface ScriptFile {
  format: 'robot-rpg-script';
  version: 2;
  commands: string[];
}

export interface RPCResponse {
  id: number | string;
  ok: boolean;
  result: unknown | null;
  error: CommandError | null;
}
