import { AlertTriangle, Check, CheckCircle2, Eye, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  DashboardSnapshot,
  LiveMeasurement,
  NibeAutopilotConfig,
  NibeAutopilotStatus,
  PowerSample,
} from '../shared/types';
import { AppliancesCard } from './components/AppliancesCard';
import { CalendarCard } from './components/CalendarCard';
import {
  DEFAULT_WIDGET_LAYOUT,
  DashboardWidget,
  WIDGET_TITLES,
  type WidgetConfig,
  type WidgetId,
  type WidgetSpan,
} from './components/DashboardWidget';
import { EnergyStrategyCard } from './components/EnergyStrategyCard';
import { EvChargingCard } from './components/EvChargingCard';
import { Header } from './components/Header';
import { HistorySummaryCard } from './components/HistorySummaryCard';
import { LiveEnergyHubCard } from './components/LiveEnergyHubCard';
import { NibeCard } from './components/NibeCard';
import { PriceConsumptionChart } from './components/PriceConsumptionChart';
import { SettingsDrawer, type SolarSettings } from './components/SettingsDrawer';
import { SolarCard } from './components/SolarCard';
import { WeatherCard } from './components/WeatherCard';
import {
  aggregatePricesToHourly,
  findCheapestWindow,
  type PriceUnitMode,
} from './utils/format';

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function loadSavedLayout(): WidgetConfig[] {
  const saved = readStored<WidgetConfig[] | null>('he-dashboard-layout-v1', null);
  if (!Array.isArray(saved) || saved.length === 0) return DEFAULT_WIDGET_LAYOUT;
  const validIds = new Set(DEFAULT_WIDGET_LAYOUT.map((w) => w.id));
  const merged: WidgetConfig[] = [];
  const seen = new Set<WidgetId>();
  for (const item of saved) {
    if (item && validIds.has(item.id) && !seen.has(item.id)) {
      seen.add(item.id);
      merged.push({
        id: item.id,
        span: ([3, 4, 5, 6, 7, 8, 9, 12].includes(item.span) ? item.span : 12) as WidgetSpan,
        collapsed: Boolean(item.collapsed),
        hidden: Boolean(item.hidden),
      });
    }
  }
  for (const def of DEFAULT_WIDGET_LAYOUT) {
    if (!seen.has(def.id)) merged.push(def);
  }
  return merged;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [liveLatest, setLiveLatest] = useState<LiveMeasurement | null>(null);
  const [liveHistory, setLiveHistory] = useState<PowerSample[]>([]);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oauthNotice, setOauthNotice] = useState<{ tone: 'good' | 'warn'; text: string } | null>(
    null,
  );

  // Persisted tablet/browser preferences
  const [theme, setTheme] = useState<'dark' | 'light'>(() => readStored('he-theme', 'dark'));
  const [priceUnit, setPriceUnit] = useState<PriceUnitMode>(() =>
    readStored('he-price-unit', 'sek'),
  );
  const [plannerHours, setPlannerHours] = useState<number>(() =>
    readStored('he-planner-hours', 3),
  );
  const [viewResolution, setViewResolution] = useState<'QUARTER_HOURLY' | 'HOURLY'>(() =>
    readStored('he-chart-res', 'QUARTER_HOURLY'),
  );
  const [showTomorrow, setShowTomorrow] = useState<boolean>(() =>
    readStored('he-show-tomorrow', true),
  );
  const [fuseOverride, setFuseOverride] = useState<number | null>(() =>
    readStored('he-fuse-override', null),
  );
  const [solarOverride, setSolarOverride] = useState<SolarSettings | null>(() =>
    readStored('he-solar-override', null),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [layout, setLayout] = useState<WidgetConfig[]>(() => loadSavedLayout());
  const [editLayout, setEditLayout] = useState(false);
  const [draggingId, setDraggingId] = useState<WidgetId | null>(null);
  const [dragOverId, setDragOverId] = useState<WidgetId | null>(null);

  useEffect(() => {
    localStorage.setItem('he-dashboard-layout-v1', JSON.stringify(layout));
  }, [layout]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#0f1113' : '#f3f1ec');
    }
    localStorage.setItem('he-theme', JSON.stringify(theme));
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('he-price-unit', JSON.stringify(priceUnit));
  }, [priceUnit]);

  useEffect(() => {
    localStorage.setItem('he-planner-hours', JSON.stringify(plannerHours));
  }, [plannerHours]);

  useEffect(() => {
    localStorage.setItem('he-chart-res', JSON.stringify(viewResolution));
  }, [viewResolution]);

  useEffect(() => {
    localStorage.setItem('he-show-tomorrow', JSON.stringify(showTomorrow));
  }, [showTomorrow]);

  // Check OAuth callback query status once on mount (Tibber Data API & myUplink)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const oauth = params.get('oauth');
    const myuplink = params.get('myuplink');
    const homeconnect = params.get('homeconnect');
    const reason = params.get('reason');
    if (oauth === 'connected') {
      setOauthNotice({
        tone: 'good',
        text: 'Tibber Data API är nu kopplat! Elbil, laddbox och solceller hämtas automatiskt.',
      });
      window.history.replaceState({}, '', window.location.pathname);
    } else if (oauth === 'error') {
      setOauthNotice({
        tone: 'warn',
        text: `Kunde inte slutföra Tibber Data API-inloggningen${reason ? `: ${reason}` : '.'}`,
      });
      window.history.replaceState({}, '', window.location.pathname);
    } else if (myuplink === 'connected') {
      setOauthNotice({
        tone: 'good',
        text: 'myUplink API v2 är nu kopplat! Trådlös luftfuktighet och NIBE-inställningar hämtas.',
      });
      window.history.replaceState({}, '', window.location.pathname);
    } else if (myuplink === 'error') {
      setOauthNotice({
        tone: 'warn',
        text: `Kunde inte slutföra myUplink-inloggningen${reason ? `: ${reason}` : '.'}`,
      });
      window.history.replaceState({}, '', window.location.pathname);
    } else if (homeconnect === 'connected') {
      setOauthNotice({
        tone: 'good',
        text: 'Siemens Home Connect är nu kopplat! Dina vitvaror hämtas automatiskt.',
      });
      window.history.replaceState({}, '', window.location.pathname);
    } else if (homeconnect === 'error') {
      setOauthNotice({
        tone: 'warn',
        text: `Kunde inte slutföra Siemens Home Connect-inloggningen${reason ? `: ${reason}` : '.'}`,
      });
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  const fetchOverview = useCallback(
    async (force = false, nextSolar?: SolarSettings | null) => {
      if (force) setIsRefreshing(true);
      try {
        const params = new URLSearchParams();
        if (force) params.set('refresh', '1');
        const activeSolar = nextSolar !== undefined ? nextSolar : solarOverride;
        if (activeSolar) {
          params.set('kwp', String(activeSolar.kwp));
          params.set('tilt', String(activeSolar.tilt));
          params.set('azimuth', String(activeSolar.azimuth));
          if (activeSolar.lat) params.set('lat', String(activeSolar.lat));
          if (activeSolar.lon) params.set('lon', String(activeSolar.lon));
        }

        const qs = params.toString();
        const res = await fetch(`/api/overview${qs ? `?${qs}` : ''}`);
        if (!res.ok) {
          throw new Error(`Servern svarade med HTTP ${res.status}`);
        }
        const data = (await res.json()) as DashboardSnapshot;
        setSnapshot(data);
        setError(null);
        if (data.live.latest) {
          setLiveLatest(data.live.latest);
        }
        if (data.live.history.length > 0) {
          setLiveHistory(data.live.history);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Kunde inte hämta energidata');
      } finally {
        setLoading(false);
        setIsRefreshing(false);
      }
    },
    [solarOverride],
  );

  // Initial load + periodic refresh every 2 minutes
  useEffect(() => {
    fetchOverview(false);
    const id = setInterval(() => fetchOverview(false), 2 * 60 * 1000);
    return () => clearInterval(id);
  }, [fetchOverview]);

  // Subscribe to Server-Sent Events (/api/live) with automatic /api/live/latest fallback
  const currentMode = snapshot?.status.mode;
  useEffect(() => {
    if (!currentMode) return;
    let lastSseAt = 0;
    const es = new EventSource('/api/live');

    es.addEventListener('measurement', (evt) => {
      try {
        lastSseAt = Date.now();
        const m = JSON.parse((evt as MessageEvent).data) as LiveMeasurement;
        setLiveLatest(m);
        const netPower = Math.round(m.power - (m.powerProduction ?? 0));
        setLiveHistory((prev) => {
          const next = [...prev, { timestamp: m.timestamp, power: netPower }];
          return next.length > 90 ? next.slice(next.length - 90) : next;
        });
      } catch {
        // ignore malformed event
      }
    });

    const fallbackId = setInterval(async () => {
      if (Date.now() - lastSseAt < 8000) return;
      try {
        const res = await fetch('/api/live/latest');
        if (!res.ok) return;
        const payload = (await res.json()) as {
          latest: LiveMeasurement | null;
          history: PowerSample[];
        };
        if (payload.latest) {
          setLiveLatest(payload.latest);
        }
        if (payload.history?.length) {
          setLiveHistory(payload.history);
        }
      } catch {
        // ignore transient network errors
      }
    }, 4000);

    return () => {
      es.close();
      clearInterval(fallbackId);
    };
  }, [currentMode]);

  const handleSwitchMode = async (mode: 'live' | 'demo') => {
    await fetch('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    });
    setLiveHistory([]);
    setLiveLatest(null);
    await fetchOverview(true);
  };

  const handleDisconnectOauth = async () => {
    await fetch('/api/auth/tibber/disconnect', { method: 'POST' });
    await fetchOverview(true);
  };

  const handleDisconnectMyUplink = async () => {
    await fetch('/api/auth/myuplink/disconnect', { method: 'POST' });
    await fetchOverview(true);
  };

  const handleDisconnectHomeConnect = async () => {
    await fetch('/api/auth/homeconnect/disconnect', { method: 'POST' });
    await fetchOverview(true);
  };

  const handleUpdateAutopilot = async (patch: Partial<NibeAutopilotConfig>) => {
    const res = await fetch('/api/nibe/autopilot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const nextAutopilot = (await res.json()) as NibeAutopilotStatus;
      setSnapshot((prev) => (prev ? { ...prev, autopilot: nextAutopilot } : prev));
    }
  };

  const handleEvaluateAutopilot = async () => {
    const res = await fetch('/api/nibe/autopilot/evaluate', { method: 'POST' });
    if (res.ok) {
      const nextAutopilot = (await res.json()) as NibeAutopilotStatus;
      setSnapshot((prev) => (prev ? { ...prev, autopilot: nextAutopilot } : prev));
    }
  };

  // Compute cheapest contiguous window across today + tomorrow
  const cheapestWindow = useMemo(() => {
    if (!snapshot) return null;
    const allRaw = [...snapshot.prices.today, ...snapshot.prices.tomorrow];
    const isQuarter =
      snapshot.prices.resolution === 'QUARTER_HOURLY' && viewResolution === 'QUARTER_HOURLY';
    const series =
      snapshot.prices.resolution === 'QUARTER_HOURLY' && !isQuarter
        ? aggregatePricesToHourly(allRaw)
        : allRaw;

    return findCheapestWindow(
      series,
      plannerHours,
      isQuarter,
      snapshot.prices.current?.total ?? null,
    );
  }, [snapshot, plannerHours, viewResolution]);

  // Split Tibber Data API devices cleanly by role
  const { vehicles, chargers, inverters, otherDevices } = useMemo(() => {
    const devs = snapshot?.devices ?? [];
    return {
      vehicles: devs.filter((d) => d.category === 'vehicle'),
      chargers: devs.filter((d) => d.category === 'charger'),
      inverters: devs.filter((d) => d.category === 'inverter'),
      otherDevices: devs.filter(
        (d) =>
          d.category !== 'vehicle' &&
          d.category !== 'charger' &&
          d.category !== 'inverter' &&
          d.category !== 'heat_pump' &&
          d.category !== 'thermostat' &&
          d.category !== 'meter',
      ),
    };
  }, [snapshot?.devices]);

  if (loading || !snapshot) {
    return (
      <main className="app-shell">
        <div className="panel" style={{ padding: 36, alignItems: 'center', textAlign: 'center' }}>
          <h1 className="topbar-title">Hem — Energipanel</h1>
          <p style={{ color: 'var(--ink-secondary)', margin: 0 }}>
            {error ? `Fel vid anslutning: ${error}` : 'Laddar energidata från Tibber...'}
          </p>
        </div>
      </main>
    );
  }

  const effectiveFuse = fuseOverride ?? snapshot.home.mainFuseSize;
  const effectiveSolar: SolarSettings = solarOverride ?? {
    kwp: snapshot.solarForecast.kwp,
    tilt: snapshot.solarForecast.tilt,
    azimuth: snapshot.solarForecast.azimuth,
    lat: 0,
    lon: 0,
  };
  const activeLive = liveLatest ?? snapshot.live.latest;

  const visibleWidgets = layout.filter((w) => !w.hidden);
  const hiddenWidgets = layout.filter((w) => w.hidden);

  const reorderWidgets = (sourceId: WidgetId, targetId: WidgetId) => {
    if (sourceId === targetId) return;
    setLayout((prev) => {
      const fromIdx = prev.findIndex((w) => w.id === sourceId);
      const toIdx = prev.findIndex((w) => w.id === targetId);
      if (fromIdx === -1 || toIdx === -1) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  };

  const moveWidget = (id: WidgetId, dir: -1 | 1) => {
    const visIdx = visibleWidgets.findIndex((w) => w.id === id);
    const target = visibleWidgets[visIdx + dir];
    if (target) reorderWidgets(id, target.id);
  };

  const updateWidget = (id: WidgetId, patch: Partial<WidgetConfig>) => {
    setLayout((prev) => prev.map((w) => (w.id === id ? { ...w, ...patch } : w)));
  };

  const renderWidgetContent = (id: WidgetId) => {
    switch (id) {
      case 'live':
        return (
          <LiveEnergyHubCard
            latest={activeLive}
            history={liveHistory.length ? liveHistory : snapshot.live.history}
            hourlyConsumption={snapshot.consumption.hourly}
            mainFuseAmps={effectiveFuse}
            pulseConnected={snapshot.status.tibberPulseConnected}
            isDemo={snapshot.status.mode === 'demo'}
            nibe={snapshot.nibe}
            inverters={inverters}
            chargers={chargers}
            homeConnect={snapshot.homeConnect}
          />
        );
      case 'strategy':
        return (
          <EnergyStrategyCard
            strategy={snapshot.strategy}
            plannerHours={plannerHours}
            onChangePlannerHours={setPlannerHours}
            cheapestWindow={cheapestWindow}
            priceUnit={priceUnit}
          />
        );
      case 'price':
        return (
          <PriceConsumptionChart
            current={snapshot.prices.current}
            todayPrices={snapshot.prices.today}
            tomorrowPrices={snapshot.prices.tomorrow}
            nativeResolution={snapshot.prices.resolution}
            hourlyConsumption={snapshot.consumption.hourly}
            cheapestWindow={cheapestWindow}
            priceUnit={priceUnit}
            viewResolution={viewResolution}
            onChangeViewResolution={setViewResolution}
            showTomorrow={showTomorrow}
            onChangeShowTomorrow={setShowTomorrow}
          />
        );
      case 'nibe':
        return (
          <NibeCard
            nibe={snapshot.nibe}
            status={snapshot.status}
            currentPrice={snapshot.prices.current}
            autopilot={snapshot.autopilot}
            onUpdateAutopilot={handleUpdateAutopilot}
            onEvaluateAutopilot={handleEvaluateAutopilot}
            onRefresh={() => fetchOverview(true)}
          />
        );
      case 'solar':
        return (
          <SolarCard
            inverters={inverters}
            forecast={snapshot.solarForecast}
            latestLive={activeLive}
            monthProductionKwh={snapshot.consumption.monthProductionKwh}
            growattLocal={snapshot.growattLocal}
          />
        );
      case 'ev':
        return (
          <EvChargingCard
            vehicles={vehicles}
            chargers={chargers}
            otherDevices={otherDevices}
            status={snapshot.status}
            gridRewards={snapshot.gridRewards}
            cheapestWindow={cheapestWindow}
            priceUnit={priceUnit}
          />
        );
      case 'history':
        return (
          <HistorySummaryCard
            daily={snapshot.consumption.daily}
            monthly={snapshot.consumption.monthly}
            monthTotalKwh={snapshot.consumption.monthTotalKwh}
            monthTotalCost={snapshot.consumption.monthTotalCost}
            monthAvgUnitPrice={snapshot.consumption.monthAvgUnitPrice}
            priceUnit={priceUnit}
          />
        );
      case 'calendar':
        return (
          <CalendarCard
            calendar={snapshot.calendar}
            status={snapshot.status}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        );
      case 'weather':
        return <WeatherCard weather={snapshot.weather} />;
      case 'appliances':
        return (
          <AppliancesCard
            homeConnect={snapshot.homeConnect}
            status={snapshot.status}
            onOpenSettings={() => setSettingsOpen(true)}
          />
        );
    }
  };

  return (
    <main className="app-shell">
      <Header
        homeName={snapshot.home.name}
        address={snapshot.home.address}
        status={snapshot.status}
        theme={theme}
        isRefreshing={isRefreshing}
        editLayout={editLayout}
        hiddenCount={hiddenWidgets.length}
        onToggleEditLayout={() => setEditLayout((v) => !v)}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onRefresh={() => fetchOverview(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {editLayout && (
        <div className="layout-edit-bar" role="region" aria-label="Anpassa layout">
          <div className="layout-edit-info">
            <strong>Anpassa layout:</strong>
            <span>Dra kort (eller använd pilarna) · välj bredd (1/4, 1/3, 1/2, 2/3, 3/4, Hel) · minimera eller dölj.</span>
          </div>
          <div className="layout-edit-actions">
            <button
              type="button"
              className="icon-btn"
              onClick={() => setLayout(DEFAULT_WIDGET_LAYOUT)}
            >
              <RotateCcw size={14} />
              Återställ standard
            </button>
            <button
              type="button"
              className="icon-btn is-primary"
              onClick={() => setEditLayout(false)}
            >
              <Check size={14} />
              Klar
            </button>
          </div>
          {hiddenWidgets.length > 0 && (
            <div className="layout-hidden-strip">
              <span>Dolda kort (klicka för att visa igen):</span>
              {hiddenWidgets.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  className="icon-btn"
                  style={{ height: 28, padding: '0 9px', fontSize: '0.74rem' }}
                  onClick={() => updateWidget(w.id, { hidden: false })}
                >
                  <Eye size={12} />
                  {WIDGET_TITLES[w.id]}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {oauthNotice && (
        <div className={`banner ${oauthNotice.tone === 'good' ? 'is-good' : 'is-warn'}`}>
          <div className="banner-left">
            {oauthNotice.tone === 'good' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span>{oauthNotice.text}</span>
          </div>
          <button type="button" className="icon-btn" onClick={() => setOauthNotice(null)}>
            Stäng
          </button>
        </div>
      )}

      {snapshot.status.warnings.length > 0 && (
        <div className="banner is-warn">
          <div className="banner-left">
            <AlertTriangle size={16} />
            <span>{snapshot.status.warnings[0]}</span>
          </div>
          <button type="button" className="icon-btn" onClick={() => setSettingsOpen(true)}>
            Visa status
          </button>
        </div>
      )}

      {/* Dynamic 12-column draggable, resizable, minimizable, hideable dashboard grid */}
      <div className="dashboard-grid">
        {visibleWidgets.map((cfg, idx) => (
          <DashboardWidget
            key={cfg.id}
            cfg={cfg}
            editMode={editLayout}
            isDragging={draggingId === cfg.id}
            isDragOver={dragOverId === cfg.id && draggingId !== cfg.id}
            canMoveLeft={idx > 0}
            canMoveRight={idx < visibleWidgets.length - 1}
            onDragStart={() => setDraggingId(cfg.id)}
            onDragOver={(e) => {
              if (!editLayout) return;
              e.preventDefault();
              if (dragOverId !== cfg.id) setDragOverId(cfg.id);
            }}
            onDrop={(e) => {
              if (!editLayout) return;
              e.preventDefault();
              const src = (e.dataTransfer.getData('text/plain') || draggingId) as WidgetId | '';
              if (src) reorderWidgets(src, cfg.id);
              setDraggingId(null);
              setDragOverId(null);
            }}
            onDragEnd={() => {
              setDraggingId(null);
              setDragOverId(null);
            }}
            onMove={(dir) => moveWidget(cfg.id, dir)}
            onChangeSpan={(span) => updateWidget(cfg.id, { span })}
            onToggleCollapse={() => updateWidget(cfg.id, { collapsed: !cfg.collapsed })}
            onHide={() => updateWidget(cfg.id, { hidden: true })}
          >
            {renderWidgetContent(cfg.id)}
          </DashboardWidget>
        ))}
      </div>

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        status={snapshot.status}
        mainFuseAmps={effectiveFuse}
        onChangeMainFuseAmps={(val) => {
          setFuseOverride(val);
          localStorage.setItem('he-fuse-override', JSON.stringify(val));
        }}
        priceUnit={priceUnit}
        onChangePriceUnit={setPriceUnit}
        solarSettings={effectiveSolar}
        onChangeSolarSettings={(next) => {
          setSolarOverride(next);
          localStorage.setItem('he-solar-override', JSON.stringify(next));
          fetchOverview(true, next);
        }}
        onSwitchMode={handleSwitchMode}
        onDisconnectOauth={handleDisconnectOauth}
        onDisconnectMyUplink={handleDisconnectMyUplink}
        onDisconnectHomeConnect={handleDisconnectHomeConnect}
        onSettingsSaved={() => fetchOverview(true)}
      />
    </main>
  );
}
