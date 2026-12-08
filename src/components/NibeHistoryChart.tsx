import { useMemo, useState } from 'react';
import type { NibeHistorySample } from '../../shared/types';
import { formatTimeHM } from '../utils/format';

interface NibeHistoryChartProps {
  samples: NibeHistorySample[];
  startAdditionDm: number;
}

type ChartMode = 'power' | 'dm' | 'temps';

interface LineSeries {
  key: string;
  label: string;
  color: string;
  unit: string;
  dashed?: boolean;
  values: Array<number | null>;
}

export function NibeHistoryChart({ samples, startAdditionDm }: NibeHistoryChartProps) {
  const [mode, setMode] = useState<ChartMode>('power');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const { series, minVal, maxVal, refLine } = useMemo(() => {
    if (mode === 'power') {
      const hzVals = samples.map((s) => s.compressorHz);
      // Scale elpatron kW onto 0..120 axis (1 kW = 15 units so 6.5 kW ~= 98) or show Hz directly
      const elpVals = samples.map((s) =>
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
      const dmVals = samples.map((s) => s.degreeMinutes);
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

    const hw = samples.map((s) => s.hotWaterTemp);
    const sup = samples.map((s) => s.supplyTemp);
    const ret = samples.map((s) => s.returnTemp);
    const ind = samples.map((s) => s.indoorTemp);
    const out = samples.map((s) => s.outdoorTemp);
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
  }, [samples, mode, startAdditionDm]);

  if (samples.length < 2) {
    return (
      <div className="nibe-chart-empty">
        <strong>Samlar historik från din NIBE S735-4…</strong>
        <p>
          Panelen loggar kompressor, elpatron, gradminuter och temperaturer var 2:a minut i bakgrunden
          (sparas i <code>.data/nibe-history.json</code>). Kom tillbaka om några minuter så ritas
          dygnsgraferna upp här!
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

  const toX = (idx: number) => padL + (idx / Math.max(1, samples.length - 1)) * plotW;
  const toY = (val: number) => padT + plotH - ((val - minVal) / span) * plotH;

  const yTicks = [0, 0.33, 0.67, 1].map((r) => {
    const val = minVal + span * r;
    return { val, y: toY(val) };
  });

  const xTickIdxs = [0, Math.floor((samples.length - 1) / 3), Math.floor(((samples.length - 1) * 2) / 3), samples.length - 1];
  const hovered = hoverIdx != null ? samples[hoverIdx] : samples[samples.length - 1];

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

        <span className="device-meta mono">
          {formatTimeHM(hovered.t)} · {samples.length} pkt
        </span>
      </div>

      {/* Live / hovered numeric readout strip */}
      <div className="nibe-chart-readout">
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
      </div>

      <svg
        viewBox={`0 0 ${vbW} ${vbH}`}
        className="nibe-chart-svg"
        onMouseLeave={() => setHoverIdx(null)}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const relX = ((e.clientX - rect.left) / rect.width) * vbW;
          const norm = Math.max(0, Math.min(1, (relX - padL) / plotW));
          setHoverIdx(Math.round(norm * (samples.length - 1)));
        }}
      >
        {/* Y-axis grid & labels */}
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

        {/* Optional threshold line (e.g. -700 GM start addition) */}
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

        {/* Series paths */}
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

        {/* Hover crosshair */}
        {hoverIdx != null && (
          <line
            x1={toX(hoverIdx)}
            y1={padT}
            x2={toX(hoverIdx)}
            y2={padT + plotH}
            stroke="var(--ink-muted)"
            strokeWidth="1"
            strokeDasharray="2 2"
          />
        )}

        {/* X-axis timestamps */}
        {Array.from(new Set(xTickIdxs)).map((idx) => (
          <text
            key={idx}
            x={toX(idx)}
            y={vbH - 6}
            textAnchor={idx === 0 ? 'start' : idx === samples.length - 1 ? 'end' : 'middle'}
            fill="var(--ink-muted)"
            fontSize="10"
            fontFamily="var(--font-mono)"
          >
            {formatTimeHM(samples[idx].t)}
          </text>
        ))}
      </svg>

      <div className="nibe-chart-legend">
        {series.map((s) => (
          <span className="legend-item" key={s.key}>
            <span
              className="legend-swatch"
              style={{
                background: s.color,
                height: 2.5,
                borderRadius: 2,
              }}
            />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
