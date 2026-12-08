import fs from 'node:fs';
import path from 'node:path';
import type {
  LiveMeasurement,
  NibeAutopilotConfig,
  NibeAutopilotLogEntry,
  NibeAutopilotStatus,
  NibeTelemetry,
  PricePoint,
} from '../shared/types.js';
import { writeNibeControl, type ModbusConfig } from './nibeModbus.js';

const DEFAULT_CONFIG: NibeAutopilotConfig = {
  enabled: false, // Explicit opt-in for safety
  hotWaterBoostEnabled: true, // Uses compressor-first Hot Water Demand = Lyx (reg 56)
  allowElpatronBoost: false, // Off by default so boost avoids elpatron!
  peakShavingEnabled: true, // Mild -1 curve offset during VERY_EXPENSIVE
  minIndoorTemp: 20.5,
  minDegreeMinutes: -400,
  solarExportThresholdW: 1200,
};

interface PersistedAutopilot {
  config: NibeAutopilotConfig;
  activeAction: string;
  lastEvaluatedAt: string | null;
  lastDecisionReason: string;
  managedHwBoost: boolean;
  managedPeakShaving: boolean;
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
      lastDecisionReason: 'Autopiloten är avstängd. Aktivera den när du vill låta panelen optimera din NIBE S735-4.',
      managedHwBoost: false,
      managedPeakShaving: false,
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
        this.state.managedPeakShaving = Boolean(parsed.managedPeakShaving);
        if (Array.isArray(parsed.log)) {
          this.state.log = parsed.log.slice(0, 12);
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
    this.state.log = [entry, ...this.state.log].slice(0, 12);
  }

  getStatus(): NibeAutopilotStatus {
    return {
      config: { ...this.state.config },
      activeAction: this.state.activeAction,
      lastEvaluatedAt: this.state.lastEvaluatedAt,
      lastDecisionReason: this.state.lastDecisionReason,
      log: [...this.state.log],
    };
  }

  updateConfig(patch: Partial<NibeAutopilotConfig>): NibeAutopilotStatus {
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
      this.state.lastDecisionReason = 'Autopilot aktiverad — bevakar elpris, solöverskott och säkerhetsgränser var 5:e minut.';
      this.addLog('Autopilot aktiverad', 'Säkerhetsgränser aktiva (kompressor-säkert läge).', 'good');
    }

    this.save();
    return this.getStatus();
  }

  async evaluate(params: {
    isDemo: boolean;
    modbusCfg: ModbusConfig | null;
    nibe: NibeTelemetry;
    currentPrice: PricePoint | null;
    live: LiveMeasurement | null;
  }): Promise<NibeAutopilotStatus> {
    const { isDemo, modbusCfg, nibe, currentPrice, live } = params;
    const cfg = this.state.config;
    this.state.lastEvaluatedAt = new Date().toISOString();

    if (!cfg.enabled) {
      this.state.activeAction = 'Avstängd';
      this.save();
      return this.getStatus();
    }

    if (!nibe.connected) {
      this.state.activeAction = 'Väntar på NIBE';
      this.state.lastDecisionReason = 'Ingen kontakt med NIBE Modbus TCP — inga kommandon skickas.';
      this.save();
      return this.getStatus();
    }

    const indoor = nibe.indoorTemp;
    const dm = nibe.degreeMinutes;
    const hwTemp = nibe.hotWaterTemp;
    const elpatronActive = (nibe.electricalAdditionKw ?? 0) > 0.05;
    const exportW = live?.powerProduction ?? 0;

    const canWrite = !isDemo && Boolean(modbusCfg?.host) && nibe.writable;

    // Rule 1: Compressor-safe Hot Water Boost (reg 56 = Lyx, or reg 697 only if user explicitly enabled allowElpatronBoost)
    const cheapWindow = currentPrice?.level === 'VERY_CHEAP';
    const solarSurplus = exportW >= cfg.solarExportThresholdW;
    const needsHotWater = hwTemp == null || hwTemp < 54.5;

    if (cfg.hotWaterBoostEnabled && (cheapWindow || solarSurplus) && needsHotWater && !elpatronActive) {
      const reason = solarSurplus
        ? `Solöverskott (${Math.round(exportW)} W) — höjer varmvatten via kompressor (Lyx).`
        : `Mycket billigt elpris (${currentPrice?.total.toFixed(2).replace('.', ',')} kr) — laddar varmvatten via kompressor (Lyx).`;

      if (!this.state.managedHwBoost) {
        if (canWrite && modbusCfg) {
          const cmd = cfg.allowElpatronBoost
            ? ({ type: 'hot_water', hours: 3 } as const)
            : ({ type: 'hot_water_demand', mode: 2 } as const);
          const res = await writeNibeControl(modbusCfg, cmd);
          if (!res.ok) {
            this.state.lastDecisionReason = `Kunde inte skriva varmvattenboost: ${res.error}`;
            this.save();
            return this.getStatus();
          }
        }
        this.state.managedHwBoost = true;
        this.addLog(
          cfg.allowElpatronBoost ? 'Extra varmvatten (3h)' : 'Kompressor-boost (Lyx)',
          isDemo ? `${reason} (Demoläge)` : reason,
          'good',
        );
      }
      this.state.activeAction = cfg.allowElpatronBoost ? 'Extra varmvatten (3h)' : 'Varmvatten Lyx (kompressor)';
      this.state.lastDecisionReason = reason;
      this.save();
      return this.getStatus();
    } else if (this.state.managedHwBoost) {
      // Restore normal hot water mode when cheap/solar window ends or tank is warm
      if (canWrite && modbusCfg) {
        await writeNibeControl(
          modbusCfg,
          cfg.allowElpatronBoost ? { type: 'hot_water', hours: 0 } : { type: 'hot_water_demand', mode: 1 },
        );
      }
      this.state.managedHwBoost = false;
      this.addLog(
        'Varmvatten återställt (Normal)',
        hwTemp != null && hwTemp >= 54.5
          ? `Varmvatten uppe i ${hwTemp.toFixed(1).replace('.', ',')} °C.`
          : 'Lågpris-/solfönster avslutat.',
        'neutral',
      );
    }

    // Rule 2: Safe mild peak shaving (-1 curve offset) during VERY_EXPENSIVE
    const veryExpensive = currentPrice?.level === 'VERY_EXPENSIVE';
    const indoorOk = indoor == null || indoor >= cfg.minIndoorTemp;
    const dmOk = dm == null || dm > cfg.minDegreeMinutes;

    if (cfg.peakShavingEnabled && veryExpensive) {
      if (!indoorOk || !dmOk || elpatronActive) {
        this.state.activeAction = 'Säkerhetsspärr aktiv';
        this.state.lastDecisionReason = elpatronActive
          ? 'Hoppar över topp-sparning eftersom elpatronen är aktiv.'
          : !indoorOk
            ? `Hoppar över topp-sparning: innetemp ${indoor?.toFixed(1)} °C < spärr ${cfg.minIndoorTemp} °C.`
            : `Hoppar över topp-sparning: gradminuter ${Math.round(dm ?? 0)} GM ≤ spärr ${cfg.minDegreeMinutes} GM.`;
        this.save();
        return this.getStatus();
      }

      if (!this.state.managedPeakShaving) {
        if (canWrite && modbusCfg) {
          const res = await writeNibeControl(modbusCfg, { type: 'curve_offset', offset: -1 });
          if (!res.ok) {
            this.state.lastDecisionReason = `Kunde inte sänka kurva: ${res.error}`;
            this.save();
            return this.getStatus();
          }
        }
        this.state.managedPeakShaving = true;
        const reason = `Mycket dyrt elpris (${currentPrice?.total.toFixed(2).replace('.', ',')} kr) — sänker kurvförskjutning till -1.`;
        this.addLog('Topp-sparning (-1)', isDemo ? `${reason} (Demoläge)` : reason, 'warn');
      }
      this.state.activeAction = 'Topp-sparning (-1)';
      this.state.lastDecisionReason = `Sänkt kurvförskjutning (-1) under pristopp. Spärrar: ≥${cfg.minIndoorTemp} °C & >${cfg.minDegreeMinutes} GM.`;
      this.save();
      return this.getStatus();
    } else if (this.state.managedPeakShaving) {
      if (canWrite && modbusCfg) {
        await writeNibeControl(modbusCfg, { type: 'curve_offset', offset: 0 });
      }
      this.state.managedPeakShaving = false;
      this.addLog('Kurva återställd (0)', 'Pristoppen är över — återgår till normal värmekurva.', 'good');
    }

    this.state.activeAction = 'Standby (optimalt läge)';
    this.state.lastDecisionReason = elpatronActive
      ? 'Elpatron aktiv — autopilot håller sig passiv för säker drift.'
      : `Bevakar priser & solöverskott. Säkerhetsspärrar: innetemp ≥ ${cfg.minIndoorTemp} °C, gradminuter > ${cfg.minDegreeMinutes} GM.`;
    this.save();
    return this.getStatus();
  }
}
