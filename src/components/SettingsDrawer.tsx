import { Link2, Unlink, X } from 'lucide-react';
import type { IntegrationStatus } from '../../shared/types';
import type { PriceUnitMode } from '../utils/format';

interface SettingsDrawerProps {
  open: boolean;
  onClose: () => void;
  status: IntegrationStatus;
  mainFuseAmps: number;
  onChangeMainFuseAmps: (val: number) => void;
  peakTargetKw: number;
  onChangePeakTargetKw: (val: number) => void;
  priceUnit: PriceUnitMode;
  onChangePriceUnit: (val: PriceUnitMode) => void;
  onSwitchMode: (mode: 'live' | 'demo') => void;
  onDisconnectOauth: () => void;
}

export function SettingsDrawer({
  open,
  onClose,
  status,
  mainFuseAmps,
  onChangeMainFuseAmps,
  peakTargetKw,
  onChangePeakTargetKw,
  priceUnit,
  onChangePriceUnit,
  onSwitchMode,
  onDisconnectOauth,
}: SettingsDrawerProps) {
  if (!open) return null;

  return (
    <div className="drawer-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Inställningar">
      <div className="drawer" onClick={(e) => e.stopPropagation()}>
        <div className="drawer-header">
          <h2>Inställningar & kopplingar</h2>
          <button id="btn-close-settings" type="button" className="icon-btn" onClick={onClose} aria-label="Stäng">
            <X size={16} />
          </button>
        </div>

        <div className="drawer-section">
          <h3>Visning & gränsvärden</h3>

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

          <div className="field-row">
            <label htmlFor="input-peak-target">Effekttariff-mål (kW)</label>
            <input
              id="input-peak-target"
              className="field-input"
              type="number"
              min={1}
              max={25}
              step={0.5}
              value={peakTargetKw}
              onChange={(e) => onChangePeakTargetKw(Math.max(1, Number(e.target.value) || 5))}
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
            <span>Tibber GraphQL (priser & historik)</span>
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
            <span className={`tone-tag ${status.tibberPulseConnected ? 'good' : 'neutral'}`}>
              {status.tibberPulseConnected ? 'Strömmar' : 'Ej aktiv'}
            </span>
          </div>

          <div className="integration-row">
            <span>Tibber Data API (OAuth2 / NIBE)</span>
            {status.tibberDataApiConnected ? (
              <button type="button" className="icon-btn" onClick={onDisconnectOauth}>
                <Unlink size={14} />
                Koppla från
              </button>
            ) : status.tibberDataApiConfigured ? (
              <a href="/api/auth/tibber/login" className="icon-btn is-primary" style={{ textDecoration: 'none' }}>
                <Link2 size={14} />
                Logga in
              </a>
            ) : (
              <span className="tone-tag neutral">Ej angiven</span>
            )}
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
        </div>
      </div>
    </div>
  );
}
