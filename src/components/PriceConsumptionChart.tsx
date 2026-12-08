import { ArrowDownRight, ArrowRight, ArrowUpRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConsumptionPoint, PricePoint } from '../../shared/types';
import {
  aggregatePricesToHourly,
  formatKwh,
  formatPrice,
  formatPriceNumber,
  formatTimeHM,
  getPriceBarColor,
  getPriceLevelLabel,
  type CheapestWindow,
  type PriceUnitMode,
} from '../utils/format';

interface PriceConsumptionChartProps {
  current: PricePoint | null;
  todayPrices: PricePoint[];
  tomorrowPrices: PricePoint[];
  nativeResolution: 'QUARTER_HOURLY' | 'HOURLY';
  hourlyConsumption: ConsumptionPoint[];
  cheapestWindow: CheapestWindow | null;
  priceUnit: PriceUnitMode;
  viewResolution: 'QUARTER_HOURLY' | 'HOURLY';
  onChangeViewResolution: (res: 'QUARTER_HOURLY' | 'HOURLY') => void;
  showTomorrow: boolean;
  onChangeShowTomorrow: (val: boolean) => void;
}

export function PriceConsumptionChart({
  current,
  todayPrices,
  tomorrowPrices,
  nativeResolution,
  hourlyConsumption,
  cheapestWindow,
  priceUnit,
  viewResolution,
  onChangeViewResolution,
  showTomorrow,
  onChangeShowTomorrow,
}: PriceConsumptionChartProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [showConsumption, setShowConsumption] = useState(true);
  const chartBoxRef = useRef<HTMLDivElement | null>(null);
  const [chartSize, setChartSize] = useState<{ w: number; h: number }>({ w: 960, h: 256 });

  useEffect(() => {
    const el = chartBoxRef.current;
    if (!el) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(300, Math.round(rect.width));
      const h = Math.max(190, Math.round(rect.height));
      setChartSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hasTomorrow = tomorrowPrices.length > 0;
  const effectiveResolution =
    nativeResolution === 'HOURLY' ? 'HOURLY' : viewResolution;

  // Current price summary (merged from CurrentPriceCard)
  const levelInfo = getPriceLevelLabel(current?.level);
  const todayStats = useMemo(() => {
    const vals = todayPrices.map((p) => p.total);
    if (!vals.length) return { min: null, max: null, avg: null };
    return {
      min: Math.min(...vals),
      max: Math.max(...vals),
      avg: vals.reduce((a, b) => a + b, 0) / vals.length,
    };
  }, [todayPrices]);

  const nextPrice = useMemo(() => {
    if (!current) return null;
    const all = [...todayPrices, ...tomorrowPrices];
    const idx = all.findIndex((p) => p.startsAt === current.startsAt);
    return idx !== -1 && idx + 1 < all.length ? all[idx + 1] : null;
  }, [current, todayPrices, tomorrowPrices]);

  const priceDelta =
    current && nextPrice ? Number((nextPrice.total - current.total).toFixed(4)) : null;

  const markerPct =
    current && todayStats.min != null && todayStats.max != null && todayStats.max > todayStats.min
      ? Math.max(
          0,
          Math.min(100, ((current.total - todayStats.min) / (todayStats.max - todayStats.min)) * 100),
        )
      : 50;

  const series = useMemo(() => {
    const raw = showTomorrow && hasTomorrow ? [...todayPrices, ...tomorrowPrices] : todayPrices;
    if (effectiveResolution === 'HOURLY' && nativeResolution === 'QUARTER_HOURLY') {
      return aggregatePricesToHourly(raw);
    }
    return raw;
  }, [todayPrices, tomorrowPrices, showTomorrow, hasTomorrow, effectiveResolution, nativeResolution]);

  // Index hourly consumption & solar export by hour key (YYYY-M-D-H)
  const consumptionByHour = useMemo(() => {
    const map = new Map<string, ConsumptionPoint>();
    for (const c of hourlyConsumption) {
      if (c.consumption != null || c.production != null) {
        const d = new Date(c.from);
        const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
        map.set(key, c);
      }
    }
    return map;
  }, [hourlyConsumption]);

  const latestMeterHourLabel = useMemo(() => {
    const todayDate = todayPrices[0] ? new Date(todayPrices[0].startsAt).getDate() : -1;
    let latestMs = 0;
    for (const c of hourlyConsumption) {
      if (c.consumption == null && c.production == null) continue;
      const d = new Date(c.from);
      if (d.getDate() === todayDate && d.getTime() > latestMs) {
        latestMs = d.getTime();
      }
    }
    return latestMs > 0 ? formatTimeHM(new Date(latestMs + 3600_000).toISOString()) : null;
  }, [hourlyConsumption, todayPrices]);

  const nowMs = Date.now();
  const slotMs = effectiveResolution === 'QUARTER_HOURLY' ? 15 * 60 * 1000 : 60 * 60 * 1000;

  const currentIdx = useMemo(() => {
    return series.findIndex((p) => {
      const start = new Date(p.startsAt).getTime();
      return nowMs >= start && nowMs < start + slotMs;
    });
  }, [series, nowMs, slotMs]);

  const maxPrice = useMemo(() => {
    if (!series.length) return 2;
    const rawMax = Math.max(...series.map((p) => p.total), 0.5);
    return Math.ceil(rawMax * 10) / 10;
  }, [series]);

  const maxConsumption = useMemo(() => {
    let max = 2.0;
    for (const p of series) {
      const d = new Date(p.startsAt);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
      const entry = consumptionByHour.get(key);
      if (entry?.consumption && entry.consumption > max) max = entry.consumption;
      if (entry?.production && entry.production > max) max = entry.production;
    }
    return max * 1.15;
  }, [series, consumptionByHour]);

  // Midnight boundary between today & tomorrow
  const midnightIdx = useMemo(() => {
    if (!showTomorrow || !hasTomorrow || !todayPrices.length) return -1;
    const todayDate = new Date(todayPrices[0].startsAt).getDate();
    return series.findIndex((p) => new Date(p.startsAt).getDate() !== todayDate);
  }, [series, showTomorrow, hasTomorrow, todayPrices]);

  // Cheapest window range indices mapped to currently displayed series
  const windowRange = useMemo(() => {
    if (!cheapestWindow || !series.length) return null;
    const startMs = new Date(cheapestWindow.startIso).getTime();
    const endMs = new Date(cheapestWindow.endIso).getTime();
    const startIdx = series.findIndex((p) => new Date(p.startsAt).getTime() >= startMs);
    if (startIdx === -1) return null;
    let endIdx = startIdx;
    for (let i = startIdx; i < series.length; i++) {
      if (new Date(series[i].startsAt).getTime() < endMs) {
        endIdx = i;
      }
    }
    return { startIdx, endIdx };
  }, [cheapestWindow, series]);

  // SVG layout coordinates matched 1:1 to real container pixels (zero text distortion at any width/height)
  const vbWidth = chartSize.w;
  const vbHeight = chartSize.h;
  const padLeft = 44;
  const padRight = 12;
  const padTop = 18;
  const padBottom = 26;
  const plotW = vbWidth - padLeft - padRight;
  const plotH = vbHeight - padTop - padBottom;

  const barStep = series.length ? plotW / series.length : plotW;
  const barGap = series.length > 60 ? 1.2 : series.length > 30 ? 2.5 : 5;
  const barW = Math.max(2, barStep - barGap);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
    ratio: t,
    val: maxPrice * t,
    y: padTop + plotH * (1 - t),
  }));

  // Consumption & Solar Export polyline points (one per hour slot where we have data)
  const { consumptionPolyline, productionPolyline } = useMemo(() => {
    if (!showConsumption || !series.length) {
      return { consumptionPolyline: [], productionPolyline: [] };
    }
    const consPts: Array<{ x: number; y: number; kwh: number }> = [];
    const prodPts: Array<{ x: number; y: number; kwh: number }> = [];
    const seenHours = new Set<string>();
    series.forEach((p, idx) => {
      const d = new Date(p.startsAt);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
      if (seenHours.has(key)) return;
      const entry = consumptionByHour.get(key);
      if (!entry) return;
      seenHours.add(key);

      const spanSlots = effectiveResolution === 'QUARTER_HOURLY' ? 4 : 1;
      const centerIdx = Math.min(series.length - 1, idx + (spanSlots - 1) / 2);
      const x = padLeft + centerIdx * barStep + barW / 2;

      if (entry.consumption != null) {
        const y = padTop + plotH * (1 - Math.min(1, entry.consumption / maxConsumption));
        consPts.push({ x, y, kwh: entry.consumption });
      }
      if (entry.production != null && entry.production > 0.01) {
        const y = padTop + plotH * (1 - Math.min(1, entry.production / maxConsumption));
        prodPts.push({ x, y, kwh: entry.production });
      }
    });
    return { consumptionPolyline: consPts, productionPolyline: prodPts };
  }, [showConsumption, series, consumptionByHour, effectiveResolution, barStep, barW, plotH, maxConsumption]);

  const hoveredItem = hoveredIndex != null ? series[hoveredIndex] : null;
  const hoveredConsumption = useMemo(() => {
    if (!hoveredItem) return null;
    const d = new Date(hoveredItem.startsAt);
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
    return consumptionByHour.get(key) ?? null;
  }, [hoveredItem, consumptionByHour]);

  const tooltipLeftPct =
    hoveredIndex != null && series.length
      ? Math.max(6, Math.min(74, ((padLeft + hoveredIndex * barStep) / vbWidth) * 100))
      : 10;

  return (
    <section className="panel" aria-label="Elpris just nu samt pris och förbrukning över dygnet">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Spotpris inkl. moms &amp; skatt · Pris &amp; förbrukning</span>
          <h2 className="panel-heading">
            Elpris just nu &amp; {showTomorrow && hasTomorrow ? 'idag + imorgon' : 'idag'}
          </h2>
        </div>

        <div className="chart-controls">
          {nativeResolution === 'QUARTER_HOURLY' && (
            <div className="segmented" role="group" aria-label="Tidsupplösning">
              <button
                id="chart-res-quarter"
                type="button"
                className={effectiveResolution === 'QUARTER_HOURLY' ? 'active' : ''}
                onClick={() => onChangeViewResolution('QUARTER_HOURLY')}
              >
                Kvartspris
              </button>
              <button
                id="chart-res-hour"
                type="button"
                className={effectiveResolution === 'HOURLY' ? 'active' : ''}
                onClick={() => onChangeViewResolution('HOURLY')}
              >
                Timpris
              </button>
            </div>
          )}

          <div className="segmented" role="group" aria-label="Tidsperiod">
            <button
              id="chart-span-today"
              type="button"
              className={!showTomorrow ? 'active' : ''}
              onClick={() => onChangeShowTomorrow(false)}
            >
              Idag
            </button>
            <button
              id="chart-span-both"
              type="button"
              disabled={!hasTomorrow}
              className={showTomorrow && hasTomorrow ? 'active' : ''}
              onClick={() => onChangeShowTomorrow(true)}
              style={!hasTomorrow ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
            >
              Idag + Imorgon
            </button>
          </div>

          <button
            id="chart-toggle-kwh"
            type="button"
            className="icon-btn"
            onClick={() => setShowConsumption((v) => !v)}
            style={
              showConsumption
                ? { borderColor: 'var(--accent)', color: 'var(--ink)' }
                : undefined
            }
          >
            kWh-kurva
          </button>
        </div>
      </div>

      {/* Unified Current Price Strip */}
      <div className="price-now-strip">
        <div className="price-now-main">
          <div className="price-now-value-row">
            <span className="price-now-big mono" id="current-price-value">
              {formatPriceNumber(current?.total, priceUnit)}
            </span>
            <span className="big-unit">{priceUnit === 'ore' ? 'öre/kWh' : 'kr/kWh'}</span>
            <span className={`tone-tag ${levelInfo.tone}`}>{levelInfo.label}</span>
          </div>
          <div className="delta-line">
            {priceDelta != null && nextPrice ? (
              <>
                {priceDelta > 0.02 ? (
                  <ArrowUpRight size={15} color="var(--tone-alert)" />
                ) : priceDelta < -0.02 ? (
                  <ArrowDownRight size={15} color="var(--tone-good)" />
                ) : (
                  <ArrowRight size={15} color="var(--ink-muted)" />
                )}
                <span>
                  Nästa ({formatTimeHM(nextPrice.startsAt)}):{' '}
                  <strong className="mono">{formatPrice(nextPrice.total, priceUnit)}</strong>
                </span>
              </>
            ) : (
              <span>Uppdateras löpande från Tibber</span>
            )}
          </div>
        </div>

        <div className="price-now-gauge" aria-label="Dagens prisspann">
          <div className="range-bar">
            <div className="range-marker" style={{ left: `${markerPct}%` }} />
          </div>
          <div className="range-labels">
            <span>Lägst {formatPrice(todayStats.min, priceUnit)}</span>
            <span>Snitt {formatPrice(todayStats.avg, priceUnit)}</span>
            <span>Högst {formatPrice(todayStats.max, priceUnit)}</span>
          </div>
        </div>

        <div className="price-now-meta">
          <div className="price-now-cell">
            <span>Spotpris</span>
            <strong className="mono">{formatPrice(current?.energy, priceUnit)}</strong>
          </div>
          <div className="price-now-cell">
            <span>Skatt &amp; moms</span>
            <strong className="mono">{formatPrice(current?.tax, priceUnit)}</strong>
          </div>
          <div className="price-now-cell">
            <span>Imorgon</span>
            <strong>{hasTomorrow ? 'Publicerat' : 'Kl. ~13:00'}</strong>
          </div>
        </div>
      </div>

      <div
        ref={chartBoxRef}
        className="chart-container"
        onMouseLeave={() => setHoveredIndex(null)}
      >
        {hoveredItem && (
          <div
            className="chart-tooltip"
            style={{ left: `${tooltipLeftPct}%` }}
            role="status"
          >
            <div className="chart-tooltip-time">
              {new Date(hoveredItem.startsAt).getDate() !== new Date().getDate()
                ? 'Imorgon '
                : 'Idag '}
              {formatTimeHM(hoveredItem.startsAt)}
            </div>
            <div className="chart-tooltip-row">
              <span>Totalt pris</span>
              <strong>{formatPrice(hoveredItem.total, priceUnit)}/kWh</strong>
            </div>
            {hoveredItem.energy != null && (
              <div className="chart-tooltip-row">
                <span>Spotpris</span>
                <strong>{formatPrice(hoveredItem.energy, priceUnit)}</strong>
              </div>
            )}
            {hoveredConsumption?.consumption != null && (
              <div className="chart-tooltip-row">
                <span>Köpt el {hoveredConsumption.isLivePulse ? '(Pulse live)' : '(timme)'}</span>
                <strong>{formatKwh(hoveredConsumption.consumption, 2)}</strong>
              </div>
            )}
            {hoveredConsumption?.production != null && hoveredConsumption.production > 0 && (
              <div className="chart-tooltip-row">
                <span>Såld solel {hoveredConsumption.isLivePulse ? '(Pulse live)' : '(timme)'}</span>
                <strong style={{ color: 'var(--tone-good)' }}>
                  +{formatKwh(hoveredConsumption.production, 2)}
                </strong>
              </div>
            )}
          </div>
        )}

        <svg
          className="chart-svg"
          viewBox={`0 0 ${vbWidth} ${vbHeight}`}
          role="img"
          aria-label="Stapeldiagram över elpriser"
        >
          {/* Horizontal grid lines + Y-axis labels */}
          {yTicks.map((tick) => (
            <g key={tick.ratio}>
              <line
                x1={padLeft}
                y1={tick.y}
                x2={vbWidth - padRight}
                y2={tick.y}
                stroke="var(--chart-grid)"
                strokeWidth="1"
              />
              <text
                x={padLeft - 8}
                y={tick.y + 4}
                textAnchor="end"
                fill="var(--ink-muted)"
                fontSize="11"
                fontFamily="var(--font-mono)"
              >
                {priceUnit === 'ore'
                  ? `${Math.round(tick.val * 100)}`
                  : tick.val.toFixed(2).replace('.', ',')}
              </text>
            </g>
          ))}

          {/* Highlight band for cheapest contiguous window */}
          {windowRange && (
            <rect
              x={padLeft + windowRange.startIdx * barStep - 1}
              y={padTop}
              width={(windowRange.endIdx - windowRange.startIdx + 1) * barStep + 1}
              height={plotH}
              rx="6"
              fill="var(--tone-good)"
              fillOpacity="0.11"
              stroke="var(--tone-good)"
              strokeOpacity="0.35"
              strokeDasharray="4 4"
            />
          )}

          {/* Midnight separator between today & tomorrow */}
          {midnightIdx > 0 && (
            <g>
              <line
                x1={padLeft + midnightIdx * barStep - barGap / 2}
                y1={padTop}
                x2={padLeft + midnightIdx * barStep - barGap / 2}
                y2={padTop + plotH}
                stroke="var(--border-strong)"
                strokeWidth="1.2"
                strokeDasharray="3 4"
              />
              <text
                x={padLeft + midnightIdx * barStep + 6}
                y={padTop - 5}
                fill="var(--ink-muted)"
                fontSize="10.5"
                fontWeight="600"
              >
                Imorgon
              </text>
            </g>
          )}

          {/* Price bars */}
          {series.map((p, idx) => {
            const h = Math.max(2, (Math.max(0, p.total) / maxPrice) * plotH);
            const x = padLeft + idx * barStep;
            const y = padTop + plotH - h;
            const isCurrent = idx === currentIdx;
            const isPast = currentIdx !== -1 && idx < currentIdx;
            const isHovered = idx === hoveredIndex;

            return (
              <g
                key={p.startsAt}
                onMouseEnter={() => setHoveredIndex(idx)}
                onClick={() => setHoveredIndex(idx)}
                style={{ cursor: 'pointer' }}
              >
                {/* Invisible wider hit zone for effortless hover/touch */}
                <rect x={x} y={padTop} width={barStep} height={plotH} fill="transparent" />
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx={series.length > 60 ? 1.5 : 3.5}
                  fill={getPriceBarColor(p.level)}
                  fillOpacity={
                    isHovered ? 1 : isCurrent ? 1 : isPast ? 0.42 : 0.82
                  }
                  stroke={isCurrent || isHovered ? 'var(--ink)' : 'none'}
                  strokeWidth={isCurrent ? 1.6 : 1.1}
                />
              </g>
            );
          })}

          {/* Overlaid hourly consumption line */}
          {consumptionPolyline.length >= 2 && (
            <g pointerEvents="none">
              <path
                d={consumptionPolyline
                  .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
                  .join(' ')}
                fill="none"
                stroke="var(--ink)"
                strokeOpacity="0.82"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {consumptionPolyline.map((pt, i) => (
                <circle
                  key={i}
                  cx={pt.x}
                  cy={pt.y}
                  r="3"
                  fill="var(--surface)"
                  stroke="var(--ink)"
                  strokeWidth="1.8"
                />
              ))}
            </g>
          )}

          {/* Overlaid hourly solar export (production) line/dots */}
          {productionPolyline.length >= 1 && (
            <g pointerEvents="none">
              {productionPolyline.length >= 2 && (
                <path
                  d={productionPolyline
                    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
                    .join(' ')}
                  fill="none"
                  stroke="var(--tone-good)"
                  strokeWidth="2.2"
                  strokeDasharray="5 3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {productionPolyline.map((pt, i) => (
                <circle
                  key={`prod-${i}`}
                  cx={pt.x}
                  cy={pt.y}
                  r="3.5"
                  fill="var(--tone-good)"
                  stroke="var(--surface)"
                  strokeWidth="1.5"
                />
              ))}
            </g>
          )}

          {/* X-axis time ticks */}
          {series.map((p, idx) => {
            const d = new Date(p.startsAt);
            const isTopOfHour = d.getMinutes() === 0;
            const stepHours =
              vbWidth < 460
                ? showTomorrow && hasTomorrow
                  ? 12
                  : 6
                : showTomorrow && hasTomorrow
                  ? 6
                  : 3;
            if (!isTopOfHour || d.getHours() % stepHours !== 0) return null;
            const x = padLeft + idx * barStep + barW / 2;
            return (
              <text
                key={`tick-${p.startsAt}`}
                x={x}
                y={vbHeight - 8}
                textAnchor="middle"
                fill="var(--ink-muted)"
                fontSize={vbWidth < 460 ? '10' : '11'}
                fontFamily="var(--font-mono)"
              >
                {String(d.getHours()).padStart(2, '0')}:00
              </text>
            );
          })}
        </svg>
      </div>

      <div className="chart-legend">
        <div className="legend-items">
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--tone-good)' }} />
            Billigt
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--tone-warn)' }} />
            Normalt
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--tone-alert)' }} />
            Dyrt
          </span>
          {windowRange && (
            <span className="legend-item">
              <span
                className="legend-swatch"
                style={{
                  background: 'var(--tone-good-soft)',
                  border: '1px dashed var(--tone-good)',
                }}
              />
              Billigaste fönster
            </span>
          )}
          {showConsumption && consumptionPolyline.length >= 2 && (
            <span className="legend-item">
              <span
                className="legend-swatch"
                style={{ background: 'var(--ink)', height: 2, borderRadius: 2 }}
              />
              Köpt (kWh/h)
            </span>
          )}
          {showConsumption && productionPolyline.length >= 1 && (
            <span className="legend-item">
              <span
                className="legend-swatch"
                style={{ background: 'var(--tone-good)', height: 2.5, borderRadius: 2 }}
              />
              Såld solel (kWh/h)
            </span>
          )}
        </div>
        <span className="mono">
          {latestMeterHourLabel ? `Mätdata t.o.m. ${latestMeterHourLabel} · ` : ''}
          Enhet: {priceUnit === 'ore' ? 'öre/kWh' : 'kr/kWh'}
        </span>
      </div>
    </section>
  );
}
