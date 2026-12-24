import {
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
import { ceilSqrt, distSqBig } from '../core/math';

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
 * Build authoritative, structured aim-tooltip decision text (§10.1).
 * Uses only engine-returned `PreviewResult`, `Observation`, and embedded `TuningConfig`.
 */
export function buildAimTooltipContent(ctx: AimTooltipContext): AimTooltipContent {
  const { preview, queuePreview, obs, tuning, speed, shiftQueue } = ctx;
  const sCfg = tuning.skills[ctx.skillId];
  const del = sCfg?.delivery;
  const byId = new Map<string, UnitObservation>();
  for (const u of obs.units) byId.set(u.id, u);
  const actor = byId.get(ctx.actorId);

  const lines: AimTooltipLine[] = [];
  const headerBadge = shiftQueue ? 'IF CAST NOW' : null;
  const firstDel = preview.deliveries.length > 0 ? preview.deliveries[0] : null;

  const isIntercepted =
    preview.ok &&
    firstDel !== null &&
    (firstDel.contact === 'obstacle' ||
      firstDel.contact === 'shield' ||
      (firstDel.contact === 'unit' &&
        (preview.targetId === null ||
          (firstDel.contactId !== null && firstDel.contactId !== preview.targetId))));

  const accent = !preview.ok ? '#FF4B55' : isIntercepted ? '#FFB84D' : '#55DFFF';

  // 1. Lead with verdict, target, and first arrival (§10.1)
  const targetSuffix = preview.targetId
    ? ` → ${unitShortName(byId, preview.targetId)}`
    : preview.targetPos
      ? ` → (${formatMeters(preview.targetPos.x)}, ${formatMeters(preview.targetPos.z)})`
      : '';
  lines.push({
    text: shiftQueue
      ? `[${ctx.slot}] ${ctx.displayName}${targetSuffix} · IF CAST NOW`
      : `[${ctx.slot}] ${ctx.displayName}${targetSuffix}`,
    tone: 'title',
  });

  if (shiftQueue) {
    if (queuePreview) {
      lines.push(
        queuePreview.ok
          ? { text: 'QUEUE VALID (will queue behind current order)', tone: 'ok' }
          : { text: `QUEUE INVALID: ${queuePreview.code ?? 'INVALID'}`, tone: 'error' }
      );
    } else {
      lines.push({ text: 'QUEUE STATUS: pending validation', tone: 'warn' });
    }
  }

  if (!preview.ok) {
    const code = preview.code ?? 'INVALID';
    if (code === 'BLOCKED' && preview.terrain?.blockedBy) {
      lines.push({ text: `BLOCKED by ${preview.terrain.blockedBy}`, tone: 'error' });
    } else {
      lines.push({ text: `REJECTED: ${code}`, tone: 'error' });
    }
  } else if (firstDel) {
    if (isIntercepted) {
      const contactName =
        firstDel.contact === 'shield' && firstDel.contactId
          ? `${unitShortName(byId, firstDel.contactId)} Aegis Shield`
          : firstDel.contact === 'unit' && firstDel.contactId
            ? unitShortName(byId, firstDel.contactId)
            : (firstDel.contactId ?? firstDel.contact ?? 'terrain');
      const hitNote =
        preview.affectedIds.length === 0
          ? ' · No eligible hits'
          : ` · splashes ${preview.affectedIds.map((id) => unitShortName(byId, id)).join(', ')}`;
      lines.push({
        text: `INTERCEPTED by ${contactName}${hitNote}`,
        tone: 'warn',
      });
    }
    const eta = Math.max(0, firstDel.impactTick - obs.tick);
    const flight = Math.max(0, firstDel.impactTick - firstDel.launchTick);
    lines.push({
      text: `1ST ARRIVAL ${formatTickBoundary(firstDel.impactTick)} (in ${formatTickDuration(eta)} / ${formatSimSeconds(eta)} / ${formatRealSeconds(eta, speed)}) · launch ${formatTickBoundary(firstDel.launchTick)} + ${formatTickDuration(flight)} flight`,
      tone: isIntercepted ? 'warn' : 'accent',
    });
  }

  // Cost & readiness line
  if (sCfg && actor) {
    const skObs = actor.skills[ctx.slot];
    const isReorient = sCfg.kind === 'aegis' && actor.actions.aura?.skillId === ctx.skillId;
    const energyCost = isReorient ? (sCfg.reorientEnergy ?? sCfg.energy) : sCfg.energy;
    const readyTxt = isReorient
      ? skObs.cooldownRemainingTicks > 0
        ? `REORIENT CD ${formatTickDuration(skObs.cooldownRemainingTicks)}`
        : actor.resources.energy >= energyCost
          ? 'REORIENT READY'
          : 'LOW EN'
      : skObs.ready
        ? 'READY'
        : skObs.cooldownRemainingTicks > 0
          ? `CD ${formatTickDuration(skObs.cooldownRemainingTicks)}`
          : !skObs.affordable
            ? 'LOW EN'
            : 'BUSY';
    const afterEn = preview.energyAfter !== null ? ` → ${preview.energyAfter} EN` : '';
    lines.push({
      text: `${isReorient ? 'Reorient cost' : 'Cost'} ${energyCost} EN${afterEn} · ${readyTxt}`,
      tone: readyTxt.includes('READY') ? 'muted' : 'warn',
    });
  }

  // Kurumi Aegis Bulwark & Counter-Bash Charge info
  if (sCfg?.kind === 'aegis' && actor) {
    const isReorient = actor.actions.aura?.skillId === ctx.skillId;
    lines.push({
      text: isReorient
        ? `RE-ORIENT 120° Aegis Shield (${formatMeters(sCfg.shieldRadius ?? 1150)}) · keeps channel`
        : `120° Shield ${formatMeters(sCfg.shieldRadius ?? 1150)} · Pulse ${formatMeters(sCfg.pulseRange ?? 2800)} (40t) · Taunt ${formatMeters(sCfg.range)} · ${formatSimSeconds(sCfg.channelTicks ?? 160)}`,
      tone: 'accent',
    });
  } else if (ctx.skillId === 'kurumi_interrupt' && actor && actor.aegisCharges > 0) {
    const c = actor.aegisCharges;
    const dmgB = c * (sCfg?.chargeBonusDamage ?? 15);
    const brB = c * (sCfg?.chargeBonusBreak ?? 10);
    const kbB = c * (sCfg?.chargeBonusKnockbackMm ?? 100);
    lines.push({
      text: `⚡ ${c}x AEGIS EMPOWERED (+${dmgB} DMG, +${brB} BR, +${formatMeters(kbB)} KB)`,
      tone: 'accent',
    });
  }

  if (sCfg && ((sCfg.knockbackMm ?? 0) > 0 || (sCfg.castPushbackTicks ?? 0) > 0)) {
    const kbBits: string[] = [];
    if ((sCfg.knockbackMm ?? 0) > 0) kbBits.push(`KB ${formatMeters(sCfg.knockbackMm!)} (weight-scaled · wall-slam)`);
    if ((sCfg.castPushbackTicks ?? 0) > 0) kbBits.push(`Pushback +${sCfg.castPushbackTicks}t`);
    lines.push({ text: kbBits.join(' · '), tone: 'muted' });
  }

  // Support faction filter clarity (§10.1)
  if (sCfg?.kind === 'heal') {
    lines.push({ text: 'Filter: Allies only (crosses low cover · stops at walls)', tone: 'ok' });
  } else if (sCfg?.kind === 'vulnerability') {
    lines.push({ text: 'Filter: Enemies only (crosses low cover · stops at walls)', tone: 'accent' });
  }

  // 2. Delivery & Terrain specifics
  if (preview.ok && firstDel && del) {
    if (del.type === 'arc') {
      const apex = tuning.constants.arcHeight;
      const clearedStr =
        firstDel.arcOverWalls.length > 0 ? ` · clears ${firstDel.arcOverWalls.join(', ')}` : '';
      const impactH = `impact y=${formatMeters(firstDel.impactPos.y)}`;
      const blockerStr = firstDel.contact === 'obstacle' && firstDel.contactId ? ` · blocker ${firstDel.contactId}` : '';
      lines.push({
        text: `ARC apex ${formatMeters(apex)} · ${impactH}${clearedStr}${blockerStr}`,
        tone: firstDel.contact === 'obstacle' ? 'warn' : 'accent',
      });
    } else if (del.type === 'direct') {
      const contactLabel =
        firstDel.contact === 'shield' && firstDel.contactId
          ? `${unitShortName(byId, firstDel.contactId)} Shield`
          : firstDel.contact === 'unit' && firstDel.contactId
            ? unitShortName(byId, firstDel.contactId)
            : firstDel.contact === 'obstacle' && firstDel.contactId
              ? firstDel.contactId
              : (firstDel.contact ?? 'range');
      lines.push({
        text: `Contact: ${contactLabel} · splash ${formatMeters(del.splashRadius)}`,
        tone: isIntercepted ? 'warn' : 'muted',
      });
    } else if (del.type === 'lunge' && preview.stopPos && actor) {
      const disp = ceilSqrt(
        distSqBig(
          { x: Math.round(actor.body.x), z: Math.round(actor.body.z) },
          { x: Math.round(preview.stopPos.x), z: Math.round(preview.stopPos.z) }
        )
      );
      lines.push({
        text: `LUNGE ${formatMeters(disp)} → (${formatMeters(preview.stopPos.x)}, ${formatMeters(preview.stopPos.z)}) · checks ${formatTickBoundary(firstDel.impactTick)}..${formatTickBoundary(firstDel.lastCheckTick)}`,
        tone: 'accent',
      });
    }
  }

  if (preview.terrain) {
    const t = preview.terrain;
    const isNonDamagingSupport = sCfg && (sCfg.kind === 'heal' || sCfg.kind === 'vulnerability');
    if (t.trajectoryKind === 'none') {
      lines.push({ text: 'SWEEP / DASH GEOMETRY', tone: 'muted' });
    } else if (t.blockedBy) {
      if (!preview.ok && preview.code !== 'BLOCKED') {
        lines.push({ text: `BLOCKED by ${t.blockedBy}`, tone: 'error' });
      }
    } else if (t.arcOverWalls.length > 0 && del?.type !== 'arc') {
      lines.push({ text: `ARC OVER WALL (${t.arcOverWalls.join(', ')})`, tone: 'accent' });
    } else if (t.coveredBy.length > 0) {
      if (isNonDamagingSupport) {
        lines.push({ text: `COVERED (${t.coveredBy.join(', ')}) · full strength`, tone: 'ok' });
      } else {
        const lossPct = Math.round((10000 - t.coverDamageBps) / 100);
        lines.push({ text: `COVERED -${lossPct}% HP (${t.coveredBy.join(', ')})`, tone: 'warn' });
      }
    } else if (!isIntercepted && del?.type !== 'arc') {
      lines.push({ text: 'CLEAR LINE', tone: 'ok' });
    }

    for (const o of t.obstacles) {
      const dest = o.destroyedTick !== null ? ` · DESTROYED ${formatTickBoundary(o.destroyedTick)}` : '';
      lines.push({
        text: `Cover ${o.id}: ${o.hpBefore} → ${o.hpAfter}${dest}`,
        tone: o.destroyedTick !== null ? 'warn' : 'muted',
      });
    }
  }

  // 3. Gap / Range
  if (preview.currentGap !== null && preview.range !== null) {
    const out = preview.currentGap > preview.range;
    const rangeKind = del?.type === 'lunge' ? 'lunge gap' : 'range';
    lines.push({
      text: `Gap ${formatMeters(preview.currentGap)} / ${formatMeters(preview.range)} ${rangeKind}`,
      tone: out ? 'error' : 'muted',
    });
  }

  // 4. Affected targets & per-victim predictions
  if (preview.ok) {
    const isDash = del?.type === 'dash';
    const isArc = del?.type === 'arc';
    const impactMap = new Map((preview.impacts ?? []).map((imp) => [imp.targetId, imp]));

    if (sCfg?.kind === 'vulnerability' && sCfg.durationTicks !== undefined && sCfg.magnitudeBps !== undefined) {
      const mult = formatMultiplierFromBps(sCfg.magnitudeBps);
      lines.push({
        text: `VULN ${formatTickDuration(sCfg.durationTicks)} · ${Math.round(sCfg.magnitudeBps / 100)}% taken (×${mult})`,
        tone: 'accent',
      });
    }

    if (preview.deliveries.length > 1 && !isDash) {
      const arrList = preview.deliveries.map((d) => formatTickBoundary(d.impactTick)).join(', ');
      lines.push({
        text: `ARRIVALS (${preview.deliveries.length}): [${arrList}]`,
        tone: 'accent',
      });
    }

    if (isDash && preview.castEndTick !== null && sCfg?.channelTicks !== null && sCfg?.channelTicks !== undefined) {
      const sweepStart = preview.castEndTick + 1;
      const sweepEnd = preview.castEndTick + sCfg.channelTicks;
      const d = Math.max(0, sweepStart - obs.tick);
      lines.push({
        text: `SWEEP ${formatTickBoundary(sweepStart)}..${formatTickBoundary(sweepEnd)} (${sCfg.channelTicks} checks · starts in ${formatTickDuration(d)} / ${formatSimSeconds(d)} / ${formatRealSeconds(d, speed)})`,
        tone: 'accent',
      });
    }

    if (preview.affectedIds.length === 0) {
      lines.push({
        text: isIntercepted ? 'No eligible hits at intercept point' : 'No eligible hits at current positions',
        tone: 'muted',
      });
    } else {
      const firstArrival = firstDel?.impactTick ?? null;
      const lastArrival =
        preview.deliveries.length > 0 ? preview.deliveries[preview.deliveries.length - 1].impactTick : null;

      for (const tid of preview.affectedIds) {
        const tUnit = byId.get(tid);
        const name = unitShortName(byId, tid);
        const dmg = preview.predictedDamage[tid] ?? 0;
        const brk = preview.predictedBreak[tid] ?? 0;
        const heal = preview.predictedHealing[tid] ?? 0;
        const imp = impactMap.get(tid);

        if (sCfg?.kind === 'heal') {
          const hitCount = imp ? imp.effectTicks.length : 1;
          const totalRaw = (sCfg.heal ?? 0) * Math.max(1, hitCount);
          const overheal = Math.max(0, totalRaw - heal);
          const overNote = overheal > 0 ? ` (${overheal} overheal)` : '';
          lines.push({
            text: `${name}: +${heal} HP${overNote}`,
            tone: 'ok',
          });
        } else if (sCfg?.kind === 'vulnerability') {
          const vUntil = firstDel?.vulnerableUntil[tid] ?? (imp ? imp.firstImpactTick + (sCfg.durationTicks ?? 0) : null);
          const untilTxt = vUntil !== null ? ` until ${formatTickBoundary(vUntil)}` : '';
          lines.push({
            text: `${name}: 150% dmg taken${untilTxt}`,
            tone: 'accent',
          });
        } else {
          const cls = preview.positionClasses[tid];
          const clsTag = cls ? ` [${cls.toUpperCase()}]` : '';
          const parts: string[] = [`${name}${clsTag}: ${dmg} HP`, `${brk} BR`];

          if (isDash && imp) {
            const d = Math.max(0, imp.firstImpactTick - obs.tick);
            parts.push(`contact ${formatTickBoundary(imp.firstImpactTick)} (${formatTickDuration(d)})`);
          } else if (isArc && imp && imp.effectTicks.length > 0) {
            parts.push(`hits [${imp.effectTicks.map((t) => formatTickBoundary(t)).join(', ')}]`);
            if (firstArrival !== null && imp.firstImpactTick > firstArrival) {
              parts.push('exposed after cover destroyed');
            }
          }

          if (imp?.breakTick !== null && imp?.breakTick !== undefined) {
            parts.push(`WILL BREAK ${formatTickBoundary(imp.breakTick)}`);
          }
          if (imp?.lethalTick !== null && imp?.lethalTick !== undefined) {
            parts.push(`LETHAL ${formatTickBoundary(imp.lethalTick)}`);
            if (isArc && lastArrival !== null && imp.lethalTick < lastArrival) {
              parts.push('later shells truncated');
            }
          }

          lines.push({
            text: parts.join(' · '),
            tone: imp?.lethalTick ? 'accent' : imp?.breakTick ? 'warn' : 'ok',
          });
        }

        // Status windows vs first impact
        if (imp && imp.windows.length > 0 && sCfg?.kind !== 'heal' && sCfg?.kind !== 'vulnerability') {
          for (const w of imp.windows) {
            const label = w.id === 'broken' ? 'BROKEN' : 'VULN';
            const expT = formatTickBoundary(w.untilTick);
            const hitT = formatTickBoundary(imp.firstImpactTick);
            const statusBps =
              w.id === 'broken'
                ? tuning.constants.brokenDamageBps
                : (tUnit?.statuses.find((s) => s.id === w.id)?.magnitudeBps ?? 10000);
            const multStr = `×${formatMultiplierFromBps(statusBps)}`;
            if (w.activeAtFirstImpact) {
              lines.push({
                text: `  ${label} (${multStr}) ends ${expT} vs ${hitT}: HITS DURING ${label}`,
                tone: 'accent',
              });
            } else {
              lines.push({
                text: `  ${label} (${multStr}) ends ${expT} vs ${hitT}: EXPIRES BEFORE IMPACT`,
                tone: 'warn',
              });
            }
          }
        }
      }
    }

    // 5. Kurumi E per-victim interrupt verdicts (§9.1, §10.1)
    const interruptEntries = Object.entries(preview.interrupts);
    if (sCfg?.kind === 'interrupt') {
      if (interruptEntries.length > 0) {
        for (const [vid, intr] of interruptEntries) {
          const vName = unitShortName(byId, vid);
          const eHitT = formatTickBoundary(intr.hitTick);
          const eIn = Math.max(0, intr.hitTick - obs.tick);
          if (intr.verdict === 'none') {
            lines.push({ text: `${vName}: NO INTERRUPTIBLE CAST`, tone: 'muted' });
          } else {
            const skName = (intr.skillId && tuning.skills[intr.skillId]?.displayName) || intr.skillId || 'Cast';
            const vSkill = intr.skillId ? tuning.skills[intr.skillId] : undefined;
            const tgtUnit = byId.get(vid);
            const vFg = tgtUnit?.actions.foreground ?? null;
            const vRows = vFg
              ? obs.deliveries.filter((d) => d.actionId === vFg.instanceId)
              : [];
            const isDashSkill = vSkill?.delivery.type === 'dash';
            // 3-way separation:
            // (a) already finishes at or before interrupt hitTick (not surviving threats!)
            const completedBefore = vRows.filter((d) => d.impactTick <= intr.hitTick);
            // (b) already released (or releasing <= hitTick) whose impact STILL arrives AFTER hitTick!
            const survivingReleased = vRows.filter(
              (d) =>
                d.impactTick > intr.hitTick &&
                (d.projectileId !== null ||
                  d.zoneId !== null ||
                  (!isDashSkill && d.launchTick <= intr.hitTick))
            );
            const chEndTxt =
              intr.channelEndTick !== null ? `ch end ${formatTickBoundary(intr.channelEndTick)}` : '';
            const firstPendTxt =
              intr.nextEnemyImpactTick !== null ? `1st ${formatTickBoundary(intr.nextEnemyImpactTick)}` : '';
            const timingCtx = [firstPendTxt, chEndTxt].filter(Boolean).join(' · ');
            const ctxSuffix = timingCtx ? ` (${timingCtx})` : '';

            const completedNote =
              completedBefore.length > 0
                ? isDashSkill
                  ? ` · ${completedBefore.length} checks finish by ${formatTickBoundary(completedBefore[completedBefore.length - 1].impactTick)} before E`
                  : ` · ${completedBefore.length} land before E [${completedBefore.map((d) => formatTickBoundary(d.impactTick)).join(', ')}]`
                : '';
            const survivingTicks = survivingReleased.map((d) => formatTickBoundary(d.impactTick));
            const survivingNote =
              survivingTicks.length > 0
                ? ` · ${survivingTicks.length} released survive [${survivingTicks.join(', ')}]`
                : '';

            const prevCount = intr.preventedTicks.length;
            const totalAfterE = prevCount + survivingTicks.length;
            const prevList = intr.preventedTicks.map((t) => formatTickBoundary(t)).join(', ');
            const scopeNote =
              prevCount > 0 && survivingTicks.length > 0
                ? `stops ${prevCount}/${totalAfterE} post-hit [${prevList}]`
                : `stops ${prevCount} [${prevList}]`;

            if (intr.verdict === 'tooLate') {
              lines.push({
                text: `${vName}: TOO LATE for ${skName}${ctxSuffix} · E hits ${eHitT} (${formatTickDuration(eIn)})${completedNote}${survivingNote}`,
                tone: 'error',
              });
            } else {
              const verb =
                intr.verdict === 'kill'
                  ? 'LETHAL cancels'
                  : intr.verdict === 'break'
                    ? 'BREAK cancels'
                    : 'INTERRUPTS';
              lines.push({
                text: `${vName}: ${verb} ${skName}${ctxSuffix} · E hits ${eHitT} (${formatTickDuration(eIn)}) · ${scopeNote}${completedNote}${survivingNote}`,
                tone: intr.verdict === 'break' ? 'warn' : 'accent',
              });
            }
          }
        }
      } else if (preview.interrupt && preview.interrupt.verdict === 'none') {
        lines.push({ text: 'NO INTERRUPTIBLE CAST', tone: 'muted' });
      }
    }

    // 6. Launch & Recovery timeline
    if (preview.pulseTicks.length > 0 && firstDel) {
      const launchList = preview.pulseTicks.map((t) => formatTickBoundary(t)).join(', ');
      lines.push({
        text: `LAUNCH ${launchList} · cast end ${formatTickBoundary(preview.castEndTick ?? obs.tick)}`,
        tone: 'muted',
      });
    } else if (preview.castEndTick !== null) {
      lines.push({
        text: `CAST END ${formatTickBoundary(preview.castEndTick)} (${formatTickDuration(Math.max(0, preview.castEndTick - obs.tick))})`,
        tone: 'muted',
      });
    }
    if (preview.recoverEndTick !== null) {
      const totalD = Math.max(0, preview.recoverEndTick - obs.tick);
      lines.push({
        text: `RECOVERY END ${formatTickBoundary(preview.recoverEndTick)} (${formatTickDuration(totalD)} · ${formatSimSeconds(totalD)} · ${formatRealSeconds(totalD, speed)})`,
        tone: 'muted',
      });
    }
  }

  lines.push({ text: 'Current positions · other actions excluded', tone: 'muted' });
  return { lines, accent, headerBadge };
}
