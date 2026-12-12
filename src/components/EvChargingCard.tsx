import { Award, BatteryCharging, Car, Link2, PlugZap } from 'lucide-react';
import type { ConnectedDevice, IntegrationStatus, TibberGridRewards } from '../../shared/types';
import {
  formatPower,
  formatPrice,
  formatTimeHM,
  type CheapestWindow,
  type PriceUnitMode,
} from '../utils/format';

interface EvChargingCardProps {
  vehicles: ConnectedDevice[];
  chargers: ConnectedDevice[];
  otherDevices: ConnectedDevice[];
  status: IntegrationStatus;
  gridRewards: TibberGridRewards;
  cheapestWindow: CheapestWindow | null;
  priceUnit: PriceUnitMode;
}

export function EvChargingCard({
  vehicles,
  chargers,
  otherDevices,
  status,
  gridRewards,
  cheapestWindow,
  priceUnit,
}: EvChargingCardProps) {
  const hasDevices = vehicles.length > 0 || chargers.length > 0 || otherDevices.length > 0;
  const anyCharging = [...vehicles, ...chargers].some(
    (d) => d.chargingStatus === 'Laddar' || (d.powerW ?? 0) > 100,
  );

  return (
    <section className="panel" aria-label="Elbil, laddbox och Tibber Grid Rewards">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Fordon, laddning &amp; Grid Rewards · Tibber</span>
          <h2 className="panel-heading">Elbil &amp; laddbox</h2>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {gridRewards.delivering && (
            <span className="tone-tag good">
              <Award size={13} />
              Grid Rewards aktiv
            </span>
          )}
          <span className={`tone-tag ${anyCharging ? 'good' : 'neutral'}`}>
            {anyCharging ? (
              <>
                <BatteryCharging size={13} />
                Laddar
              </>
            ) : status.tibberDataApiConnected || status.mode === 'demo' ? (
              'Redo'
            ) : (
              'Ej kopplad'
            )}
          </span>
        </div>
      </div>

      {!status.tibberDataApiConnected && status.mode === 'live' ? (
        <div className="oauth-callout">
          <p>
            <strong>Koppla Tibber Data API</strong> för att visa batterinivå för din elbil,
            laddbox och växelriktare.
          </p>
          {status.tibberDataApiConfigured ? (
            <a
              id="btn-oauth-connect"
              href="/api/auth/tibber/login"
              className="icon-btn is-primary"
              style={{ textDecoration: 'none' }}
            >
              <Link2 size={15} />
              Koppla Tibber Data API
            </a>
          ) : (
            <span className="tone-tag neutral">Lägg till Client ID/Secret i .env.local</span>
          )}
        </div>
      ) : null}

      {hasDevices ? (
        <div className="ev-stack">
          {vehicles.map((car) => {
            const soc = car.batteryPercent;
            const socTone = soc != null ? (soc >= 60 ? 'good' : soc <= 20 ? 'alert' : 'warn') : 'good';
            return (
              <div className="ev-block" key={car.id}>
                <div className="ev-block-top">
                  <div className="ev-identity">
                    <Car size={17} color="var(--accent)" />
                    <div>
                      <div className="device-name">
                        {car.brand} {car.model || car.name}
                      </div>
                      <div className="device-meta">
                        {car.chargingStatus || (car.online ? 'Online' : 'Offline')}
                        {car.rangeKm != null ? ` · ~${car.rangeKm} km räckvidd` : ''}
                      </div>
                    </div>
                  </div>
                  {soc != null && <span className="ev-soc-big mono">{soc} %</span>}
                </div>

                {soc != null && (
                  <div className="meter-track" style={{ height: 8 }}>
                    <div className={`meter-fill ${socTone}`} style={{ width: `${Math.min(100, soc)}%` }} />
                  </div>
                )}
              </div>
            );
          })}

          {chargers.map((ch) => {
            const pwr = ch.powerW != null && ch.powerW > 0 ? formatPower(ch.powerW) : null;
            return (
              <div className="device-row" key={ch.id}>
                <div className="ev-identity">
                  <PlugZap size={16} color="var(--ink-secondary)" />
                  <div className="device-info">
                    <span className="device-name">
                      {ch.brand} {ch.model || ch.name}
                    </span>
                    <span className="device-meta">{ch.name}</span>
                  </div>
                </div>
                <div className="device-pills">
                  {pwr && (
                    <span className="device-pill">
                      {pwr.value} {pwr.unit}
                    </span>
                  )}
                  <span className="device-pill">
                    {ch.chargingStatus || (ch.online ? 'Redo' : 'Offline')}
                  </span>
                </div>
              </div>
            );
          })}

          {otherDevices.map((dev) => (
            <div className="device-row" key={dev.id}>
              <div className="device-info">
                <span className="device-name">{dev.name}</span>
                <span className="device-meta">
                  {dev.brand} {dev.model ? `· ${dev.model}` : ''}
                </span>
              </div>
              <div className="device-pills">
                {dev.metrics.slice(0, 3).map((m) => (
                  <span className="device-pill" key={`${dev.id}-${m.label}`}>
                    {m.label}: {m.value}
                    {m.unit ? ` ${m.unit}` : ''}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="subtle-hint">
          <span>Inga fordon eller laddboxar hittades på Tibber-kontot ännu.</span>
        </div>
      )}

      {/* Tibber Grid Rewards (unofficial App API) */}
      <div className={`grid-rewards-box ${gridRewards.delivering ? 'is-delivering' : ''}`}>
        <div className="grid-rewards-top">
          <div className="ev-identity">
            <Award size={16} color={gridRewards.delivering ? 'var(--tone-good)' : 'var(--accent)'} />
            <div className="device-info">
              <span className="device-name">Tibber Grid Rewards</span>
              <span className="device-meta">
                {gridRewards.configured
                  ? gridRewards.error
                    ? gridRewards.error
                    : gridRewards.stateReason || 'Stödtjänster via inofficiella Tibber App-API:t'
                  : 'Lägg in TIBBER_APP_EMAIL & TIBBER_APP_PASSWORD i .env.local för live Grid Rewards.'}
              </span>
            </div>
          </div>

          <span
            className={`tone-tag ${
              gridRewards.delivering
                ? 'good'
                : gridRewards.connected
                  ? 'neutral'
                  : gridRewards.configured
                    ? 'warn'
                    : 'neutral'
            }`}
          >
            {gridRewards.state}
          </span>
        </div>

        {(gridRewards.rewardCurrentMonth != null || gridRewards.rewardAllTime != null) && (
          <div className="grid-rewards-metrics">
            {gridRewards.rewardCurrentMonth != null && (
              <div className="grid-rewards-stat">
                <span>Denna månad</span>
                <strong className="mono good">
                  +
                  {gridRewards.rewardCurrentMonth.toLocaleString('sv-SE', {
                    minimumFractionDigits: gridRewards.rewardCurrentMonth < 100 ? 2 : 0,
                    maximumFractionDigits: gridRewards.rewardCurrentMonth < 100 ? 2 : 0,
                  })}{' '}
                  {gridRewards.currency}
                </strong>
              </div>
            )}
            {gridRewards.rewardAllTime != null && (
              <div className="grid-rewards-stat">
                <span>Totalt intjänat</span>
                <strong className="mono">
                  +
                  {gridRewards.rewardAllTime.toLocaleString('sv-SE', {
                    minimumFractionDigits: gridRewards.rewardAllTime < 100 ? 2 : 0,
                    maximumFractionDigits: gridRewards.rewardAllTime < 100 ? 2 : 0,
                  })}{' '}
                  {gridRewards.currency}
                </strong>
              </div>
            )}
            {gridRewards.flexDevices.length > 0 && (
              <div className="grid-rewards-stat">
                <span>Flex-enheter</span>
                <strong>{gridRewards.flexDevices.join(', ')}</strong>
              </div>
            )}
          </div>
        )}

        {gridRewards.configured && (
          <div className="gr-history-block">
            <span className="gr-history-title">Grid Rewards-historik (sparas lokalt från och med nu)</span>
            {gridRewards.monthlyHistory && gridRewards.monthlyHistory.length > 0 && (
              <div className="device-pills" style={{ flexWrap: 'wrap' }}>
                {gridRewards.monthlyHistory.slice(0, 6).map((m) => (
                  <span className="device-pill" key={m.monthKey}>
                    {m.monthKey}: +{m.amount.toFixed(0)} {m.currency}
                  </span>
                ))}
              </div>
            )}
            {gridRewards.events && gridRewards.events.length > 0 ? (
              <div className="elpatron-event-list">
                {gridRewards.events.slice(0, 5).map((ev) => (
                  <div className="elpatron-event-row" key={`${ev.startedAt}-${ev.durationMinutes}`}>
                    <div>
                      <strong>{ev.reason || 'Stödtjänst'}</strong>
                      <span className="device-meta">
                        {' '}
                        · {new Date(ev.startedAt).toLocaleDateString('sv-SE', { month: 'short', day: 'numeric' })}{' '}
                        {formatTimeHM(ev.startedAt)}
                        {ev.endedAt ? `–${formatTimeHM(ev.endedAt)}` : ' (pågår nu)'}
                      </span>
                    </div>
                    <span className="device-pill">{ev.durationMinutes} min</span>
                  </div>
                ))}
              </div>
            ) : (
              <span className="device-meta">
                Tibber exponerar tyvärr inte äldre historik retroaktivt via API:t — men panelen
                sparar nu automatiskt alla nya stödtjänst-tillfällen och månadsintäkter permanent
                på servern från och med idag.
              </span>
            )}
          </div>
        )}
      </div>

      {cheapestWindow && (
        <div className="stat-row">
          <div className="stat-cell">
            <span>Rekommenderat laddfönster</span>
            <strong>
              {cheapestWindow.isTomorrow ? 'Imorgon ' : 'Idag '}
              {formatTimeHM(cheapestWindow.startIso)}–{formatTimeHM(cheapestWindow.endIso)}
            </strong>
          </div>
          <div className="stat-cell">
            <span>Snittpris i fönstret</span>
            <strong>{formatPrice(cheapestWindow.avgPrice, priceUnit)}/kWh</strong>
          </div>
        </div>
      )}
    </section>
  );
}
