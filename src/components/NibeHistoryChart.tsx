import { useMemo, useState } from 'react';
import type { NibeHistorySample } from '../../shared/types';
import { formatTimeHM } from '../utils/format';

interface NibeHistoryChartProps {
  samples: NibeHistorySample[];
  longSamples?: NibeHistorySample[];
  startAdditionDm: number;
}

type ChartMode = 'power' | 'dm' | 'temps';
type RangeWindow = '6h' | '24h' | '7d' | '30d';

interface LineSeries {
  key: string;
  label: string;
  color: string;
  unit: string;
  dashed?: boolean;
  values: Array<number | null>;
}

const RANGE_MS: Record<RangeWindow, number> = {
  '6h': 6 * 3600_000,
  '24h': 24 * 3600_000,
  '7d': 7 * 24 * 3600_000,
  '30d': 30 * 24 * 3600_000,
};

function formatAxisLabel(iso: string, range: RangeWindow): string {
  if (range === '6h' || range === '24h') return formatTimeHM(iso);
  const d = new Date(iso);
  return `${d.getDate()}/${d.getMonth() + 1}`;
}

export function NibeHistoryChart({
  samples,
  longSamples = [],
  startAdditionDm,
}: NibeHistoryChartProps) {
  const [mode, setMode] = useState<ChartMode>('power');
  const [range, setRange] = useState<RangeWindow>('24h');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const activeSamples = useMemo(() => {
    const cutoff = Date.now() - RANGE_MS[range];
    const source =
      range === '7d' || range === '30d'
        ? longSamples.length >= 2
          ? longSamples
          : samples
        : samples;
    const filtered = source.filter((s) => Date.parse(s.t) >= cutoff);
    return filtered.length >= 2 ? filtered : source;
  }, [samples, longSamples, range]);

  const spanDescription = useMemo(() => {
    if (activeSamples.length < 2) return null;
    const hrs =
      (Date.parse(activeSamples[activeSamples.length - 1].t) - Date.parse(activeSamples[0].t)) /
      3_600_000;
    if (hrs < 1) return `${Math.max(1, Math.round(hrs * 60))} min loggat`;
    if (hrs < 36) return `${hrs.toFixed(1).replace('.', ',')} h loggat`;
    return `${(hrs / 24).toFixed(1).replace('.', ',')} dagar loggat`;
  }, [activeSamples]);

  const { series, minVal, maxVal, refLine } = useMemo(() => {
    if (mode === 'power') {
      const hzVals = activeSamples.map((s) => s.compressorHz);
      const elpVals = activeSamples.map((s) =>
        s.electricalAdditionKw != null ? Number((s.electricalAdditionKw * 15).toFixed(1)) : null,
      );
      const all = [...hzVals, ...elpVals].filter((v): v is number => v != null);
      const max = Math.max(100, ...(all.length ? all : [100]));
      return {
        series: [
          { key: 'hz', label: 'Kompressor (Hz)', color: 'var(--accent)', unit: 'Hz', values: hzVals },
          {
            key: 'elp',
            label: 'Elpatron (kW ×15)',
            color: 'var(--tone-alert)',
            unit: 'kW',
            dashed: true,
            values: elpVals,
          },
        ] as LineSeries[],
        minVal: 0,
        maxVal: Math.ceil(max / 10) * 10,
        refLine: null as { value: number; label: string; color: string } | null,
      };
    }

    if (mode === 'dm') {
      const dmVals = activeSamples.map((s) => s.degreeMinutes);
      const valid = dmVals.filter((v): v is number => v != null);
      const min = Math.min(startAdditionDm - 60, ...(valid.length ? valid : [-700]));
      const max = Math.max(50, ...(valid.length ? valid : [0]));
      return {
        series: [
          { key: 'dm', label: 'Gradminuter (GM)', color: 'var(--tone-warn)', unit: 'GM', values: dmVals },
        ] as LineSeries[],
        minVal: Math.floor(min / 50) * 50,
        maxVal: Math.ceil(max / 50) * 50,
        refLine:
          startAdditionDm < 0
            ? {
                value: startAdditionDm,
                label: `Elpatronstart ${startAdditionDm} GM`,
                color: 'var(--tone-alert)',
              }
            : null,
      };
    }

    const hw = activeSamples.map((s) => s.hotWaterTemp);
    const sup = activeSamples.map((s) => s.supplyTemp);
    const ret = activeSamples.map((s) => s.returnTemp);
    const ind = activeSamples.map((s) => s.indoorTemp);
    const out = activeSamples.map((s) => s.outdoorTemp);
    const all = [...hw, ...sup, ...ret, ...ind, ...out].filter((v): v is number => v != null);
    const min = all.length ? Math.floor((Math.min(...all) - 2) / 5) * 5 : -5;
    const max = all.length ? Math.ceil((Math.max(...all) + 2) / 5) * 5 : 60;
    return {
      series: [
        { key: 'hw', label: 'Varmvatten', color: 'var(--tone-good)', unit: '°C', values: hw },
        { key: 'sup', label: 'Framledning', color: 'var(--tone-alert)', unit: '°C', values: sup },
        { key: 'ret', label: 'Retur', color: 'var(--tone-warn)', unit: '°C', values: ret },
        { key: 'ind', label: 'Inne', color: 'var(--accent)', unit: '°C', values: ind },
        { key: 'out', label: 'Ute', color: 'var(--ink-secondary)', unit: '°C', dashed: true, values: out },
      ] as LineSeries[],
      minVal: min,
      maxVal: Math.max(min + 10, max),
      refLine: null,
    };
  }, [activeSamples, mode, startAdditionDm]);

  if (activeSamples.length < 2) {
    return (
      <div className="nibe-chart-empty">
        <strong>Samlar historik från din NIBE S735-4…</strong>
        <p>
          Panelen loggar kompressor, elpatron, gradminuter och temperaturer var 2:a minut (48h) samt
          timsnitt i 30 dagar i <code>.data/nibe-history.json</code>. Grafen fylls på automatiskt
          under dagen och över veckorna!
        </p>
      </div>
    );
  }

  const vbW = 540;
  const vbH = 185;
  const padL = 42;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const plotW = vbW - padL - padR;
  const plotH = vbH - padT - padB;
  const span = Math.max(1, maxVal - minVal);

  const toX = (idx: number) => padL + (idx / Math.max(1, activeSamples.length - 1)) * plotW;
  const toY = (val: number) => padT + plotH - ((val - minVal) / span) * plotH;

  const yTicks = [0, 0.33, 0.67, 1].map((r) => {
    const val = minVal + span * r;
    return { val, y: toY(val) };
  });

  const xTickIdxs = [
    0,
    Math.floor((activeSamples.length - 1) / 3),
    Math.floor(((activeSamples.length - 1) * 2) / 3),
    activeSamples.length - 1,
  ];
  const safeHoverIdx = hoverIdx != null ? Math.min(hoverIdx, activeSamples.length - 1) : null;
  const hovered = safeHoverIdx != null ? activeSamples[safeHoverIdx] : activeSamples[activeSamples.length - 1];

  return (
    <div className="nibe-chart-box">
      <div className="nibe-chart-header">
        <div className="segmented" role="group" aria-label="Välj NIBE-graf">
          <button
            type="button"
            className={mode === 'power' ? 'active' : ''}
            onClick={() => setMode('power')}
          >
            Kompressor &amp; Elpatron
          </button>
          <button
            type="button"
            className={mode === 'dm' ? 'active' : ''}
            onClick={() => setMode('dm')}
          >
            Gradminuter
          </button>
          <button
            type="button"
            className={mode === 'temps' ? 'active' : ''}
            onClick={() => setMode('temps')}
          >
            Temperaturer
          </button>
        </div>

        <div className="segmented" role="group" aria-label="Tidsintervall">
          {(['6h', '24h', '7d', '30d'] as const).map((r) => (
            <button
              key={r}
              type="button"
              className={range === r ? 'active' : ''}
              onClick={() => {
                setRange(r);
                setHoverIdx(null);
              }}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {/* Live / hovered numeric readout strip */}
      <div className="nibe-chart-readout">
        <span className="mono" style={{ color: 'var(--ink-muted)' }}>
          {formatAxisLabel(hovered.t, range)}
          {range === '7d' || range === '30d' ? ` ${formatTimeHM(hovered.t)}` : ''}
        </span>
        {mode === 'power' && (
          <>
            <span>
              Kompressor:{' '}
              <strong className="mono" style={{ color: 'var(--accent)' }}>
                {hovered.compressorHz != null ? `${hovered.compressorHz.toFixed(0)} Hz` : '—'}
              </strong>
            </span>
            <span>
              Elpatron:{' '}
              <strong className="mono" style={{ color: 'var(--tone-alert)' }}>
                {hovered.electricalAdditionKw != null
                  ? `${hovered.electricalAdditionKw.toFixed(1).replace('.', ',')} kW`
                  : '—'}
              </strong>
            </span>
          </>
        )}
        {mode === 'dm' && (
          <span>
            Gradminuter:{' '}
            <strong className="mono" style={{ color: 'var(--tone-warn)' }}>
              {hovered.degreeMinutes != null ? `${Math.round(hovered.degreeMinutes)} GM` : '—'}
            </strong>
          </span>
        )}
        {mode === 'temps' && (
          <>
            <span>
              VV:{' '}
              <strong className="mono" style={{ color: 'var(--tone-good)' }}>
                {hovered.hotWaterTemp?.toFixed(1) ?? '—'}°
              </strong>
            </span>
            <span>
              Framl:{' '}
              <strong className="mono" style={{ color: 'var(--tone-alert)' }}>
                {hovered.supplyTemp?.toFixed(1) ?? '—'}°
              </strong>
            </span>
            <span>
              Retur:{' '}
              <strong className="mono" style={{ color: 'var(--tone-warn)' }}>
                {hovered.returnTemp?.toFixed(1) ?? '—'}°
              </strong>
            </span>
            <span>
              Inne:{' '}
              <strong className="mono" style={{ color: 'var(--accent)' }}>
                {hovered.indoorTemp?.toFixed(1) ?? '—'}°
              </strong>
            </span>
            <span>
              Ute:{' '}
              <strong className="mono">{hovered.outdoorTemp?.toFixed(1) ?? '—'}°</strong>
            </span>
          </>
        )}
        {spanDescription && (
          <span className="device-meta mono" style={{ marginLeft: 'auto' }}>
            {spanDescription}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${vbW} ${vbH}`}
        className="nibe-chart-svg"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * vbW;
          const norm = Math.max(0, Math.min(1, (relX - padL) / plotW));
          setHoverIdx(Math.round(norm * (activeSamples.length - 1)));
        }}
      >
        {yTicks.map((tick) => (
          <g key={tick.val}>
            <line
              x1={padL}
              y1={tick.y}
              x2={vbW - padR}
              y2={tick.y}
              stroke="var(--chart-grid)"
              strokeWidth="1"
            />
            <text
              x={padL - 6}
              y={tick.y + 3.5}
              textAnchor="end"
              fill="var(--ink-muted)"
              fontSize="10"
              fontFamily="var(--font-mono)"
            >
              {Math.round(tick.val)}
            </text>
          </g>
        ))}

        {refLine && refLine.value >= minVal && refLine.value <= maxVal && (
          <g>
            <line
              x1={padL}
              y1={toY(refLine.value)}
              x2={vbW - padR}
              y2={toY(refLine.value)}
              stroke={refLine.color}
              strokeWidth="1.2"
              strokeDasharray="4 4"
              opacity="0.75"
            />
            <text
              x={padL + 6}
              y={toY(refLine.value) - 4}
              fill={refLine.color}
              fontSize="9.5"
              fontFamily="var(--font-mono)"
            >
              {refLine.label}
            </text>
          </g>
        )}

        {series.map((s) => {
          const segments: string[] = [];
          let started = false;
          s.values.forEach((v, idx) => {
            if (v == null) {
              started = false;
              return;
            }
            const x = toX(idx).toFixed(1);
            const y = toY(v).toFixed(1);
            segments.push(`${started ? 'L' : 'M'} ${x} ${y}`);
            started = true;
          });
          if (!segments.length) return null;
          return (
            <path
              key={s.key}
              d={segments.join(' ')}
              fill="none"
              stroke={s.color}
              strokeWidth={s.dashed ? 1.8 : 2.1}
              strokeDasharray={s.dashed ? '4 3' : undefined}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          );
        })}

        {safeHoverIdx != null && (
          <line
            x1={toX(safeHoverIdx)}
            y1={padT}
            x2={toX(safeHoverIdx)}
            y2={padT + plotH}
            stroke="var(--ink-muted)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        )}

        {Array.from(new Set(xTickIdxs)).map((idx) => (
          <text
            key={idx}
            x={toX(idx)}
            y={vbH - 6}
            textAnchor={idx === 0 ? 'start' : idx === activeSamples.length - 1 ? 'end' : 'middle'}
            fill="var(--ink-muted)"
            fontSize="10"
            fontFamily="var(--font-mono)"
          >
            {formatAxisLabel(activeSamples[idx].t, range)}
          </text>
        ))}
      </svg>

      <div className="nibe-chart-legend">
        {series.map((s) => (
          <span className="legend-item" key={s.key}>
            <span className="legend-swatch" style={{ background: s.color, height: 2.5, borderRadius: 2 }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
