import { Flame, Link2, Thermometer } from 'lucide-react';
import type { ConnectedDevice, IntegrationStatus, NibeTelemetry } from '../../shared/types';
import { formatTemp } from '../utils/format';

interface NibeDevicesCardProps {
  nibe: NibeTelemetry;
  devices: ConnectedDevice[];
  status: IntegrationStatus;
}

export function NibeDevicesCard({ nibe, devices, status }: NibeDevicesCardProps) {
  const elpatronActive = nibe.electricalAdditionKw != null && nibe.electricalAdditionKw > 0.05;

  const sourceLabel =
    nibe.source === 'nibe_modbus'
      ? 'Lokal Modbus TCP'
      : nibe.source === 'tibber_data_api'
        ? 'Via Tibber Data API'
        : nibe.source === 'demo'
          ? 'Demodata'
          : 'Ej kopplad';

  const hasDetailedMetrics =
    nibe.outdoorTemp != null ||
    nibe.indoorTemp != null ||
    nibe.hotWaterTemp != null ||
    nibe.supplyTemp != null;

  return (
    <section className="panel" aria-label="NIBE S735-4 och kopplade enheter">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Värmepump & enheter</span>
          <h2 className="panel-heading">{nibe.name || 'NIBE S735-4'}</h2>
        </div>

        <span
          className={`tone-tag ${
            elpatronActive ? 'alert' : nibe.connected ? 'good' : 'neutral'
          }`}
        >
          {elpatronActive ? (
            <>
              <Flame size={13} />
              Elpatron aktiv ({nibe.electricalAdditionKw?.toFixed(1)} kW)
            </>
          ) : nibe.connected ? (
            nibe.operatingMode || sourceLabel
          ) : (
            sourceLabel
          )}
        </span>
      </div>

      {hasDetailedMetrics ? (
        <div className="nibe-metrics-grid">
          <div className="nibe-metric">
            <span className="nibe-metric-label">Innetemp</span>
            <span className="nibe-metric-val">{formatTemp(nibe.indoorTemp)}</span>
          </div>
          <div className="nibe-metric">
            <span className="nibe-metric-label">Utetemp</span>
            <span className="nibe-metric-val">{formatTemp(nibe.outdoorTemp)}</span>
          </div>
          <div className="nibe-metric">
            <span className="nibe-metric-label">Varmvatten</span>
            <span className="nibe-metric-val good">{formatTemp(nibe.hotWaterTemp)}</span>
          </div>
          <div className="nibe-metric">
            <span className="nibe-metric-label">Elpatron</span>
            <span className={`nibe-metric-val ${elpatronActive ? 'alert' : 'good'}`}>
              {nibe.electricalAdditionKw == null
                ? '—'
                : elpatronActive
                  ? `${nibe.electricalAdditionKw.toFixed(1)} kW`
                  : 'Av'}
            </span>
          </div>
        </div>
      ) : null}

      {(nibe.supplyTemp != null || nibe.compressorHz != null || nibe.degreeMinutes != null) && (
        <div className="stat-row">
          <div className="stat-cell">
            <span>Framledning / Retur</span>
            <strong>
              {formatTemp(nibe.supplyTemp)} / {formatTemp(nibe.returnTemp)}
            </strong>
          </div>
          <div className="stat-cell">
            <span>Kompressor</span>
            <strong>{nibe.compressorHz != null ? `${Math.round(nibe.compressorHz)} Hz` : '—'}</strong>
          </div>
          <div className="stat-cell">
            <span>Gradminuter</span>
            <strong>
              {nibe.degreeMinutes != null ? `${Math.round(nibe.degreeMinutes)} GM` : '—'}
            </strong>
          </div>
        </div>
      )}

      {!status.tibberDataApiConnected && status.mode === 'live' && (
        <div className="oauth-callout">
          <p>
            <strong>Koppla Tibber Data API</strong> för att automatiskt hämta din NIBE S735-4 och
            övriga enheter från Tibber-appen.
          </p>
          {status.tibberDataApiConfigured ? (
            <a id="btn-oauth-connect" href="/api/auth/tibber/login" className="icon-btn is-primary" style={{ textDecoration: 'none' }}>
              <Link2 size={15} />
              Koppla Tibber Data API
            </a>
          ) : (
            <span className="tone-tag neutral">Lägg till Client ID/Secret i .env.local</span>
          )}
        </div>
      )}

      {devices.length > 0 && (
        <div className="device-list" aria-label="Kopplade enheter i hemmet">
          {devices.map((dev) => (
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
      )}

      {!status.nibeModbusConfigured && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: '0.78rem',
            color: 'var(--ink-muted)',
          }}
        >
          <Thermometer size={14} />
          <span>
            Tips: Aktivera meny 7.5.9 (Modbus TCP) på S735-4 och ange <code>NIBE_MODBUS_HOST</code>{' '}
            för kompressor-Hz, varmvatten & elpatron i realtid.
          </span>
        </div>
      )}
    </section>
  );
}
