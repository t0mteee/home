import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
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
  lastUpdated: string | null;
  error?: string;
}

function findPoint(
  points: MyUplinkPoint[],
  ids: string[],
  namePatterns: RegExp[],
  unitFilter?: RegExp,
): MyUplinkPoint | null {
  for (const id of ids) {
    const exact = points.find((p) => String(p.parameterId) === id);
    if (exact && Number.isFinite(exact.value)) return exact;
  }
  for (const pat of namePatterns) {
    const hit = points.find((p) => {
      const name = `${p.parameterName ?? ''} ${p.category ?? ''}`;
      if (!pat.test(name)) return false;
      if (unitFilter && !unitFilter.test(p.parameterUnit ?? '')) return false;
      return Number.isFinite(p.value);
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
      throw new Error('MYUPLINK_CLIENT_ID och MYUPLINK_CLIENT_SECRET saknas i .env.local.');
    }

    const redirectUri =
      this.config.myUplinkRedirectUri || `${requestOrigin ?? 'http://localhost:3050'}/api/auth/myuplink/callback`;
    const state = crypto.randomBytes(16).toString('hex');
    this.pendingStates.set(state, { redirectUri, createdAt: Date.now() });

    // Clean stale states > 15 min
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
    return this.lastRawPoints.slice(0, 200).map((p) => ({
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
    const device = system?.devices?.[0];
    if (!device?.id) {
      throw new Error('Hittade ingen NIBE-enhet på myUplink-kontot.');
    }

    const pointsResp = await fetch(
      `${MYUPLINK_API_BASE}/v2/devices/${encodeURIComponent(device.id)}/points`,
      { headers },
    );
    if (!pointsResp.ok) {
      throw new Error(`myUplink /points HTTP ${pointsResp.status}`);
    }

    const points = (await pointsResp.json()) as MyUplinkPoint[];
    this.lastRawPoints = Array.isArray(points) ? points : [];

    const indoorHumidityPt = findPoint(
      this.lastRawPoints,
      ['13641', '13640', '40033'],
      [/relative\s*humidity|relativ\s*luftfukt|luftfuktighet|humidity|ths/i],
      /%|rh/i,
    );

    const indoorTempPt = findPoint(
      this.lastRawPoints,
      ['40033', '13639', '26'],
      [/room\s*temp|bt50|rumstemp/i],
      /°c|c/i,
    );

    const outdoorTempPt = findPoint(
      this.lastRawPoints,
      ['40004', '1'],
      [/outdoor\s*temp|bt1|utetemp/i],
      /°c|c/i,
    );

    const hotWaterPt = findPoint(
      this.lastRawPoints,
      ['40013', '8'],
      [/hot\s*water\s*top|bt7|varmvatten\s*topp/i],
      /°c|c/i,
    );

    const supplyPt = findPoint(
      this.lastRawPoints,
      ['40008', '5'],
      [/supply\s*line|bt2|framledning/i],
      /°c|c/i,
    );

    const returnPt = findPoint(
      this.lastRawPoints,
      ['40012', '7'],
      [/return\s*line|bt3|retur/i],
      /°c|c/i,
    );

    const dmPt = findPoint(
      this.lastRawPoints,
      ['40940', '43005', '11'],
      [/degree\s*minutes|gradminuter/i],
    );

    const compHzPt = findPoint(
      this.lastRawPoints,
      ['43136', '1046'],
      [/current\s*compr.*freq|kompressorfrekvens/i],
      /hz/i,
    );

    const addKwPt = findPoint(
      this.lastRawPoints,
      ['43084', '1027'],
      [/power\s*internal\s*add|electrical\s*addition|eleffekt\s*tillsats|tillsats.*effekt/i],
      /kw/i,
    );

    const startAddDmPt = findPoint(
      this.lastRawPoints,
      ['47206', '47020'],
      [/start\s*addition|start\s*tillsats/i],
      /dm|gm/i,
    );

    const diffAddDmPt = findPoint(
      this.lastRawPoints,
      ['47209', '47021'],
      [/diff.*addition|differens\s*tillsats/i],
      /dm|gm/i,
    );

    const maxAddKwPt = findPoint(
      this.lastRawPoints,
      ['47212'],
      [/max\s*(set\s*)?el.*add|max\s*inställd\s*eleffekt/i],
      /kw/i,
    );

    const addHoursTotalPt = findPoint(
      this.lastRawPoints,
      ['43081'],
      [/time\s*factor|operating\s*time.*add|drifttid.*tillsats/i],
      /h|tim/i,
    );

    const addHoursHwPt = findPoint(
      this.lastRawPoints,
      ['43082'],
      [/time\s*factor.*hot\s*water|tillsats.*varmvatten/i],
      /h|tim/i,
    );

    const hwDemandPt = findPoint(
      this.lastRawPoints,
      ['47041', '56'],
      [/hot\s*water\s*demand|varmvattenkomfort|varmvattenbehov/i],
    );

    const curvePt = findPoint(
      this.lastRawPoints,
      ['47007', '26'],
      [/heating\s*curve|värmekurva/i],
    );

    const offsetPt = findPoint(
      this.lastRawPoints,
      ['47011', '30'],
      [/curve\s*offset|offset\s*climate|kurvförskjutning/i],
    );

    const hwDemandVal =
      hwDemandPt != null && [0, 1, 2, 4].includes(Math.round(hwDemandPt.value))
        ? Math.round(hwDemandPt.value)
        : null;

    const addHoursTotal = addHoursTotalPt ? Number(addHoursTotalPt.value.toFixed(1)) : null;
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
      lastUpdated: new Date().toISOString(),
    };

    this.cache = { data: extracted, fetchedAt: Date.now() };
    return extracted;
  }
}
