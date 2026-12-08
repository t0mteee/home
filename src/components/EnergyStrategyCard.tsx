import { Car, Flame, Sparkles, Sun, TrendingDown } from 'lucide-react';
import type { EnergyStrategy, EnergyStrategyItem } from '../../shared/types';
import {
  formatPrice,
  formatTimeHM,
  type CheapestWindow,
  type PriceUnitMode,
} from '../utils/format';

interface EnergyStrategyCardProps {
  strategy: EnergyStrategy;
  plannerHours: number;
  onChangePlannerHours: (h: number) => void;
  cheapestWindow: CheapestWindow | null;
  priceUnit: PriceUnitMode;
}

const DURATIONS = [1, 2, 3, 4];

function CategoryIcon({ category }: { category: EnergyStrategyItem['category'] }) {
  if (category === 'solar') return <Sun size={15} />;
  if (category === 'nibe') return <Flame size={15} />;
  if (category === 'ev') return <Car size={15} />;
  return <TrendingDown size={15} />;
}

export function EnergyStrategyCard({
  strategy,
  plannerHours,
  onChangePlannerHours,
  cheapestWindow,
  priceUnit,
}: EnergyStrategyCardProps) {
  return (
    <section className="panel" aria-label="Dagens smarta energistrategi och planering">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Smart-AI energiplan &amp; starttidsplanerare</span>
          <h2 className="panel-heading">Dagens strategi &amp; planering</h2>
        </div>

        <span className={`tone-tag ${strategy.overallTone}`}>
          <Sparkles size={13} />
          {strategy.overallTone === 'good'
            ? 'Gynnsamt läge'
            : strategy.overallTone === 'alert'
              ? 'Åtgärd rekommenderas'
              : strategy.overallTone === 'warn'
                ? 'Högpris-vakt'
                : 'Balanserat'}
        </span>
      </div>

      <div className={`strategy-hero tone-${strategy.overallTone}`}>
        <strong className="strategy-headline">{strategy.headline}</strong>
        <p className="strategy-summary">{strategy.summary}</p>
      </div>

      <div className="strategy-list">
        {strategy.items.map((item) => (
          <div className={`strategy-item tone-${item.tone}`} key={item.id}>
            <div className={`strategy-icon tone-${item.tone}`}>
              <CategoryIcon category={item.category} />
            </div>
            <div className="strategy-item-body">
              <div className="strategy-item-top">
                <strong>{item.title}</strong>
                {item.badge && <span className="strategy-badge">{item.badge}</span>}
              </div>
              <p>{item.detail}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Integrated Cheapest Start-Time Planner */}
      <div className="planner-result">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <span className="panel-eyebrow">Billigaste starttid (tvätt / disk / laddning)</span>
          <div className="segmented" role="group" aria-label="Välj drifttid i timmar">
            {DURATIONS.map((h) => (
              <button
                key={h}
                id={`planner-btn-${h}h`}
                type="button"
                className={plannerHours === h ? 'active' : ''}
                onClick={() => onChangePlannerHours(h)}
              >
                {h}h
              </button>
            ))}
          </div>
        </div>

        {cheapestWindow ? (
          <>
            <div className="planner-window">
              <span className="planner-time" id="planner-best-window">
                {cheapestWindow.isTomorrow ? 'Imorgon ' : 'Idag '}
                {formatTimeHM(cheapestWindow.startIso)}–{formatTimeHM(cheapestWindow.endIso)}
              </span>
              <span className="planner-price">
                snitt {formatPrice(cheapestWindow.avgPrice, priceUnit)}/kWh
              </span>
            </div>
            <span className="planner-note">
              {cheapestWindow.savingsPercent >= 4
                ? `${cheapestWindow.savingsPercent} % billigare än elpriset just nu.`
                : 'Priset ligger redan nära lägsta nivån för kommande dygn.'}
            </span>
          </>
        ) : (
          <span className="planner-note">Väntar på prisdata för att beräkna fönster…</span>
        )}
      </div>
    </section>
  );
}
