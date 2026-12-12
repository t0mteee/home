import { Award, Car, Coffee, Droplets, Flame, Home, Sun, Utensils, UtilityPole, Waves, Wind } from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  ConnectedDevice,
  ConsumptionPoint,
  HomeConnectAppliance,
  HomeConnectOverview,
  LiveMeasurement,
  NibeTelemetry,
  PowerSample,
  TibberGridRewards,
} from '../../shared/types';
import { formatKwh, formatPower, formatSek, formatTimeHM } from '../utils/format';

interface LiveEnergyHubCardProps {
  latest: LiveMeasurement | null;
  history: PowerSample[];
  hourlyConsumption: ConsumptionPoint[];
  mainFuseAmps: number;
  pulseConnected: boolean;
  isDemo: boolean;
  nibe: NibeTelemetry;
  inverters: ConnectedDevice[];
  chargers: ConnectedDevice[];
  homeConnect?: HomeConnectOverview;
  gridRewards?: TibberGridRewards;
}

function shortApplianceLabel(app: HomeConnectAppliance): string {
  switch (app.type) {
    case 'Dishwasher':
      return 'Disk';
    case 'Washer':
      return 'Tvätt';
    case 'Dryer':
      return 'Tork';
    case 'WasherDryer':
      return 'Tvätt/Tork';
    case 'Oven':
      return 'Ugn';
    case 'Hob':
      return 'Spis';
    case 'Hood':
      return 'Fläkt';
    case 'CoffeeMaker':
      return 'Kaffe';
    default:
      return app.typeLabel;
  }
}

function MiniApplianceIcon({ type }: { type: string }) {
  switch (type) {
    case 'Dishwasher':
      return <Droplets size={11} />;
    case 'Washer':
    case 'WasherDryer':
      return <Waves size={11} />;
    case 'Dryer':
    case 'Hood':
      return <Wind size={11} />;
    case 'Oven':
    case 'Hob':
      return <Flame size={11} />;
    case 'CoffeeMaker':
      return <Coffee size={11} />;
    default:
      return <Utensils size={11} />;
  }
}

function formatMiniRem(seconds: number | null): string | null {
  if (seconds == null || seconds <= 0) return null;
  const totalMin = Math.ceil(seconds / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h${m}m` : `${h}h`;
}

function getPhaseTone(amps: number | null, fuse: number): 'good' | 'warn' | 'alert' {
  if (amps == null || fuse <= 0) return 'good';
  const ratio = amps / fuse;
  if (ratio >= 0.85) return 'alert';
  if (ratio >= 0.65) return 'warn';
  return 'good';
}

function estimateNibePowerW(nibe: NibeTelemetry): number {
  if (!nibe.connected) return 0;
  const elpatronW = Math.max(0, (nibe.electricalAdditionKw ?? 0) * 1000);
  const hz = nibe.compressorHz ?? 0;
  const compW = hz > 5 ? 110 + hz * 13.0 : 80;
  return Math.round(compW + elpatronW);
}

function formatStaleAge(ageSec: number): string {
  if (ageSec < 120) return `${ageSec}s`;
  const mins = Math.round(ageSec / 60);
  if (mins < 60) return `${mins} min`;
  const hours = Math.round(mins / 60);
  return `${hours} h`;
}

export function LiveEnergyHubCard({
  latest,
  history,
  hourlyConsumption,
  mainFuseAmps,
  pulseConnected,
  isDemo,
  nibe,
  inverters,
  chargers,
  homeConnect,
  gridRewards,
}: LiveEnergyHubCardProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 10_000);
    return () => clearInterval(id);
  }, []);

  const latestTsMs = latest?.timestamp ? Date.parse(latest.timestamp) : NaN;
  const latestAgeSec = Number.isFinite(latestTsMs)
    ? Math.max(0, Math.round((nowMs - latestTsMs) / 1000))
    : null;
  const isStale = !isDemo && latestAgeSec != null && latestAgeSec >= 60;
  const isVeryStale = !isDemo && latestAgeSec != null && latestAgeSec >= 300;

  const nowDt = new Date(nowMs);
  const latestDt = Number.isFinite(latestTsMs) ? new Date(latestTsMs) : null;
  const isLatestFromToday =
    latestDt != null &&
    latestDt.getFullYear() === nowDt.getFullYear() &&
    latestDt.getMonth() === nowDt.getMonth() &&
    latestDt.getDate() === nowDt.getDate();

  const appliances = homeConnect?.connected ? homeConnect.appliances : [];
  const hasAppliances = appliances.length > 0;
  const anyApplianceActive = appliances.some((a) => a.isActive);
  const gridImportW = Math.max(0, latest?.power ?? 0);
  const gridExportW = Math.max(0, latest?.powerProduction ?? 0);
  const isExporting = gridExportW > 10 && gridImportW <= 10;
  const displayPower = formatPower(isExporting ? gridExportW : latest?.power);

  const minP = formatPower(latest?.minPower);
  const avgP = formatPower(latest?.averagePower);
  const maxP = formatPower(latest?.maxPower);

  // Today's accumulated totals (ONLY trust Pulse accumulator if latest timestamp is actually from today!)
  const todayHours = hourlyConsumption.filter((h) => {
    const d = new Date(h.from);
    return (
      d.getFullYear() === nowDt.getFullYear() &&
      d.getMonth() === nowDt.getMonth() &&
      d.getDate() === nowDt.getDate()
    );
  });
  const hourlyTodayKwh = todayHours.reduce((sum, h) => sum + (h.consumption ?? 0), 0);
  const hourlyTodayCost = todayHours.reduce((sum, h) => sum + (h.cost ?? 0), 0);
  const hourlyTodayExportKwh = todayHours.reduce((sum, h) => sum + (h.production ?? 0), 0);

  const todayKwh =
    isLatestFromToday && latest?.accumulatedConsumption != null
      ? latest.accumulatedConsumption
      : hourlyTodayKwh;
  const todayCost =
    isLatestFromToday && latest?.accumulatedCost != null
      ? latest.accumulatedCost
      : hourlyTodayCost;
  const todayExportKwh =
    isLatestFromToday && latest?.accumulatedProduction != null
      ? latest.accumulatedProduction
      : hourlyTodayExportKwh > 0
        ? hourlyTodayExportKwh
        : null;

  // Energy flow balance
  const rawInverterW = inverters[0]?.powerW ?? null;
  const hasDirectSolarSensor = rawInverterW !== null;
  const evW = chargers.reduce((sum, ch) => sum + Math.max(0, ch.powerW ?? 0), 0);
  const nibeEstW = estimateNibePowerW(nibe);

  let houseTotalW: number;
  let solarW: number;
  let solarIsEstimated = false;

  if (hasDirectSolarSensor) {
    solarW = Math.max(0, rawInverterW);
    houseTotalW = Math.max(0, Math.round(gridImportW + solarW - gridExportW));
  } else if (isExporting) {
    houseTotalW = Math.max(nibeEstW + evW + 200, 250);
    solarW = houseTotalW + gridExportW;
    solarIsEstimated = true;
  } else {
    const knownSubLoads = nibeEstW + evW;
    houseTotalW = Math.max(gridImportW, knownSubLoads);
    solarW = Math.max(0, houseTotalW - gridImportW);
    solarIsEstimated = solarW > 0;
  }

  const selfUsedSolarW = Math.max(0, solarW - gridExportW);
  const selfSufficiency =
    houseTotalW > 40 ? Math.min(100, Math.round((selfUsedSolarW / houseTotalW) * 100)) : 0;

  const solarActive = solarW > 20;
  const gridActive = gridImportW > 20 || gridExportW > 20;
  const nibeActive = nibeEstW > 60;
  const evActive = evW > 50;

  const fmtW = (w: number) => {
    const f = formatPower(w);
    return `${f.value} ${f.unit}`;
  };
  void history;

  const phases = [
    { label: 'L1', amps: latest?.currentL1 ?? null },
    { label: 'L2', amps: latest?.currentL2 ?? null },
    { label: 'L3', amps: latest?.currentL3 ?? null },
  ];
  const maxPhaseAmps = Math.max(...phases.map((p) => p.amps ?? 0));
  const fusePercent = mainFuseAmps > 0 ? Math.round((maxPhaseAmps / mainFuseAmps) * 100) : 0;

  const liveBadgeTone = isVeryStale
    ? 'alert'
    : isStale
      ? 'warn'
      : fusePercent >= 85
        ? 'alert'
        : fusePercent >= 65
          ? 'warn'
          : pulseConnected || isDemo
            ? 'good'
            : 'neutral';

  const liveBadgeText =
    isVeryStale && latestAgeSec != null
      ? `Fryst (${formatStaleAge(latestAgeSec)})`
      : isStale && latestAgeSec != null
        ? `Fördröjd (${formatStaleAge(latestAgeSec)})`
        : fusePercent >= 85
          ? `Hög faslast (${fusePercent}%)`
          : pulseConnected
            ? 'Live'
            : isDemo
              ? 'Demo'
              : 'Väntar';

  return (
    <section className="panel" aria-label="Realtidseffekt, förbrukning och energiflöde">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">
            Tibber Pulse &amp; balans · {isExporting ? 'Exporterar överskott' : 'Netto elnät just nu'}
          </span>
          <h2 className="panel-heading">Realtid &amp; energiflöde</h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {gridRewards?.delivering && (
            <span
              className="tone-tag good"
              title={gridRewards.stateReason || 'Tibber Grid Rewards aktiv'}
            >
              <Award size={13} />
              Grid Rewards
            </span>
          )}
          <span className={`tone-tag ${isExporting || selfSufficiency >= 25 ? 'good' : 'neutral'}`}>
            {isExporting
              ? `Säljer ${fmtW(gridExportW)}`
              : `Självförsörjning ${selfSufficiency} %`}
          </span>
          <span
            className={`tone-tag ${liveBadgeTone}`}
            title={
              latest?.timestamp
                ? `Senaste Pulse-mätning: ${new Date(latest.timestamp).toLocaleString('sv-SE')}`
                : undefined
            }
          >
            {liveBadgeText}
          </span>
        </div>
      </div>

      {/* Top row: Big live reading + Today's consumption / cost / export */}
      <div className="live-hub-top">
        <div className="big-reading" style={isStale ? { opacity: 0.62 } : undefined}>
          <span
            className="big-value"
            id="live-power-value"
            style={isExporting ? { color: 'var(--tone-good)' } : undefined}
          >
            {isExporting ? `-${displayPower.value}` : displayPower.value}
          </span>
          <span className="big-unit">{displayPower.unit}</span>
        </div>

        <div className="today-inline-stats">
          <div className="today-inline-cell">
            <span>Köpt idag</span>
            <strong className="mono">{formatKwh(todayKwh, 1)}</strong>
          </div>
          <div className="today-inline-cell">
            <span>Kostnad idag</span>
            <strong className="mono">{formatSek(todayCost, 1)}</strong>
          </div>
          {todayExportKwh != null && todayExportKwh > 0 && (
            <div className="today-inline-cell">
              <span>Sålt idag</span>
              <strong className="mono" style={{ color: 'var(--tone-good)' }}>
                {formatKwh(todayExportKwh, 1)}
              </strong>
            </div>
          )}
        </div>
      </div>

      {isStale && latest?.timestamp && (
        <div className="inline-note warn" style={{ fontSize: '0.75rem', padding: '6px 10px' }}>
          <span>
            Senaste Pulse-mätning kom{' '}
            <strong>
              {isLatestFromToday
                ? `kl ${formatTimeHM(latest.timestamp)}`
                : `${new Date(latest.timestamp).toLocaleDateString('sv-SE', {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                  })} kl ${formatTimeHM(latest.timestamp)}`}
            </strong>{' '}
            — återansluter automatiskt till Tibber Pulse…
          </span>
        </div>
      )}

      {/* Animated Energy Flow */}
      <div className={`flow-canvas ${hasAppliances ? 'has-appliances' : 'flow-canvas-compact'}`}>
        <div className={hasAppliances ? 'flow-stage' : undefined} style={!hasAppliances ? { position: 'relative', height: '100%', width: '100%' } : undefined}>
          <svg
            viewBox="0 0 520 205"
            preserveAspectRatio="none"
            className="flow-svg"
            aria-hidden="true"
          >
            <path d="M 45 44 C 165 44, 195 102, 260 102" className="flow-rail" vectorEffect="non-scaling-stroke" />
            <path d="M 475 44 C 355 44, 325 102, 260 102" className="flow-rail" vectorEffect="non-scaling-stroke" />
            <path d="M 260 102 C 195 102, 165 160, 45 160" className="flow-rail" vectorEffect="non-scaling-stroke" />
            <path d="M 260 102 C 325 102, 355 160, 475 160" className="flow-rail" vectorEffect="non-scaling-stroke" />
            {hasAppliances && (
              <path d="M 260 130 L 260 205" className="flow-rail" vectorEffect="non-scaling-stroke" />
            )}

            {solarActive && (
              <path
                d="M 45 44 C 165 44, 195 102, 260 102"
                className="flow-active tone-solar"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {gridActive && (
              <path
                d={
                  isExporting
                    ? 'M 260 102 C 325 102, 355 44, 475 44'
                    : 'M 475 44 C 355 44, 325 102, 260 102'
                }
                className={`flow-active ${isExporting ? 'tone-good' : 'tone-grid'}`}
                vectorEffect="non-scaling-stroke"
              />
            )}
            {nibeActive && (
              <path
                d="M 260 102 C 195 102, 165 160, 45 160"
                className={`flow-active ${
                  (nibe.electricalAdditionKw ?? 0) > 0.05 ? 'tone-alert' : 'tone-accent'
                }`}
                vectorEffect="non-scaling-stroke"
              />
            )}
            {(evActive || gridRewards?.delivering) && (
              <path
                d="M 260 102 C 325 102, 355 160, 475 160"
                className="flow-active tone-good"
                vectorEffect="non-scaling-stroke"
              />
            )}
            {hasAppliances && anyApplianceActive && (
              <path
                d="M 260 130 L 260 205"
                className="flow-active tone-good"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>

          <div className={`flow-node pos-tl ${solarActive ? 'is-active' : ''}`}>
            <div className="flow-node-icon solar">
              <Sun size={15} />
            </div>
            <div className="flow-node-body">
              <span className="flow-node-label">{solarIsEstimated ? 'Solceller (ca)' : 'Solceller'}</span>
              <strong className="flow-node-val mono">
                {solarIsEstimated ? `~${fmtW(solarW)}` : fmtW(solarW)}
              </strong>
            </div>
          </div>

          <div className={`flow-node pos-tr ${gridActive ? 'is-active' : ''}`}>
            <div className={`flow-node-icon ${isExporting ? 'good' : 'grid'}`}>
              <UtilityPole size={15} />
            </div>
            <div className="flow-node-body">
              <span className="flow-node-label">{isExporting ? 'Säljer till nät' : 'Köper elnät'}</span>
              <strong className={`flow-node-val mono ${isExporting ? 'good' : ''}`}>
                {fmtW(isExporting ? gridExportW : gridImportW)}
              </strong>
            </div>
          </div>

          <div className="flow-hub">
            <Home size={16} color="var(--accent)" />
            <span className="flow-hub-label">{solarIsEstimated ? 'Hemmet (ca)' : 'Hemmet'}</span>
            <strong className="flow-hub-val mono">
              {solarIsEstimated ? `~${fmtW(houseTotalW)}` : fmtW(houseTotalW)}
            </strong>
          </div>

          <div className={`flow-node pos-bl ${nibeActive ? 'is-active' : ''}`}>
            <div
              className={`flow-node-icon ${
                (nibe.electricalAdditionKw ?? 0) > 0.05 ? 'alert' : 'nibe'
              }`}
            >
              <Flame size={15} />
            </div>
            <div className="flow-node-body">
              <span className="flow-node-label">NIBE S735-4 (ca)</span>
              <strong className="flow-node-val mono">{nibe.connected ? fmtW(nibeEstW) : '—'}</strong>
            </div>
          </div>

          <div
            className={`flow-node pos-br ${evActive || gridRewards?.delivering ? 'is-active' : ''}`}
            title={gridRewards?.delivering ? gridRewards.stateReason || 'Grid Rewards aktiv' : undefined}
          >
            <div className={`flow-node-icon ${evActive || gridRewards?.delivering ? 'good' : 'muted'}`}>
              <Car size={15} />
            </div>
            <div className="flow-node-body">
              <span className="flow-node-label">
                {gridRewards?.delivering ? 'Elbil · Grid Rewards' : 'Elbil / Zaptec'}
              </span>
              <strong className={`flow-node-val mono ${gridRewards?.delivering ? 'good' : ''}`}>
                {evActive
                  ? fmtW(evW)
                  : gridRewards?.delivering
                    ? 'Stödtjänst'
                    : 'Viloläge'}
              </strong>
            </div>
          </div>
        </div>

        {hasAppliances && (
          <div className="flow-appliances-dock" aria-label="Siemens vitvaror i flödet">
            {appliances.map((app) => {
              const rem = app.isActive ? formatMiniRem(app.remainingSeconds) : null;
              const isPaused = app.operationState === 'Pausad' || app.operationState === 'Fördröjd start';
              const isFinished = app.operationState === 'Klar';
              const cls = [
                'flow-app-chip',
                app.isActive && !isPaused ? 'is-active' : '',
                isPaused ? 'is-paused' : '',
                isFinished ? 'is-finished' : '',
                !app.connected ? 'is-offline' : '',
              ]
                .filter(Boolean)
                .join(' ');

              const tooltip = [
                app.name,
                app.operationState,
                app.activeProgram,
                rem ? `${rem} kvar` : null,
                app.energyTodayKwh > 0 ? `Idag ~${formatKwh(app.energyTodayKwh, 2)}` : null,
              ]
                .filter(Boolean)
                .join(' · ');

              return (
                <button
                  key={app.haId}
                  type="button"
                  className={cls}
                  title={tooltip}
                  onClick={() => {
                    document
                      .getElementById('appliances-panel')
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                >
                  <MiniApplianceIcon type={app.type} />
                  <span>{shortApplianceLabel(app)}</span>
                  {app.isActive && (
                    <span className="flow-app-chip-meta">
                      {rem ?? (isPaused ? 'Paus' : 'På')}
                    </span>
                  )}
                  {isFinished && <span className="flow-app-chip-meta">Klar</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="phase-grid" aria-label={`Fasbelastning mot ${mainFuseAmps} A huvudsäkring`}>
        {phases.map((p) => {
          const pct = p.amps != null ? Math.min(100, (p.amps / mainFuseAmps) * 100) : 0;
          const tone = getPhaseTone(p.amps, mainFuseAmps);
          return (
            <div className="phase-item" key={p.label}>
              <div className="phase-top">
                <span className="phase-label">{p.label}</span>
                <span className="phase-val">{p.amps != null ? `${p.amps.toFixed(1)} A` : '—'}</span>
              </div>
              <div className="meter-track">
                <div className={`meter-fill ${tone}`} style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>

      <div className="stat-row">
        <div className="stat-cell">
          <span>Lägsta idag</span>
          <strong>
            {minP.value} {minP.unit}
          </strong>
        </div>
        <div className="stat-cell">
          <span>Snitt idag</span>
          <strong>
            {avgP.value} {avgP.unit}
          </strong>
        </div>
        <div className="stat-cell">
          <span>Topp idag</span>
          <strong>
            {maxP.value} {maxP.unit}
          </strong>
        </div>
        <div className="stat-cell">
          <span>Huvudsäkring</span>
          <strong>{mainFuseAmps} A</strong>
        </div>
      </div>
    </section>
  );
}
