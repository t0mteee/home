import net from 'node:net';
import type { NibeTelemetry } from '../shared/types.js';

interface ModbusConfig {
  host: string;
  port: number;
  unitId: number;
}

interface RegisterDef {
  address: number;
  fc: 3 | 4; // 3 = Holding Register, 4 = Input Register
  scale: number;
  signed: boolean;
}

// Verified NIBE S-series (S735 / S1155 / S1255) Modbus TCP register addresses
const REGISTERS: Record<string, RegisterDef> = {
  outdoorTemp: { address: 1, fc: 4, scale: 10, signed: true }, // BT1
  supplyTemp: { address: 5, fc: 4, scale: 10, signed: true }, // BT2
  returnTemp: { address: 7, fc: 4, scale: 10, signed: true }, // BT3
  hotWaterTop: { address: 8, fc: 4, scale: 10, signed: true }, // BT7
  hotWaterCharging: { address: 9, fc: 4, scale: 10, signed: true }, // BT6
  roomTemp: { address: 26, fc: 4, scale: 10, signed: true }, // BT50
  degreeMinutes: { address: 11, fc: 3, scale: 10, signed: true }, // DM
  priority: { address: 1028, fc: 4, scale: 1, signed: false }, // 10=Off, 20=HW, 30=Heat, 40=Pool, 60=Cool
  compressorHz: { address: 1046, fc: 4, scale: 1, signed: false },
  electricalAdditionKw: { address: 1027, fc: 4, scale: 100, signed: false },
};

const PRIORITY_LABELS: Record<number, string> = {
  10: 'Viloläge',
  20: 'Varmvatten',
  30: 'Uppvärmning',
  40: 'Pool',
  60: 'Kyla',
};

let txCounter = 1;
let cachedNibe: { data: NibeTelemetry; fetchedAt: number } | null = null;
const CACHE_MS = 15_000;

function readSingleRegister(
  socket: net.Socket,
  unitId: number,
  fc: 3 | 4,
  address: number,
  timeoutMs = 1200,
): Promise<number | null> {
  return new Promise((resolve) => {
    const txId = (txCounter = (txCounter % 65000) + 1);
    const req = Buffer.alloc(12);
    req.writeUInt16BE(txId, 0); // Transaction ID
    req.writeUInt16BE(0, 2); // Protocol ID (Modbus)
    req.writeUInt16BE(6, 4); // Length
    req.writeUInt8(unitId, 6); // Unit ID
    req.writeUInt8(fc, 7); // Function code (0x03 or 0x04)
    req.writeUInt16BE(address, 8); // Start address
    req.writeUInt16BE(1, 10); // Quantity = 1 register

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
      const respTxId = buf.readUInt16BE(0);
      if (respTxId !== txId) return;
      const respFc = buf.readUInt8(7);
      if (respFc & 0x80) {
        // Modbus exception (e.g. sensor not installed on this unit)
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

function decodeValue(raw: number | null, def: RegisterDef): number | null {
  if (raw === null) return null;
  // NIBE uses 0x8000 (-32768) to denote missing/disconnected sensor
  if (def.signed && raw === 0x8000) return null;
  const signedVal = def.signed && raw > 0x7fff ? raw - 0x10000 : raw;
  return Number((signedVal / def.scale).toFixed(2));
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
    socket.setTimeout(2500);

    const fail = (message: string) => {
      socket.destroy();
      const errResult: NibeTelemetry = {
        source: 'nibe_modbus',
        connected: false,
        name: 'NIBE S735-4',
        model: `Modbus TCP (${cfg.host}:${cfg.port})`,
        outdoorTemp: null,
        indoorTemp: null,
        targetTemp: null,
        hotWaterTemp: null,
        hotWaterChargingTemp: null,
        supplyTemp: null,
        returnTemp: null,
        compressorHz: null,
        electricalAdditionKw: null,
        degreeMinutes: null,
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

        socket.end();

        const prioCode = values.priority != null ? Math.round(values.priority) : null;
        const result: NibeTelemetry = {
          source: 'nibe_modbus',
          connected: true,
          name: 'NIBE S735-4',
          model: `Lokal Modbus TCP (${cfg.host})`,
          outdoorTemp: values.outdoorTemp,
          indoorTemp: values.roomTemp,
          targetTemp: null,
          hotWaterTemp: values.hotWaterTop,
          hotWaterChargingTemp: values.hotWaterCharging,
          supplyTemp: values.supplyTemp,
          returnTemp: values.returnTemp,
          compressorHz: values.compressorHz,
          electricalAdditionKw: values.electricalAdditionKw,
          degreeMinutes: values.degreeMinutes,
          operatingMode: prioCode != null ? (PRIORITY_LABELS[prioCode] ?? `Kod ${prioCode}`) : 'Aktiv',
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
