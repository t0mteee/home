import { Link2, Unlink, X } from 'lucide-react';
import type { IntegrationStatus } from '../../shared/types';
import type { PriceUnitMode } from '../utils/format';

export interface SolarSettings {
  kwp: number;
  tilt: number;
  azimuth: number;
  lat: number;
  lon: number;
}

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  status: IntegrationStatus;
  mainFuseAmps: number;
  onChangeMainFuseAmps: (val: number) => void;
  priceUnit: PriceUnitMode;
  onChangePriceUnit: (val: PriceUnitMode) => void;
  solarSettings: SolarSettings;
  onChangeSolarSettings: (next: SolarSettings) => void;
  onSwitchMode: (mode: 'live' | 'demo') => void;
  onDisconnectOauth: () => void;
  onDisconnectMyUplink: () => void;
}

export function SettingsDrawer({
  open,
  onClose,
  status,
  mainFuseAmps,
  onChangeMainFuseAmps,
  priceUnit,
  onChangePriceUnit,
  solarSettings,
  onChangeSolarSettings,
  onSwitchMode,
  onDisconnectOauth,
  onDisconnectMyUplink,
}: SettingsDrawerProps) {
  if (!open) return null;

  return (
    <div
      className="drawer-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Inställningar"
    >
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <h2>Inställningar &amp; kopplingar</h2>
          <button
            id="btn-close-settings"
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Stäng"
          >
            <X size={16} />
          </button>
        </div>

        <div className="drawer-section">
          <h3>Visning &amp; el</h3>

          <div className="field-row">
            <label htmlFor="select-price-unit">Prisenhet</label>
            <div className="segmented" id="select-price-unit">
              <button
                type="button"
                className={priceUnit === 'sek' ? 'active' : ''}
                onClick={() => onChangePriceUnit('sek')}
              >
                kr/kWh
              </button>
              <button
                type="button"
                className={priceUnit === 'ore' ? 'active' : ''}
                onClick={() => onChangePriceUnit('ore')}
              >
                öre/kWh
              </button>
            </div>
          </div>

          <div className="field-row">
            <label htmlFor="input-fuse">Huvudsäkring (A)</label>
            <input
              id="input-fuse"
              className="field-input"
              type="number"
              min={10}
              max={63}
              step={1}
              value={mainFuseAmps}
              onChange={(e) => onChangeMainFuseAmps(Math.max(10, Number(e.target.value) || 16))}
            />
          </div>
        </div>

        <div className="drawer-section">
          <h3>Solprognos (Fjärås · Open-Meteo)</h3>
          <div className="field-row">
            <label htmlFor="input-solar-kwp">Installerad effekt (kWp)</label>
            <input
              id="input-solar-kwp"
              className="field-input"
              type="number"
              min={0.5}
              max={30}
              step={0.1}
              value={solarSettings.kwp}
              onChange={(e) =>
                onChangeSolarSettings({
                  ...solarSettings,
                  kwp: Math.max(0.5, Number(e.target.value) || 4.0),
                })
              }
            />
          </div>
          <div className="field-row">
            <label htmlFor="input-solar-tilt">Taklutning (°)</label>
            <input
              id="input-solar-tilt"
              className="field-input"
              type="number"
              min={0}
              max={90}
              step={1}
              value={solarSettings.tilt}
              onChange={(e) =>
                onChangeSolarSettings({
                  ...solarSettings,
                  tilt: Math.max(0, Math.min(90, Number(e.target.value) || 30)),
                })
              }
            />
          </div>
          <div className="field-row">
            <label htmlFor="input-solar-az">Väderstreck (0=S, -90=Ö, 90=V)</label>
            <input
              id="input-solar-az"
              className="field-input"
              type="number"
              min={-180}
              max={180}
              step={5}
              value={solarSettings.azimuth}
              onChange={(e) =>
                onChangeSolarSettings({
                  ...solarSettings,
                  azimuth: Math.max(-180, Math.min(180, Number(e.target.value) || 0)),
                })
              }
            />
          </div>
        </div>

        <div className="drawer-section">
          <h3>Datakälla</h3>
          <div className="field-row">
            <span>Läge</span>
            <div className="segmented">
              <button
                id="btn-mode-live"
                type="button"
                className={status.mode === 'live' ? 'active' : ''}
                onClick={() => onSwitchMode('live')}
              >
                Live API
              </button>
              <button
                id="btn-mode-demo"
                type="button"
                className={status.mode === 'demo' ? 'active' : ''}
                onClick={() => onSwitchMode('demo')}
              >
                Demo
              </button>
            </div>
          </div>
        </div>

        <div className="drawer-section">
          <h3>Integrationer</h3>

          <div className="integration-row">
            <span>Tibber GraphQL (priser &amp; historik)</span>
            <span className={`tone-tag ${status.tibberGraphqlConnected ? 'good' : 'neutral'}`}>
              {status.tibberGraphqlConnected
                ? 'Ansluten'
                : status.tibberGraphqlConfigured
                  ? 'Konfigurerad'
                  : 'Ej angiven'}
            </span>
          </div>

          <div className="integration-row">
            <span>Tibber Pulse (live WebSocket)</span>
            <span
              className={`tone-tag ${
                status.tibberPulseConnected && status.tibberPulseMessages > 0
                  ? 'good'
                  : status.tibberPulseConnected
                    ? 'warn'
                    : 'neutral'
              }`}
            >
              {status.tibberPulseConnected && status.tibberPulseMessages > 0
                ? `Strömmar (${status.tibberPulseMessages})`
                : status.tibberPulseConnected
                  ? 'Ansluten (0 värden)'
                  : 'Ej aktiv'}
            </span>
          </div>

          <div className="integration-row">
            <span>Tibber Data API (OAuth2)</span>
            {status.tibberDataApiConnected ? (
              <button type="button" className="icon-btn" onClick={onDisconnectOauth}>
                <Unlink size={14} />
                Koppla från
              </button>
            ) : status.tibberDataApiConfigured ? (
              <a
                href="/api/auth/tibber/login"
                className="icon-btn is-primary"
                style={{ textDecoration: 'none' }}
              >
                <Link2 size={14} />
                Logga in
              </a>
            ) : (
              <span className="tone-tag neutral">Ej angiven</span>
            )}
          </div>

          <div className="integration-row">
            <span>Tibber Grid Rewards (App-API)</span>
            <span
              className={`tone-tag ${
                status.tibberAppConnected ? 'good' : status.tibberAppConfigured ? 'warn' : 'neutral'
              }`}
            >
              {status.tibberAppConnected
                ? 'Ansluten'
                : status.tibberAppConfigured
                  ? 'Kunde ej ansluta'
                  : 'Valfri'}
            </span>
          </div>

          <div className="integration-row">
            <span>NIBE S735-4 lokal Modbus TCP</span>
            <span className={`tone-tag ${status.nibeModbusConnected ? 'good' : 'neutral'}`}>
              {status.nibeModbusConnected
                ? 'Ansluten'
                : status.nibeModbusConfigured
                  ? 'Ingen kontakt'
                  : 'Valfri'}
            </span>
          </div>

          <div className="integration-row">
            <span>myUplink API v2 (fukt &amp; elpatron)</span>
            {status.myUplinkConnected ? (
              <button type="button" className="icon-btn" onClick={onDisconnectMyUplink}>
                <Unlink size={14} />
                Koppla från
              </button>
            ) : status.myUplinkConfigured ? (
              <a
                id="btn-myuplink-login"
                href="/api/auth/myuplink/login"
                className="icon-btn is-primary"
                style={{ textDecoration: 'none' }}
              >
                <Link2 size={14} />
                Logga in
              </a>
            ) : (
              <span className="tone-tag neutral">Valfri</span>
            )}
          </div>

          <div className="integration-row">
            <span>Growatt ShineWiFi / Grott</span>
            <span className={`tone-tag ${status.growattLocalConnected ? 'good' : 'neutral'}`}>
              {status.growattLocalConnected
                ? 'Lokal live'
                : status.growattLocalConfigured
                  ? 'Ingen kontakt'
                  : 'Valfri'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
