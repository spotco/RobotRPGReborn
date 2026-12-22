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
  queuePreview?: PreviewResult | null;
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

function formatMultiplierFromBps(bps: number): string {
  return (bps / 10000).toFixed(2).replace(/\.?0+$/, '');
}

function unitShortName(byId: Map<string, UnitObservation>, id: string): string {
  return byId.get(id)?.displayName ?? id;
}

/**
 * Build authoritative, structured aim-tooltip decision text (§4.3).
 * Uses only engine-returned `PreviewResult`, `Observation`, and embedded `TuningConfig`.
 */
export function buildAimTooltipContent(ctx: AimTooltipContext): AimTooltipContent {
  const { preview, queuePreview, obs, tuning, speed, shiftQueue } = ctx;
  const sCfg = tuning.skills[ctx.skillId];
  const byId = new Map<string, UnitObservation>();
  for (const u of obs.units) byId.set(u.id, u);

  const lines: AimTooltipLine[] = [];
  const headerBadge = shiftQueue ? 'IF CAST NOW' : null;
  const accent = preview.ok ? '#55DFFF' : '#FF4B55';

  // Header: Skill name (+ hovered target name when present) + IF CAST NOW badge when Shift-queueing
  const targetSuffix = preview.targetId
    ? ` → ${byId.get(preview.targetId)?.displayName ?? preview.targetId}`
    : '';
  lines.push({
    text: shiftQueue
      ? `[${ctx.slot}] ${ctx.displayName}${targetSuffix} · IF CAST NOW`
      : `[${ctx.slot}] ${ctx.displayName}${targetSuffix}`,
    tone: 'title',
  });

  // Shift-queue submission legality alongside IF CAST NOW
  if (shiftQueue) {
    if (queuePreview) {
      if (queuePreview.ok) {
        lines.push({ text: 'QUEUE VALID (will queue behind current order)', tone: 'ok' });
      } else {
        const qCode = queuePreview.code ?? 'INVALID';
        lines.push({ text: `QUEUE INVALID: ${qCode}`, tone: 'error' });
      }
    } else {
      lines.push({ text: 'QUEUE STATUS: pending validation', tone: 'warn' });
    }
  }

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
  // Show independent blocker once even when !preview.ok (if primary code !== 'BLOCKED')
  if (preview.terrain) {
    const t = preview.terrain;
    const isNonDamagingSupport = sCfg && (sCfg.kind === 'heal' || sCfg.kind === 'vulnerability');
    if (t.trajectoryKind === 'none') {
      lines.push({ text: 'SWEEP / DASH GEOMETRY', tone: 'muted' });
    } else if (t.blockedBy) {
      if (preview.ok || preview.code !== 'BLOCKED') {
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

  // 4. Position class whenever returned (even on invalid geometry if classified),
  //    reserving base multiplier breakdown strictly for positionalMelee (Ren Q).
  if (preview.positionClass) {
    const cls = preview.positionClass;
    if (sCfg?.kind === 'positionalMelee') {
      const front = sCfg.damage ?? 0;
      const baseDmg =
        cls === 'rear' ? (sCfg.rearDamage ?? front) : cls === 'flank' ? (sCfg.flankDamage ?? front) : front;
      const baseBrk =
        cls === 'rear'
          ? (sCfg.rearBreak ?? sCfg.break ?? 0)
          : cls === 'flank'
            ? (sCfg.flankBreak ?? sCfg.break ?? 0)
            : (sCfg.break ?? 0);
      const mult = front > 0 ? (baseDmg / front).toFixed(2).replace(/\.?0+$/, '') : '1';
      lines.push({
        text: `POS: ${cls.toUpperCase()} · base ${baseDmg} HP / ${baseBrk} BR (${mult}× front)`,
        tone: cls === 'rear' ? 'accent' : cls === 'flank' ? 'warn' : 'muted',
      });
    } else {
      lines.push({
        text: `POS: ${cls.toUpperCase()}`,
        tone: 'muted',
      });
    }
  }

  // 5. Affected targets / per-target predictions / status windows
  if (preview.ok) {
    const isDash = sCfg?.kind === 'dash';
    const isArea = sCfg?.kind === 'area';

    // Simone E duration & multiplier from embedded tuning
    if (sCfg?.kind === 'vulnerability' && sCfg.durationTicks !== undefined && sCfg.magnitudeBps !== undefined) {
      const mult = formatMultiplierFromBps(sCfg.magnitudeBps);
      lines.push({
        text: `VULN ${formatTickDuration(sCfg.durationTicks)} · ×${mult} dmg taken`,
        tone: 'accent',
      });
    }

    // Area: label scheduled pulses separately from victim hits
    if (isArea && preview.pulseTicks.length > 0) {
      const list = preview.pulseTicks.map((t) => formatTickBoundary(t)).join(', ');
      lines.push({
        text: `SCHEDULED PULSES: ${preview.pulseTicks.length} [${list}]`,
        tone: 'accent',
      });
    }

    // Dash: explicitly report sweep interval (since dash has pulseTicks: [])
    if (isDash && preview.castEndTick !== null && sCfg.channelTicks !== null) {
      const sweepStart = preview.castEndTick + 1;
      const sweepEnd = preview.castEndTick + sCfg.channelTicks;
      const checks = sCfg.channelTicks;
      const d = Math.max(0, sweepStart - obs.tick);
      lines.push({
        text: `SWEEP ${formatTickBoundary(sweepStart)}..${formatTickBoundary(sweepEnd)} (${checks} checks · starts in ${formatTickDuration(d)} / ${formatSimSeconds(d)} / ${formatRealSeconds(d, speed)})`,
        tone: 'accent',
      });
      lines.push({
        text: 'sweep contact · hit not guaranteed',
        tone: 'warn',
      });
    }

    const impactMap = new Map((preview.impacts ?? []).map((imp) => [imp.targetId, imp]));

    if (preview.affectedIds.length === 0) {
      if (isArea) {
        lines.push({ text: 'No units currently in blast', tone: 'muted' });
      } else if (isDash) {
        lines.push({ text: 'No targets along sweep at current positions', tone: 'muted' });
      } else {
        lines.push({ text: 'Affected: none at current positions', tone: 'muted' });
      }
    } else {
      const firstScheduledPulse = preview.pulseTicks.length > 0 ? preview.pulseTicks[0] : null;
      const lastScheduledPulse =
        preview.pulseTicks.length > 0 ? preview.pulseTicks[preview.pulseTicks.length - 1] : null;

      for (const tid of preview.affectedIds) {
        const tUnit = byId.get(tid);
        const name = unitShortName(byId, tid);
        const dmg = preview.predictedDamage[tid] ?? 0;
        const brk = preview.predictedBreak[tid] ?? 0;
        const heal = preview.predictedHealing[tid] ?? 0;
        const imp = impactMap.get(tid);

        if (sCfg?.kind === 'heal') {
          const totalRaw = (sCfg.heal ?? 0) * Math.max(1, preview.pulseTicks.length);
          const missing = tUnit ? Math.max(0, tUnit.resources.maxHp - tUnit.resources.hp) : heal;
          const capNote =
            heal === 0 && missing === 0
              ? ' (full HP)'
              : heal < totalRaw && missing < totalRaw
                ? ' (capped to missing HP)'
                : '';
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

          // Per-victim timing notes for dash and multi-pulse area
          if (isDash && imp) {
            const cTick = imp.firstImpactTick;
            const d = Math.max(0, cTick - obs.tick);
            parts.push(`contact ${formatTickBoundary(cTick)} (${formatTickDuration(d)} / ${formatSimSeconds(d)} / ${formatRealSeconds(d, speed)})`);
          } else if (isArea && imp && imp.effectTicks.length > 0) {
            const hitStr = imp.effectTicks.map((t) => formatTickBoundary(t)).join(', ');
            parts.push(`hits ${hitStr}`);
            if (firstScheduledPulse !== null && imp.firstImpactTick > firstScheduledPulse) {
              parts.push('exposed after cover demolition');
            }
          }

          // Surviving Break AND later lethal MUST BOTH be shown (§4.2, #5)
          if (imp?.breakTick !== null && imp?.breakTick !== undefined) {
            parts.push(`WILL BREAK ${formatTickBoundary(imp.breakTick)}`);
          }
          if (imp?.lethalTick !== null && imp?.lethalTick !== undefined) {
            parts.push(`LETHAL ${formatTickBoundary(imp.lethalTick)}`);
            if (isArea && lastScheduledPulse !== null && imp.lethalTick < lastScheduledPulse) {
              parts.push('later pulses truncated');
            }
          }

          lines.push({
            text: parts.join(' · '),
            tone: imp?.lethalTick ? 'accent' : imp?.breakTick ? 'warn' : 'ok',
          });
        }

        // Status windows vs first impact (with exact multipliers from tuning/status & partial pulse list!)
        if (imp && imp.windows.length > 0 && sCfg?.kind !== 'heal' && sCfg?.kind !== 'vulnerability') {
          for (const w of imp.windows) {
            const label = w.id === 'broken' ? 'BROKEN' : 'VULN';
            const expT = formatTickBoundary(w.untilTick);
            const expIn = formatTickDuration(Math.max(0, w.untilTick - obs.tick));
            const hitT = formatTickBoundary(imp.firstImpactTick);
            const hitIn = formatTickDuration(Math.max(0, imp.firstImpactTick - obs.tick));
            const statusBps =
              w.id === 'broken'
                ? tuning.constants.brokenDamageBps
                : (tUnit?.statuses.find((s) => s.id === w.id)?.magnitudeBps ?? 10000);
            const multStr = `×${formatMultiplierFromBps(statusBps)}`;

            if (w.activeAtFirstImpact) {
              if (imp.effectTicks.length > 1) {
                const qualList = w.activeEffectTicks.map((t) => formatTickBoundary(t)).join(', ');
                const allList = imp.effectTicks.map((t) => formatTickBoundary(t)).join(', ');
                lines.push({
                  text: `  ${label} (${multStr}) ends ${expT} (${expIn}) vs ${hitT} (${hitIn}): HITS DURING ${label} · applies to [${qualList}] of [${allList}]`,
                  tone: 'accent',
                });
              } else {
                lines.push({
                  text: `  ${label} (${multStr}) ends ${expT} (${expIn}) vs ${hitT} (${hitIn}): HITS DURING ${label}`,
                  tone: 'accent',
                });
              }
            } else {
              const eqNote = w.untilTick === imp.firstImpactTick ? ' · same tick · expires first' : '';
              lines.push({
                text: `  ${label} (${multStr}) ends ${expT} (${expIn}) vs ${hitT} (${hitIn}): ${label} EXPIRES BEFORE IMPACT${eqNote}`,
                tone: 'warn',
              });
              if (w.activeEffectTicks.length > 0) {
                const qualList = w.activeEffectTicks.map((t) => formatTickBoundary(t)).join(', ');
                lines.push({
                  text: `    still applies to [${qualList}]`,
                  tone: 'muted',
                });
              }
            }
          }
        }
      }
    }

    // 6. Kurumi E interrupt verdict (§4.3)
    if (preview.interrupt) {
      const intr = preview.interrupt;
      const eIn = Math.max(0, intr.hitTick - obs.tick);
      const eHitT = formatTickBoundary(intr.hitTick);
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
        const enemyStr =
          intr.nextEnemyImpactTick !== null && enemyIn !== null
            ? `${enemyLabel} ${formatTickBoundary(intr.nextEnemyImpactTick)} (in ${formatTickDuration(enemyIn)})`
            : 'no pending impact';
        const chEndStr =
          intr.channelEndTick !== null
            ? ` · channel ends ${formatTickBoundary(intr.channelEndTick)} (in ${formatTickDuration(Math.max(0, intr.channelEndTick - obs.tick))})`
            : '';
        const isSweep = Boolean(enemyTl?.isSweep);
        const unitWord = isSweep ? 'sweep check(s)' : 'impact(s)';
        const laterUnitWord = isSweep ? 'sweep check(s)' : 'pulse(s)';
        const prevCount = intr.preventedTicks.length;
        const prevList = intr.preventedTicks.map((t) => formatTickBoundary(t)).join(', ');
        const isPartialLate =
          intr.nextEnemyImpactTick !== null &&
          intr.hitTick > intr.nextEnemyImpactTick &&
          prevCount > 0;

        if (isPartialLate) {
          lines.push({
            text: `TOO LATE for next ${enemyLabel} ${formatTickBoundary(intr.nextEnemyImpactTick!)} (${skName}) · E hits ${eHitT} (in ${formatTickDuration(eIn)}) vs ${enemyStr}`,
            tone: 'error',
          });
          if (intr.verdict === 'break') {
            lines.push({
              text: `  BREAK CANCELS ${prevCount} later ${laterUnitWord} (not interrupt): [${prevList}]${chEndStr}`,
              tone: 'warn',
            });
          } else if (intr.verdict === 'kill') {
            lines.push({
              text: `  LETHAL cancels ${prevCount} later ${laterUnitWord} (not interrupt): [${prevList}]${chEndStr}`,
              tone: 'accent',
            });
          } else {
            lines.push({
              text: `  Interrupts ${prevCount} later ${laterUnitWord}: [${prevList}]${chEndStr}`,
              tone: 'warn',
            });
          }
        } else if (intr.verdict === 'interrupt') {
          lines.push({
            text: `INTERRUPTS ${skName} · E hits ${eHitT} (in ${formatTickDuration(eIn)}) · ${enemyStr}`,
            tone: 'accent',
          });
          if (prevCount > 0) {
            lines.push({
              text: `  Stops ${prevCount} ${unitWord}: [${prevList}]${chEndStr}`,
              tone: 'muted',
            });
          }
        } else if (intr.verdict === 'tooLate') {
          const tailNote =
            prevCount > 0
              ? `Stops ${prevCount} later ${laterUnitWord}: [${prevList}]`
              : isSweep
                ? 'no preventable sweep check'
                : 'no preventable impact';
          lines.push({
            text: `TOO LATE for ${skName} · E hits ${eHitT} (in ${formatTickDuration(eIn)}) · ${enemyStr} · ${tailNote}${chEndStr}`,
            tone: 'error',
          });
        } else if (intr.verdict === 'break') {
          lines.push({
            text: `BREAK CANCELS ${skName} (not interrupt) · E hits ${eHitT} (in ${formatTickDuration(eIn)}) · ${enemyStr}`,
            tone: 'warn',
          });
          if (prevCount > 0) {
            lines.push({
              text: `  Prevents ${prevCount} ${unitWord}: [${prevList}]${chEndStr}`,
              tone: 'muted',
            });
          }
        } else if (intr.verdict === 'kill') {
          lines.push({
            text: `LETHAL cancels ${skName} (not interrupt) · E hits ${eHitT} (in ${formatTickDuration(eIn)}) · ${enemyStr}`,
            tone: 'accent',
          });
          if (prevCount > 0) {
            lines.push({
              text: `  Prevents ${prevCount} ${unitWord}: [${prevList}]${chEndStr}`,
              tone: 'muted',
            });
          }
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
    if (preview.pulseTicks.length > 0 && !isArea) {
      const first = preview.pulseTicks[0];
      const d = Math.max(0, first - obs.tick);
      const countNote =
        preview.pulseTicks.length > 1
          ? ` · ${preview.pulseTicks.length} hits [${preview.pulseTicks.map((t) => formatTickBoundary(t)).join(', ')}]`
          : '';
      lines.push({
        text: `1ST HIT ${formatTickBoundary(first)} (${formatTickDuration(d)} / ${formatSimSeconds(d)} / ${formatRealSeconds(d, speed)})${countNote}`,
        tone: 'accent',
      });
    } else if (isArea && preview.pulseTicks.length > 0) {
      const first = preview.pulseTicks[0];
      const d = Math.max(0, first - obs.tick);
      lines.push({
        text: `1ST PULSE ${formatTickBoundary(first)} (${formatTickDuration(d)} / ${formatSimSeconds(d)} / ${formatRealSeconds(d, speed)})`,
        tone: 'accent',
      });
    }
    if (preview.recoverEndTick !== null) {
      const totalD = Math.max(0, preview.recoverEndTick - obs.tick);
      lines.push({
        text: `RECOVERY END ${formatTickBoundary(preview.recoverEndTick)} (${formatTickDuration(totalD)} total)`,
        tone: 'muted',
      });
    }
  }

  // Mandatory footnote (§4.3)
  lines.push({ text: 'current positions · other actions excluded', tone: 'muted' });

  return { lines, accent, headerBadge };
}
