import { Car, Flame, Home, Sun, UtilityPole } from 'lucide-react';
import type { ConnectedDevice, LiveMeasurement, NibeTelemetry } from '../../shared/types';
import { formatPower } from '../utils/format';

interface EnergyFlowCardProps {
  live: LiveMeasurement | null;
  nibe: NibeTelemetry;
  inverters: ConnectedDevice[];
  chargers: ConnectedDevice[];
}

function estimateNibePowerW(nibe: NibeTelemetry): number {
  if (!nibe.connected) return 0;
  const elpatronW = Math.max(0, (nibe.electricalAdditionKw ?? 0) * 1000);
  // NIBE S735-4 inverter compressor draws ~200–1700 W across 20–120 Hz + ~80 W fans/pumps
  const hz = nibe.compressorHz ?? 0;
  const compW = hz > 5 ? 110 + hz * 13.0 : 80;
  return Math.round(compW + elpatronW);
}

export function EnergyFlowCard({ live, nibe, inverters, chargers }: EnergyFlowCardProps) {
  const gridImportW = Math.max(0, live?.power ?? 0);
  const gridExportW = Math.max(0, live?.powerProduction ?? 0);
  const rawInverterW = inverters[0]?.powerW ?? null;
  const hasDirectSolarSensor = rawInverterW !== null;

  const evW = chargers.reduce((sum, ch) => sum + Math.max(0, ch.powerW ?? 0), 0);
  const nibeEstW = estimateNibePowerW(nibe);
  const isExporting = gridExportW > 15;

  // Compute physically consistent energy balance:
  // 1) If Growatt reports real-time watts (Grott/API), use exact solar & exact house = import + solar - export.
  // 2) If Growatt does NOT report live watts yet:
  //    - When net-exporting to grid, solar MUST be covering at least NIBE + EV + base load + grid export!
  //    - When net-importing, house is at least gridImportW (or NIBE + EV if solar covers part of the house).
  let houseTotalW: number;
  let solarW: number;
  let solarIsEstimated = false;

  if (hasDirectSolarSensor) {
    solarW = Math.max(0, rawInverterW);
    houseTotalW = Math.max(0, Math.round(gridImportW + solarW - gridExportW));
  } else if (isExporting) {
    const minHouseLoad = Math.max(nibeEstW + evW + 200, 250);
    houseTotalW = minHouseLoad;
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

  return (
    <section className="panel" aria-label="Energiflöde i realtid">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Realtidsflöde · Hemmets balans</span>
          <h2 className="panel-heading">Energiflöde</h2>
        </div>

        <span className={`tone-tag ${isExporting ? 'good' : selfSufficiency >= 25 ? 'good' : 'neutral'}`}>
          {isExporting
            ? `Exporterar ${fmtW(gridExportW)}`
            : `Självförsörjning ${selfSufficiency} %`}
        </span>
      </div>

      <div className="flow-canvas">
        <svg viewBox="0 0 520 220" className="flow-svg" aria-hidden="true">
          {/* Base static connector rails */}
          <path d="M 110 52 C 185 52, 200 110, 260 110" className="flow-rail" />
          <path d="M 410 52 C 335 52, 320 110, 260 110" className="flow-rail" />
          <path d="M 260 110 C 200 110, 185 168, 110 168" className="flow-rail" />
          <path d="M 260 110 C 320 110, 335 168, 410 168" className="flow-rail" />

          {/* Animated active energy flows */}
          {solarActive && (
            <path
              d="M 110 52 C 185 52, 200 110, 260 110"
              className="flow-active tone-solar"
            />
          )}

          {gridActive && (
            <path
              d={
                isExporting
                  ? 'M 260 110 C 320 110, 335 52, 410 52'
                  : 'M 410 52 C 335 52, 320 110, 260 110'
              }
              className={`flow-active ${isExporting ? 'tone-good' : 'tone-grid'}`}
            />
          )}

          {nibeActive && (
            <path
              d="M 260 110 C 200 110, 185 168, 110 168"
              className={`flow-active ${
                (nibe.electricalAdditionKw ?? 0) > 0.05 ? 'tone-alert' : 'tone-accent'
              }`}
            />
          )}

          {evActive && (
            <path
              d="M 260 110 C 320 110, 335 168, 410 168"
              className="flow-active tone-good"
            />
          )}
        </svg>

        {/* Top Left: Solar */}
        <div className={`flow-node pos-tl ${solarActive ? 'is-active' : ''}`}>
          <div className="flow-node-icon solar">
            <Sun size={16} />
          </div>
          <div className="flow-node-body">
            <span className="flow-node-label">
              {solarIsEstimated ? 'Solceller (ca)' : 'Solceller'}
            </span>
            <strong className="flow-node-val mono">
              {solarIsEstimated ? `~${fmtW(solarW)}` : fmtW(solarW)}
            </strong>
          </div>
        </div>

        {/* Top Right: Grid */}
        <div className={`flow-node pos-tr ${gridActive ? 'is-active' : ''}`}>
          <div className={`flow-node-icon ${isExporting ? 'good' : 'grid'}`}>
            <UtilityPole size={16} />
          </div>
          <div className="flow-node-body">
            <span className="flow-node-label">{isExporting ? 'Säljer till nät' : 'Köper elnät'}</span>
            <strong className={`flow-node-val mono ${isExporting ? 'good' : ''}`}>
              {fmtW(isExporting ? gridExportW : gridImportW)}
            </strong>
          </div>
        </div>

        {/* Center Hub: Home */}
        <div className="flow-hub">
          <Home size={18} color="var(--accent)" />
          <span className="flow-hub-label">
            {solarIsEstimated ? 'Hemmet (ca)' : 'Hemmet'}
          </span>
          <strong className="flow-hub-val mono">
            {solarIsEstimated ? `~${fmtW(houseTotalW)}` : fmtW(houseTotalW)}
          </strong>
        </div>

        {/* Bottom Left: NIBE */}
        <div className={`flow-node pos-bl ${nibeActive ? 'is-active' : ''}`}>
          <div
            className={`flow-node-icon ${
              (nibe.electricalAdditionKw ?? 0) > 0.05 ? 'alert' : 'nibe'
            }`}
          >
            <Flame size={16} />
          </div>
          <div className="flow-node-body">
            <span className="flow-node-label">NIBE S735-4 (ca)</span>
            <strong className="flow-node-val mono">{nibe.connected ? fmtW(nibeEstW) : '—'}</strong>
          </div>
        </div>

        {/* Bottom Right: EV / Zaptec */}
        <div className={`flow-node pos-br ${evActive ? 'is-active' : ''}`}>
          <div className={`flow-node-icon ${evActive ? 'good' : 'muted'}`}>
            <Car size={16} />
          </div>
          <div className="flow-node-body">
            <span className="flow-node-label">Elbil / Zaptec</span>
            <strong className="flow-node-val mono">{evActive ? fmtW(evW) : 'Viloläge'}</strong>
          </div>
        </div>
      </div>

      <div className="subtle-hint">
        <span>
          {hasDirectSolarSensor
            ? `Exakt solproduktion från Growatt · NIBE beräknas från kompressor (${nibe.compressorHz?.toFixed(0) ?? '—'} Hz).`
            : `Tibber Pulse mäter netto mot elnätet (${isExporting ? `säljer ${fmtW(gridExportW)}` : `köper ${fmtW(gridImportW)}`}). Sol/hem uppskattas tills Growatt ShineWiFi/Grott kopplas in.`}
        </span>
      </div>
    </section>
  );
}
