import {
  Check,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Moon,
  RefreshCw,
  SlidersHorizontal,
  Sun,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { IntegrationStatus, SmhiWeatherOverview } from '../../shared/types';
import {
  WeatherSymbolIcon,
  compassDirection,
  formatSignedTemp,
  shortConditionLabel,
} from './weatherUtils';

interface HeaderProps {
  homeName: string;
  address: string;
  status: IntegrationStatus;
  weather?: SmhiWeatherOverview;
  theme: 'dark' | 'light';
  isRefreshing: boolean;
  editLayout: boolean;
  hiddenCount: number;
  onToggleEditLayout: () => void;
  onToggleTheme: () => void;
  onRefresh: () => void;
  onOpenSettings: () => void;
}

function deduplicateSubtitle(homeName: string, address: string): string {
  const cleanName = homeName.trim();
  const cleanAddr = address.trim();
  if (!cleanAddr) return '';
  if (!cleanName) return cleanAddr;
  const lowerName = cleanName.toLowerCase();
  const lowerAddr = cleanAddr.toLowerCase();
  if (lowerAddr === lowerName) return '';
  if (lowerAddr.startsWith(lowerName)) {
    const remainder = cleanAddr.slice(cleanName.length).replace(/^[\s,·–-]+/, '').trim();
    return remainder;
  }
  return cleanAddr;
}

export function Header({
  homeName,
  address,
  status,
  weather,
  theme,
  isRefreshing,
  editLayout,
  hiddenCount,
  onToggleEditLayout,
  onToggleTheme,
  onRefresh,
  onOpenSettings,
}: HeaderProps) {
  const [now, setNow] = useState(() => new Date());
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be unsupported on iOS Safari
    }
  };

  const timeStr = now.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  const dateStr = now.toLocaleDateString('sv-SE', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  });

  const isDemo = status.mode === 'demo';
  const subtitle = deduplicateSubtitle(homeName, address);
  const currentWx = weather?.connected ? weather.current : null;
  const windDir = compassDirection(currentWx?.windDirDeg ?? null);

  return (
    <header className="topbar">
      <div className="topbar-brand">
        <h1 className="topbar-title">{homeName}</h1>
        {subtitle && <span className="topbar-subtitle">{subtitle}</span>}
      </div>

      <div className="topbar-right">
        {isDemo && (
          <div className="status-strip">
            <span id="connection-status-chip" className="status-chip is-demo">
              <span className="status-dot" />
              Demoläge
            </span>
          </div>
        )}

        {currentWx && (
          <div
            className="topbar-weather"
            aria-label="Aktuellt väder från SMHI"
            title={`SMHI · ${weather?.locationLabel || ''} · ${currentWx.symbolText}, ${formatSignedTemp(
              currentWx.tempC,
            )}${
              currentWx.windMs != null
                ? `, vind ${currentWx.windMs.toFixed(1).replace('.', ',')} m/s${
                    windDir ? ` ${windDir}` : ''
                  }${currentWx.gustMs != null ? ` (byar ${currentWx.gustMs.toFixed(0)} m/s)` : ''}`
                : ''
            }${currentWx.humidityPct != null ? `, ${currentWx.humidityPct} % RF` : ''}`}
          >
            <WeatherSymbolIcon code={currentWx.symbolCode} size={17} />
            <span className="topbar-wx-temp mono">{formatSignedTemp(currentWx.tempC)}</span>
            <span className="topbar-wx-desc">{shortConditionLabel(currentWx.symbolText)}</span>
            {currentWx.windMs != null && (
              <span className="topbar-wx-wind mono">
                {currentWx.windMs.toFixed(1).replace('.', ',')} m/s{windDir ? ` ${windDir}` : ''}
              </span>
            )}
          </div>
        )}

        <div className="clock-block" aria-label="Aktuell tid">
          <span className="clock-time">{timeStr}</span>
          <span className="clock-date">{dateStr}</span>
        </div>

        <button
          id="btn-refresh"
          type="button"
          className="icon-btn"
          onClick={onRefresh}
          title="Uppdatera data"
          aria-label="Uppdatera data"
        >
          <RefreshCw size={15} className={isRefreshing ? 'spin' : ''} />
        </button>

        <button
          id="btn-theme-toggle"
          type="button"
          className="icon-btn"
          onClick={onToggleTheme}
          title={theme === 'dark' ? 'Byt till ljust tema' : 'Byt till mörkt tema'}
          aria-label="Byt tema"
        >
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>

        <button
          id="btn-fullscreen"
          type="button"
          className="icon-btn"
          onClick={toggleFullscreen}
          title="Helskärm / Väggläge"
          aria-label="Helskärm"
        >
          {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>

        <button
          id="btn-edit-layout"
          type="button"
          className={`icon-btn ${editLayout ? 'is-primary' : ''}`}
          onClick={onToggleEditLayout}
          title="Flytta, ändra storlek, minimera eller dölj kort"
        >
          {editLayout ? <Check size={15} /> : <LayoutGrid size={15} />}
          <span>
            {editLayout ? 'Klar' : hiddenCount > 0 ? `Anpassa (${hiddenCount} dolda)` : 'Anpassa'}
          </span>
        </button>

        <button
          id="btn-open-settings"
          type="button"
          className="icon-btn"
          onClick={onOpenSettings}
          title="Inställningar och kopplingar"
        >
          <SlidersHorizontal size={15} />
          <span>Inställningar</span>
        </button>
      </div>
    </header>
  );
}
