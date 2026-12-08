import {
  CheckCircle2,
  Clock,
  Coffee,
  Droplets,
  Flame,
  History,
  Link2,
  PauseCircle,
  Settings,
  Thermometer,
  Utensils,
  Waves,
  WifiOff,
  Wind,
  Zap,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  HomeConnectAppliance,
  HomeConnectOverview,
  IntegrationStatus,
} from '../../shared/types';
import { formatKwh, formatSek, formatTimeHM } from '../utils/format';

interface AppliancesCardProps {
  homeConnect?: HomeConnectOverview;
  status: IntegrationStatus;
  onOpenSettings: () => void;
}

function ApplianceIcon({ type }: { type: string }) {
  switch (type) {
    case 'Dishwasher':
      return <Droplets size={16} />;
    case 'Washer':
    case 'WasherDryer':
      return <Waves size={16} />;
    case 'Dryer':
    case 'Hood':
      return <Wind size={16} />;
    case 'Oven':
    case 'Hob':
      return <Flame size={16} />;
    case 'CoffeeMaker':
      return <Coffee size={16} />;
    case 'FridgeFreezer':
    case 'Refrigerator':
    case 'Freezer':
      return <Thermometer size={16} />;
    default:
      return <Utensils size={16} />;
  }
}

function formatRemaining(seconds: number | null): string | null {
  if (seconds == null || seconds <= 0) return null;
  const totalMin = Math.ceil(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min kvar`;
  if (m === 0) return `${h} h kvar`;
  return `${h} h ${m} min kvar`;
}

function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h} h ${m} min` : `${h} h`;
}

function formatRunWhen(iso: string): string {
  const dt = new Date(iso);
  const now = new Date();
  const sameDay =
    dt.getFullYear() === now.getFullYear() &&
    dt.getMonth() === now.getMonth() &&
    dt.getDate() === now.getDate();
  if (sameDay) return `Idag ${formatTimeHM(iso)}`;
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYest =
    dt.getFullYear() === yest.getFullYear() &&
    dt.getMonth() === yest.getMonth() &&
    dt.getDate() === yest.getDate();
  if (isYest) return `Igår ${formatTimeHM(iso)}`;
  return dt.toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' }) + ` ${formatTimeHM(iso)}`;
}

function stateTone(app: HomeConnectAppliance): 'good' | 'warn' | 'alert' | 'neutral' {
  if (!app.connected) return 'neutral';
  if (app.operationState === 'Kör') return 'good';
  if (app.operationState === 'Fördröjd start' || app.operationState === 'Pausad') return 'warn';
  if (app.operationState === 'Fel' || app.operationState === 'Åtgärd krävs') return 'alert';
  if (app.operationState === 'Klar') return 'good';
  return 'neutral';
}

export function AppliancesCard({
  homeConnect,
  status,
  onOpenSettings,
}: AppliancesCardProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const isLive = status.mode === 'live';
  const showConnectPrompt = isLive && !status.homeConnectConnected;
  const appliances = homeConnect?.appliances ?? [];
  const activeCount = homeConnect?.activeCount ?? 0;
  const totalKwh = homeConnect?.totalEstimatedKwhToday ?? 0;
  const totalCost = homeConnect?.totalEstimatedCostToday ?? null;
  const recentRuns = homeConnect?.recentRuns ?? [];

  return (
    <section id="appliances-panel" className="panel" aria-label="Siemens vitvaror">
      <div className="panel-header">
        <span className="panel-title">
          <Utensils size={14} />
          Vitvaror · Siemens Home Connect
        </span>

        <div className="appliances-header-badges">
          {!showConnectPrompt && appliances.length > 0 && (
            <>
              <span className={`tone-tag ${activeCount > 0 ? 'good' : 'neutral'}`}>
                {activeCount > 0
                  ? `${activeCount} aktiv${activeCount > 1 ? 'a' : ''} nu`
                  : `${appliances.length} anslutna · Viloläge`}
              </span>
              {totalKwh > 0 && (
                <span className="tone-tag neutral">
                  <Zap size={11} />
                  Idag ~{formatKwh(totalKwh, 1)}
                  {totalCost != null ? ` · ~${formatSek(totalCost, 1)}` : ''}
                </span>
              )}
            </>
          )}
          {showConnectPrompt && (
            <span className="tone-tag neutral">
              {status.homeConnectConfigured ? 'Redo att kopplas' : 'Ej kopplad'}
            </span>
          )}
        </div>
      </div>

      {showConnectPrompt ? (
        <div className="appliances-connect-box">
          <div className="appliances-connect-copy">
            <strong>Koppla dina Siemens-vitvaror (spishäll, ugn, disk, tvätt &amp; tork)</strong>
            <p>
              {status.homeConnectConfigured
                ? 'Client ID och Client Secret är sparade. Klicka nedan för att logga in med ditt Home Connect-konto och hämta alla vitvaror direkt.'
                : 'Lägg in en gratis API-nyckel från developer.home-connect.com i Inställningar för att se vilka maskiner som kör, tid kvar och uppskattad elförbrukning.'}
            </p>
          </div>
          <div className="appliances-connect-actions">
            {status.homeConnectConfigured ? (
              <a
                href="/api/auth/homeconnect/login"
                className="icon-btn is-primary"
                style={{ textDecoration: 'none' }}
              >
                <Link2 size={14} />
                Koppla Siemens Home Connect
              </a>
            ) : (
              <button type="button" className="icon-btn is-primary" onClick={onOpenSettings}>
                <Settings size={14} />
                Öppna inställningar
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {homeConnect?.error && (
            <div className="inline-note warn">
              <span>{homeConnect.error}</span>
            </div>
          )}

          {appliances.length === 0 ? (
            <div className="subtle-hint">
              Inga vitvaror hittades på kontot ännu. Kontrollera att maskinerna är parkopplade i
              Home Connect-appen och prova att uppdatera.
            </div>
          ) : (
            <div className="appliances-grid">
              {appliances.map((app) => {
                const liveRemSec =
                  app.isActive && app.estimatedEndIso
                    ? Math.max(0, Math.round((Date.parse(app.estimatedEndIso) - nowMs) / 1000))
                    : app.remainingSeconds;
                const remText = formatRemaining(liveRemSec);
                const endClock =
                  app.isActive && app.estimatedEndIso && (liveRemSec ?? 0) > 0
                    ? formatTimeHM(app.estimatedEndIso)
                    : null;
                const tone = stateTone(app);
                const showSubType =
                  app.name.trim().toLowerCase() !== app.typeLabel.trim().toLowerCase() &&
                  !app.name.toLowerCase().includes(app.typeLabel.toLowerCase());

                return (
                  <article
                    key={app.haId}
                    className={`appliance-tile ${app.isActive ? 'is-active' : ''} ${
                      app.operationState === 'Klar' ? 'is-finished' : ''
                    } ${!app.connected ? 'is-offline' : ''}`}
                  >
                    <div className="appliance-top">
                      <div className="appliance-id">
                        <span className={`appliance-icon ${app.isActive ? 'is-active' : ''}`}>
                          <ApplianceIcon type={app.type} />
                        </span>
                        <div className="appliance-titles">
                          <strong title={app.name}>{app.name}</strong>
                          {showSubType && <span className="appliance-type">{app.typeLabel}</span>}
                        </div>
                      </div>
                      <span className={`tone-tag ${tone}`}>
                        {!app.connected && <WifiOff size={10} />}
                        {app.operationState === 'Klar' && <CheckCircle2 size={10} />}
                        {app.operationState === 'Pausad' && <PauseCircle size={10} />}
                        {app.operationState}
                      </span>
                    </div>

                    {app.isActive ? (
                      <div className="appliance-active-body">
                        <div className="appliance-program">
                          {app.activeProgram || 'Program aktivt'}
                        </div>

                        {app.progressPercent != null && (
                          <div className="appliance-progress-wrap">
                            <div className="appliance-progress-track">
                              <div
                                className="appliance-progress-fill"
                                style={{ width: `${Math.max(4, Math.min(100, app.progressPercent))}%` }}
                              />
                            </div>
                            <span className="tabular">{app.progressPercent}%</span>
                          </div>
                        )}

                        <div className="appliance-meta-row">
                          {remText ? (
                            <span className="appliance-countdown tabular">
                              <Clock size={12} />
                              {remText}
                              {endClock ? ` · klart ${endClock}` : ''}
                            </span>
                          ) : (
                            <span className="appliance-countdown">
                              <Clock size={12} />
                              Pågår nu
                            </span>
                          )}
                        </div>

                        {app.estimatedCycleKwh != null && (
                          <div className="appliance-energy-line tabular">
                            <Zap size={11} />
                            <span>
                              ~{formatKwh(app.estimatedCycleKwh, 2)}
                              {app.estimatedCycleCostSek != null
                                ? ` · ~${formatSek(app.estimatedCycleCostSek, 1)}`
                                : ''}
                            </span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="appliance-idle-body">
                        {app.operationState === 'Klar' && app.activeProgram && (
                          <div className="appliance-idle-highlight">{app.activeProgram} klar</div>
                        )}

                        {app.runsToday > 0 ? (
                          <div className="appliance-idle-stat tabular">
                            Idag: ~{formatKwh(app.energyTodayKwh, 2)} ({app.runsToday} körn.)
                          </div>
                        ) : (
                          <div className="appliance-idle-stat">
                            {app.connected ? 'Inga körningar idag' : 'Ej ansluten till Wi-Fi'}
                          </div>
                        )}

                        {(app.doorState === 'Öppen' || app.remoteStartAllowed) && (
                          <div className="appliance-chips">
                            {app.doorState === 'Öppen' && (
                              <span className="appliance-mini-chip warn">Lucka öppen</span>
                            )}
                            {app.remoteStartAllowed && (
                              <span className="appliance-mini-chip">Fjärrstart redo</span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {recentRuns.length > 0 && (
            <div className="appliances-history">
              <div className="appliances-history-head">
                <span className="appliances-history-title">
                  <History size={12} />
                  Senaste avslutade körningar
                </span>
              </div>
              <div className="appliances-history-list">
                {recentRuns.slice(0, 4).map((run) => (
                  <div key={`${run.haId}-${run.startedAt}`} className="appliances-history-row">
                    <div className="appliances-history-left">
                      <strong>{run.applianceName}</strong>
                      {run.program && <span>· {run.program}</span>}
                      <span className="appliances-history-when">{formatRunWhen(run.startedAt)}</span>
                    </div>
                    <div className="appliances-history-right tabular">
                      <span>{formatDuration(run.durationMinutes)}</span>
                      <strong>
                        ~{formatKwh(run.estimatedKwh, 2)}
                        {run.estimatedCostSek != null
                          ? ` (~${formatSek(run.estimatedCostSek, 1)})`
                          : ''}
                      </strong>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="appliances-footnote">
            Energiförbrukning (kWh/kr) uppskattas utifrån programtyp, EnergyForecast och drifttid
            eftersom Home Connect API saknar inbyggd wattmätare.
          </div>
        </>
      )}
    </section>
  );
}
