export type Team = 'ally' | 'enemy';

export type Role =
  | 'attacker'
  | 'defender'
  | 'ranged'
  | 'support'
  | 'sentinel'
  | 'mortar'
  | 'hound';

export type Slot = 'Q' | 'E';

export type Trajectory = 'ground' | 'direct' | 'arc' | 'none';

export type TrajectoryResult = 'clear' | 'covered' | 'blocked' | 'none';

export type TargetMode = 'enemy' | 'ally' | 'point' | 'direction' | 'self';

export type SkillKind =
  | 'positionalMelee'
  | 'dash'
  | 'taunt'
  | 'interrupt'
  | 'damage'
  | 'area'
  | 'heal'
  | 'vulnerability'
  | 'cone'
  | 'selfArea';

export type ActionPhase = 'cast' | 'channel' | 'recover';

export type StatusId = 'broken' | 'vulnerable';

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

export interface AutoAttackConfig {
  displayName: string;
  visual: 'slash' | 'shot';
  trajectory: 'ground' | 'direct';
  range: number;
  intervalTicks: number;
  damage: number;
  break: number;
}

export interface AutoHealConfig {
  displayName: string;
  range: number;
  heal: number;
  thresholdBps: number;
}

export interface UnitConfig {
  displayName: string;
  frame: string;
  team: Team;
  role: Role;
  maxHp: number;
  maxEnergy: number;
  maxBreak: number;
  radius: number;
  height: number;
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

  coneDegrees?: 90;
  effectRange?: number;
  minVictims?: number;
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
  coverDamageBps: number;
  directGroundHeight: number;
  arcHeight: number;
  healThreatDivisor: number;
  maxQueue: number;
}

export interface TuningConfig {
  schemaVersion: 3;
  ruleset: 'tactical-v3';
  constants: TuningConstants;
  units: Record<string, UnitConfig>;
  skills: Record<string, SkillConfig>;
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
}

export interface ScenarioConfig {
  schemaVersion: 3;
  ruleset: 'tactical-v3';
  id: string;
  displayName: string;
  arena: {
    width: number;
    depth: number;
  };
  timeLimitTicks: number;
  objective: {
    kind: 'eliminateAll';
    minimumSurvivingAllies: number;
  };
  allies: SpawnConfig[];
  enemies: SpawnConfig[];
  obstacles: ObstacleConfig[];
  anchors: Record<string, Vec2>;
}

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface SimulationOptions {
  disableSkills?: boolean;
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
  | { kind: 'cone'; origin: Vec2; heading: Heading; range: number; originRadius: number; degrees: 90 }
  | { kind: 'capsule'; from: Vec2; to: Vec2; radius: number }
  | { kind: 'aura'; center: Vec2; radius: number; originRadius: number; affectedIds: string[] };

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
  | { kind: 'queue'; actorId: string; command: QueuableCommand };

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
  | 'SYNTAX_ERROR'
  | 'ASSERTION_FAILED';

export interface UnitState {
  id: string;
  unit: string;
  team: Team;
  role: Role;
  alive: boolean;

  body: Body;
  heading: Heading;
  resources: Resources;

  movement: MovementIntent;
  velocity: Vec2;
  blockedTicks: number;

  targetId: string | null;
  forcedTargetId: string | null;
  basicAction: 'attack' | 'heal' | null;

  nextAutoTick: number;
  readyTicks: Record<Slot, number>;
  actions: ActionLanes;
  statuses: StatusState[];

  threat: Record<string, number>;
  queue: CombatCommand[];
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

  skillStarts: number;
  autoAttacks: number;
  rearHits: number;
  flankHits: number;

  distanceMoved: number;
  tauntActiveTicks: number;
  forcedAggroEnemyTicks: number;

  energySpent: number;
  deaths: number;
}

export interface CombatMetrics {
  units: Record<string, UnitMetrics>;
  acceptedCommands: number;
  manualMovementCommands: number;
  manualSkillCommands: number;
  obstaclesDestroyed: number;
}

export interface CombatState {
  tick: number;
  result: BattleResult;

  units: UnitState[];
  obstacles: ObstacleState[];

  nextActionId: number;
  nextEventId: number;
  nextCommandSequence: number;

  options: SimulationOptions;
  metrics: CombatMetrics;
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
  | 'interrupt_flash';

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
  | 'skill_start'
  | 'phase_changed'
  | 'skill_pulse'
  | 'skill_cancel'
  | 'skill_interrupt'
  | 'skill_end'
  | 'target_lost'
  | 'auto_attack'
  | 'auto_heal'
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
  | 'obstacle_damage'
  | 'obstacle_destroyed'
  | 'death'
  | 'battle_end';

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
  phase: ActionPhase | null;

  from: Vec3 | null;
  to: Vec3 | null;
  footprint: Footprint | null;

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
  auto: AutoAttackConfig;
  autoHeal: AutoHealConfig | null;

  autoRemainingTicks: number;
  skills: Record<Slot, SkillObservation>;

  currentPath: Vec2[];
  attackableIds: string[];
  threatenedBy: string[];
  positionClasses: Record<string, PositionClass>;
}

export interface Observation {
  schemaVersion: 3;
  ruleset: 'tactical-v3';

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

  targeting: TargetingEdge[];
  events: CombatEvent[];
  visualEvents: VisualEvent[];

  metrics: CombatMetrics;
  options: SimulationOptions;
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

  terrain?: PreviewTerrain;
  impacts?: PreviewImpact[];
  interrupt?: PreviewInterrupt;
}

export interface ReplayCommand {
  tick: number;
  sequence: number;
  command: CombatCommand;
}

export interface CombatReplay {
  schemaVersion: 3;
  ruleset: 'tactical-v3';
  replayVersion: 1;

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
  policy: 'idle' | 'rush' | 'spam' | 'script';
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
  version: 3;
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

export interface CombatEngine {
  readonly tuning: Readonly<TuningConfig>;
  readonly scenario: Readonly<ScenarioConfig>;

  getState(): Readonly<CombatState>;
  getAllEvents(): ReadonlyArray<CombatEvent>;

  issue(command: CombatCommand): CommandResult;
  step(): StepResult;
  advance(ticks: number): AdvanceResult;

  observe(): Observation;
  preview(command: CombatCommand): PreviewResult;

  exportReplay(): CombatReplay;
  reset(): void;
}
