import {
  Activity,
  AlertTriangle,
  BarChart3,
  BellRing,
  Bot,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Droplets,
  Flame,
  Gauge,
  Lightbulb,
  LineChart,
  Link2,
  Minus,
  PauseCircle,
  Plus,
  ShieldCheck,
  Sliders,
  Snowflake,
  Zap,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import type {
  IntegrationStatus,
  NibeAutopilotConfig,
  NibeAutopilotStatus,
  NibeDiagnosticAlert,
  NibeTelemetry,
  NibeTip,
  PricePoint,
} from '../../shared/types';
import { formatKwh, formatSek, formatTemp, formatTimeHM } from '../utils/format';
import { NibeEnergyView } from './NibeEnergyView';
import { NibeHistoryChart } from './NibeHistoryChart';

interface NibeCardProps {
  nibe: NibeTelemetry;
  status: IntegrationStatus;
  currentPrice: PricePoint | null;
  autopilot: NibeAutopilotStatus;
  onUpdateAutopilot: (patch: Partial<NibeAutopilotConfig>) => Promise<void>;
  onEvaluateAutopilot: () => Promise<void>;
  onRefresh: () => void;
}

type NibeTab = 'overview' | 'charts' | 'energy' | 'elpatron' | 'autopilot';

function buildNibeTips(nibe: NibeTelemetry, currentPrice: PricePoint | null): NibeTip[] {
  const tips: NibeTip[] = [];
  if (!nibe.connected) return tips;

  const modeStr = `${nibe.operatingMode ?? ''} ${nibe.compressorStatus ?? ''}`;
  const isDefrost =
    nibe.defrostState === 'active' ||
    nibe.defrostState === 'passive' ||
    /avfrost|defrost/i.test(modeStr);
  const isHotWater = /varmvatten|hot\s*water/i.test(modeStr);
  const isSteadyHeating =
    !isHotWater &&
    !isDefrost &&
    /uppvärmning|värme|heating/i.test(modeStr) &&
    (nibe.compressorHz ?? 0) >= 30;

  if (nibe.electricalAdditionKw != null && nibe.electricalAdditionKw > 0.05) {
    tips.push({
      tone: 'alert',
      title: `Elpatronen kör (${nibe.electricalAdditionKw.toFixed(1).replace('.', ',')} kW)`,
      detail:
        'Direktel är 3–4× dyrare än kompressorn. Kolla fliken "Elpatron" för marginal, startgräns och historik.',
    });
  } else if (
    nibe.degreeMinutes != null &&
    nibe.degreeMinutes < 0 &&
    nibe.settings?.marginToAdditionDm != null &&
    nibe.settings.marginToAdditionDm <= 220
  ) {
    tips.push({
      tone: 'warn',
      title: `${nibe.settings.marginToAdditionDm} GM kvar till elpatronstart`,
      detail: `Nuvarande ${Math.round(nibe.degreeMinutes)} GM mot startgräns ${nibe.settings.startAdditionDm} GM. Öppna termostater fullt om kylan håller i sig.`,
    });
  }

  // Only evaluate Delta-T during steady space heating — during Varmvatten (10–16 °C) or right after defrost, high ΔT is normal!
  if (nibe.deltaT != null && isSteadyHeating) {
    if (nibe.deltaT >= 4 && nibe.deltaT <= 7.5) {
      tips.push({
        tone: 'good',
        title: `Bra Delta-T (${nibe.deltaT.toFixed(1).replace('.', ',')} °C)`,
        detail:
          'Skillnaden mellan framledning och retur ligger i ett effektivt intervall för god verkningsgrad.',
      });
    } else if (nibe.deltaT > 9.5) {
      const pumpNote =
        nibe.pumpSpeedPct != null
          ? ` Cirkulationspump GP1 ligger på ${Math.round(nibe.pumpSpeedPct)} %.`
          : '';
      tips.push({
        tone: 'warn',
        title: `Hög Delta-T (${nibe.deltaT.toFixed(1).replace('.', ',')} °C)`,
        detail: `Om värdet håller i sig >10 min efter varmvattenladdning och termostaterna redan är fullt öppna — kontrollera GP1-pumphastighet, smutsfilter på värmebärarsidan samt luft i radiatorer/golvvärme.${pumpNote}`,
      });
    }
  }

  if (
    !isDefrost &&
    nibe.airflowM3h != null &&
    nibe.airflowRefM3h != null &&
    nibe.airflowRefM3h > 50 &&
    nibe.airflowM3h < nibe.airflowRefM3h * 0.85
  ) {
    tips.push({
      tone: 'warn',
      title: `Lågt frånluftsflöde (${Math.round(nibe.airflowM3h)} / ${Math.round(nibe.airflowRefM3h)} m³/h)`,
      detail:
        'Luftflödet (BP16) ligger under 85 % av referens — kolla och rengör gärna frånluftsfiltret i NIBE S735.',
    });
  }

  if (
    currentPrice &&
    (currentPrice.level === 'VERY_CHEAP' || currentPrice.level === 'CHEAP') &&
    nibe.hotWaterTemp != null &&
    nibe.hotWaterTemp < 53
  ) {
    tips.push({
      tone: 'good',
      title: 'Billig el just nu — kör varmvattenläge "Lyx"',
      detail:
        '"Lyx" (reg 56) laddar varmvatten primärt med kompressorn utan att tvinga igång elpatronen (till skillnad från "Extra varmvatten").',
    });
  }

  return tips.slice(0, 2);
}

function formatEventTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  const prefix = sameDay
    ? 'Idag'
    : isYesterday
      ? 'Igår'
      : d.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' });
  return `${prefix} ${formatTimeHM(iso)}`;
}

export function NibeCard({
  nibe,
  status,
  currentPrice,
  autopilot,
  onUpdateAutopilot,
  onEvaluateAutopilot,
  onRefresh,
}: NibeCardProps) {
  const [activeTab, setActiveTab] = useState<NibeTab>('overview');
  const [busyCmd, setBusyCmd] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'good' | 'warn'; text: string } | null>(null);
  const [ackedIds, setAckedIds] = useState<Set<string>>(() => new Set());
  const [ackBusy, setAckBusy] = useState<string | null>(null);
  const [showAckedHistory, setShowAckedHistory] = useState(false);

  const elpatronActive = nibe.electricalAdditionKw != null && nibe.electricalAdditionKw > 0.05;
  const hotWaterBoostOn = (nibe.moreHotWaterHours ?? 0) > 0;
  const hwDemand = nibe.settings?.hotWaterDemand ?? null;
  const tips = useMemo(() => buildNibeTips(nibe, currentPrice), [nibe, currentPrice]);

  const { unreadDiagnostics, ackedDiagnostics } = useMemo(() => {
    const all: NibeDiagnosticAlert[] = nibe.diagnostics ?? [];
    const unread: NibeDiagnosticAlert[] = [];
    const acked: NibeDiagnosticAlert[] = [];
    for (const a of all) {
      if (a.acknowledged || ackedIds.has(a.id)) {
        acked.push(a);
      } else {
        unread.push(a);
      }
    }
    return { unreadDiagnostics: unread, ackedDiagnostics: acked };
  }, [nibe.diagnostics, ackedIds]);

  const acknowledgeAlert = async (id?: string) => {
    setAckBusy(id ?? 'all');
    try {
      await fetch('/api/nibe/alerts/ack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(id ? { id } : {}),
      });
      setAckedIds((prev) => {
        const next = new Set(prev);
        if (id) {
          next.add(id);
        } else {
          for (const a of unreadDiagnostics) next.add(a.id);
        }
        return next;
      });
      onRefresh();
    } catch {
      // keep silent; user can retry
    } finally {
      setAckBusy(null);
    }
  };

  // Identify dedicated wireless sensor (e.g. "Trådlös": 20.1°C + 40% RF) vs main indoor sensor (e.g. "Entré": 21.5°C)
  const wirelessSensor = useMemo(() => {
    const list = nibe.roomSensors ?? [];
    return (
      list.find((s) => /trådlös|wireless|ths|rmu/i.test(s.name) || s.humidityPct != null) ?? null
    );
  }, [nibe.roomSensors]);

  const primaryIndoorSensor = useMemo(() => {
    const list = nibe.roomSensors ?? [];
    return list.find((s) => s !== wirelessSensor) ?? null;
  }, [nibe.roomSensors, wirelessSensor]);

  const sendControl = async (
    payload:
      | { type: 'hot_water'; hours: number }
      | { type: 'hot_water_demand'; mode: 0 | 1 | 2 | 4 }
      | { type: 'curve_offset'; offset: number }
      | { type: 'fan_speed_normal'; percent: number }
      | { type: 'ventilation_mode'; mode: 0 | 1 | 2 | 3 | 4 },
  ) => {
    setBusyCmd(payload.type);
    setFeedback(null);
    try {
      const res = await fetch('/api/nibe/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { ok: boolean; error?: string; demo?: boolean };
      if (!res.ok || !json.ok) {
        setFeedback({
          tone: 'warn',
          text: json.error || 'Kunde inte skriva till NIBE Modbus.',
        });
      } else {
        const modeNames: Record<number, string> = { 0: 'Ekonomi', 1: 'Normal', 2: 'Lyx', 4: 'Smart' };
        const ventNames: Record<number, string> = {
          0: 'Normal',
          1: 'Läge 1',
          2: 'Läge 2',
          3: 'Läge 3',
          4: 'Läge 4',
        };
        setFeedback({
          tone: 'good',
          text:
            payload.type === 'hot_water'
              ? payload.hours > 0
                ? 'Extra varmvatten (3h) aktiverat (obs: kan använda elpatron).'
                : 'Extra varmvatten avstängt.'
              : payload.type === 'hot_water_demand'
                ? `Varmvattenläge ändrat till ${modeNames[payload.mode]} (kompressor-prioriterat).`
                : payload.type === 'fan_speed_normal'
                  ? `Fläkthastighet (Normal) ändrad till ${payload.percent} %.`
                  : payload.type === 'ventilation_mode'
                    ? `Ventilationsläge ändrat till ${ventNames[payload.mode]}.`
                    : `Kurvförskjutning ändrad till ${payload.offset > 0 ? `+${payload.offset}` : payload.offset}.`,
        });
        setTimeout(() => onRefresh(), 800);
      }
    } catch {
      setFeedback({ tone: 'warn', text: 'Nätverksfel mot servern.' });
    } finally {
      setBusyCmd(null);
    }
  };

  const startDm = nibe.settings?.startAdditionDm ?? -700;
  const curDm = nibe.degreeMinutes ?? 0;
  const marginDm = nibe.settings?.marginToAdditionDm ?? Math.max(0, Math.round(curDm - startDm));
  const progressPct =
    startDm < 0
      ? Math.max(0, Math.min(100, Math.round((Math.abs(Math.min(0, curDm)) / Math.abs(startDm)) * 100)))
      : 0;
  const gaugeTone = elpatronActive || marginDm <= 100 ? 'alert' : marginDm <= 300 ? 'warn' : 'good';

  const sourceLabel =
    nibe.source === 'nibe_hybrid'
      ? 'Modbus TCP + myUplink'
      : nibe.source === 'myuplink'
        ? 'myUplink API v2'
        : 'Frånluftsvärmepump · Modbus TCP';

  const evScore = autopilot.evaluation;

  return (
    <section className="panel" aria-label="NIBE S735-4 värmepump">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">{sourceLabel}</span>
          <h2 className="panel-heading">{nibe.name || 'NIBE S735-4'}</h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {unreadDiagnostics.length > 0 && (
            <button
              type="button"
              className={`tone-tag nibe-diag-header-pill ${
                unreadDiagnostics.some((d) => d.tone === 'alert') ? 'alert' : 'warn'
              }`}
              onClick={() => setActiveTab('overview')}
              title="Visa olästa NIBE-påminnelser"
            >
              <BellRing size={13} />
              {unreadDiagnostics.length === 1
                ? '1 påminnelse'
                : `${unreadDiagnostics.length} påminnelser`}
            </button>
          )}
          {autopilot.config.enabled && (
            <span className="tone-tag good" title={autopilot.lastDecisionReason}>
              <Bot size={13} />
              Autopilot
            </span>
          )}
          {(() => {
            const isDefrost =
              nibe.defrostState === 'active' ||
              nibe.defrostState === 'passive' ||
              /avfrost|defrost/i.test(`${nibe.operatingMode ?? ''} ${nibe.compressorStatus ?? ''}`);
            const isAlarm = Boolean(nibe.alarmActive);
            const isHotWater = /varmvatten/i.test(nibe.operatingMode ?? '');
            const isStandby =
              /viloläge|paus|vänt|block/i.test(nibe.operatingMode ?? '') ||
              (nibe.compressorHz === 0 && !elpatronActive && !isDefrost);

            const tone = !nibe.connected
              ? 'neutral'
              : isAlarm || elpatronActive
                ? 'alert'
                : isDefrost || /block/i.test(nibe.compressorStatus ?? '')
                  ? 'warn'
                  : isStandby
                    ? 'neutral'
                    : 'good';

            const label = !nibe.connected
              ? 'Ej ansluten'
              : isAlarm
                ? nibe.operatingMode || 'Larm aktivt'
                : elpatronActive
                  ? `Elpatron (${nibe.electricalAdditionKw?.toFixed(1)} kW)`
                  : isDefrost
                    ? nibe.defrostLabel || nibe.operatingMode || 'Avfrostning'
                    : nibe.compressorHz === 0 && nibe.compressorStatus && !/kör/i.test(nibe.compressorStatus)
                      ? `${nibe.operatingMode || 'Aktiv'} · ${nibe.compressorStatus}`
                      : nibe.operatingMode || 'Aktiv';

            return (
              <span className={`tone-tag ${tone}`}>
                {isAlarm ? (
                  <AlertTriangle size={13} />
                ) : elpatronActive ? (
                  <Flame size={13} />
                ) : isDefrost ? (
                  <Snowflake size={13} />
                ) : isHotWater ? (
                  <Droplets size={13} />
                ) : isStandby ? (
                  <PauseCircle size={13} />
                ) : null}
                {label}
              </span>
            );
          })()}
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="segmented nibe-tabs" role="tablist" aria-label="NIBE-vyer">
        <button
          id="tab-nibe-overview"
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          className={activeTab === 'overview' ? 'active' : ''}
          onClick={() => setActiveTab('overview')}
        >
          <Activity size={13} />
          Översikt
        </button>
        <button
          id="tab-nibe-charts"
          type="button"
          role="tab"
          aria-selected={activeTab === 'charts'}
          className={activeTab === 'charts' ? 'active' : ''}
          onClick={() => setActiveTab('charts')}
        >
          <LineChart size={13} />
          Grafer
        </button>
        <button
          id="tab-nibe-energy"
          type="button"
          role="tab"
          aria-selected={activeTab === 'energy'}
          className={activeTab === 'energy' ? 'active' : ''}
          onClick={() => setActiveTab('energy')}
        >
          <BarChart3 size={13} />
          Energi
        </button>
        <button
          id="tab-nibe-elpatron"
          type="button"
          role="tab"
          aria-selected={activeTab === 'elpatron'}
          className={activeTab === 'elpatron' ? 'active' : ''}
          onClick={() => setActiveTab('elpatron')}
        >
          <Sliders size={13} />
          Elpatron
        </button>
        <button
          id="tab-nibe-autopilot"
          type="button"
          role="tab"
          aria-selected={activeTab === 'autopilot'}
          className={activeTab === 'autopilot' ? 'active' : ''}
          onClick={() => setActiveTab('autopilot')}
        >
          <Bot size={13} />
          Autopilot {autopilot.config.enabled ? '· PÅ' : ''}
        </button>
      </div>

      {activeTab === 'charts' && (
        <NibeHistoryChart
          samples={nibe.history ?? []}
          longSamples={nibe.historyLong ?? []}
          startAdditionDm={startDm}
        />
      )}

      {activeTab === 'energy' && (
        <NibeEnergyView energy={nibe.energyBreakdown} efficiency={nibe.efficiency} />
      )}

      {activeTab === 'overview' && (() => {
        const primaryIndoorVal = primaryIndoorSensor?.tempC ?? nibe.indoorTemp;
        const indoorTone =
          primaryIndoorVal == null
            ? ''
            : primaryIndoorVal < autopilot.config.minIndoorTemp
              ? 'alert'
              : primaryIndoorVal < 20.0
                ? 'warn'
                : '';

        const hwTone =
          nibe.hotWaterMinutes != null
            ? nibe.hotWaterMinutes >= 10
              ? 'good'
              : nibe.hotWaterMinutes >= 5
                ? 'warn'
                : 'alert'
            : nibe.hotWaterTemp != null
              ? nibe.hotWaterTemp >= 48
                ? 'good'
                : nibe.hotWaterTemp >= 42
                  ? 'warn'
                  : 'alert'
              : '';

        const elpMinToday = nibe.settings?.elpatronMinutesToday ?? 0;
        const elpKwhToday = nibe.settings?.elpatronKwhToday ?? 0;
        const heavyElpToday = elpKwhToday >= 5 || elpMinToday >= 120;
        const compTone = elpatronActive
          ? 'alert'
          : heavyElpToday
            ? 'warn'
            : (nibe.compressorHz ?? 0) > 5
              ? 'good'
              : '';
        const elpPillTone = elpatronActive
          ? 'is-alert'
          : heavyElpToday
            ? 'is-warn'
            : 'is-good';

        return (
        <>
          {/* Tier 1: Primary 4-card hero KPI grid */}
          <div className="nibe-hero-grid">
            {/* 1. Temperatur (Inne + Trådlös + Ute) */}
            <div className={`nibe-metric nibe-hero-card ${indoorTone === 'alert' ? 'is-alert-card' : ''}`}>
              <span className="nibe-metric-label">
                {primaryIndoorSensor ? `Inne · ${primaryIndoorSensor.name}` : 'Temperatur'}
              </span>
              <span className={`nibe-metric-val ${indoorTone}`}>
                {formatTemp(primaryIndoorVal)}
              </span>
              <div className="nibe-metric-sub-stack">
                {wirelessSensor ? (
                  <span className="nibe-metric-sub">
                    {wirelessSensor.name} {formatTemp(wirelessSensor.tempC)}
                    {(wirelessSensor.humidityPct ?? nibe.indoorHumidity) != null
                      ? ` · ${Math.round(wirelessSensor.humidityPct ?? nibe.indoorHumidity ?? 0)}% RF`
                      : ''}
                  </span>
                ) : (
                  nibe.indoorHumidity != null && (
                    <span className="nibe-metric-sub">
                      <Droplets size={11} /> {nibe.indoorHumidity.toFixed(0)} % RF
                    </span>
                  )
                )}
                <span className="nibe-metric-sub">Ute {formatTemp(nibe.outdoorTemp)}</span>
              </div>
            </div>

            {/* 2. Varmvatten & Duschminuter */}
            <div className={`nibe-metric nibe-hero-card ${hwTone === 'alert' ? 'is-alert-card' : ''}`}>
              <div className="nibe-metric-head">
                <span className="nibe-metric-label">Varmvatten</span>
                {nibe.settings?.hotWaterDemandLabel && (
                  <span className="nibe-mini-pill">{nibe.settings.hotWaterDemandLabel}</span>
                )}
              </div>
              {nibe.hotWaterMinutes != null ? (
                <>
                  <span className={`nibe-metric-val ${hwTone}`}>
                    {nibe.hotWaterMinutes} min
                    <span className="nibe-val-unit"> dusch</span>
                  </span>
                  <div className="nibe-metric-sub-stack">
                    <span className="nibe-metric-sub">
                      <Droplets size={11} /> {formatTemp(nibe.hotWaterTemp)} topp
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <span className={`nibe-metric-val ${hwTone}`}>{formatTemp(nibe.hotWaterTemp)}</span>
                  <div className="nibe-metric-sub-stack">
                    <span className="nibe-metric-sub">Topp (BT7)</span>
                  </div>
                </>
              )}
            </div>

            {/* 3. Gradminuter + tillsatsmarginal */}
            <div className={`nibe-metric nibe-hero-card ${gaugeTone === 'alert' ? 'is-alert-card' : ''}`}>
              <span className="nibe-metric-label">Gradminuter</span>
              <span className={`nibe-metric-val ${gaugeTone}`}>
                {nibe.degreeMinutes != null ? `${Math.round(nibe.degreeMinutes)} GM` : '—'}
              </span>
              <div className="meter-track nibe-mini-meter" title={`Start tillsats vid ${startDm} GM`}>
                <div className={`meter-fill ${gaugeTone}`} style={{ width: `${progressPct}%` }} />
              </div>
              <span className={`nibe-metric-sub ${gaugeTone === 'alert' ? 'is-alert-text' : ''}`}>
                {marginDm > 0 ? `${marginDm} GM kvar (${startDm})` : `Vid gräns (${startDm} GM)`}
              </span>
            </div>

            {/* 4. Kompressor & Elpatron */}
            <div
              className={`nibe-metric nibe-hero-card ${
                elpatronActive ? 'is-alert-card' : heavyElpToday ? 'is-warn-card' : ''
              }`}
            >
              <div className="nibe-metric-head">
                <span className="nibe-metric-label">Kompressor</span>
                <span className={`nibe-mini-pill ${elpPillTone}`}>
                  {elpatronActive
                    ? `Elp ${nibe.electricalAdditionKw?.toFixed(1).replace('.', ',')} kW`
                    : 'Elp av'}
                </span>
              </div>
              <span className={`nibe-metric-val ${compTone}`}>
                {nibe.compressorHz != null
                  ? `${Math.round(nibe.compressorHz)} Hz`
                  : elpatronActive
                    ? `${nibe.electricalAdditionKw?.toFixed(1).replace('.', ',')} kW`
                    : '—'}
              </span>
              <div className="nibe-metric-sub-stack">
                {elpMinToday > 0 ? (
                  <span
                    className={`nibe-metric-sub ${
                      elpatronActive || heavyElpToday ? 'is-alert-text' : 'is-warn-text'
                    }`}
                  >
                    <Zap size={11} /> Elp {elpMinToday} min idag ({formatKwh(elpKwhToday, 1)})
                  </span>
                ) : (
                  <span className="nibe-metric-sub">
                    {nibe.compressorStatus || nibe.operatingMode || 'Redo'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Tier 2: Featured Verkningsgrad (COP) + Skapad vs Använd energi */}
          {(() => {
            const eff = nibe.efficiency;
            const hasTodayCounter =
              eff?.producedTodayKwh != null &&
              eff?.usedTodayKwh != null &&
              eff.usedTodayKwh >= 1 &&
              eff.producedTodayKwh > 0;
            const hasWeekCounter =
              eff?.producedWeekKwh != null &&
              eff?.usedWeekKwh != null &&
              eff.usedWeekKwh >= 1 &&
              eff.producedWeekKwh > 0;
            const hasMonthCounter =
              eff?.producedMonthKwh != null &&
              eff?.usedMonthKwh != null &&
              eff.usedMonthKwh >= 1 &&
              eff.producedMonthKwh > 0 &&
              (eff.usedMonthKwh ?? 0) > (eff.usedWeekKwh ?? 0);
            const hasHour =
              eff?.producedLastHourKwh != null &&
              eff?.usedLastHourKwh != null &&
              eff.usedLastHourKwh > 0.05;
            const hasNow =
              eff?.producedPowerKw != null &&
              eff?.usedPowerKw != null &&
              eff.usedPowerKw > 0.15;

            const primaryCop = hasTodayCounter
              ? eff.copToday
              : hasHour
                ? eff.copLastHour
                : hasNow
                  ? eff.copNow
                  : (eff?.copWeek ?? eff?.copLifetime ?? null);
            const primaryScope = hasTodayCounter
              ? 'Idag'
              : hasHour
                ? 'Senaste timmen'
                : hasNow
                  ? 'Just nu'
                  : eff?.weekNumber
                    ? `v.${eff.weekNumber}`
                    : 'Totalt';
            const copTone =
              primaryCop == null
                ? 'neutral'
                : primaryCop >= 2.8
                  ? 'good'
                  : primaryCop >= 2.0
                    ? 'warn'
                    : 'alert';

            const fmtDec = (v: number, dec = 1) =>
              v.toLocaleString('sv-SE', {
                minimumFractionDigits: dec,
                maximumFractionDigits: dec,
              });

            const monthShort = eff?.monthKey
              ? new Date(`${eff.monthKey}-15T12:00:00`).toLocaleDateString('sv-SE', {
                  month: 'short',
                })
              : null;

            const showEnergyBar = Boolean(
              eff || (nibe.energyBreakdown && nibe.energyBreakdown.today.totalKwh > 0),
            );
            if (!showEnergyBar) return null;

            return (
              <div
                className={`nibe-efficiency-card ${
                  copTone === 'alert' ? 'is-alert-card' : copTone === 'warn' ? 'is-warn-card' : ''
                }`}
              >
                {eff && (hasTodayCounter || hasHour || hasNow || hasWeekCounter) && (
                  <div className="nibe-efficiency-main">
                    <div className="nibe-cop-badge-wrap">
                      <span className="nibe-metric-label">
                        <Gauge size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
                        Verkningsgrad ({primaryScope})
                      </span>
                      <div className="nibe-cop-line">
                        <strong className={`nibe-cop-big mono ${copTone}`}>
                          {primaryCop != null ? `${fmtDec(primaryCop, 1)}×` : '—'}
                        </strong>
                        <span className="nibe-cop-caption">
                          {primaryCop != null ? `COP ${fmtDec(primaryCop, 2)}` : 'Samlar data'}
                        </span>
                      </div>
                    </div>

                    <div className="nibe-energy-io-grid">
                      {hasTodayCounter ? (
                        <div className="nibe-io-cell">
                          <span>Idag (skapad / använd)</span>
                          <strong className="mono">
                            {eff.producedTodayKwh} / {eff.usedTodayKwh} kWh
                          </strong>
                        </div>
                      ) : hasHour ? (
                        <div className="nibe-io-cell">
                          <span>Senaste h (skapad / använd)</span>
                          <strong className="mono">
                            {fmtDec(eff.producedLastHourKwh!, 2)} / {fmtDec(eff.usedLastHourKwh!, 2)} kWh
                          </strong>
                        </div>
                      ) : hasNow ? (
                        <div className="nibe-io-cell">
                          <span>Effekt nu (skapad / använd)</span>
                          <strong className="mono">
                            {fmtDec(eff.producedPowerKw!, 2)} / {fmtDec(eff.usedPowerKw!, 2)} kW
                          </strong>
                        </div>
                      ) : null}

                      {hasWeekCounter && (eff.usedWeekKwh ?? 0) > (eff.usedTodayKwh ?? 0) ? (
                        <div className="nibe-io-cell">
                          <span>
                            Vecka {eff.weekNumber ? `v.${eff.weekNumber}` : ''} (skapad / använd)
                          </span>
                          <strong className="mono">
                            {eff.producedWeekKwh!.toLocaleString('sv-SE')} /{' '}
                            {eff.usedWeekKwh!.toLocaleString('sv-SE')} kWh
                            {eff.copWeek != null ? ` · ${fmtDec(eff.copWeek, 1)}×` : ''}
                          </strong>
                        </div>
                      ) : hasMonthCounter ? (
                        <div className="nibe-io-cell">
                          <span>Månad ({monthShort})</span>
                          <strong className="mono">
                            {eff.producedMonthKwh!.toLocaleString('sv-SE')} /{' '}
                            {eff.usedMonthKwh!.toLocaleString('sv-SE')} kWh
                            {eff.copMonth != null ? ` · ${fmtDec(eff.copMonth, 1)}×` : ''}
                          </strong>
                        </div>
                      ) : hasTodayCounter && hasHour ? (
                        <div className="nibe-io-cell">
                          <span>Senaste h (skapad / använd)</span>
                          <strong className="mono">
                            {fmtDec(eff.producedLastHourKwh!, 2)} / {fmtDec(eff.usedLastHourKwh!, 2)} kWh
                            {eff.copLastHour != null ? ` · ${fmtDec(eff.copLastHour, 1)}×` : ''}
                          </strong>
                        </div>
                      ) : eff.weekNumber ? (
                        <div className="nibe-io-cell">
                          <span>Idag &amp; v.{eff.weekNumber}</span>
                          <strong className="mono" style={{ color: 'var(--ink-muted)', fontWeight: 500 }}>
                            Samlar från NIBE…
                          </strong>
                        </div>
                      ) : null}
                    </div>
                  </div>
                )}

                {nibe.energyBreakdown && nibe.energyBreakdown.today.totalKwh > 0 && (
                  <button
                    type="button"
                    className="nibe-efficiency-footer"
                    onClick={() => setActiveTab('energy')}
                    title="Öppna Energi-fliken för dag för dag-historik"
                  >
                    <span className="nibe-efficiency-split">
                      <strong>El idag:</strong>
                      <span className="mono" style={{ color: 'var(--accent)' }}>
                        Värme {formatKwh(nibe.energyBreakdown.today.heatingKwh, 1)} (
                        {formatSek(nibe.energyBreakdown.today.heatingCostSek, 1)})
                      </span>
                      <span className="mono" style={{ color: 'var(--tone-warn)' }}>
                        Vatten {formatKwh(nibe.energyBreakdown.today.hotWaterKwh, 1)} (
                        {formatSek(nibe.energyBreakdown.today.hotWaterCostSek, 1)})
                      </span>
                    </span>
                    <span className="nibe-efficiency-link">Dag för dag →</span>
                  </button>
                )}
              </div>
            );
          })()}

          {/* Tier 3: Technical details row (Framledning/Retur moved down here + ventilation/pump) */}
          <div className="stat-row nibe-tech-row">
            <div className="stat-cell">
              <span>Framledning / Retur</span>
              <strong>
                {formatTemp(nibe.supplyTemp)} / {formatTemp(nibe.returnTemp)}
                {nibe.deltaT != null ? ` (Δ${nibe.deltaT.toFixed(1).replace('.', ',')}°)` : ''}
              </strong>
              {nibe.calculatedSupplyTemp != null && (
                <span className="stat-sub">Beräknad {formatTemp(nibe.calculatedSupplyTemp)}</span>
              )}
            </div>

            {(nibe.exhaustAirTemp != null || nibe.extractAirTemp != null) && (
              <div className="stat-cell">
                <span>Frånluft → Avluft</span>
                <strong>
                  {formatTemp(nibe.exhaustAirTemp)} → {formatTemp(nibe.extractAirTemp)}
                </strong>
              </div>
            )}

            {nibe.airflowM3h != null && (
              <div className="stat-cell">
                <span>Luftflöde (BP16)</span>
                <strong>
                  {Math.round(nibe.airflowM3h)} m³/h
                  {nibe.airflowDiffPressurePa != null
                    ? ` · ${Math.round(nibe.airflowDiffPressurePa)} Pa`
                    : ''}
                </strong>
                {nibe.airflowRefM3h != null && (
                  <span className="stat-sub">Ref {Math.round(nibe.airflowRefM3h)} m³/h</span>
                )}
              </div>
            )}

            {(nibe.fanSpeedPct != null || nibe.pumpSpeedPct != null) && (
              <div className="stat-cell">
                <span>Fläkt / Pump</span>
                <strong>
                  {nibe.fanSpeedPct != null ? `${nibe.fanSpeedPct} %` : '—'} /{' '}
                  {nibe.pumpSpeedPct != null ? `${nibe.pumpSpeedPct} %` : '—'}
                </strong>
              </div>
            )}
          </div>

          {nibe.connected && nibe.writable && (
            <div className="nibe-control-stack">
              <div className="nibe-controls-row">
                <div className="hw-mode-group" aria-label="Varmvattenläge (kompressor-prioriterat)">
                  <span className="stepper-label">Varmvatten (kompressor):</span>
                  <div className="segmented">
                    {([
                      [0, 'Ekonomi'],
                      [1, 'Normal'],
                      [2, 'Lyx'],
                      [4, 'Smart'],
                    ] as const).map(([val, label]) => (
                      <button
                        key={val}
                        id={`btn-hw-mode-${val}`}
                        type="button"
                        className={hwDemand === val ? 'active' : ''}
                        aria-pressed={hwDemand === val}
                        disabled={busyCmd !== null}
                        onClick={() => sendControl({ type: 'hot_water_demand', mode: val })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {nibe.curveOffset != null && (
                  <div className="stepper-control" aria-label="Värmekurva förskjutning">
                    <span className="stepper-label">
                      Kurva {nibe.heatingCurve ?? '—'} (
                      {nibe.curveOffset > 0 ? `+${nibe.curveOffset}` : nibe.curveOffset})
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ height: 28, padding: '0 8px' }}
                      disabled={busyCmd !== null || nibe.curveOffset <= -10}
                      onClick={() =>
                        sendControl({
                          type: 'curve_offset',
                          offset: Math.round((nibe.curveOffset ?? 0) - 1),
                        })
                      }
                      aria-label="Sänk kurvförskjutning"
                    >
                      <Minus size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ height: 28, padding: '0 8px' }}
                      disabled={busyCmd !== null || nibe.curveOffset >= 10}
                      onClick={() =>
                        sendControl({
                          type: 'curve_offset',
                          offset: Math.round((nibe.curveOffset ?? 0) + 1),
                        })
                      }
                      aria-label="Höj kurvförskjutning"
                    >
                      <Plus size={13} />
                    </button>
                  </div>
                )}
              </div>

              {/* Fan speed stepper (-/+ 5%) + Ventilation mode selector */}
              {(nibe.fanSpeedNormalPct != null || nibe.fanSpeedPct != null) && (
                <div className="nibe-controls-row">
                  {(() => {
                    const currentFanTarget = nibe.fanSpeedNormalPct ?? nibe.fanSpeedPct ?? 60;
                    const ventMode = nibe.ventilationMode ?? 0;
                    return (
                      <>
                        <div className="stepper-control" aria-label="Fläkthastighet (normal)">
                          <span className="stepper-label">
                            Fläkt ({ventMode === 0 ? 'Normal' : `Läge ${ventMode}`}):{' '}
                            {nibe.fanSpeedPct ?? currentFanTarget} %
                          </span>
                          <button
                            id="btn-fan-minus"
                            type="button"
                            className="icon-btn"
                            style={{ height: 28, padding: '0 8px' }}
                            disabled={busyCmd !== null || currentFanTarget <= 25}
                            onClick={() =>
                              sendControl({
                                type: 'fan_speed_normal',
                                percent: Math.max(25, Math.round(currentFanTarget - 5)),
                              })
                            }
                            aria-label="Minska fläkthastighet 5 %"
                          >
                            <Minus size={13} />
                          </button>
                          <button
                            id="btn-fan-plus"
                            type="button"
                            className="icon-btn"
                            style={{ height: 28, padding: '0 8px' }}
                            disabled={busyCmd !== null || currentFanTarget >= 100}
                            onClick={() =>
                              sendControl({
                                type: 'fan_speed_normal',
                                percent: Math.min(100, Math.round(currentFanTarget + 5)),
                              })
                            }
                            aria-label="Höj fläkthastighet 5 %"
                          >
                            <Plus size={13} />
                          </button>
                        </div>

                        <div className="hw-mode-group" aria-label="Ventilationsläge">
                          <span className="stepper-label">Fläktläge:</span>
                          <div className="segmented">
                            {([
                              [0, 'Normal'],
                              [1, '1'],
                              [2, '2'],
                              [3, '3'],
                              [4, '4'],
                            ] as const).map(([val, label]) => (
                              <button
                                key={val}
                                id={`btn-vent-mode-${val}`}
                                type="button"
                                className={ventMode === val ? 'active' : ''}
                                aria-pressed={ventMode === val}
                                disabled={busyCmd !== null}
                                onClick={() => sendControl({ type: 'ventilation_mode', mode: val })}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}

              <div className="nibe-controls-row">
                <button
                  id="btn-nibe-hotwater"
                  type="button"
                  className={`icon-btn ${hotWaterBoostOn ? 'is-primary' : ''}`}
                  disabled={busyCmd !== null}
                  onClick={() =>
                    sendControl({ type: 'hot_water', hours: hotWaterBoostOn ? 0 : 3 })
                  }
                >
                  <Flame size={14} />
                  {hotWaterBoostOn
                    ? `Extra varmvatten på (${nibe.moreHotWaterHours}h) — Stäng av`
                    : 'Extra varmvatten 3h (kan använda elpatron)'}
                </button>
              </div>
            </div>
          )}

          {feedback && (
            <div className={`inline-note ${feedback.tone}`}>
              <span>{feedback.text}</span>
            </div>
          )}

          {tips.length > 0 && (
            <div className="tips-list" aria-label="Smarta tips för NIBE">
              {tips.map((tip) => (
                <div className={`tip-item ${tip.tone}`} key={tip.title}>
                  <Lightbulb size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div>
                    <strong>{tip.title}</strong>
                    <p>{tip.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          )}

          {(unreadDiagnostics.length > 0 || ackedDiagnostics.length > 0) && (
            <div className="nibe-diag-box" aria-label="Sparade NIBE-påminnelser och diagnostik">
              <div className="nibe-diag-header">
                <div className="nibe-diag-heading">
                  <BellRing size={14} />
                  <span>
                    {unreadDiagnostics.length > 0
                      ? `Sparade påminnelser (${unreadDiagnostics.length})`
                      : 'NIBE-diagnostiklogg · Allt kvitterat'}
                  </span>
                </div>
                <div className="nibe-diag-actions">
                  {unreadDiagnostics.length > 1 && (
                    <button
                      type="button"
                      className="nibe-diag-btn"
                      disabled={ackBusy !== null}
                      onClick={() => acknowledgeAlert()}
                    >
                      <CheckCheck size={12} />
                      Kvittera alla
                    </button>
                  )}
                  {ackedDiagnostics.length > 0 && (
                    <button
                      type="button"
                      className="nibe-diag-btn is-subtle"
                      onClick={() => setShowAckedHistory((v) => !v)}
                    >
                      {showAckedHistory ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                      {showAckedHistory
                        ? 'Dölj kvitterade'
                        : `Tidigare (${Math.min(5, ackedDiagnostics.length)})`}
                    </button>
                  )}
                </div>
              </div>

              {unreadDiagnostics.length > 0 && (
                <div className="nibe-diag-list">
                  {unreadDiagnostics.map((alert) => {
                    const spanMins = Math.round(
                      (Date.parse(alert.lastSeenAt) - Date.parse(alert.firstSeenAt)) / 60_000,
                    );
                    const timeLabel =
                      spanMins >= 5
                        ? `${formatEventTime(alert.firstSeenAt)} – ${formatTimeHM(alert.lastSeenAt)}`
                        : formatEventTime(alert.firstSeenAt);
                    return (
                      <div className={`nibe-diag-item ${alert.tone}`} key={alert.id}>
                        <div className="nibe-diag-body">
                          <div className="nibe-diag-top">
                            <strong>{alert.title}</strong>
                            {alert.peakValue && (
                              <span className="nibe-diag-peak mono">{alert.peakValue}</span>
                            )}
                          </div>
                          <p>{alert.detail}</p>
                          <div className="nibe-diag-footer">
                            <span className="nibe-diag-meta mono">{timeLabel}</span>
                            <button
                              type="button"
                              className="nibe-diag-ack-btn"
                              disabled={ackBusy !== null}
                              onClick={() => acknowledgeAlert(alert.id)}
                            >
                              <Check size={12} />
                              Kvittera
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {showAckedHistory && ackedDiagnostics.length > 0 && (
                <div className="nibe-diag-list is-acked">
                  {ackedDiagnostics.slice(0, 5).map((alert) => (
                    <div className="nibe-diag-item acked" key={alert.id}>
                      <div className="nibe-diag-body">
                        <div className="nibe-diag-top">
                          <strong>{alert.title}</strong>
                          <span className="nibe-diag-meta mono">
                            {formatEventTime(alert.firstSeenAt)}
                          </span>
                        </div>
                        <p>{alert.detail}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {nibe.connected && nibe.indoorHumidity == null && !status.myUplinkConnected && (
            <div className="oauth-callout" style={{ padding: '10px 12px' }}>
              <p style={{ fontSize: '0.78rem' }}>
                <strong>Trådlös luftfuktighet (% RF) &amp; elpatron-inställningar:</strong> Koppla
                officiella <strong>myUplink API v2</strong> för att läsa av din trådlösa NIBE-givare
                automatiskt.
              </p>
              {status.myUplinkConfigured ? (
                <a
                  href="/api/auth/myuplink/login"
                  className="icon-btn is-primary"
                  style={{ textDecoration: 'none', height: 32 }}
                >
                  <Link2 size={14} />
                  Koppla myUplink
                </a>
              ) : (
                <span className="tone-tag neutral">dev.myuplink.com i .env.local</span>
              )}
            </div>
          )}
        </>
        );
      })()}

      {activeTab === 'elpatron' && (
        <div className="nibe-subpanel">
          <div className="elpatron-gauge-card">
            <div className="elpatron-gauge-top">
              <div>
                <span className="nibe-metric-label">Marginal till elpatronstart (värme)</span>
                <div className="elpatron-gauge-headline">
                  <strong className={`mono ${gaugeTone}`}>
                    {elpatronActive
                      ? `Elpatron aktiv (${nibe.electricalAdditionKw?.toFixed(1)} kW)`
                      : `${marginDm} GM kvar`}
                  </strong>
                  <span className="device-meta">
                    Nu {Math.round(curDm)} GM · Startgräns {startDm} GM
                    {nibe.settings?.startAdditionSource === 'modbus'
                      ? ' (NIBE Modbus)'
                      : nibe.settings?.startAdditionSource === 'myuplink'
                        ? ' (myUplink)'
                        : nibe.settings?.startAdditionSource === 'config'
                          ? ' (inställning)'
                          : ' (standard)'}
                  </span>
                </div>
              </div>
              <span className={`tone-tag ${gaugeTone}`}>{progressPct} %</span>
            </div>

            <div className="meter-track" style={{ height: 8 }}>
              <div className={`meter-fill ${gaugeTone}`} style={{ width: `${progressPct}%` }} />
            </div>
          </div>

          <div className="settings-mini-grid">
            <div className="settings-mini-cell">
              <span>Start tillsats</span>
              <strong className="mono">{startDm} GM</strong>
            </div>
            <div className="settings-mini-cell">
              <span>Differens tillsats</span>
              <strong className="mono">
                {nibe.settings?.diffAdditionDm != null ? `${nibe.settings.diffAdditionDm} GM` : '—'}
              </strong>
            </div>
            <div className="settings-mini-cell">
              <span>Max eleffekt</span>
              <strong className="mono">
                {nibe.settings?.maxAdditionKw != null
                  ? `${nibe.settings.maxAdditionKw.toFixed(1).replace('.', ',')} kW`
                  : '—'}
              </strong>
            </div>
            <div className="settings-mini-cell">
              <span>Varmvattenläge</span>
              <strong>{nibe.settings?.hotWaterDemandLabel ?? '—'}</strong>
            </div>
            <div className="settings-mini-cell">
              <span>Värmekurva</span>
              <strong className="mono">
                {nibe.heatingCurve ?? '—'} ({(nibe.curveOffset ?? 0) >= 0 ? `+${nibe.curveOffset ?? 0}` : nibe.curveOffset})
              </strong>
            </div>
            <div className="settings-mini-cell">
              <span>Drifttid tillsats</span>
              <strong className="mono">
                {nibe.settings?.additionHoursTotal != null
                  ? `${nibe.settings.additionHoursTotal} h`
                  : `${nibe.settings?.elpatronMinutesToday ?? 0} min idag`}
              </strong>
            </div>
          </div>

          {nibe.settings?.additionHoursHeating != null && nibe.settings?.additionHoursHotWater != null && (
            <div className="subtle-hint">
              <span>
                Total elpatrondrift (myUplink):{' '}
                <strong>{nibe.settings.additionHoursHeating} h värme</strong> ·{' '}
                <strong>{nibe.settings.additionHoursHotWater} h varmvatten</strong>.
              </span>
            </div>
          )}

          <div className="elpatron-events-box">
            <div className="elpatron-events-header">
              <span>Historik · Elpatron-starter (värme &amp; vatten)</span>
              <span className="mono">
                Idag: {nibe.settings?.elpatronMinutesToday ?? 0} min (~
                {(nibe.settings?.elpatronKwhToday ?? 0).toFixed(2).replace('.', ',')} kWh)
              </span>
            </div>

            {nibe.settings?.recentElpatronEvents?.length ? (
              <div className="elpatron-event-list">
                {nibe.settings.recentElpatronEvents.slice(0, 5).map((ev) => (
                  <div className="elpatron-event-row" key={`${ev.startedAt}-${ev.mode}`}>
                    <div>
                      <strong>{ev.mode}</strong>
                      <span className="device-meta">
                        {' '}
                        · {formatEventTime(ev.startedAt)}
                        {ev.endedAt ? `–${formatTimeHM(ev.endedAt)}` : ' (pågår nu)'}
                      </span>
                    </div>
                    <div className="device-pills">
                      <span className="device-pill">{ev.durationMinutes} min</span>
                      <span className="device-pill">
                        max {ev.maxKw.toFixed(1).replace('.', ',')} kW
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="subtle-hint">
                <span>
                  Inga elpatron-starter loggade än — panelen loggar automatiskt så fort elpatronen
                  går igång för värme eller varmvatten.
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'autopilot' && (
        <div className="nibe-subpanel">
          <div className="autopilot-header-box">
            <div>
              <strong style={{ display: 'block', fontSize: '0.9rem' }}>
                NIBE S735-4 Autopilot ({autopilot.activeAction})
              </strong>
              <span className="device-meta">{autopilot.lastDecisionReason}</span>
            </div>

            <button
              id="btn-autopilot-toggle"
              type="button"
              className={`icon-btn ${autopilot.config.enabled ? 'is-primary' : ''}`}
              onClick={() => onUpdateAutopilot({ enabled: !autopilot.config.enabled })}
            >
              <ShieldCheck size={14} />
              {autopilot.config.enabled ? 'Aktiv — Slå av' : 'Aktivera'}
            </button>
          </div>

          {/* Autopilot Evaluation Scorecard (24h/7d KPIs) */}
          {evScore && (
            <div className="eval-scorecard">
              <div className="elpatron-events-header">
                <span>Utvärdering · Komfort &amp; besparing</span>
                <span className={`tone-tag ${evScore.verdictTone}`}>{evScore.verdict}</span>
              </div>
              <div className="settings-mini-grid">
                <div className="settings-mini-cell">
                  <span>Inne 24h (min–max)</span>
                  <strong className="mono">
                    {evScore.indoorMin24h != null && evScore.indoorMax24h != null
                      ? `${evScore.indoorMin24h.toFixed(1)}–${evScore.indoorMax24h.toFixed(1)}°`
                      : '—'}
                  </strong>
                </div>
                <div className="settings-mini-cell">
                  <span>Lägsta GM (24h)</span>
                  <strong className="mono">
                    {evScore.minDegreeMinutes24h != null ? `${evScore.minDegreeMinutes24h} GM` : '—'}
                  </strong>
                </div>
                <div className="settings-mini-cell">
                  <span>Uppsk. besparing (7d)</span>
                  <strong className="mono" style={{ color: 'var(--tone-good)' }}>
                    ~{evScore.estimatedSavingsSek7d} kr
                  </strong>
                </div>
              </div>
              <span className="device-meta">{evScore.summary}</span>
            </div>
          )}

          <div className="autopilot-rules">
            <label className="check-row">
              <input
                type="checkbox"
                checked={autopilot.config.hotWaterBoostEnabled}
                onChange={(e) => onUpdateAutopilot({ hotWaterBoostEnabled: e.target.checked })}
              />
              <div>
                <strong>Kompressor-säker varmvattenboost (Lyx, reg 56)</strong>
                <span>
                  Laddar varmvatten via kompressorn vid mycket billigt pris eller solöverskott (≥
                  {autopilot.config.solarExportThresholdW} W) utan att tvinga elpatronen.
                </span>
              </div>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={autopilot.config.preHeatEnabled}
                onChange={(e) => onUpdateAutopilot({ preHeatEnabled: e.target.checked })}
              />
              <div>
                <strong>Förvärmning före pristopp (+1 kurva vid lågpris/sol)</strong>
                <span>
                  Lagrar billig värme i huset 1–3h före en dyr pristopp så huset glider mjukare genom
                  dyrtimmarna utan komforttapp.
                </span>
              </div>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={autopilot.config.peakShavingEnabled}
                onChange={(e) => onUpdateAutopilot({ peakShavingEnabled: e.target.checked })}
              />
              <div>
                <strong>Mild topp-sparning (-1 kurva vid mycket dyrt elpris)</strong>
                <span>
                  Sänker bara om innetemp ≥ {autopilot.config.minIndoorTemp} °C och gradminuter &gt;{' '}
                  {autopilot.config.minDegreeMinutes} GM (återställs automatiskt).
                </span>
              </div>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={autopilot.config.blockElpatronOnPeak}
                onChange={(e) => onUpdateAutopilot({ blockElpatronOnPeak: e.target.checked })}
              />
              <div>
                <strong>Spärra elpatron vid högt elpris (Modbus AUX 2740=3)</strong>
                <span>
                  Blockerar direktel under dyra timmar så länge innetemp ≥ {autopilot.config.minIndoorTemp} °C
                  och utetemp &gt; -15 °C (släpps direkt om det blir kallt inne).
                </span>
              </div>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={autopilot.config.allowElpatronBoost}
                onChange={(e) => onUpdateAutopilot({ allowElpatronBoost: e.target.checked })}
              />
              <div>
                <strong>Tillåt &quot;Extra varmvatten&quot; (reg 697 — kan använda elpatron)</strong>
                <span>Avstängd som standard. Slå bara på om du vill värma över 60 °C med elpatron.</span>
              </div>
            </label>
          </div>

          <div className="autopilot-guards-row">
            {(() => {
              const base = autopilot.config.baseCurveOffset ?? Math.round(nibe.curveOffset ?? 0);
              const minT = autopilot.config.minIndoorTemp;
              const minDm = autopilot.config.minDegreeMinutes;
              const fmtSigned = (v: number) => (v > 0 ? `+${v}` : String(v));
              const stepBtn = (
                id: string,
                label: string,
                disabled: boolean,
                onClick: () => void,
                icon: 'minus' | 'plus',
              ) => (
                <button
                  id={id}
                  type="button"
                  className="icon-btn"
                  style={{ height: 28, padding: '0 8px' }}
                  disabled={disabled}
                  onClick={onClick}
                  aria-label={label}
                >
                  {icon === 'minus' ? <Minus size={13} /> : <Plus size={13} />}
                </button>
              );
              return (
                <>
                  <div
                    className="stepper-control"
                    title="Din normala kurvförskjutning som Autopiloten utgår ifrån (+1 vid förvärmning, -1 vid pristopp)"
                  >
                    <span className="stepper-label">Grundkurva: {fmtSigned(base)}</span>
                    {stepBtn('btn-ap-base-minus', 'Sänk grundkurva', base <= -10, () =>
                      onUpdateAutopilot({ baseCurveOffset: base - 1 }), 'minus')}
                    {stepBtn('btn-ap-base-plus', 'Höj grundkurva', base >= 10, () =>
                      onUpdateAutopilot({ baseCurveOffset: base + 1 }), 'plus')}
                  </div>
                  <div className="stepper-control">
                    <span className="stepper-label">
                      Min inne: {minT.toFixed(1).replace('.', ',')} °C
                    </span>
                    {stepBtn('btn-ap-mintemp-minus', 'Sänk min innetemp', minT <= 18, () =>
                      onUpdateAutopilot({ minIndoorTemp: Math.max(18, minT - 0.5) }), 'minus')}
                    {stepBtn('btn-ap-mintemp-plus', 'Höj min innetemp', minT >= 23, () =>
                      onUpdateAutopilot({ minIndoorTemp: Math.min(23, minT + 0.5) }), 'plus')}
                  </div>
                  <div className="stepper-control">
                    <span className="stepper-label">Min GM: {minDm}</span>
                    {stepBtn('btn-ap-mindm-minus', 'Sänk min gradminuter', minDm <= -700, () =>
                      onUpdateAutopilot({ minDegreeMinutes: Math.max(-700, minDm - 50) }), 'minus')}
                    {stepBtn('btn-ap-mindm-plus', 'Höj min gradminuter', minDm >= -100, () =>
                      onUpdateAutopilot({ minDegreeMinutes: Math.min(-100, minDm + 50) }), 'plus')}
                  </div>
                </>
              );
            })()}
            <button
              id="btn-autopilot-eval"
              type="button"
              className="icon-btn"
              onClick={onEvaluateAutopilot}
            >
              Utvärdera nu
            </button>
          </div>

          {autopilot.log.length > 0 && (
            <div className="elpatron-events-box">
              <div className="elpatron-events-header">
                <span>Senaste autopilot-händelser</span>
              </div>
              <div className="elpatron-event-list">
                {autopilot.log.slice(0, 4).map((entry) => (
                  <div className="elpatron-event-row" key={`${entry.timestamp}-${entry.action}`}>
                    <div>
                      <strong>{entry.action}</strong>
                      <span className="device-meta"> · {entry.reason}</span>
                    </div>
                    <span className="device-pill">{formatTimeHM(entry.timestamp)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
