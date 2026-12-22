import {
  computeActionTimeline,
  formatRealSeconds,
  formatSimSeconds,
  formatTickBoundary,
  formatTickDuration,
  Observation,
  PreviewResult,
  Slot,
  TimeSpeed,
  TuningConfig,
  UnitObservation,
} from '../core';

export interface AimTooltipContext {
  actorId: string;
  slot: Slot;
  skillId: string;
  displayName: string;
  preview: PreviewResult;
  obs: Observation;
  tuning: Readonly<TuningConfig>;
  speed: TimeSpeed;
  shiftQueue: boolean;
}

export interface AimTooltipLine {
  text: string;
  tone: 'title' | 'error' | 'ok' | 'warn' | 'muted' | 'accent';
}

export interface AimTooltipContent {
  lines: AimTooltipLine[];
  accent: string;
  headerBadge: string | null;
}

function formatMeters(mm: number): string {
  const m = mm / 1000;
  return m >= 10 || Number.isInteger(m) ? `${m.toFixed(1)}m` : `${m.toFixed(2)}m`;
}

function unitShortName(byId: Map<string, UnitObservation>, id: string): string {
  return byId.get(id)?.displayName ?? id;
}

/**
 * Build authoritative, structured aim-tooltip decision text (§4.3).
 * Uses only engine-returned `PreviewResult`, `Observation`, and embedded `TuningConfig`.
 */
export function buildAimTooltipContent(ctx: AimTooltipContext): AimTooltipContent {
  const { preview, obs, tuning, speed, shiftQueue } = ctx;
  const sCfg = tuning.skills[ctx.skillId];
  const byId = new Map<string, UnitObservation>();
  for (const u of obs.units) byId.set(u.id, u);

  const lines: AimTooltipLine[] = [];
  const headerBadge = shiftQueue ? 'IF CAST NOW' : null;
  const accent = preview.ok ? '#55DFFF' : '#FF4B55';

  // Header: Skill name + IF CAST NOW badge when Shift-queueing
  lines.push({
    text: shiftQueue ? `[${ctx.slot}] ${ctx.displayName} · IF CAST NOW` : `[${ctx.slot}] ${ctx.displayName}`,
    tone: 'title',
  });

  // 1. Exact rejection code FIRST on failure
  if (!preview.ok) {
    const code = preview.code ?? 'INVALID';
    if (code === 'BLOCKED' && preview.terrain?.blockedBy) {
      lines.push({ text: `BLOCKED by ${preview.terrain.blockedBy}`, tone: 'error' });
    } else {
      lines.push({ text: `REJECTED: ${code}`, tone: 'error' });
    }
  }

  // 2. Terrain / Trajectory Verdict (§4.3)
  if (preview.terrain) {
    const t = preview.terrain;
    const isNonDamagingSupport = sCfg && (sCfg.kind === 'heal' || sCfg.kind === 'vulnerability');
    if (t.trajectoryKind === 'none') {
      lines.push({ text: 'SWEEP / DASH GEOMETRY', tone: 'muted' });
    } else if (t.blockedBy) {
      if (preview.ok) {
        lines.push({ text: `BLOCKED by ${t.blockedBy}`, tone: 'error' });
      }
    } else if (t.arcOverWalls.length > 0) {
      lines.push({ text: `ARC OVER WALL (${t.arcOverWalls.join(', ')})`, tone: 'accent' });
    } else if (t.coveredBy.length > 0) {
      if (isNonDamagingSupport) {
        lines.push({ text: `COVERED (${t.coveredBy.join(', ')}) · no dmg penalty`, tone: 'ok' });
      } else {
        const lossPct = Math.round((10000 - t.coverDamageBps) / 100);
        lines.push({ text: `COVERED -${lossPct}% DMG (${t.coveredBy.join(', ')})`, tone: 'warn' });
      }
    } else {
      lines.push({ text: 'CLEAR LINE', tone: 'ok' });
    }

    // Destructible obstacle HP before -> after and destruction tick
    for (const o of t.obstacles) {
      const dest = o.destroyedTick !== null ? ` · DESTROYED ${formatTickBoundary(o.destroyedTick)}` : '';
      lines.push({
        text: `Cover ${o.id}: ${o.hpBefore} → ${o.hpAfter}${dest}`,
        tone: o.destroyedTick !== null ? 'warn' : 'muted',
      });
    }
  } else if (sCfg?.trajectory === 'none') {
    lines.push({ text: 'SWEEP / DASH GEOMETRY', tone: 'muted' });
  }

  // 3. Gap / Range
  if (preview.currentGap !== null && preview.range !== null) {
    const out = preview.currentGap > preview.range;
    lines.push({
      text: `Gap ${formatMeters(preview.currentGap)} / ${formatMeters(preview.range)} range`,
      tone: out ? 'error' : 'muted',
    });
  }

  // 4. Position class ONLY for positionalMelee (Ren Q) reading tuning values
  if (preview.ok && sCfg?.kind === 'positionalMelee' && preview.positionClass) {
    const front = sCfg.damage ?? 0;
    const cls = preview.positionClass;
    const baseDmg =
      cls === 'rear' ? (sCfg.rearDamage ?? front) : cls === 'flank' ? (sCfg.flankDamage ?? front) : front;
    const baseBrk =
      cls === 'rear' ? (sCfg.rearBreak ?? sCfg.break ?? 0) : cls === 'flank' ? (sCfg.flankBreak ?? sCfg.break ?? 0) : (sCfg.break ?? 0);
    const mult = front > 0 ? (baseDmg / front).toFixed(2).replace(/\.00$/, '') : '1';
    lines.push({
      text: `POS: ${cls.toUpperCase()} · base ${baseDmg} HP / ${baseBrk} BR (${mult}× front)`,
      tone: cls === 'rear' ? 'accent' : cls === 'flank' ? 'warn' : 'muted',
    });
  }

  // 5. Affected targets / per-target predictions / status windows
  if (preview.ok) {
    // Simone E duration & multiplier
    if (sCfg?.kind === 'vulnerability' && sCfg.durationTicks !== undefined && sCfg.magnitudeBps !== undefined) {
      const mult = (sCfg.magnitudeBps / 10000).toFixed(2).replace(/0$/, '');
      lines.push({
        text: `VULN ${formatTickDuration(sCfg.durationTicks)} · ×${mult} dmg taken`,
        tone: 'accent',
      });
    }

    const impactMap = new Map((preview.impacts ?? []).map((imp) => [imp.targetId, imp]));

    if (preview.affectedIds.length === 0) {
      lines.push({ text: 'Affected: none at current positions', tone: 'muted' });
    } else {
      for (const tid of preview.affectedIds) {
        const tUnit = byId.get(tid);
        const name = unitShortName(byId, tid);
        const dmg = preview.predictedDamage[tid] ?? 0;
        const brk = preview.predictedBreak[tid] ?? 0;
        const heal = preview.predictedHealing[tid] ?? 0;
        const imp = impactMap.get(tid);

        if (sCfg?.kind === 'heal') {
          const missing = tUnit ? Math.max(0, tUnit.resources.maxHp - tUnit.resources.hp) : heal;
          const capNote = heal === 0 && missing === 0 ? ' (full HP)' : heal < (sCfg.heal ?? 0) * Math.max(1, preview.pulseTicks.length) && missing < (sCfg.heal ?? 0) * Math.max(1, preview.pulseTicks.length) ? ' (capped)' : '';
          lines.push({
            text: `${name}: +${heal} HP${capNote}`,
            tone: 'ok',
          });
        } else if (sCfg?.kind === 'vulnerability') {
          lines.push({
            text: `${name}: applies VULN`,
            tone: 'accent',
          });
        } else {
          const parts: string[] = [`${name}: ${dmg} HP`, `${brk} BR`];
          if (imp?.lethalTick !== null && imp?.lethalTick !== undefined) {
            parts.push(`LETHAL ${formatTickBoundary(imp.lethalTick)}`);
          } else if (imp?.breakTick !== null && imp?.breakTick !== undefined) {
            parts.push(`WILL BREAK ${formatTickBoundary(imp.breakTick)}`);
          }
          lines.push({
            text: parts.join(' · '),
            tone: imp?.lethalTick ? 'accent' : imp?.breakTick ? 'warn' : 'ok',
          });
        }

        // Status windows vs first impact (with equality note!)
        if (imp && imp.windows.length > 0 && sCfg?.kind !== 'heal' && sCfg?.kind !== 'vulnerability') {
          for (const w of imp.windows) {
            const label = w.id === 'broken' ? 'BROKEN' : 'VULN';
            const expT = formatTickBoundary(w.untilTick);
            const hitT = formatTickBoundary(imp.firstImpactTick);
            if (w.activeAtFirstImpact) {
              const extra =
                imp.effectTicks.length > 1 && w.activeEffectTicks.length < imp.effectTicks.length
                  ? ` (${w.activeEffectTicks.length}/${imp.effectTicks.length} hits)`
                  : ' (×1.5)';
              lines.push({
                text: `  ${label} ends ${expT} vs ${hitT}: HITS DURING ${label}${extra}`,
                tone: 'accent',
              });
            } else {
              const eqNote = w.untilTick === imp.firstImpactTick ? ' · same tick · expires first' : '';
              lines.push({
                text: `  ${label} ends ${expT} vs ${hitT}: ${label} EXPIRES BEFORE IMPACT${eqNote}`,
                tone: 'warn',
              });
            }
          }
        }
      }
    }

    // 6. Kurumi E interrupt verdict (§4.3)
    if (preview.interrupt) {
      const intr = preview.interrupt;
      const eIn = Math.max(0, intr.hitTick - obs.tick);
      if (intr.verdict === 'none') {
        lines.push({ text: 'NO INTERRUPTIBLE CAST', tone: 'muted' });
      } else {
        const skName = (intr.skillId && tuning.skills[intr.skillId]?.displayName) || intr.skillId || 'Cast';
        const targetUnit = preview.targetId ? byId.get(preview.targetId) : undefined;
        const fg = targetUnit?.actions.foreground ?? null;
        const enemyTl = fg ? computeActionTimeline(fg, obs.tick, tuning) : null;
        const enemyIn =
          intr.nextEnemyImpactTick !== null ? Math.max(0, intr.nextEnemyImpactTick - obs.tick) : null;
        const enemyLabel = enemyTl?.isSweep ? 'sweep' : 'enemy impact';
        const enemyStr = enemyIn !== null ? `${enemyLabel} in ${formatTickDuration(enemyIn)}` : 'no pending impact';
        const prevCount = intr.preventedTicks.length;
        const prevDetail =
          prevCount > 0 ? ` (${prevCount} stopped: ${intr.preventedTicks.map((t) => formatTickBoundary(t)).join(',')})` : '';

        if (intr.verdict === 'interrupt') {
          lines.push({
            text: `INTERRUPTS ${skName} · E hits in ${formatTickDuration(eIn)} · ${enemyStr}${prevDetail}`,
            tone: 'accent',
          });
        } else if (intr.verdict === 'tooLate') {
          const tailNote =
            prevCount > 0 ? ` · stops later: ${intr.preventedTicks.map((t) => formatTickBoundary(t)).join(',')}` : ' · no preventable impact';
          lines.push({
            text: `TOO LATE for ${skName} · E hits in ${formatTickDuration(eIn)} · ${enemyStr}${tailNote}`,
            tone: 'error',
          });
        } else if (intr.verdict === 'break') {
          lines.push({
            text: `BREAK CANCELS ${skName} · E hits in ${formatTickDuration(eIn)} · ${enemyStr}${prevDetail}`,
            tone: 'warn',
          });
        } else if (intr.verdict === 'kill') {
          lines.push({
            text: `LETHAL cancels ${skName} · E hits in ${formatTickDuration(eIn)} · ${enemyStr}${prevDetail}`,
            tone: 'accent',
          });
        }
      }
    }

    // 7. Timeline (cast end, 1st hit, later pulses, recovery end)
    if (preview.castEndTick !== null) {
      lines.push({
        text: `CAST END ${formatTickBoundary(preview.castEndTick)} (${formatTickDuration(Math.max(0, preview.castEndTick - obs.tick))})`,
        tone: 'muted',
      });
    }
    if (preview.pulseTicks.length > 0) {
      const first = preview.pulseTicks[0];
      const d = Math.max(0, first - obs.tick);
      const countNote = preview.pulseTicks.length > 1 ? ` · ${preview.pulseTicks.length} hits [${preview.pulseTicks.map((t) => formatTickBoundary(t)).join(',')}]` : '';
      lines.push({
        text: `1ST HIT ${formatTickBoundary(first)} (${formatTickDuration(d)} / ${formatSimSeconds(d)} / ${formatRealSeconds(d, speed)})${countNote}`,
        tone: 'accent',
      });
    }
    if (preview.recoverEndTick !== null) {
      lines.push({
        text: `RECOVERY END ${formatTickBoundary(preview.recoverEndTick)}`,
        tone: 'muted',
      });
    }
  }

  // Mandatory footnote (§4.3)
  lines.push({ text: 'current positions · other actions excluded', tone: 'muted' });

  return { lines, accent, headerBadge };
}
