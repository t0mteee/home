import type { ConsumptionPoint, LiveMeasurement } from '../../shared/types';
import {
  formatKwh,
  formatPrice,
  formatSek,
  formatTimeHM,
  type CheapestWindow,
  type PriceUnitMode,
} from '../utils/format';

interface TodayPlannerCardProps {
  latestLive: LiveMeasurement | null;
  hourlyConsumption: ConsumptionPoint[];
  plannerHours: number;
  onChangePlannerHours: (hours: number) => void;
  cheapestWindow: CheapestWindow | null;
  priceUnit: PriceUnitMode;
}

export function TodayPlannerCard({
  latestLive,
  hourlyConsumption,
  plannerHours,
  onChangePlannerHours,
  cheapestWindow,
  priceUnit,
}: TodayPlannerCardProps) {
  // Fallback to sum of today's completed hourly consumption if Pulse accumulated values aren't available yet
  const todayStr = new Date().toISOString().slice(0, 10);
  const todayHours = hourlyConsumption.filter((h) => h.from.startsWith(todayStr));
  const fallbackKwh = todayHours.reduce((s, h) => s + (h.consumption ?? 0), 0);
  const fallbackCost = todayHours.reduce((s, h) => s + (h.cost ?? 0), 0);

  const todayKwh = latestLive?.accumulatedConsumption ?? fallbackKwh;
  const todayCost = latestLive?.accumulatedCost ?? fallbackCost;

  return (
    <section className="panel" aria-label="Dagens förbrukning och bästa starttid">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Idag hittills</span>
          <h2 className="panel-heading">Förbrukning & planering</h2>
        </div>
      </div>

      <div className="today-split">
        <div className="mini-metric">
          <span className="mini-metric-label">Förbrukat idag</span>
          <span className="mini-metric-value" id="today-kwh-value">
            {formatKwh(todayKwh, 1)}
          </span>
        </div>
        <div className="mini-metric">
          <span className="mini-metric-label">Kostnad idag</span>
          <span className="mini-metric-value" id="today-cost-value">
            {formatSek(todayCost, 1)}
          </span>
        </div>
      </div>

      <div className="planner-result">
        <div className="panel-header" style={{ gap: 8 }}>
          <span className="panel-eyebrow">Billigaste starttid (tvätt / disk / laddning)</span>
          <div className="segmented" role="group" aria-label="Välj längd på fönster">
            {[1, 2, 3, 4].map((h) => (
              <button
                key={h}
                id={`planner-dur-${h}h`}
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
              {cheapestWindow.savingsPercent > 3
                ? `${cheapestWindow.savingsPercent} % billigare än elpriset just nu.`
                : 'Priset just nu ligger nära dagens lägsta nivå.'}
            </span>
          </>
        ) : (
          <span className="planner-note">Inväntar prisdata för att räkna ut bästa starttid.</span>
        )}
      </div>
    </section>
  );
}
