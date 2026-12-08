import type { LiveMeasurement, PowerSample } from '../../shared/types';
import { formatPower } from '../utils/format';

interface LivePowerCardProps {
  latest: LiveMeasurement | null;
  history: PowerSample[];
  mainFuseAmps: number;
  pulseConnected: boolean;
  isDemo: boolean;
}

function getPhaseTone(amps: number | null, fuse: number): 'good' | 'warn' | 'alert' {
  if (amps == null || fuse <= 0) return 'good';
  const ratio = amps / fuse;
  if (ratio >= 0.85) return 'alert';
  if (ratio >= 0.65) return 'warn';
  return 'good';
}

export function LivePowerCard({
  latest,
  history,
  mainFuseAmps,
  pulseConnected,
  isDemo,
}: LivePowerCardProps) {
  const exportW = Math.max(0, latest?.powerProduction ?? 0);
  const importW = Math.max(0, latest?.power ?? 0);
  const isExporting = exportW > 10 && importW <= 10;
  const power = formatPower(isExporting ? exportW : latest?.power);
  const minP = formatPower(latest?.minPower);
  const avgP = formatPower(latest?.averagePower);
  const maxP = formatPower(latest?.maxPower);

  // Build SVG sparkline polyline + area path
  const width = 420;
  const height = 68;
  const samples = history.length >= 2 ? history : latest ? [latest, latest] : [];
  const powers = samples.map((s) => s.power);
  const minVal = powers.length ? Math.min(...powers) * 0.88 : 0;
  const maxVal = powers.length ? Math.max(...powers, minVal + 400) * 1.06 : 1000;
  const span = Math.max(1, maxVal - minVal);

  const coords = samples.map((s, idx) => {
    const x = samples.length > 1 ? (idx / (samples.length - 1)) * width : width;
    const y = height - ((s.power - minVal) / span) * (height - 8) - 4;
    return { x, y };
  });

  const linePath = coords
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
    .join(' ');
  const areaPath = coords.length
    ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${height} L ${coords[0].x.toFixed(1)} ${height} Z`
    : '';

  const phases = [
    { label: 'L1', amps: latest?.currentL1 ?? null, volt: latest?.voltagePhase1 ?? null },
    { label: 'L2', amps: latest?.currentL2 ?? null, volt: latest?.voltagePhase2 ?? null },
    { label: 'L3', amps: latest?.currentL3 ?? null, volt: latest?.voltagePhase3 ?? null },
  ];

  const maxPhaseAmps = Math.max(...phases.map((p) => p.amps ?? 0));
  const fusePercent = mainFuseAmps > 0 ? Math.round((maxPhaseAmps / mainFuseAmps) * 100) : 0;

  return (
    <section className="panel" aria-label="Realtidseffekt Tibber Pulse">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">
            Tibber Pulse — {isExporting ? 'Exporterar överskott' : 'Netto elnät just nu'}
          </span>
          <h2 className="panel-heading">Momentan effekt</h2>
        </div>
        <span
          className={`tone-tag ${
            fusePercent >= 85 ? 'alert' : fusePercent >= 65 ? 'warn' : pulseConnected || isDemo ? 'good' : 'neutral'
          }`}
        >
          {isExporting
            ? 'Säljer solel'
            : fusePercent >= 85
              ? `Hög faslast (${fusePercent}%)`
              : pulseConnected
                ? 'Strömmar live'
                : isDemo
                  ? 'Simulerad live'
                  : 'Väntar på Pulse'}
        </span>
      </div>

      <div className="big-reading">
        <span
          className="big-value"
          id="live-power-value"
          style={isExporting ? { color: 'var(--tone-good)' } : undefined}
        >
          {isExporting ? `-${power.value}` : power.value}
        </span>
        <span className="big-unit">{power.unit}</span>
      </div>

      <div className="sparkline-wrap" aria-hidden="true">
        {coords.length >= 2 ? (
          <svg className="sparkline-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
            <defs>
              <linearGradient id="pulseSparkFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.01" />
              </linearGradient>
            </defs>
            <path d={areaPath} fill="url(#pulseSparkFill)" />
            <path
              d={linePath}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle
              cx={coords[coords.length - 1].x}
              cy={coords[coords.length - 1].y}
              r="3.5"
              fill="var(--accent)"
            />
          </svg>
        ) : (
          <div
            style={{
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '0.8rem',
              color: 'var(--ink-muted)',
            }}
          >
            Inväntar mätvärden från Tibber Pulse...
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
                <span className="phase-val">
                  {p.amps != null ? `${p.amps.toFixed(1)} A` : '—'}
                </span>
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
