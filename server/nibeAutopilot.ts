import fs from 'node:fs';
import path from 'node:path';
import type {
  LiveMeasurement,
  NibeAutopilotConfig,
  NibeAutopilotEvaluation,
  NibeAutopilotLogEntry,
  NibeAutopilotStatus,
  NibeHistorySample,
  NibeTelemetry,
  PricePoint,
} from '../shared/types.js';
import { writeNibeControl, type ModbusConfig } from './nibeModbus.js';

const DEFAULT_CONFIG: NibeAutopilotConfig = {
  enabled: false, // Explicit opt-in for safety
  hotWaterBoostEnabled: true, // Uses compressor-first Hot Water Demand = Lyx (reg 56)
  allowElpatronBoost: false, // Off by default so boost avoids elpatron!
  peakShavingEnabled: true, // Mild -1 relative to baseCurveOffset during VERY_EXPENSIVE
  preHeatEnabled: true, // Mild +1 relative to baseCurveOffset before upcoming expensive peak
  blockElpatronOnPeak: false, // Opt-in Modbus AUX 2740=3 block during expensive hours
  baseCurveOffset: null, // Auto-captured from NIBE's current offset (e.g. -2)
  minIndoorTemp: 20.5,
  minDegreeMinutes: -400,
  solarExportThresholdW: 1200,
};

function fmtOffset(val: number): string {
  return val > 0 ? `+${val}` : String(val);
}

interface PersistedAutopilot {
  config: NibeAutopilotConfig;
  activeAction: string;
  lastEvaluatedAt: string | null;
  lastDecisionReason: string;
  managedHwBoost: boolean;
  managedCurveMode: 'none' | 'shave' | 'preheat';
  managedElpatronBlock: boolean;
  log: NibeAutopilotLogEntry[];
}

export class NibeAutopilotManager {
  private readonly filePath: string;
  private state: PersistedAutopilot;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'autopilot.json');
    this.state = {
      config: { ...DEFAULT_CONFIG },
      activeAction: 'Avstängd',
      lastEvaluatedAt: null,
      lastDecisionReason:
        'Autopiloten är avstängd. Aktivera den när du vill låta panelen optimera din NIBE S735-4.',
      managedHwBoost: false,
      managedCurveMode: 'none',
      managedElpatronBlock: false,
      log: [],
    };
    this.load();
  }

  private load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<PersistedAutopilot>;
        if (parsed.config) {
          this.state.config = { ...DEFAULT_CONFIG, ...parsed.config };
        }
        if (typeof parsed.activeAction === 'string') this.state.activeAction = parsed.activeAction;
        if (typeof parsed.lastEvaluatedAt === 'string' || parsed.lastEvaluatedAt === null) {
          this.state.lastEvaluatedAt = parsed.lastEvaluatedAt ?? null;
        }
        if (typeof parsed.lastDecisionReason === 'string') {
          this.state.lastDecisionReason = parsed.lastDecisionReason;
        }
        this.state.managedHwBoost = Boolean(parsed.managedHwBoost);
        if (parsed.managedCurveMode === 'shave' || parsed.managedCurveMode === 'preheat') {
          this.state.managedCurveMode = parsed.managedCurveMode;
        }
        this.state.managedElpatronBlock = Boolean(parsed.managedElpatronBlock);
        if (Array.isArray(parsed.log)) {
          this.state.log = parsed.log.slice(0, 30);
        }
      }
    } catch {
      // keep defaults
    }
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), 'utf-8');
    } catch {
      // non-fatal
    }
  }

  private addLog(action: string, reason: string, tone: 'good' | 'warn' | 'neutral') {
    const entry: NibeAutopilotLogEntry = {
      timestamp: new Date().toISOString(),
      action,
      reason,
      tone,
    };
    this.state.log = [entry, ...this.state.log].slice(0, 30);
  }

  buildEvaluation(
    history24h: NibeHistorySample[],
    elpatronMinutes24h: number,
  ): NibeAutopilotEvaluation {
    const cutoff24h = Date.now() - 24 * 3600_000;
    const cutoff7d = Date.now() - 7 * 24 * 3600_000;
    const recent = history24h.filter((s) => Date.parse(s.t) >= cutoff24h);

    const temps = recent.map((s) => s.indoorTemp).filter((v): v is number => v != null);
    const dms = recent.map((s) => s.degreeMinutes).filter((v): v is number => v != null);

    const indoorMin24h = temps.length ? Math.min(...temps) : null;
    const indoorMax24h = temps.length ? Math.max(...temps) : null;
    const minDegreeMinutes24h = dms.length ? Math.round(Math.min(...dms)) : null;

    const actionsLast24h = this.state.log.filter((l) => Date.parse(l.timestamp) >= cutoff24h).length;
    const activeSavingsEvents7d = this.state.log.filter(
      (l) =>
        Date.parse(l.timestamp) >= cutoff7d &&
        /Topp-sparning|Förvärmning|Kompressor-boost|Elpatron blockerad/i.test(l.action),
    ).length;

    // Conservative Swedish S735-4 estimate: ~3–5 kr saved per shifted heating/HW cycle
    const estimatedSavingsSek7d = Math.round(activeSavingsEvents7d * 4.5);

    const cfg = this.state.config;
    if (!cfg.enabled) {
      return {
        verdict: 'Passiv / samlar data',
        verdictTone: 'neutral',
        indoorMin24h,
        indoorMax24h,
        minDegreeMinutes24h,
        elpatronMinutes24h,
        actionsLast24h,
        estimatedSavingsSek7d,
        summary:
          'Autopiloten är avstängd. När du aktiverar den mäts innetemp-stabilitet, lägsta gradminuter och elpatron-tid här så du ser direkt om inställningarna lönar sig.',
      };
    }

    if (indoorMin24h != null && indoorMin24h < cfg.minIndoorTemp - 0.3) {
      return {
        verdict: 'Kolla komfort',
        verdictTone: 'warn',
        indoorMin24h,
        indoorMax24h,
        minDegreeMinutes24h,
        elpatronMinutes24h,
        actionsLast24h,
        estimatedSavingsSek7d,
        summary: `Innetempen har varit nere på ${indoorMin24h.toFixed(1).replace('.', ',')} °C (under spärr ${cfg.minIndoorTemp} °C). Höj min-spärren eller slå på Förvärmning (+1).`,
      };
    }

    if (
      (minDegreeMinutes24h != null && minDegreeMinutes24h <= -600) ||
      elpatronMinutes24h > 30
    ) {
      return {
        verdict: 'Kolla gradminuter',
        verdictTone: 'alert',
        indoorMin24h,
        indoorMax24h,
        minDegreeMinutes24h,
        elpatronMinutes24h,
        actionsLast24h,
        estimatedSavingsSek7d,
        summary: `Lägsta GM senaste dygnet var ${minDegreeMinutes24h ?? '—'} GM (${elpatronMinutes24h} min elpatron). Höj min gradminuter-spärren (t.ex. till -350 GM) så topp-sparning inte triggar elpatron efteråt.`,
      };
    }

    return {
      verdict: 'Bra balans',
      verdictTone: 'good',
      indoorMin24h,
      indoorMax24h,
      minDegreeMinutes24h,
      elpatronMinutes24h,
      actionsLast24h,
      estimatedSavingsSek7d,
      summary:
        indoorMin24h != null && indoorMax24h != null
          ? `Stabil komfort (${indoorMin24h.toFixed(1).replace('.', ',')}–${indoorMax24h.toFixed(1).replace('.', ',')} °C) och god GM-marginal (${minDegreeMinutes24h ?? '—'} GM) utan onödig elpatron.`
          : 'Säkerhetsspärrarna håller komforten stabil och minimerar elpatron under pristoppar.',
    };
  }

  getStatus(history24h: NibeHistorySample[] = [], elpatronMinutes24h = 0): NibeAutopilotStatus {
    return {
      config: { ...this.state.config },
      activeAction: this.state.activeAction,
      lastEvaluatedAt: this.state.lastEvaluatedAt,
      lastDecisionReason: this.state.lastDecisionReason,
      evaluation: this.buildEvaluation(history24h, elpatronMinutes24h),
      log: [...this.state.log],
    };
  }

  updateConfig(
    patch: Partial<NibeAutopilotConfig>,
    history24h: NibeHistorySample[] = [],
    elpatronMinutes24h = 0,
  ): NibeAutopilotStatus {
    const prevEnabled = this.state.config.enabled;
    this.state.config = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : this.state.config.enabled,
      hotWaterBoostEnabled:
        typeof patch.hotWaterBoostEnabled === 'boolean'
          ? patch.hotWaterBoostEnabled
          : this.state.config.hotWaterBoostEnabled,
      allowElpatronBoost:
        typeof patch.allowElpatronBoost === 'boolean'
          ? patch.allowElpatronBoost
          : this.state.config.allowElpatronBoost,
      peakShavingEnabled:
        typeof patch.peakShavingEnabled === 'boolean'
          ? patch.peakShavingEnabled
          : this.state.config.peakShavingEnabled,
      preHeatEnabled:
        typeof patch.preHeatEnabled === 'boolean'
          ? patch.preHeatEnabled
          : this.state.config.preHeatEnabled,
      blockElpatronOnPeak:
        typeof patch.blockElpatronOnPeak === 'boolean'
          ? patch.blockElpatronOnPeak
          : this.state.config.blockElpatronOnPeak,
      baseCurveOffset:
        patch.baseCurveOffset === null
          ? null
          : typeof patch.baseCurveOffset === 'number' && Number.isFinite(patch.baseCurveOffset)
            ? Math.max(-10, Math.min(10, Math.round(patch.baseCurveOffset)))
            : this.state.config.baseCurveOffset,
      minIndoorTemp:
        typeof patch.minIndoorTemp === 'number' && Number.isFinite(patch.minIndoorTemp)
          ? Math.max(17, Math.min(24, Number(patch.minIndoorTemp.toFixed(1))))
          : this.state.config.minIndoorTemp,
      minDegreeMinutes:
        typeof patch.minDegreeMinutes === 'number' && Number.isFinite(patch.minDegreeMinutes)
          ? Math.max(-700, Math.min(-100, Math.round(patch.minDegreeMinutes)))
          : this.state.config.minDegreeMinutes,
      solarExportThresholdW:
        typeof patch.solarExportThresholdW === 'number' && Number.isFinite(patch.solarExportThresholdW)
          ? Math.max(300, Math.min(5000, Math.round(patch.solarExportThresholdW)))
          : this.state.config.solarExportThresholdW,
    };

    if (!this.state.config.enabled) {
      this.state.activeAction = 'Avstängd';
      this.state.lastDecisionReason = 'Autopiloten pausad av användaren.';
      if (prevEnabled) {
        this.addLog('Autopilot avstängd', 'Manuell paus från panelen.', 'neutral');
      }
    } else if (!prevEnabled) {
      this.state.activeAction = 'Standby (bevakning)';
      this.state.lastDecisionReason =
        'Autopilot aktiverad — bevakar elpris, solöverskott och säkerhetsgränser löpande.';
      this.addLog('Autopilot aktiverad', 'Säkerhetsgränser aktiva (kompressor-säkert läge).', 'good');
    }

    this.save();
    return this.getStatus(history24h, elpatronMinutes24h);
  }

  async evaluate(params: {
    isDemo: boolean;
    modbusCfg: ModbusConfig | null;
    nibe: NibeTelemetry;
    currentPrice: PricePoint | null;
    upcomingPrices?: PricePoint[];
    live: LiveMeasurement | null;
    history24h?: NibeHistorySample[];
    elpatronMinutes24h?: number;
  }): Promise<NibeAutopilotStatus> {
    const {
      isDemo,
      modbusCfg,
      nibe,
      currentPrice,
      upcomingPrices = [],
      live,
      history24h = [],
      elpatronMinutes24h = 0,
    } = params;
    const cfg = this.state.config;
    this.state.lastEvaluatedAt = new Date().toISOString();

    // Auto-capture user's baseline curve offset whenever autopilot is idle and not yet explicitly set
    if (
      this.state.managedCurveMode === 'none' &&
      cfg.baseCurveOffset == null &&
      nibe.connected &&
      nibe.curveOffset != null
    ) {
      cfg.baseCurveOffset = Math.max(-10, Math.min(10, Math.round(nibe.curveOffset)));
    }

    if (!cfg.enabled) {
      this.state.activeAction = 'Avstängd';
      this.save();
      return this.getStatus(history24h, elpatronMinutes24h);
    }

    if (!nibe.connected) {
      this.state.activeAction = 'Väntar på NIBE';
      this.state.lastDecisionReason = 'Ingen kontakt med NIBE Modbus TCP — inga kommandon skickas.';
      this.save();
      return this.getStatus(history24h, elpatronMinutes24h);
    }

    const indoor = nibe.indoorTemp;
    const outdoor = nibe.outdoorTemp;
    const dm = nibe.degreeMinutes;
    const hwTemp = nibe.hotWaterTemp;
    const elpatronActive = (nibe.electricalAdditionKw ?? 0) > 0.05;
    const exportW = live?.powerProduction ?? 0;
    const canWrite = !isDemo && Boolean(modbusCfg?.host) && nibe.writable;

    // Relative curve targets based on the user's own baseline offset (e.g. -2 -> preheat -1, shave -3, restore -2)
    const baseOffset = cfg.baseCurveOffset ?? Math.round(nibe.curveOffset ?? 0);
    const preheatOffset = Math.min(10, baseOffset + 1);
    const shaveOffset = Math.max(-10, baseOffset - 1);

    const nowMs = Date.now();
    const upcomingPeakIn3h = upcomingPrices.some((p) => {
      const t = Date.parse(p.startsAt);
      return (
        t > nowMs &&
        t <= nowMs + 3 * 3600_000 &&
        (p.level === 'VERY_EXPENSIVE' || p.level === 'EXPENSIVE')
      );
    });

    const isExpensive =
      currentPrice?.level === 'VERY_EXPENSIVE' || currentPrice?.level === 'EXPENSIVE';
    const isVeryExpensive = currentPrice?.level === 'VERY_EXPENSIVE';
    const isCheap = currentPrice?.level === 'VERY_CHEAP' || currentPrice?.level === 'CHEAP';
    const isVeryCheap = currentPrice?.level === 'VERY_CHEAP';
    const solarSurplus = exportW >= cfg.solarExportThresholdW;
    const indoorOk = indoor == null || indoor >= cfg.minIndoorTemp;
    const dmOk = dm == null || dm > cfg.minDegreeMinutes;

    const tryWrite = async (
      cmd: Parameters<typeof writeNibeControl>[1],
      label: string,
    ): Promise<boolean> => {
      if (!canWrite || !modbusCfg) return true;
      const res = await writeNibeControl(modbusCfg, cmd);
      if (!res.ok) {
        const msg = res.error || 'Pumpen nekade skrivningen.';
        this.state.lastDecisionReason = `${label} misslyckades: ${msg}`;
        this.addLog(`Modbus-fel (${label})`, msg, 'warn');
        return false;
      }
      return true;
    };

    // Rule 1: Optional Elpatron block during expensive peaks (via Modbus AUX 2740=3)
    // Allow blocking down to -15 °C if indoor temp is comfortably above minIndoorTemp (otherwise -10 °C fallback)
    const outdoorSafeForBlock =
      outdoor == null
        ? true
        : indoor != null && indoor >= cfg.minIndoorTemp + 0.5
          ? outdoor > -15
          : outdoor > -10;
    const shouldBlockElpatron =
      cfg.blockElpatronOnPeak && isExpensive && indoorOk && outdoorSafeForBlock;

    if (shouldBlockElpatron && !this.state.managedElpatronBlock) {
      if (await tryWrite({ type: 'block_addition', block: true }, 'Elpatron-spärr')) {
        this.state.managedElpatronBlock = true;
        this.addLog(
          'Elpatron blockerad (AUX)',
          `Dyrt elpris (${currentPrice?.total.toFixed(2).replace('.', ',')} kr) — spärrar direktel medan innetemp är OK.`,
          'good',
        );
      }
    } else if (!shouldBlockElpatron && this.state.managedElpatronBlock) {
      if (await tryWrite({ type: 'block_addition', block: false }, 'Släpp elpatron-spärr')) {
        this.state.managedElpatronBlock = false;
        this.addLog('Elpatron-spärr släppt', 'Pristopp över eller temperatur-/köldspärr nådd.', 'neutral');
      }
    }

    // Rule 2: Compressor-safe Hot Water Boost (reg 56 = Lyx)
    // Skip opportunistic HW boost when GM is already deep (<-700 GM) so we don't starve heating into elpatron!
    const needsHotWater = hwTemp == null || hwTemp < 54.5;
    const dmSafeForHwBoost = dm == null || dm > -700 || (hwTemp != null && hwTemp < 42);
    if (
      cfg.hotWaterBoostEnabled &&
      (isVeryCheap || solarSurplus) &&
      needsHotWater &&
      dmSafeForHwBoost &&
      !elpatronActive
    ) {
      const reason = solarSurplus
        ? `Solöverskott (${Math.round(exportW)} W) — höjer varmvatten via kompressor (Lyx).`
        : `Mycket billigt elpris (${currentPrice?.total.toFixed(2).replace('.', ',')} kr) — laddar varmvatten via kompressor (Lyx).`;

      if (!this.state.managedHwBoost) {
        const cmd = cfg.allowElpatronBoost
          ? ({ type: 'hot_water', hours: 3 } as const)
          : ({ type: 'hot_water_demand', mode: 2 } as const);
        if (await tryWrite(cmd, 'Varmvattenboost')) {
          this.state.managedHwBoost = true;
          this.addLog(
            cfg.allowElpatronBoost ? 'Extra varmvatten (3h)' : 'Kompressor-boost (Lyx)',
            isDemo ? `${reason} (Demoläge)` : reason,
            'good',
          );
        } else {
          this.save();
          return this.getStatus(history24h, elpatronMinutes24h);
        }
      }
      this.state.activeAction = cfg.allowElpatronBoost
        ? 'Extra varmvatten (3h)'
        : 'Varmvatten Lyx (kompressor)';
      this.state.lastDecisionReason = reason;
      this.save();
      return this.getStatus(history24h, elpatronMinutes24h);
    } else if (this.state.managedHwBoost) {
      const restoreCmd = cfg.allowElpatronBoost
        ? ({ type: 'hot_water', hours: 0 } as const)
        : ({ type: 'hot_water_demand', mode: 4 } as const);
      if (await tryWrite(restoreCmd, 'Återställ varmvatten')) {
        this.state.managedHwBoost = false;
        this.addLog(
          'Varmvatten återställt',
          hwTemp != null && hwTemp >= 54.5
            ? `Varmvatten uppe i ${hwTemp.toFixed(1).replace('.', ',')} °C.`
            : 'Lågpris-/solfönster avslutat.',
          'neutral',
        );
      }
    }

    // Rule 3: Pre-heating (+1 relative to baseCurveOffset) before upcoming expensive peak
    if (
      cfg.preHeatEnabled &&
      (isCheap || solarSurplus) &&
      upcomingPeakIn3h &&
      !elpatronActive &&
      (indoor == null || indoor < cfg.minIndoorTemp + 1.5)
    ) {
      if (this.state.managedCurveMode !== 'preheat') {
        if (await tryWrite({ type: 'curve_offset', offset: preheatOffset }, 'Förvärmning')) {
          this.state.managedCurveMode = 'preheat';
          const reason = `Pristopp väntar inom 3h — förvärmer huset (+1 till ${fmtOffset(preheatOffset)}, bas ${fmtOffset(baseOffset)}).`;
          this.addLog(`Förvärmning (${fmtOffset(preheatOffset)})`, isDemo ? `${reason} (Demoläge)` : reason, 'good');
        } else {
          this.save();
          return this.getStatus(history24h, elpatronMinutes24h);
        }
      }
      this.state.activeAction = `Förvärmning (${fmtOffset(preheatOffset)})`;
      this.state.lastDecisionReason = `Lagrar billig värme i huset inför kommande pristopp (kurva ${fmtOffset(preheatOffset)}, bas ${fmtOffset(baseOffset)}).`;
      this.save();
      return this.getStatus(history24h, elpatronMinutes24h);
    }

    // Rule 4: Mild peak shaving (-1 relative to baseCurveOffset) during VERY_EXPENSIVE
    if (cfg.peakShavingEnabled && isVeryExpensive) {
      if (!indoorOk || !dmOk || elpatronActive) {
        this.state.activeAction = 'Säkerhetsspärr aktiv';
        this.state.lastDecisionReason = elpatronActive
          ? 'Hoppar över topp-sparning eftersom elpatronen är aktiv.'
          : !indoorOk
            ? `Hoppar över topp-sparning: innetemp ${indoor?.toFixed(1)} °C < spärr ${cfg.minIndoorTemp} °C.`
            : `Hoppar över topp-sparning: gradminuter ${Math.round(dm ?? 0)} GM ≤ spärr ${cfg.minDegreeMinutes} GM.`;
        this.save();
        return this.getStatus(history24h, elpatronMinutes24h);
      }

      if (this.state.managedCurveMode !== 'shave') {
        if (await tryWrite({ type: 'curve_offset', offset: shaveOffset }, 'Topp-sparning')) {
          this.state.managedCurveMode = 'shave';
          const reason = `Mycket dyrt elpris (${currentPrice?.total.toFixed(2).replace('.', ',')} kr) — sänker kurvan -1 till ${fmtOffset(shaveOffset)} (bas ${fmtOffset(baseOffset)}).`;
          this.addLog(`Topp-sparning (${fmtOffset(shaveOffset)})`, isDemo ? `${reason} (Demoläge)` : reason, 'warn');
        } else {
          this.save();
          return this.getStatus(history24h, elpatronMinutes24h);
        }
      }
      this.state.activeAction = `Topp-sparning (${fmtOffset(shaveOffset)})`;
      this.state.lastDecisionReason = `Sänkt kurvförskjutning till ${fmtOffset(shaveOffset)} (bas ${fmtOffset(baseOffset)}). Spärrar: ≥${cfg.minIndoorTemp} °C & >${cfg.minDegreeMinutes} GM.`;
      this.save();
      return this.getStatus(history24h, elpatronMinutes24h);
    }

    // Restore curve offset to user's baseCurveOffset when neither preheating nor shaving
    if (this.state.managedCurveMode !== 'none') {
      if (await tryWrite({ type: 'curve_offset', offset: baseOffset }, 'Återställ kurva')) {
        this.state.managedCurveMode = 'none';
        this.addLog(
          `Kurva återställd (${fmtOffset(baseOffset)})`,
          `Återgår till din grundförskjutning (${fmtOffset(baseOffset)}).`,
          'neutral',
        );
      }
    }

    this.state.activeAction = this.state.managedElpatronBlock
      ? 'Elpatron blockerad'
      : 'Standby (optimalt läge)';
    this.state.lastDecisionReason = `Bevakar priser, solöverskott & kommande toppar. Grundkurva: ${fmtOffset(baseOffset)}, spärrar: ≥${cfg.minIndoorTemp} °C, GM > ${cfg.minDegreeMinutes}.`;
    this.save();
    return this.getStatus(history24h, elpatronMinutes24h);
  }
}
