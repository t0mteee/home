import net from 'node:net';
import type { NibeTelemetry } from '../shared/types.js';

export interface ModbusConfig {
  host: string;
  port: number;
  unitId: number;
  humidityRegister?: number | null;
}

interface RegisterDef {
  address: number;
  fc: 3 | 4; // 3 = Holding Register (R/W), 4 = Input Register (R)
  scale: number;
  signed: boolean;
}

// Verified NIBE S-series (S735 / S1155 / S1255) Modbus TCP register map (NIBE M12676SV)
const REGISTERS: Record<string, RegisterDef> = {
  outdoorTemp: { address: 1, fc: 4, scale: 10, signed: true }, // BT1
  supplyTemp: { address: 5, fc: 4, scale: 10, signed: true }, // BT2
  returnTemp: { address: 7, fc: 4, scale: 10, signed: true }, // BT3
  hotWaterTop: { address: 8, fc: 4, scale: 10, signed: true }, // BT7
  hotWaterCharging: { address: 9, fc: 4, scale: 10, signed: true }, // BT6
  exhaustAirTemp: { address: 19, fc: 4, scale: 10, signed: true }, // Frånluft BT20 (S735)
  extractAirTemp: { address: 20, fc: 4, scale: 10, signed: true }, // Avluft BT21 (S735)
  roomTemp: { address: 26, fc: 4, scale: 10, signed: true }, // BT50
  degreeMinutes: { address: 11, fc: 3, scale: 10, signed: true }, // DM
  heatingCurve: { address: 26, fc: 3, scale: 1, signed: true }, // Heating curve
  curveOffset: { address: 30, fc: 3, scale: 1, signed: true }, // Curve offset (-10..+10)
  hotWaterDemand: { address: 56, fc: 3, scale: 1, signed: false }, // 0=Ekonomi, 1=Normal, 2=Lyx, 4=Smart
  startCompressorDm: { address: 97, fc: 3, scale: 1, signed: true }, // Gradminuter start kompressor
  ventilationMode: { address: 104, fc: 3, scale: 1, signed: false }, // 0=Normal, 1..4=Hastighet 1..4
  fanSpeedNormalPct: { address: 109, fc: 3, scale: 1, signed: false }, // Normal fläkthastighet (%)
  airflowM3h: { address: 425, fc: 4, scale: 10, signed: true }, // Luftflöde (BP16, m³/h)
  startAdditionDm: { address: 679, fc: 3, scale: 1, signed: true }, // Gradminuter start tillsats (M12676SV)
  moreHotWater: { address: 697, fc: 3, scale: 1, signed: false }, // 0=Off, 3=3h, 6=6h, 12=12h, 24=24h
  calculatedSupplyTemp: { address: 1017, fc: 4, scale: 10, signed: true }, // Beräknad framledning
  priority: { address: 1028, fc: 4, scale: 1, signed: false }, // 10=Off, 20=HW, 30=Heat, 40=Pool, 60=Cool
  activeAdditionSteps: { address: 1029, fc: 4, scale: 1, signed: false }, // Active add. heat steps
  airflowRefM3h: { address: 1043, fc: 4, scale: 10, signed: true }, // Referensluftflöde (m³/h)
  compressorHz: { address: 1046, fc: 4, scale: 10, signed: false }, // Inverter frequency (Hz * 10)
  pumpSpeedPct: { address: 1102, fc: 4, scale: 1, signed: false }, // GP1 (%)
  defrostRaw: { address: 1805, fc: 4, scale: 1, signed: false }, // 0=Av, 1=Aktiv, 2=Passiv (slave 1)
  defrostMain: { address: 1819, fc: 4, scale: 1, signed: false }, // 0=Av, 1=Aktiv, 2=Passiv (S735 EB100-EP14)
  alarmCode: { address: 1975, fc: 4, scale: 1, signed: false }, // Larmnummer
  airflowDiffPressureBp15Pa: { address: 2130, fc: 4, scale: 10, signed: true }, // Difftryck luftflöde BP15 (Pa)
  airflowUnfilteredM3h: { address: 2131, fc: 4, scale: 10, signed: true }, // Ofiltrerat luftflöde BP16 (m³/h)
  fanSpeedPct: { address: 2133, fc: 4, scale: 1, signed: false }, // Fläkt GQ2 (%) (S735)
  alarmActive: { address: 2195, fc: 4, scale: 1, signed: false }, // 0=Inget larm, 1=Aktivt larm
  diverterValve: { address: 2196, fc: 4, scale: 1, signed: false }, // QN10: 0=Värme, 1=Varmvatten
  airflowDiffPressureBp16Pa: { address: 2374, fc: 4, scale: 10, signed: true }, // Difftryck luftflöde BP16 (Pa)
  electricalAdditionKw: { address: 1027, fc: 4, scale: 100, signed: false }, // kW * 100
};

// Candidate humidity registers on NIBE S-series accessories (AZ30/AZ33 / THS / RMU)
const CANDIDATE_HUMIDITY_REGS = [2221, 2222, 2219, 2220];

const PRIORITY_LABELS: Record<number, string> = {
  10: 'Viloläge',
  20: 'Varmvatten',
  30: 'Uppvärmning',
  40: 'Pool',
  60: 'Kyla',
};

export const HOT_WATER_DEMAND_LABELS: Record<number, string> = {
  0: 'Ekonomi',
  1: 'Normal',
  2: 'Lyx',
  4: 'Smart',
};

let txCounter = 1;
let cachedNibe: { data: NibeTelemetry; fetchedAt: number } | null = null;
const CACHE_MS = 12_000;

function readSingleRegister(
  socket: net.Socket,
  unitId: number,
  fc: 3 | 4,
  address: number,
  timeoutMs = 1100,
): Promise<number | null> {
  return new Promise((resolve) => {
    const txId = (txCounter = (txCounter % 65000) + 1);
    const req = Buffer.alloc(12);
    req.writeUInt16BE(txId, 0);
    req.writeUInt16BE(0, 2);
    req.writeUInt16BE(6, 4);
    req.writeUInt8(unitId, 6);
    req.writeUInt8(fc, 7);
    req.writeUInt16BE(address, 8);
    req.writeUInt16BE(1, 10);

    let settled = false;
    const done = (val: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('data', onData);
      resolve(val);
    };

    const timer = setTimeout(() => done(null), timeoutMs);

    const onData = (buf: Buffer) => {
      if (buf.length < 9) return;
      if (buf.readUInt16BE(0) !== txId) return;
      const respFc = buf.readUInt8(7);
      if (respFc & 0x80) {
        done(null);
        return;
      }
      if (buf.length >= 11) {
        done(buf.readUInt16BE(9));
      } else {
        done(null);
      }
    };

    socket.on('data', onData);
    socket.write(req);
  });
}

function writeSingleHoldingRegister(
  socket: net.Socket,
  unitId: number,
  address: number,
  value: number,
  timeoutMs = 1800,
): Promise<{ ok: boolean; exceptionCode?: number }> {
  return new Promise((resolve) => {
    const txId = (txCounter = (txCounter % 65000) + 1);
    const unsignedVal = value < 0 ? 0x10000 + value : value;
    const req = Buffer.alloc(12);
    req.writeUInt16BE(txId, 0);
    req.writeUInt16BE(0, 2);
    req.writeUInt16BE(6, 4);
    req.writeUInt8(unitId, 6);
    req.writeUInt8(6, 7); // FC06
    req.writeUInt16BE(address, 8);
    req.writeUInt16BE(unsignedVal & 0xffff, 10);

    let settled = false;
    const done = (res: { ok: boolean; exceptionCode?: number }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('data', onData);
      resolve(res);
    };

    const timer = setTimeout(() => done({ ok: false }), timeoutMs);

    const onData = (buf: Buffer) => {
      if (buf.length < 9) return;
      if (buf.readUInt16BE(0) !== txId) return;
      const respFc = buf.readUInt8(7);
      if (respFc & 0x80) {
        done({ ok: false, exceptionCode: buf.readUInt8(8) });
        return;
      }
      done({ ok: true });
    };

    socket.on('data', onData);
    socket.write(req);
  });
}

function decodeValue(raw: number | null, def: RegisterDef): number | null {
  if (raw === null) return null;
  if (def.signed && raw === 0x8000) return null;
  const signedVal = def.signed && raw > 0x7fff ? raw - 0x10000 : raw;
  return Number((signedVal / def.scale).toFixed(2));
}

function decodeHumidity(raw: number | null): number | null {
  if (raw === null || raw === 0x8000 || raw === 0xffff) return null;
  if (raw >= 50 && raw <= 1000) {
    const val = Number((raw / 10).toFixed(1));
    if (val >= 5 && val <= 100) return val;
  }
  if (raw >= 10 && raw <= 100) {
    return raw;
  }
  return null;
}

export async function readNibeModbus(
  cfg: ModbusConfig,
  forceRefresh = false,
): Promise<NibeTelemetry> {
  if (!forceRefresh && cachedNibe && Date.now() - cachedNibe.fetchedAt < CACHE_MS) {
    return cachedNibe.data;
  }

  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(3000);

    const fail = (message: string) => {
      socket.destroy();
      const errResult: NibeTelemetry = {
        source: 'nibe_modbus',
        connected: false,
        writable: false,
        name: 'NIBE S735-4',
        model: `Modbus TCP (${cfg.host}:${cfg.port})`,
        outdoorTemp: null,
        indoorTemp: null,
        indoorHumidity: null,
        targetTemp: null,
        hotWaterTemp: null,
        hotWaterChargingTemp: null,
        supplyTemp: null,
        returnTemp: null,
        deltaT: null,
        compressorHz: null,
        electricalAdditionKw: null,
        degreeMinutes: null,
        heatingCurve: null,
        curveOffset: null,
        moreHotWaterHours: null,
        operatingMode: null,
        lastUpdated: null,
        error: message,
      };
      cachedNibe = { data: errResult, fetchedAt: Date.now() };
      resolve(errResult);
    };

    socket.once('error', (err) => fail(`Kunde inte ansluta till NIBE Modbus: ${err.message}`));
    socket.once('timeout', () => fail('Timeout mot NIBE Modbus TCP'));

    socket.connect(cfg.port, cfg.host, async () => {
      try {
        const values: Record<string, number | null> = {};
        for (const [key, def] of Object.entries(REGISTERS)) {
          const raw = await readSingleRegister(socket, cfg.unitId, def.fc, def.address);
          values[key] = decodeValue(raw, def);
        }

        // Probe humidity register (explicit env var first, then standard NIBE accessory registers)
        let indoorHumidity: number | null = null;
        const regsToTry = cfg.humidityRegister
          ? [cfg.humidityRegister, ...CANDIDATE_HUMIDITY_REGS]
          : CANDIDATE_HUMIDITY_REGS;

        for (const reg of regsToTry) {
          const rawHum = await readSingleRegister(socket, cfg.unitId, 4, reg, 650);
          const decoded = decodeHumidity(rawHum);
          if (decoded !== null) {
            indoorHumidity = decoded;
            break;
          }
        }

        socket.end();

        const prioCode = values.priority != null ? Math.round(values.priority) : null;
        const supply = values.supplyTemp;
        const ret = values.returnTemp;
        const deltaT =
          supply != null && ret != null ? Number((supply - ret).toFixed(1)) : null;

        let curveOffset = values.curveOffset;
        if (curveOffset != null && Math.abs(curveOffset) > 15) {
          curveOffset = Number((curveOffset / 10).toFixed(1));
        }

        const hwDemandRaw =
          values.hotWaterDemand != null &&
          [0, 1, 2, 4].includes(Math.round(values.hotWaterDemand))
            ? Math.round(values.hotWaterDemand)
            : null;

        const activeSteps =
          values.activeAdditionSteps != null && values.activeAdditionSteps >= 0 && values.activeAdditionSteps <= 20
            ? Math.round(values.activeAdditionSteps)
            : null;

        const defrostMainCode = values.defrostMain != null ? Math.round(values.defrostMain) : null;
        const defrostSlaveCode = values.defrostRaw != null ? Math.round(values.defrostRaw) : null;
        const defrostCode =
          defrostMainCode === 1 || defrostMainCode === 2
            ? defrostMainCode
            : defrostSlaveCode === 1 || defrostSlaveCode === 2
              ? defrostSlaveCode
              : (defrostMainCode ?? defrostSlaveCode);
        const defrostState: 'off' | 'active' | 'passive' | null =
          defrostCode === 1 ? 'active' : defrostCode === 2 ? 'passive' : defrostCode === 0 ? 'off' : null;
        const defrostLabel =
          defrostState === 'active'
            ? 'Aktiv avfrostning'
            : defrostState === 'passive'
              ? 'Passiv avfrostning'
              : null;

        const alarmActive =
          values.alarmActive != null ? Math.round(values.alarmActive) === 1 : null;
        const alarmCode =
          values.alarmCode != null && values.alarmCode > 0 ? Math.round(values.alarmCode) : null;

        const exhaustAirTemp =
          values.exhaustAirTemp != null && values.exhaustAirTemp >= -10 && values.exhaustAirTemp <= 45
            ? values.exhaustAirTemp
            : null;
        const extractAirTemp =
          values.extractAirTemp != null && values.extractAirTemp >= -30 && values.extractAirTemp <= 40
            ? values.extractAirTemp
            : null;

        const rawAirflow = values.airflowM3h ?? values.airflowUnfilteredM3h;
        const airflowM3h =
          rawAirflow != null && rawAirflow >= 0 && rawAirflow <= 1000
            ? Number(rawAirflow.toFixed(1))
            : null;
        const airflowRefM3h =
          values.airflowRefM3h != null && values.airflowRefM3h >= 0 && values.airflowRefM3h <= 1000
            ? Number(values.airflowRefM3h.toFixed(1))
            : null;
        const rawDiffPa = values.airflowDiffPressureBp16Pa ?? values.airflowDiffPressureBp15Pa;
        const airflowDiffPressurePa =
          rawDiffPa != null && rawDiffPa >= -50 && rawDiffPa <= 1000
            ? Number(rawDiffPa.toFixed(1))
            : null;

        const fanSpeedPct =
          values.fanSpeedPct != null && values.fanSpeedPct >= 0 && values.fanSpeedPct <= 100
            ? Math.round(values.fanSpeedPct)
            : null;
        const fanSpeedNormalPct =
          values.fanSpeedNormalPct != null && values.fanSpeedNormalPct >= 0 && values.fanSpeedNormalPct <= 100
            ? Math.round(values.fanSpeedNormalPct)
            : null;
        const ventilationMode =
          values.ventilationMode != null && values.ventilationMode >= 0 && values.ventilationMode <= 4
            ? Math.round(values.ventilationMode)
            : null;
        const pumpSpeedPct =
          values.pumpSpeedPct != null && values.pumpSpeedPct >= 0 && values.pumpSpeedPct <= 100
            ? Math.round(values.pumpSpeedPct)
            : null;
        const calculatedSupplyTemp =
          values.calculatedSupplyTemp != null && values.calculatedSupplyTemp >= 10 && values.calculatedSupplyTemp <= 75
            ? values.calculatedSupplyTemp
            : null;

        const compHz = values.compressorHz;
        const elpKw = values.electricalAdditionKw ?? 0;
        const baseMode = prioCode != null ? (PRIORITY_LABELS[prioCode] ?? `Kod ${prioCode}`) : 'Aktiv';

        let operatingMode = baseMode;
        let compressorStatus: string | null = null;

        if (alarmActive) {
          operatingMode = alarmCode ? `Larm (#${alarmCode})` : 'Larm aktivt';
          compressorStatus = compHz != null && compHz > 1 ? 'Kör (larm)' : 'Stoppad (larm)';
        } else if (defrostLabel) {
          operatingMode = defrostLabel;
          compressorStatus = defrostLabel;
        } else if (compHz != null && compHz > 1) {
          compressorStatus = 'Kör';
        } else if (compHz === 0) {
          if (elpKw > 0.05) {
            compressorStatus = 'Av (endast elpatron)';
          } else if (prioCode === 10) {
            compressorStatus = 'Viloläge';
          } else if (extractAirTemp != null && extractAirTemp <= 2.5) {
            // Exhaust-air heat pump (S735) with 0 Hz and cold extract air is typically defrosting/recovering
            compressorStatus = 'Paus / avfrostning';
          } else {
            compressorStatus = 'Paus / väntar';
          }
        }

        const result: NibeTelemetry = {
          source: 'nibe_modbus',
          connected: true,
          writable: true,
          name: 'NIBE S735-4',
          model: `Lokal Modbus TCP (${cfg.host})`,
          outdoorTemp: values.outdoorTemp,
          indoorTemp: values.roomTemp,
          indoorHumidity,
          targetTemp: null,
          hotWaterTemp: values.hotWaterTop,
          hotWaterChargingTemp: values.hotWaterCharging,
          supplyTemp: supply,
          returnTemp: ret,
          deltaT,
          compressorHz: compHz,
          electricalAdditionKw: values.electricalAdditionKw,
          degreeMinutes: values.degreeMinutes,
          heatingCurve:
            values.heatingCurve != null && values.heatingCurve >= 0 && values.heatingCurve <= 15
              ? Math.round(values.heatingCurve)
              : null,
          curveOffset: curveOffset != null && Math.abs(curveOffset) <= 15 ? curveOffset : null,
          moreHotWaterHours:
            values.moreHotWater != null && values.moreHotWater >= 0 && values.moreHotWater <= 48
              ? Math.round(values.moreHotWater)
              : null,
          operatingMode,
          compressorStatus,
          defrostState,
          defrostLabel,
          alarmActive,
          alarmCode,
          exhaustAirTemp,
          extractAirTemp,
          airflowM3h,
          airflowRefM3h,
          airflowDiffPressurePa,
          fanSpeedPct,
          fanSpeedNormalPct,
          ventilationMode,
          pumpSpeedPct,
          calculatedSupplyTemp,
          settings: (() => {
            const rawStartAdd = values.startAdditionDm;
            const startAdditionDm =
              rawStartAdd != null && Math.abs(rawStartAdd) >= 50 && Math.abs(rawStartAdd) <= 3000
                ? -Math.abs(Math.round(rawStartAdd))
                : null;
            return {
              startAdditionDm,
              startAdditionSource: startAdditionDm != null ? ('modbus' as const) : ('default' as const),
              diffAdditionDm: null,
              maxAdditionKw: null,
              additionBlocked: null,
              hotWaterDemand: hwDemandRaw,
              hotWaterDemandLabel:
                hwDemandRaw != null ? (HOT_WATER_DEMAND_LABELS[hwDemandRaw] ?? null) : null,
              activeAdditionSteps: activeSteps,
              additionHoursTotal: null,
              additionHoursHeating: null,
              additionHoursHotWater: null,
              marginToAdditionDm: null,
              elpatronMinutesToday: 0,
              elpatronKwhToday: 0,
              recentElpatronEvents: [],
            };
          })(),
          lastUpdated: new Date().toISOString(),
        };

        cachedNibe = { data: result, fetchedAt: Date.now() };
        resolve(result);
      } catch (err) {
        fail(err instanceof Error ? err.message : 'Modbus läsfel');
      }
    });
  });
}

export type NibeControlCommand =
  | { type: 'hot_water'; hours: number }
  | { type: 'hot_water_demand'; mode: 0 | 1 | 2 | 4 }
  | { type: 'curve_offset'; offset: number }
  | { type: 'fan_speed_normal'; percent: number }
  | { type: 'ventilation_mode'; mode: 0 | 1 | 2 | 3 | 4 }
  | { type: 'block_addition'; block: boolean };

export async function writeNibeControl(
  cfg: ModbusConfig,
  command: NibeControlCommand,
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(3500);

    const fail = (error: string) => {
      socket.destroy();
      resolve({ ok: false, error });
    };

    socket.once('error', (err) => fail(`Kunde inte ansluta till NIBE: ${err.message}`));
    socket.once('timeout', () => fail('Timeout vid skrivning till NIBE Modbus'));

    socket.connect(cfg.port, cfg.host, async () => {
      try {
        let res: { ok: boolean; exceptionCode?: number };

        if (command.type === 'block_addition') {
          // NIBE S-series AUX over Modbus: reg 2740 = AUX ID (3 = block additional heat), reg 2741 = 1/0
          const r1 = await writeSingleHoldingRegister(socket, cfg.unitId, 2740, 3);
          if (!r1.ok) {
            res = r1;
          } else {
            res = await writeSingleHoldingRegister(socket, cfg.unitId, 2741, command.block ? 1 : 0);
          }
        } else if (command.type === 'fan_speed_normal') {
          // Safe clamp 25..100% on S735 normal exhaust fan speed (FC03 reg 109) and ensure Normal mode (reg 104 = 0)
          const pct = Math.max(25, Math.min(100, Math.round(command.percent)));
          const rSpeed = await writeSingleHoldingRegister(socket, cfg.unitId, 109, pct);
          if (!rSpeed.ok) {
            res = rSpeed;
          } else {
            await writeSingleHoldingRegister(socket, cfg.unitId, 104, 0);
            res = rSpeed;
          }
        } else if (command.type === 'ventilation_mode') {
          const modeVal = Math.max(0, Math.min(4, Math.round(command.mode)));
          res = await writeSingleHoldingRegister(socket, cfg.unitId, 104, modeVal);
        } else {
          const address =
            command.type === 'hot_water'
              ? 697
              : command.type === 'hot_water_demand'
                ? 56
                : 30;
          const rawValue =
            command.type === 'hot_water'
              ? Math.max(0, Math.min(24, Math.round(command.hours)))
              : command.type === 'hot_water_demand'
                ? command.mode
                : Math.max(-10, Math.min(10, Math.round(command.offset)));
          res = await writeSingleHoldingRegister(socket, cfg.unitId, address, rawValue);
        }

        socket.end();
        cachedNibe = null; // Force fresh read next request
        if (!res.ok) {
          const hint =
            res.exceptionCode === 2 || res.exceptionCode === 1 || res.exceptionCode === 4
              ? 'Kontrollera i NIBE meny 7.5.9 att "Endast läsbar Modbus" är AV.'
              : 'Pumpen nekade skrivningen (kontrollera meny 7.5.9 på din S735-4).';
          resolve({ ok: false, error: hint });
          return;
        }
        resolve({ ok: true });
      } catch (err) {
        fail(err instanceof Error ? err.message : 'Skrivfel mot NIBE Modbus');
      }
    });
  });
}
