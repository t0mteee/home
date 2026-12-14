import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NibeEnergyCounters, NibeRoomSensor } from '../shared/types.js';
import type { AppConfig } from './config.js';
import { HOT_WATER_DEMAND_LABELS } from './nibeModbus.js';

const MYUPLINK_AUTH_URL = 'https://api.myuplink.com/oauth/authorize';
const MYUPLINK_TOKEN_URL = 'https://api.myuplink.com/oauth/token';
const MYUPLINK_API_BASE = 'https://api.myuplink.com';

interface MyUplinkTokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  scope?: string;
}

interface MyUplinkPoint {
  parameterId: string;
  parameterName: string;
  parameterUnit: string;
  value: number;
  strVal?: string;
  category?: string;
  timestamp?: string;
  writable?: boolean;
}

export interface MyUplinkExtractedData {
  connected: boolean;
  systemName: string | null;
  deviceId: string | null;
  productName: string | null;
  indoorTemp: number | null;
  indoorHumidity: number | null;
  roomSensors: NibeRoomSensor[];
  outdoorTemp: number | null;
  hotWaterTemp: number | null;
  supplyTemp: number | null;
  returnTemp: number | null;
  degreeMinutes: number | null;
  compressorHz: number | null;
  electricalAdditionKw: number | null;
  heatingCurve: number | null;
  curveOffset: number | null;
  hotWaterDemand: number | null;
  hotWaterDemandLabel: string | null;
  startAdditionDm: number | null;
  diffAdditionDm: number | null;
  maxAdditionKw: number | null;
  additionHoursTotal: number | null;
  additionHoursHeating: number | null;
  additionHoursHotWater: number | null;
  priorityLabel: string | null;
  compressorStatus: string | null;
  defrostState: 'off' | 'active' | 'passive' | null;
  defrostLabel: string | null;
  exhaustAirTemp: number | null;
  extractAirTemp: number | null;
  airflowM3h: number | null;
  airflowDiffPressurePa: number | null;
  fanSpeedPct: number | null;
  pumpSpeedPct: number | null;
  hotWaterMinutes: number | null;
  energyCounters: NibeEnergyCounters | null;
  lastUpdated: string | null;
  error?: string;
}

function findPoint(
  points: MyUplinkPoint[],
  opts: {
    ids?: string[];
    namePatterns?: RegExp[];
    excludePatterns?: RegExp[];
    unitFilter?: RegExp;
    excludeUnits?: RegExp;
    valueCheck?: (v: number) => boolean;
  },
): MyUplinkPoint | null {
  const passes = (p: MyUplinkPoint) => {
    if (!Number.isFinite(p.value)) return false;
    const name = `${p.parameterName ?? ''} ${p.category ?? ''}`;
    const unit = p.parameterUnit ?? '';
    if (opts.excludePatterns?.some((re) => re.test(name))) return false;
    if (opts.unitFilter && !opts.unitFilter.test(unit)) return false;
    if (opts.excludeUnits && opts.excludeUnits.test(unit)) return false;
    if (opts.valueCheck && !opts.valueCheck(p.value)) return false;
    return true;
  };

  for (const id of opts.ids ?? []) {
    const exact = points.find((p) => String(p.parameterId) === id && passes(p));
    if (exact) return exact;
  }
  for (const pat of opts.namePatterns ?? []) {
    const hit = points.find((p) => {
      const name = `${p.parameterName ?? ''} ${p.category ?? ''}`;
      return pat.test(name) && passes(p);
    });
    if (hit) return hit;
  }
  return null;
}

export class MyUplinkClient {
  private readonly config: AppConfig;
  private readonly tokenFile: string;
  private tokens: MyUplinkTokens | null = null;
  private pendingStates = new Map<string, { redirectUri: string; createdAt: number }>();
  private cache: { data: MyUplinkExtractedData; fetchedAt: number } | null = null;
  private lastRawPoints: MyUplinkPoint[] = [];

  constructor(config: AppConfig) {
    this.config = config;
    this.tokenFile = path.join(config.dataDir, 'myuplink-oauth.json');
    this.loadTokens();
  }

  isConfigured(): boolean {
    return Boolean(this.config.myUplinkClientId && this.config.myUplinkClientSecret);
  }

  isAuthenticated(): boolean {
    return Boolean(this.tokens?.access_token);
  }

  private loadTokens() {
    try {
      if (fs.existsSync(this.tokenFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.tokenFile, 'utf-8')) as MyUplinkTokens;
        if (parsed?.access_token) {
          this.tokens = parsed;
        }
      }
    } catch {
      this.tokens = null;
    }
  }

  private saveTokens(tokens: MyUplinkTokens | null) {
    this.tokens = tokens;
    try {
      fs.mkdirSync(path.dirname(this.tokenFile), { recursive: true });
      if (!tokens) {
        if (fs.existsSync(this.tokenFile)) fs.unlinkSync(this.tokenFile);
      } else {
        fs.writeFileSync(this.tokenFile, JSON.stringify(tokens, null, 2), { mode: 0o600 });
      }
    } catch {
      // ignore fs errors
    }
  }

  disconnect() {
    this.cache = null;
    this.lastRawPoints = [];
    this.saveTokens(null);
  }

  createAuthorizeUrl(requestOrigin?: string): string {
    if (!this.isConfigured()) {
      throw new Error('MYUPLINK_CLIENT_ID och MYUPLINK_CLIENT_SECRET saknas.');
    }

    const redirectUri =
      this.config.myUplinkRedirectUri || `${requestOrigin ?? 'http://localhost:3050'}/api/auth/myuplink/callback`;
    const state = crypto.randomBytes(16).toString('hex');
    this.pendingStates.set(state, { redirectUri, createdAt: Date.now() });

    for (const [k, v] of this.pendingStates.entries()) {
      if (Date.now() - v.createdAt > 15 * 60_000) this.pendingStates.delete(k);
    }

    const url = new URL(MYUPLINK_AUTH_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.config.myUplinkClientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', 'READSYSTEM offline_access');
    url.searchParams.set('state', state);
    return url.toString();
  }

  async handleCallback(code: string, state: string): Promise<void> {
    const pending = this.pendingStates.get(state);
    this.pendingStates.delete(state);
    const redirectUri = pending?.redirectUri || this.config.myUplinkRedirectUri;

    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: this.config.myUplinkClientId,
      client_secret: this.config.myUplinkClientSecret,
      code,
      redirect_uri: redirectUri,
    });

    const resp = await fetch(MYUPLINK_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    const json = (await resp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    if (!resp.ok || !json.access_token) {
      throw new Error(json.error_description || json.error || `myUplink OAuth HTTP ${resp.status}`);
    }

    this.saveTokens({
      access_token: json.access_token,
      refresh_token: json.refresh_token,
      expires_at: Date.now() + (json.expires_in ?? 3600) * 1000,
      scope: json.scope,
    });
    this.cache = null;
  }

  private async getValidAccessToken(): Promise<string> {
    if (!this.tokens) throw new Error('Inte inloggad mot myUplink.');

    if (Date.now() < this.tokens.expires_at - 90_000) {
      return this.tokens.access_token;
    }

    if (!this.tokens.refresh_token) {
      return this.tokens.access_token;
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: this.config.myUplinkClientId,
      client_secret: this.config.myUplinkClientSecret,
      refresh_token: this.tokens.refresh_token,
    });

    const resp = await fetch(MYUPLINK_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    const json = (await resp.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };

    if (!resp.ok || !json.access_token) {
      throw new Error(`Kunde inte förnya myUplink-token (${json.error || resp.status}).`);
    }

    this.saveTokens({
      access_token: json.access_token,
      refresh_token: json.refresh_token ?? this.tokens.refresh_token,
      expires_at: Date.now() + (json.expires_in ?? 3600) * 1000,
      scope: this.tokens.scope,
    });

    return json.access_token;
  }

  getRawPointsDebug() {
    return this.lastRawPoints.map((p) => ({
      id: p.parameterId,
      name: p.parameterName,
      value: p.value,
      strVal: p.strVal,
      unit: p.parameterUnit,
      category: p.category,
    }));
  }

  async getTelemetry(forceRefresh = false): Promise<MyUplinkExtractedData | null> {
    if (!this.isAuthenticated()) return null;
    if (!forceRefresh && this.cache && Date.now() - this.cache.fetchedAt < 60_000) {
      return this.cache.data;
    }

    const token = await this.getValidAccessToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      'Accept-Language': 'en-US',
      Accept: 'application/json',
    };

    const sysResp = await fetch(`${MYUPLINK_API_BASE}/v2/systems/me`, { headers });
    if (!sysResp.ok) {
      throw new Error(`myUplink /v2/systems/me HTTP ${sysResp.status}`);
    }

    const sysJson = (await sysResp.json()) as {
      systems?: Array<{
        systemId: string;
        name: string;
        devices?: Array<{
          id: string;
          product?: { name?: string };
        }>;
      }>;
    };

    const system = sysJson.systems?.[0];
    const allDevices = system?.devices ?? [];
    const primaryDevice = allDevices[0];
    if (!primaryDevice?.id) {
      throw new Error('Hittade ingen NIBE-enhet på myUplink-kontot.');
    }

    // Fetch points from ALL devices in the system (heat pump + wireless THS/RMU accessories!)
    const allPoints: MyUplinkPoint[] = [];
    for (const dev of allDevices) {
      if (!dev?.id) continue;
      try {
        const pointsResp = await fetch(
          `${MYUPLINK_API_BASE}/v2/devices/${encodeURIComponent(dev.id)}/points`,
          { headers },
        );
        if (!pointsResp.ok) continue;
        const pts = (await pointsResp.json()) as MyUplinkPoint[];
        if (Array.isArray(pts)) {
          for (const pt of pts) {
            // NIBE myUplink injects invisible Unicode soft hyphens (\u00AD) like "Temp\u00ADeratur: Trådlös"
            const cleanName = (pt.parameterName ?? '').replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '');
            const cleanCat = (pt.category || dev.product?.name || '').replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '');
            allPoints.push({
              ...pt,
              parameterName: cleanName,
              category: cleanCat || undefined,
            });
          }
        }
      } catch {
        // continue with remaining devices
      }
    }

    const device = primaryDevice;
    this.lastRawPoints = allPoints;

    // NOTE: Verified S735-4 myUplink IDs (50827 = Luftfuktighet: Trådlös, 48502 = Klimatsystem 1, 50660/50662 = room temps)
    const indoorHumidityPt = findPoint(this.lastRawPoints, {
      ids: ['50827', '48502', '13641', '13640', '40942', '40943', '40944'],
      namePatterns: [
        /luftfuktighet|relative\s*humidity|relativ\s*luftfukt|indoor\s*humidity|room\s*humidity|humidity|\bfukt\b|\bths\b|\brhu\b/i,
      ],
      excludePatterns: [/styr\s*luftfukt|fan|fläkt|pump|speed|hastighet|pwm|valve|ventil|battery|batteri|signal|rssi/i],
      unitFilter: /%|rh/i,
      valueCheck: (v) => v >= 5 && v <= 100,
    });

    const indoorTempPt = findPoint(this.lastRawPoints, {
      ids: ['50660', '50662', '40033', '13639', '40941'],
      namePatterns: [/^temperatur:\s*|\bbt50\b|room\s*temp|rumstemp|\bths\b.*temp|\brmu\b.*temp|\brts\b/i],
      excludePatterns: [/setpoint|target|börvärde|offset|min|max|outdoor|ute|supply|return|exhaust|frånluft|klimat/i],
      unitFilter: /°c|\bc\b/i,
      valueCheck: (v) => v >= 5 && v <= 35,
    });

    // Extract all named indoor sensors from Klimatsystem 1 (e.g. "Temperatur: Entré", "Temperatur: Trådlös", "Luftfuktighet: Trådlös")
    const sensorMap = new Map<string, NibeRoomSensor>();
    for (const p of this.lastRawPoints) {
      if (!Number.isFinite(p.value)) continue;
      const pid = String(p.parameterId);
      const pname = p.parameterName ?? '';
      const unit = p.parameterUnit ?? '';

      const tempMatch = pname.match(/^Temperatur:\s*(.+)$/i) || pname.match(/^Temperature:\s*(.+)$/i);
      if (
        (tempMatch || pid === '50660' || pid === '50662') &&
        /°c/i.test(unit) &&
        p.value >= 5 &&
        p.value <= 35
      ) {
        const room = tempMatch
          ? tempMatch[1].trim()
          : pid === '50660'
            ? 'Entré'
            : 'Trådlös';
        if (!/klimat|system|ute|outdoor/i.test(room)) {
          const cur = sensorMap.get(room) ?? { name: room, tempC: null, humidityPct: null };
          cur.tempC = Number(p.value.toFixed(1));
          sensorMap.set(room, cur);
        }
      }

      const humMatch = pname.match(/^Luftfuktighet:\s*(.+)$/i) || pname.match(/^Humidity:\s*(.+)$/i);
      if (
        (humMatch || pid === '50827') &&
        /%|rh/i.test(unit) &&
        p.value >= 5 &&
        p.value <= 100
      ) {
        const room = humMatch ? humMatch[1].trim() : 'Trådlös';
        if (!/klimat|system/i.test(room)) {
          const cur = sensorMap.get(room) ?? { name: room, tempC: null, humidityPct: null };
          cur.humidityPct = Math.round(p.value);
          sensorMap.set(room, cur);
        }
      }
    }
    const roomSensors = Array.from(sensorMap.values());

    const outdoorTempPt = findPoint(this.lastRawPoints, {
      ids: ['40004'],
      namePatterns: [/\bbt1\b|current\s*outdoor|outdoor\s*temp|utetemp/i],
      excludePatterns: [/avg|average|medel|min|max|stop/i],
      unitFilter: /°c|\bc\b/i,
    });

    const hotWaterPt = findPoint(this.lastRawPoints, {
      ids: ['40013'],
      namePatterns: [/\bbt7\b|hot\s*water\s*top|varmvatten\s*topp/i],
      excludePatterns: [/supply|framledning|return|start|stop|charge|charging/i],
      unitFilter: /°c|\bc\b/i,
      valueCheck: (v) => v >= 15 && v <= 85,
    });

    const supplyPt = findPoint(this.lastRawPoints, {
      ids: ['40008'],
      namePatterns: [/\bbt2\b|supply\s*line|framledning/i],
      excludePatterns: [/calc|beräkn|max|min|external|bt25/i],
      unitFilter: /°c|\bc\b/i,
    });

    const returnPt = findPoint(this.lastRawPoints, {
      ids: ['40012'],
      namePatterns: [/\bbt3\b|return\s*line|returledning/i],
      excludePatterns: [/max|min/i],
      unitFilter: /°c|\bc\b/i,
    });

    const dmPt = findPoint(this.lastRawPoints, {
      ids: ['40940', '43005'],
      namePatterns: [/^degree\s*minutes|gradminuter/i],
      excludePatterns: [/start|diff|addition|tillsats|compressor|kompressor/i],
      excludeUnits: /°c|kw|hz|%/i,
      valueCheck: (v) => v >= -2000 && v <= 200,
    });

    const compHzPt = findPoint(this.lastRawPoints, {
      ids: ['43136', '41778'],
      namePatterns: [/current\s*compr.*freq|compressor\s*freq|kompressorfrekvens/i],
      excludePatterns: [/max|min|allowed|tillåten/i],
      unitFilter: /hz/i,
    });

    const addKwPt = findPoint(this.lastRawPoints, {
      ids: ['43084'],
      namePatterns: [/power\s*internal\s*add|electrical\s*addition|eleffekt\s*tillsats|internal\s*add.*power/i],
      excludePatterns: [/max|set\s*max|fuse|säkring/i],
      unitFilter: /kw/i,
      valueCheck: (v) => v >= 0 && v <= 25,
    });

    // Start addition DM: may be negative (-1000) or positive relative magnitude (1000) on S-series. Ignore 0 (Auto DM).
    const startAddDmPt = findPoint(this.lastRawPoints, {
      ids: ['679', '47206'],
      namePatterns: [/relative\s*dm\s*start|start\s*(of\s*)?addition|start\s*tillsats/i],
      unitFilter: /dm|gm/i,
      valueCheck: (v) => (v <= -50 && v >= -3000) || (v >= 50 && v <= 3000),
    });

    const diffAddDmPt = findPoint(this.lastRawPoints, {
      ids: ['47209'],
      namePatterns: [/diff.*addition|differens\s*tillsats/i],
      unitFilter: /dm|gm/i,
      valueCheck: (v) => v > 0 && v <= 1000,
    });

    const maxAddKwPt = findPoint(this.lastRawPoints, {
      ids: ['47212'],
      namePatterns: [/max\s*(set\s*)?el.*add|max\s*inställd\s*eleffekt/i],
      unitFilter: /kw/i,
      valueCheck: (v) => v > 0 && v <= 25,
    });

    const addHoursTotalPt = findPoint(this.lastRawPoints, {
      ids: ['43081'],
      namePatterns: [/time\s*factor|operating\s*time.*add|drifttid.*tillsats/i],
      excludePatterns: [/hot\s*water|varmvatten/i],
      unitFilter: /h|tim/i,
    });

    const addHoursHwPt = findPoint(this.lastRawPoints, {
      ids: ['43082'],
      namePatterns: [/time\s*factor.*hot\s*water|tillsats.*varmvatten/i],
      unitFilter: /h|tim/i,
    });

    const hwDemandPt = findPoint(this.lastRawPoints, {
      ids: ['47041'],
      namePatterns: [/hot\s*water\s*demand|varmvattenkomfort|varmvattenbehov/i],
    });

    const curvePt = findPoint(this.lastRawPoints, {
      ids: ['47007'],
      namePatterns: [/heating\s*curve|värmekurva/i],
      excludePatterns: [/offset|förskjut|custom|egen/i],
      valueCheck: (v) => v >= 0 && v <= 15,
    });

    const offsetPt = findPoint(this.lastRawPoints, {
      ids: ['47011'],
      namePatterns: [/curve\s*offset|offset\s*climate|kurvförskjutning/i],
      valueCheck: (v) => v >= -10 && v <= 10,
    });

    const hwDemandVal =
      hwDemandPt != null && [0, 1, 2, 4].includes(Math.round(hwDemandPt.value))
        ? Math.round(hwDemandPt.value)
        : null;

    // Extract live Priority (55000), Defrost, Compressor Status, Air Temps (BT20/BT21), Fan & Pump (55021)
    const translateNibeStatus = (raw: string | null | undefined): string | null => {
      if (!raw) return null;
      const t = raw.trim();
      if (!t || /^[\d.,\s%-]+$/.test(t)) return null;
      if (/defrost|avfrost/i.test(t)) {
        if (/passiv/i.test(t)) return 'Passiv avfrostning';
        if (/activ|aktiv/i.test(t)) return 'Aktiv avfrostning';
        return 'Avfrostning';
      }
      if (/hot\s*water|varmvatten|dhw/i.test(t)) return 'Varmvatten';
      if (/heat|värme|uppvärm/i.test(t)) return 'Uppvärmning';
      if (/cool|kyla/i.test(t)) return 'Kyla';
      if (/pool/i.test(t)) return 'Pool';
      if (/block/i.test(t)) return 'Blockerad';
      if (/wait|vänt/i.test(t)) return 'Väntar på start';
      if (/start/i.test(t)) return 'Startar';
      if (/stop|off|av\b|standby|idle/i.test(t)) return 'Viloläge';
      if (/run|kör|on\b|active|aktiv/i.test(t)) return 'Kör';
      return t;
    };

    const priorityPt = findPoint(this.lastRawPoints, {
      ids: ['55000', '43086'],
      namePatterns: [/^priority$|^prioritet$|^driftprioritering$/i],
    });
    const priorityLabel = translateNibeStatus(priorityPt?.strVal);

    const defrostPt = findPoint(this.lastRawPoints, {
      ids: ['1805', '43009', '40067'],
      namePatterns: [/\bdefrost\b|avfrostning/i],
      excludePatterns: [/time|tid|count|antal|temp|max|min|start|stop|interval|period/i],
      excludeUnits: /°c|min|h|s|hz|kw|%/i,
    });
    let defrostState: 'off' | 'active' | 'passive' | null = null;
    let defrostLabel: string | null = null;
    if (defrostPt) {
      const sv = (defrostPt.strVal ?? '').toLowerCase();
      if (/passive|passiv/.test(sv) || defrostPt.value === 2) {
        defrostState = 'passive';
        defrostLabel = 'Passiv avfrostning';
      } else if (/active|aktiv|defrost|avfrost|on|yes|ja/.test(sv) || defrostPt.value === 1) {
        defrostState = 'active';
        defrostLabel = 'Aktiv avfrostning';
      } else if (/off|av|no|nej|none|inactiv/.test(sv) || defrostPt.value === 0) {
        defrostState = 'off';
      }
    }

    const compStatusPt = findPoint(this.lastRawPoints, {
      ids: ['50095', '50096', '43427', '43122'],
      namePatterns: [
        /compressor\s*stat|status\s*kompressor|kompressor.*status|compressor\s*mode|driftstatus/i,
      ],
      excludePatterns: [/time|tid|start.*count|starter|freq|hz|energy|energi|temp|alarm|larm/i],
      excludeUnits: /°c|hz|kw|kwh|h|min|%|bar/i,
    });
    let compressorStatus = translateNibeStatus(compStatusPt?.strVal);
    if (!compressorStatus && compStatusPt) {
      if (compStatusPt.value === 10187) {
        compressorStatus = 'Avfrostning';
        defrostState = defrostState ?? 'active';
        defrostLabel = defrostLabel ?? 'Avfrostning';
      } else if (compStatusPt.value === 15003) compressorStatus = 'Viloläge';
      else if (compStatusPt.value === 15004) compressorStatus = 'Varmvatten';
      else if (compStatusPt.value === 15005) compressorStatus = 'Uppvärmning';
    }
    if (compressorStatus && /avfrost/i.test(compressorStatus) && !defrostLabel) {
      defrostState = 'active';
      defrostLabel = compressorStatus;
    }

    const exhaustAirPt = findPoint(this.lastRawPoints, {
      ids: ['40025', '19'],
      namePatterns: [/\bbt20\b|exhaust\s*air|frånluft/i],
      excludePatterns: [/avg|max|min|setpoint|fan|fläkt/i],
      unitFilter: /°c|\bc\b/i,
      valueCheck: (v) => v >= -10 && v <= 45,
    });

    const extractAirPt = findPoint(this.lastRawPoints, {
      ids: ['40026', '20'],
      namePatterns: [/\bbt21\b|extract\s*air|avluft/i],
      excludePatterns: [/avg|max|min|setpoint|fan|fläkt/i],
      unitFilter: /°c|\bc\b/i,
      valueCheck: (v) => v >= -30 && v <= 40,
    });

    const pumpPt = findPoint(this.lastRawPoints, {
      ids: ['55021', '43437'],
      namePatterns: [/gp1|heating\s*medium.*pump|värmebärarpump/i],
      unitFilter: /%/i,
      valueCheck: (v) => v >= 0 && v <= 100,
    });

    const fanPt = findPoint(this.lastRawPoints, {
      ids: ['40311', '43108'],
      namePatterns: [/gq2|fan\s*speed|fläkthastighet/i],
      unitFilter: /%/i,
      valueCheck: (v) => v >= 0 && v <= 100,
    });

    const airflowPt = findPoint(this.lastRawPoints, {
      ids: ['40050'],
      namePatterns: [/air\s*flow|luftflöde|\bbp16\b/i],
      excludePatterns: [/ref|diff|reduc|defrost|avfrost|limit|gräns/i],
      unitFilter: /m³\/h|m3\/h/i,
      valueCheck: (v) => v >= 0 && v <= 1000,
    });

    const diffPressurePt = findPoint(this.lastRawPoints, {
      namePatterns: [/diff.*pr|difftryck|\bbp16\b|\bbp15\b/i],
      unitFilter: /\bpa\b/i,
      valueCheck: (v) => v >= -50 && v <= 1000,
    });

    const addHoursTotal = addHoursTotalPt ? Number(addHoursTotalPt.value.toFixed(1)) : null;

    // Energy counters (S-series myUplink): lifetime production/consumption + last-hour energy log
    const totProdPt = findPoint(this.lastRawPoints, {
      ids: ['28392'],
      namePatterns: [/^tot\.?\s*production/i],
      unitFilter: /kwh/i,
      valueCheck: (v) => v >= 0,
    });
    const totConsPt = findPoint(this.lastRawPoints, {
      ids: ['28393'],
      namePatterns: [/^tot\.?\s*consumption/i],
      unitFilter: /kwh/i,
      valueCheck: (v) => v >= 0,
    });
    const prodPowerPt = findPoint(this.lastRawPoints, {
      ids: ['24471'],
      namePatterns: [/calc\.?\s*power\s*from\s*compressor/i],
      unitFilter: /kw/i,
      valueCheck: (v) => v >= 0 && v <= 30,
    });
    const usedPowerPt = findPoint(this.lastRawPoints, {
      ids: ['22130'],
      namePatterns: [/instantaneous\s*used\s*power/i],
      unitFilter: /kw/i,
      valueCheck: (v) => v >= 0 && v <= 30,
    });
    const hwAmountPt = findPoint(this.lastRawPoints, {
      ids: ['29972'],
      namePatterns: [/^hot\s*water\s*amount|varmvattenmängd|duschminuter/i],
      unitFilter: /min/i,
      valueCheck: (v) => v >= 0 && v <= 300,
    });
    const sumKwh = (ids: string[]): number | null => {
      let sum = 0;
      let found = false;
      for (const id of ids) {
        const p = this.lastRawPoints.find((x) => String(x.parameterId) === id);
        if (p && Number.isFinite(p.value)) {
          sum += p.value;
          found = true;
        }
      }
      return found ? Number(sum.toFixed(2)) : null;
    };
    const producedCurrentHourKwh = sumKwh(['25133', '25134']);
    const usedCurrentHourKwh = sumKwh(['25137', '25138', '25141', '25142']);
    const producedLastHourKwh = sumKwh(['25154', '25155']);
    const usedLastHourKwh = sumKwh(['25158', '25159', '25162', '25163']);
    const additionLastHourKwh = sumKwh(['25162', '25163']);
    const hasAnyEnergy = Boolean(
      totProdPt ||
        totConsPt ||
        prodPowerPt ||
        usedPowerPt ||
        producedCurrentHourKwh != null ||
        usedCurrentHourKwh != null ||
        producedLastHourKwh != null ||
        usedLastHourKwh != null,
    );
    const addHoursHotWater = addHoursHwPt ? Number(addHoursHwPt.value.toFixed(1)) : null;
    const addHoursHeating =
      addHoursTotal != null && addHoursHotWater != null
        ? Number(Math.max(0, addHoursTotal - addHoursHotWater).toFixed(1))
        : null;

    const extracted: MyUplinkExtractedData = {
      connected: true,
      systemName: system?.name ?? null,
      deviceId: device.id,
      productName: device.product?.name ?? 'NIBE S735-4',
      indoorTemp: indoorTempPt ? Number(indoorTempPt.value.toFixed(1)) : null,
      indoorHumidity: indoorHumidityPt ? Number(indoorHumidityPt.value.toFixed(1)) : null,
      roomSensors,
      outdoorTemp: outdoorTempPt ? Number(outdoorTempPt.value.toFixed(1)) : null,
      hotWaterTemp: hotWaterPt ? Number(hotWaterPt.value.toFixed(1)) : null,
      supplyTemp: supplyPt ? Number(supplyPt.value.toFixed(1)) : null,
      returnTemp: returnPt ? Number(returnPt.value.toFixed(1)) : null,
      degreeMinutes: dmPt ? Math.round(dmPt.value) : null,
      compressorHz: compHzPt ? Number(compHzPt.value.toFixed(1)) : null,
      electricalAdditionKw: addKwPt ? Number(addKwPt.value.toFixed(2)) : null,
      heatingCurve: curvePt ? Math.round(curvePt.value) : null,
      curveOffset: offsetPt ? Math.round(offsetPt.value) : null,
      hotWaterDemand: hwDemandVal,
      hotWaterDemandLabel:
        hwDemandPt?.strVal || (hwDemandVal != null ? (HOT_WATER_DEMAND_LABELS[hwDemandVal] ?? null) : null),
      startAdditionDm: startAddDmPt ? Math.round(startAddDmPt.value) : null,
      diffAdditionDm: diffAddDmPt ? Math.round(diffAddDmPt.value) : null,
      maxAdditionKw: maxAddKwPt ? Number(maxAddKwPt.value.toFixed(1)) : null,
      additionHoursTotal: addHoursTotal,
      additionHoursHeating: addHoursHeating,
      additionHoursHotWater: addHoursHotWater,
      priorityLabel,
      compressorStatus,
      defrostState,
      defrostLabel,
      exhaustAirTemp: exhaustAirPt ? Number(exhaustAirPt.value.toFixed(1)) : null,
      extractAirTemp: extractAirPt ? Number(extractAirPt.value.toFixed(1)) : null,
      airflowM3h: airflowPt ? Number(airflowPt.value.toFixed(1)) : null,
      airflowDiffPressurePa: diffPressurePt ? Number(diffPressurePt.value.toFixed(1)) : null,
      fanSpeedPct: fanPt ? Math.round(fanPt.value) : null,
      pumpSpeedPct: pumpPt ? Math.round(pumpPt.value) : null,
      hotWaterMinutes: hwAmountPt ? Math.round(hwAmountPt.value) : null,
      energyCounters: hasAnyEnergy
        ? {
            lifetimeProducedKwh: totProdPt ? Math.round(totProdPt.value) : null,
            lifetimeUsedKwh: totConsPt ? Math.round(totConsPt.value) : null,
            producedCurrentHourKwh,
            usedCurrentHourKwh,
            producedLastHourKwh,
            usedLastHourKwh,
            additionLastHourKwh,
            producedPowerKw: prodPowerPt ? Number(prodPowerPt.value.toFixed(2)) : null,
            usedPowerKw: usedPowerPt ? Number(usedPowerPt.value.toFixed(2)) : null,
          }
        : null,
      lastUpdated: new Date().toISOString(),
    };

    this.cache = { data: extracted, fetchedAt: Date.now() };
    return extracted;
  }
}
