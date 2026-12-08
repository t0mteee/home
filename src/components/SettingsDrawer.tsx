import {
  CheckCircle2,
  KeyRound,
  Link2,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Unlink,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type {
  IntegrationStatus,
  SecretSource,
  UiSettingsPayload,
  UiSettingsUpdate,
} from '../../shared/types';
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
  onDisconnectHomeConnect: () => void;
  onSettingsSaved: () => void;
}

type DrawerTab = 'general' | 'keys';

function SecretBadge({
  source,
  onRevert,
}: {
  source?: SecretSource;
  onRevert?: () => void;
}) {
  if (!source || source === 'none') return null;
  if (source === 'settings') {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <em className="saved-pill">Sparad i panel</em>
        {onRevert && (
          <button
            type="button"
            className="revert-link"
            onClick={onRevert}
            title="Ta bort sparad överskrivning och fall tillbaka på .env.local"
          >
            <RotateCcw size={11} />
            Återställ
          </button>
        )}
      </span>
    );
  }
  return <em className="saved-pill">Från .env.local</em>;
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
  onDisconnectHomeConnect,
  onSettingsSaved,
}: SettingsDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>('general');
  const [serverSettings, setServerSettings] = useState<UiSettingsPayload | null>(null);
  const [systemStatus, setSystemStatus] = useState<{
    autoDeployActive: boolean;
    commit: string;
    updating: boolean;
    lastStatus: string;
  } | null>(null);
  const [updateMsg, setUpdateMsg] = useState<string | null>(null);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [savingKeys, setSavingKeys] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ tone: 'good' | 'warn'; text: string } | null>(
    null,
  );

  // Editable form fields (write-only secrets start empty so existing ones are preserved unless typed)
  const [tibberAccessToken, setTibberAccessToken] = useState('');
  const [tibberHomeId, setTibberHomeId] = useState('');
  const [tibberClientId, setTibberClientId] = useState('');
  const [tibberClientSecret, setTibberClientSecret] = useState('');
  const [tibberRedirectUri, setTibberRedirectUri] = useState('');
  const [tibberAppEmail, setTibberAppEmail] = useState('');
  const [tibberAppPassword, setTibberAppPassword] = useState('');
  const [nibeModbusHost, setNibeModbusHost] = useState('');
  const [nibeModbusPort, setNibeModbusPort] = useState('502');
  const [nibeStartAdditionDm, setNibeStartAdditionDm] = useState('');
  const [myUplinkClientId, setMyUplinkClientId] = useState('');
  const [myUplinkClientSecret, setMyUplinkClientSecret] = useState('');
  const [myUplinkRedirectUri, setMyUplinkRedirectUri] = useState('');
  const [homeConnectClientId, setHomeConnectClientId] = useState('');
  const [homeConnectClientSecret, setHomeConnectClientSecret] = useState('');
  const [homeConnectRedirectUri, setHomeConnectRedirectUri] = useState('');
  const [homeConnectManualInput, setHomeConnectManualInput] = useState('');
  const [exchangingHc, setExchangingHc] = useState(false);
  const [calendarIcsUrl, setCalendarIcsUrl] = useState('');
  const [solarLocationLabel, setSolarLocationLabel] = useState('Fjärås');
  const [solarLat, setSolarLat] = useState('57.4591');
  const [solarLon, setSolarLon] = useState('12.1751');
  const [growattGrottUrl, setGrowattGrottUrl] = useState('');

  useEffect(() => {
    if (!open) return;
    setLoadingKeys(true);
    setSaveFeedback(null);
    setUpdateMsg(null);
    fetch('/api/system/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((st) => {
        if (st) setSystemStatus(st);
      })
      .catch(() => {});
    fetch('/api/settings')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((data: UiSettingsPayload) => {
        setServerSettings(data);
        setTibberHomeId(data.tibberHomeId);
        setTibberClientId(data.tibberClientId);
        setTibberRedirectUri(data.tibberRedirectUri);
        setTibberAppEmail(data.tibberAppEmail);
        setNibeModbusHost(data.nibeModbusHost);
        setNibeModbusPort(String(data.nibeModbusPort));
        setNibeStartAdditionDm(data.nibeStartAdditionDm != null ? String(data.nibeStartAdditionDm) : '');
        setMyUplinkClientId(data.myUplinkClientId);
        setMyUplinkRedirectUri(data.myUplinkRedirectUri);
        setHomeConnectClientId(data.homeConnectClientId);
        setHomeConnectRedirectUri(data.homeConnectRedirectUri);
        setSolarLocationLabel(data.solarLocationLabel);
        setSolarLat(String(data.solarLat));
        setSolarLon(String(data.solarLon));
        setGrowattGrottUrl(data.growattGrottUrl);
        setTibberAccessToken('');
        setTibberClientSecret('');
        setTibberAppPassword('');
        setMyUplinkClientSecret('');
        setHomeConnectClientSecret('');
        setCalendarIcsUrl('');
      })
      .catch(() => {
        // non-fatal
      })
      .finally(() => setLoadingKeys(false));
  }, [open]);

  if (!open) return null;

  const persistUpdate = async (payload: UiSettingsUpdate, successMsg: string) => {
    setSavingKeys(true);
    setSaveFeedback(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as {
        ok: boolean;
        settings?: UiSettingsPayload;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setSaveFeedback({ tone: 'warn', text: json.error || 'Kunde inte spara inställningar.' });
      } else {
        if (json.settings) setServerSettings(json.settings);
        setTibberAccessToken('');
        setTibberClientSecret('');
        setTibberAppPassword('');
        setMyUplinkClientSecret('');
        setHomeConnectClientSecret('');
        setCalendarIcsUrl('');
        setSaveFeedback({ tone: 'good', text: successMsg });
        onSettingsSaved();
      }
    } catch {
      setSaveFeedback({ tone: 'warn', text: 'Nätverksfel vid sparning.' });
    } finally {
      setSavingKeys(false);
    }
  };

  const handleSaveKeys = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload: UiSettingsUpdate = {
      tibberHomeId,
      tibberClientId,
      tibberRedirectUri,
      tibberAppEmail,
      nibeModbusHost,
      nibeModbusPort: Number(nibeModbusPort) || 502,
      nibeStartAdditionDm: nibeStartAdditionDm.trim() ? Math.round(Number(nibeStartAdditionDm)) : null,
      myUplinkClientId,
      myUplinkRedirectUri,
      homeConnectClientId,
      homeConnectRedirectUri,
      solarLocationLabel: solarLocationLabel.trim() || 'Fjärås',
      solarLat: Number(solarLat) || 57.4591,
      solarLon: Number(solarLon) || 12.1751,
      growattGrottUrl,
    };

    if (tibberAccessToken.trim()) payload.tibberAccessToken = tibberAccessToken.trim();
    if (tibberClientSecret.trim()) payload.tibberClientSecret = tibberClientSecret.trim();
    if (tibberAppPassword.trim()) payload.tibberAppPassword = tibberAppPassword.trim();
    if (myUplinkClientSecret.trim()) payload.myUplinkClientSecret = myUplinkClientSecret.trim();
    if (homeConnectClientSecret.trim()) {
      payload.homeConnectClientSecret = homeConnectClientSecret.trim();
    }
    if (calendarIcsUrl.trim()) payload.calendarIcsUrl = calendarIcsUrl.trim();

    await persistUpdate(
      payload,
      'Sparat i .data/settings.json och aktiverat direkt — ingen omstart krävs!',
    );
  };

  const handleRevertSecret = async (
    key:
      | 'tibberAccessToken'
      | 'tibberClientSecret'
      | 'tibberAppPassword'
      | 'myUplinkClientSecret'
      | 'homeConnectClientSecret'
      | 'calendarIcsUrl',
    label: string,
  ) => {
    await persistUpdate(
      { [key]: null },
      `${label} återställd (använder nu värdet i .env.local om det finns).`,
    );
  };

  return (
    <div
      className="drawer-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Inställningar"
    >
      <div className="drawer drawer-wide" onClick={(e) => e.stopPropagation()}>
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

        <div className="segmented drawer-tabs" role="tablist" aria-label="Inställningsflikar">
          <button
            id="tab-settings-general"
            type="button"
            role="tab"
            aria-selected={tab === 'general'}
            className={tab === 'general' ? 'active' : ''}
            onClick={() => setTab('general')}
          >
            <SlidersHorizontal size={13} />
            Visning &amp; status
          </button>
          <button
            id="tab-settings-keys"
            type="button"
            role="tab"
            aria-selected={tab === 'keys'}
            className={tab === 'keys' ? 'active' : ''}
            onClick={() => setTab('keys')}
          >
            <KeyRound size={13} />
            API-nycklar &amp; konton
          </button>
        </div>

        {tab === 'general' && (
          <>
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
                  <button type="button" className="icon-btn" onClick={() => setTab('keys')}>
                    Konfigurera
                  </button>
                )}
              </div>

              <div className="integration-row">
                <span>Tibber Grid Rewards (App-API)</span>
                {status.tibberAppConnected ? (
                  <span className="tone-tag good">Ansluten</span>
                ) : (
                  <button type="button" className="icon-btn" onClick={() => setTab('keys')}>
                    {status.tibberAppConfigured ? 'Ändra login' : 'Konfigurera'}
                  </button>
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
                  <button type="button" className="icon-btn" onClick={() => setTab('keys')}>
                    Konfigurera
                  </button>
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

              <div className="integration-row">
                <span>Siemens Home Connect (vitvaror)</span>
                {status.homeConnectConnected ? (
                  <button type="button" className="icon-btn" onClick={onDisconnectHomeConnect}>
                    <Unlink size={14} />
                    Koppla från
                  </button>
                ) : status.homeConnectConfigured ? (
                  <a
                    id="btn-homeconnect-login"
                    href="/api/auth/homeconnect/login"
                    className="icon-btn is-primary"
                    style={{ textDecoration: 'none' }}
                  >
                    <Link2 size={14} />
                    Logga in
                  </a>
                ) : (
                  <button type="button" className="icon-btn" onClick={() => setTab('keys')}>
                    Konfigurera
                  </button>
                )}
              </div>

              <div className="integration-row">
                <span>Familjekalender (Google iCal)</span>
                <span className={`tone-tag ${status.calendarConnected ? 'good' : 'neutral'}`}>
                  {status.calendarConnected
                    ? 'Ansluten'
                    : status.calendarConfigured
                      ? 'Fel på länk'
                      : 'Valfri'}
                </span>
              </div>
            </div>

            <div className="drawer-section">
              <h3>System &amp; auto-uppdatering</h3>
              <div className="integration-row">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span>
                    Auto-synk GitHub{' '}
                    {systemStatus?.commit && systemStatus.commit !== 'okänd'
                      ? `(${systemStatus.commit})`
                      : ''}
                  </span>
                  {systemStatus?.lastStatus && (
                    <span className="device-meta">{systemStatus.lastStatus}</span>
                  )}
                </div>
                <span
                  className={`tone-tag ${systemStatus?.autoDeployActive ? 'good' : 'neutral'}`}
                >
                  {systemStatus?.updating
                    ? 'Uppdaterar…'
                    : systemStatus?.autoDeployActive
                      ? 'Aktiv (20s)'
                      : 'Manuell'}
                </span>
              </div>

              {systemStatus?.autoDeployActive && (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: '100%', justifyContent: 'center' }}
                  onClick={async () => {
                    setUpdateMsg('Söker efter uppdatering…');
                    try {
                      const res = await fetch('/api/system/update', { method: 'POST' });
                      const json = (await res.json()) as { message?: string; error?: string };
                      setUpdateMsg(json.message || json.error || 'Begäran skickad.');
                      setTimeout(() => window.location.reload(), 6500);
                    } catch {
                      setUpdateMsg('Kunde inte kontakta servern.');
                    }
                  }}
                >
                  <RefreshCw size={14} />
                  Sök &amp; installera uppdatering nu
                </button>
              )}

              {updateMsg && (
                <div className="inline-note good">
                  <span>{updateMsg}</span>
                </div>
              )}
            </div>
          </>
        )}

        {tab === 'keys' && (
          <form className="keys-form" autoComplete="off" onSubmit={handleSaveKeys}>
            <div className="subtle-hint" style={{ marginTop: -4 }}>
              <span>
                Sparade värden lagras lokalt i <code>.data/settings.json</code>. Lämna ett fält tomt
                för att behålla värdet i <code>.env.local</code> — fälten använder inte
                webbläsarens lösenords-autofyll så nycklar inte skrivs över av misstag.
              </span>
            </div>

            {saveFeedback && (
              <div className={`inline-note ${saveFeedback.tone}`}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {saveFeedback.tone === 'good' && <CheckCircle2 size={14} />}
                  {saveFeedback.text}
                </span>
              </div>
            )}

            <div className="drawer-section">
              <h3>Familjekalender (Google Kalender · iCal)</h3>
              <div className="subtle-hint" style={{ marginTop: -2 }}>
                <span>
                  I Google Kalender (webben) → Inställningar → välj er familjekalender → kopiera{' '}
                  <strong>Hemlig adress i iCal-format</strong> (slutar på <code>basic.ics</code>).
                </span>
              </div>
              <label className="stack-field">
                <span>
                  Hemlig iCal-adress (.ics)
                  <SecretBadge
                    source={serverSettings?.calendarIcsUrlSource}
                    onRevert={() => handleRevertSecret('calendarIcsUrl', 'Familjekalender (.ics)')}
                  />
                </span>
                <input
                  id="input-calendar-ics"
                  className="field-input-full masked-secret"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder={
                    serverSettings?.hasCalendarIcsUrl
                      ? 'Sparad (lämna tomt för att behålla)'
                      : 'https://calendar.google.com/calendar/ical/.../basic.ics'
                  }
                  value={calendarIcsUrl}
                  onChange={(e) => setCalendarIcsUrl(e.target.value)}
                />
              </label>
            </div>

            <div className="drawer-section">
              <h3>Siemens Home Connect (spis, ugn, disk, tvätt &amp; tork)</h3>
              <div className="subtle-hint" style={{ marginTop: -2 }}>
                <span>
                  Skapa gratis utvecklarapp på <code>developer.home-connect.com</code> → Applications
                  → Register Application (OAuth Flow: <code>Authorization Code Grant Flow</code>).
                </span>
              </div>
              <label className="stack-field">
                <span>Home Connect Client ID</span>
                <input
                  id="input-homeconnect-id"
                  className="field-input-full"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  placeholder="Klistra in Client ID"
                  value={homeConnectClientId}
                  onChange={(e) => setHomeConnectClientId(e.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>
                  Home Connect Client Secret
                  <SecretBadge
                    source={serverSettings?.homeConnectClientSecretSource}
                    onRevert={() =>
                      handleRevertSecret('homeConnectClientSecret', 'Home Connect Client Secret')
                    }
                  />
                </span>
                <input
                  id="input-homeconnect-secret"
                  className="field-input-full masked-secret"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder={
                    serverSettings?.hasHomeConnectClientSecret
                      ? 'Sparad (lämna tomt för att behålla)'
                      : 'Klistra in Client Secret'
                  }
                  value={homeConnectClientSecret}
                  onChange={(e) => setHomeConnectClientSecret(e.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>Home Connect Redirect URI</span>
                <input
                  id="input-homeconnect-redirect"
                  className="field-input-full"
                  type="text"
                  autoComplete="off"
                  value={homeConnectRedirectUri}
                  onChange={(e) => setHomeConnectRedirectUri(e.target.value)}
                />
              </label>
              {status.homeConnectConnected ? (
                <button
                  type="button"
                  className="icon-btn"
                  style={{ justifyContent: 'center' }}
                  onClick={onDisconnectHomeConnect}
                >
                  <Unlink size={14} />
                  Koppla från Siemens Home Connect
                </button>
              ) : (
                (status.homeConnectConfigured ||
                  (homeConnectClientId.trim() &&
                    (homeConnectClientSecret.trim() || serverSettings?.hasHomeConnectClientSecret))) && (
                  <>
                    <button
                      type="button"
                      className="icon-btn is-primary"
                      style={{ justifyContent: 'center' }}
                      disabled={savingKeys}
                      onClick={async () => {
                        const patch: UiSettingsUpdate = {
                          homeConnectClientId,
                          homeConnectRedirectUri,
                        };
                        if (homeConnectClientSecret.trim()) {
                          patch.homeConnectClientSecret = homeConnectClientSecret.trim();
                        }
                        setSavingKeys(true);
                        setSaveFeedback(null);
                        try {
                          const res = await fetch('/api/settings', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(patch),
                          });
                          if (!res.ok) {
                            setSaveFeedback({
                              tone: 'warn',
                              text: 'Kunde inte spara Home Connect-inställningar före inloggning.',
                            });
                            return;
                          }
                          if (!homeConnectRedirectUri.includes('/api/auth/homeconnect/callback')) {
                            window.open('/api/auth/homeconnect/login', '_blank');
                          } else {
                            window.location.href = '/api/auth/homeconnect/login';
                          }
                        } catch {
                          setSaveFeedback({ tone: 'warn', text: 'Nätverksfel vid sparning.' });
                        } finally {
                          setSavingKeys(false);
                        }
                      }}
                    >
                      <Link2 size={14} />
                      Spara &amp; koppla Siemens Home Connect
                    </button>

                    <div className="subtle-hint" style={{ marginTop: 4 }}>
                      <span>
                        Tips: Använder du <code>https://my.home-assistant.io/redirect/oauth</code>?
                        Klistra in hela adressen du hamnar på efter inloggning (innehåller{' '}
                        <code>?code=...</code>) nedan så kopplas kontot direkt:
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="field-input-full"
                        type="text"
                        autoComplete="off"
                        placeholder="https://my.home-assistant.io/redirect/oauth?code=..."
                        value={homeConnectManualInput}
                        onChange={(e) => setHomeConnectManualInput(e.target.value)}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ whiteSpace: 'nowrap' }}
                        disabled={exchangingHc || !homeConnectManualInput.trim()}
                        onClick={async () => {
                          setExchangingHc(true);
                          setSaveFeedback(null);
                          try {
                            // Make sure current redirectUri is saved first so token exchange matches
                            const patch: UiSettingsUpdate = {
                              homeConnectClientId,
                              homeConnectRedirectUri,
                            };
                            if (homeConnectClientSecret.trim()) {
                              patch.homeConnectClientSecret = homeConnectClientSecret.trim();
                            }
                            await fetch('/api/settings', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify(patch),
                            });
                            const res = await fetch('/api/auth/homeconnect/exchange', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ input: homeConnectManualInput }),
                            });
                            const json = (await res.json()) as { ok?: boolean; error?: string };
                            if (!res.ok || !json.ok) {
                              setSaveFeedback({
                                tone: 'warn',
                                text: json.error || 'Kunde inte slutföra kopplingen.',
                              });
                            } else {
                              setHomeConnectManualInput('');
                              setSaveFeedback({
                                tone: 'good',
                                text: 'Siemens Home Connect är nu kopplat! Vitvaror hämtas.',
                              });
                              onSettingsSaved();
                            }
                          } catch {
                            setSaveFeedback({ tone: 'warn', text: 'Nätverksfel.' });
                          } finally {
                            setExchangingHc(false);
                          }
                        }}
                      >
                        {exchangingHc ? 'Kopplar…' : 'Slutför'}
                      </button>
                    </div>
                  </>
                )
              )}
            </div>

            <div className="drawer-section">
              <h3>Tibber Grid Rewards (App-inloggning)</h3>
              <label className="stack-field">
                <span>Tibber App E-post</span>
                <input
                  id="input-tibber-app-email"
                  className="field-input-full"
                  type="text"
                  inputMode="email"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder="din@epost.se"
                  value={tibberAppEmail}
                  onChange={(e) => setTibberAppEmail(e.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>
                  Tibber App Lösenord
                  <SecretBadge
                    source={serverSettings?.tibberAppPasswordSource}
                    onRevert={() => handleRevertSecret('tibberAppPassword', 'Tibber App Lösenord')}
                  />
                </span>
                <input
                  id="input-tibber-app-password"
                  className="field-input-full masked-secret"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder={
                    serverSettings?.hasTibberAppPassword
                      ? 'Sparat (lämna tomt för att behålla)'
                      : 'Lösenord till Tibber-appen'
                  }
                  value={tibberAppPassword}
                  onChange={(e) => setTibberAppPassword(e.target.value)}
                />
              </label>
            </div>

            <div className="drawer-section">
              <h3>myUplink API v2 (NIBE fukt &amp; elpatron)</h3>
              <label className="stack-field">
                <span>myUplink Client ID (från dev.myuplink.com)</span>
                <input
                  id="input-myuplink-id"
                  className="field-input-full"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  placeholder="Klistra in Client ID"
                  value={myUplinkClientId}
                  onChange={(e) => setMyUplinkClientId(e.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>
                  myUplink Client Secret
                  <SecretBadge
                    source={serverSettings?.myUplinkClientSecretSource}
                    onRevert={() =>
                      handleRevertSecret('myUplinkClientSecret', 'myUplink Client Secret')
                    }
                  />
                </span>
                <input
                  id="input-myuplink-secret"
                  className="field-input-full masked-secret"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder={
                    serverSettings?.hasMyUplinkClientSecret
                      ? 'Sparad (lämna tomt för att behålla)'
                      : 'Klistra in Client Secret'
                  }
                  value={myUplinkClientSecret}
                  onChange={(e) => setMyUplinkClientSecret(e.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>myUplink Callback / Redirect URI</span>
                <input
                  className="field-input-full"
                  type="text"
                  autoComplete="off"
                  value={myUplinkRedirectUri}
                  onChange={(e) => setMyUplinkRedirectUri(e.target.value)}
                />
              </label>
              {status.myUplinkConfigured && !status.myUplinkConnected && (
                <a
                  href="/api/auth/myuplink/login"
                  className="icon-btn is-primary"
                  style={{ textDecoration: 'none', justifyContent: 'center' }}
                >
                  <Link2 size={14} />
                  Logga in och koppla myUplink nu
                </a>
              )}
            </div>

            <div className="drawer-section">
              <h3>NIBE S735-4 (Lokal Modbus TCP)</h3>
              <div className="two-col-fields">
                <label className="stack-field">
                  <span>NIBE IP-adress</span>
                  <input
                    id="input-nibe-host"
                    className="field-input-full"
                    type="text"
                    autoComplete="off"
                    placeholder="192.168.1.xxx"
                    value={nibeModbusHost}
                    onChange={(e) => setNibeModbusHost(e.target.value)}
                  />
                </label>
                <label className="stack-field">
                  <span>Port</span>
                  <input
                    className="field-input-full"
                    type="number"
                    value={nibeModbusPort}
                    onChange={(e) => setNibeModbusPort(e.target.value)}
                  />
                </label>
              </div>
              <label className="stack-field">
                <span>Start tillsats / elpatron (GM, valfritt)</span>
                <input
                  className="field-input-full"
                  type="number"
                  placeholder="-700 (standard om myUplink ej skickar)"
                  value={nibeStartAdditionDm}
                  onChange={(e) => setNibeStartAdditionDm(e.target.value)}
                />
              </label>
            </div>

            <div className="drawer-section">
              <h3>Tibber GraphQL &amp; Data API</h3>
              <label className="stack-field">
                <span>
                  Tibber Personal Access Token
                  <SecretBadge
                    source={serverSettings?.tibberAccessTokenSource}
                    onRevert={() =>
                      handleRevertSecret('tibberAccessToken', 'Tibber Personal Access Token')
                    }
                  />
                </span>
                <input
                  id="input-tibber-token"
                  className="field-input-full masked-secret"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder={
                    serverSettings?.hasTibberAccessToken
                      ? 'Sparad (lämna tomt för att behålla)'
                      : 'Klistra in Tibber Access Token'
                  }
                  value={tibberAccessToken}
                  onChange={(e) => setTibberAccessToken(e.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>Tibber Home ID (valfritt)</span>
                <input
                  className="field-input-full"
                  type="text"
                  autoComplete="off"
                  placeholder="Lämnas tomt om du har 1 hem"
                  value={tibberHomeId}
                  onChange={(e) => setTibberHomeId(e.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>Tibber Data API Client ID</span>
                <input
                  className="field-input-full"
                  type="text"
                  autoComplete="off"
                  value={tibberClientId}
                  onChange={(e) => setTibberClientId(e.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>
                  Tibber Data API Client Secret
                  <SecretBadge
                    source={serverSettings?.tibberClientSecretSource}
                    onRevert={() =>
                      handleRevertSecret('tibberClientSecret', 'Tibber Data API Client Secret')
                    }
                  />
                </span>
                <input
                  className="field-input-full masked-secret"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder={
                    serverSettings?.hasTibberClientSecret
                      ? 'Sparad (lämna tomt för att behålla)'
                      : 'Client Secret'
                  }
                  value={tibberClientSecret}
                  onChange={(e) => setTibberClientSecret(e.target.value)}
                />
              </label>
              <label className="stack-field">
                <span>Tibber Redirect URI</span>
                <input
                  className="field-input-full"
                  type="text"
                  autoComplete="off"
                  value={tibberRedirectUri}
                  onChange={(e) => setTibberRedirectUri(e.target.value)}
                />
              </label>
            </div>

            <div className="drawer-section">
              <h3>Plats (Solprognos) &amp; Growatt ShineWiFi</h3>
              <label className="stack-field">
                <span>Platsnamn</span>
                <input
                  className="field-input-full"
                  type="text"
                  value={solarLocationLabel}
                  onChange={(e) => setSolarLocationLabel(e.target.value)}
                />
              </label>
              <div className="two-col-fields">
                <label className="stack-field">
                  <span>Latitud</span>
                  <input
                    className="field-input-full"
                    type="number"
                    step="0.0001"
                    value={solarLat}
                    onChange={(e) => setSolarLat(e.target.value)}
                  />
                </label>
                <label className="stack-field">
                  <span>Longitud</span>
                  <input
                    className="field-input-full"
                    type="number"
                    step="0.0001"
                    value={solarLon}
                    onChange={(e) => setSolarLon(e.target.value)}
                  />
                </label>
              </div>
              <label className="stack-field">
                <span>Grott URL (valfritt, för lokal ShineWiFi)</span>
                <input
                  className="field-input-full"
                  type="text"
                  autoComplete="off"
                  placeholder="t.ex. http://192.168.1.29:5782"
                  value={growattGrottUrl}
                  onChange={(e) => setGrowattGrottUrl(e.target.value)}
                />
              </label>
            </div>

            <div className="drawer-save-bar">
              <button
                id="btn-save-keys"
                type="submit"
                className="icon-btn is-primary"
                style={{ width: '100%', justifyContent: 'center', height: 40 }}
                disabled={savingKeys || loadingKeys || !serverSettings}
              >
                <Save size={15} />
                {savingKeys ? 'Sparar…' : 'Spara & tillämpa direkt'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
