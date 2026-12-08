import { AlertTriangle, CheckCircle2 } from 'lucide-react';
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
import { EnergyStrategyCard } from './components/EnergyStrategyCard';
import { EvChargingCard } from './components/EvChargingCard';
import { Header } from './components/Header';
import { HistorySummaryCard } from './components/HistorySummaryCard';
import { LiveEnergyHubCard } from './components/LiveEnergyHubCard';
import { NibeCard } from './components/NibeCard';
import { PriceConsumptionChart } from './components/PriceConsumptionChart';
import { SettingsDrawer, type SolarSettings } from './components/SettingsDrawer';
import { SolarCard } from './components/SolarCard';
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

  return (
    <main className="app-shell">
      <Header
        homeName={snapshot.home.name}
        address={snapshot.home.address}
        status={snapshot.status}
        theme={theme}
        isRefreshing={isRefreshing}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onRefresh={() => fetchOverview(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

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

      {/* Row 1: Unified Live Power + Energy Flow + Today Totals | Smart Strategy + Planner */}
      <div className="hero-two-grid">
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

        <EnergyStrategyCard
          strategy={snapshot.strategy}
          plannerHours={plannerHours}
          onChangePlannerHours={setPlannerHours}
          cheapestWindow={cheapestWindow}
          priceUnit={priceUnit}
        />
      </div>

      {/* Row 2: Unified Current Price + Interactive 15-min / Hourly Price & Consumption Chart */}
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

      {/* Row 4: Dedicated NIBE S735-4 (Settings/Elpatron/Autopilot/myUplink) + Dedicated Solar & Fjärås Forecast */}
      <div className="equal-grid">
        <NibeCard
          nibe={snapshot.nibe}
          status={snapshot.status}
          currentPrice={snapshot.prices.current}
          autopilot={snapshot.autopilot}
          onUpdateAutopilot={handleUpdateAutopilot}
          onEvaluateAutopilot={handleEvaluateAutopilot}
          onRefresh={() => fetchOverview(true)}
        />

        <SolarCard
          inverters={inverters}
          forecast={snapshot.solarForecast}
          latestLive={activeLive}
          monthProductionKwh={snapshot.consumption.monthProductionKwh}
          growattLocal={snapshot.growattLocal}
        />
      </div>

      {/* Row 5: Dedicated EV, Charger & Tibber Grid Rewards + 7-Day & Monthly History */}
      <div className="equal-grid">
        <EvChargingCard
          vehicles={vehicles}
          chargers={chargers}
          otherDevices={otherDevices}
          status={snapshot.status}
          gridRewards={snapshot.gridRewards}
          cheapestWindow={cheapestWindow}
          priceUnit={priceUnit}
        />

        <HistorySummaryCard
          daily={snapshot.consumption.daily}
          monthly={snapshot.consumption.monthly}
          monthTotalKwh={snapshot.consumption.monthTotalKwh}
          monthTotalCost={snapshot.consumption.monthTotalCost}
          monthAvgUnitPrice={snapshot.consumption.monthAvgUnitPrice}
          priceUnit={priceUnit}
        />
      </div>

      {/* Row 6: Family Calendar (Google iCal) & Siemens Home Connect Smart Appliances */}
      <CalendarCard
        calendar={snapshot.calendar}
        status={snapshot.status}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <AppliancesCard
        homeConnect={snapshot.homeConnect}
        status={snapshot.status}
        onOpenSettings={() => setSettingsOpen(true)}
      />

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
