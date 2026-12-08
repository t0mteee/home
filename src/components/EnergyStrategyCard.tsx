import { Car, Flame, Sparkles, Sun, TrendingDown } from 'lucide-react';
import type { EnergyStrategy, EnergyStrategyItem } from '../../shared/types';

interface EnergyStrategyCardProps {
  strategy: EnergyStrategy;
}

function CategoryIcon({ category }: { category: EnergyStrategyItem['category'] }) {
  if (category === 'solar') return <Sun size={15} />;
  if (category === 'nibe') return <Flame size={15} />;
  if (category === 'ev') return <Car size={15} />;
  return <TrendingDown size={15} />;
}

export function EnergyStrategyCard({ strategy }: EnergyStrategyCardProps) {
  return (
    <section className="panel" aria-label="Dagens smarta energistrategi">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Smart-AI energiplan · Pris + Sol + NIBE + Elbil</span>
          <h2 className="panel-heading">Dagens strategi</h2>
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
    </section>
  );
}
