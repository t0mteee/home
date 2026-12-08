import { Droplets, Flame, Lightbulb, Minus, Plus, Thermometer } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { IntegrationStatus, NibeTelemetry, NibeTip, PricePoint } from '../../shared/types';
import { formatTemp } from '../utils/format';

interface NibeCardProps {
  nibe: NibeTelemetry;
  status: IntegrationStatus;
  currentPrice: PricePoint | null;
  onRefresh: () => void;
}

function buildNibeTips(nibe: NibeTelemetry, currentPrice: PricePoint | null): NibeTip[] {
  const tips: NibeTip[] = [];
  if (!nibe.connected) return tips;

  if (nibe.electricalAdditionKw != null && nibe.electricalAdditionKw > 0.05) {
    tips.push({
      tone: 'alert',
      title: `Elpatronen kör (${nibe.electricalAdditionKw.toFixed(1)} kW)`,
      detail:
        'Direktel är 3–4× dyrare än kompressorn. Om det inte är extremkyla, kolla gradminuter och värmekurva (meny 1.30 / 7.1.10).',
    });
  } else if (nibe.degreeMinutes != null && nibe.degreeMinutes <= -450) {
    tips.push({
      tone: 'warn',
      title: `Gradminuter lågt (${Math.round(nibe.degreeMinutes)} GM)`,
      detail:
        'Närmar sig startgräns för elpatron (ofta -600 till -700 GM). Håll koll om kylan håller i sig — ibland räcker ett högre flöde eller lätt justerad kurva.',
    });
  }

  if (nibe.deltaT != null) {
    if (nibe.deltaT >= 4 && nibe.deltaT <= 7.5) {
      tips.push({
        tone: 'good',
        title: `Bra Delta-T (${nibe.deltaT.toFixed(1).replace('.', ',')} °C)`,
        detail:
          'Skillnaden mellan framledning och retur ligger i ett effektivt intervall för god värmeavgivning och hög verkningsgrad.',
      });
    } else if (nibe.deltaT < 3.5 && nibe.compressorHz && nibe.compressorHz > 20) {
      tips.push({
        tone: 'neutral',
        title: `Låg Delta-T (${nibe.deltaT.toFixed(1).replace('.', ',')} °C)`,
        detail:
          'Cirkulationspumpen kan gå lite fort i förhållande till värmeuttaget. Öppna termostater fullt och finjustera kurvan.',
      });
    } else if (nibe.deltaT > 9) {
      tips.push({
        tone: 'warn',
        title: `Hög Delta-T (${nibe.deltaT.toFixed(1).replace('.', ',')} °C)`,
        detail:
          'Kontrollera att radiator-/golvvärmetermostater inte stryper flödet i huset — högt flöde ger lägre framledning och bättre COP.',
      });
    }
  }

  if (
    currentPrice &&
    (currentPrice.level === 'VERY_CHEAP' || currentPrice.level === 'CHEAP') &&
    nibe.hotWaterTemp != null &&
    nibe.hotWaterTemp < 53
  ) {
    tips.push({
      tone: 'good',
      title: 'Billig el just nu — bra läge för varmvatten',
      detail:
        'Kör gärna "Extra varmvatten" under lågpristimmarna så slipper pumpen ladda varmvatten under dyrare toppar.',
    });
  } else if (
    currentPrice &&
    (currentPrice.level === 'EXPENSIVE' || currentPrice.level === 'VERY_EXPENSIVE') &&
    nibe.hotWaterTemp != null &&
    nibe.hotWaterTemp >= 50
  ) {
    tips.push({
      tone: 'neutral',
      title: `Dyrt elpris nu — varmvattnet räcker (${nibe.hotWaterTemp.toFixed(1).replace('.', ',')} °C)`,
      detail: 'Bra buffert i beredaren; undvik extra varmvatten tills priset sjunker.',
    });
  }

  return tips.slice(0, 2);
}

export function NibeCard({ nibe, status, currentPrice, onRefresh }: NibeCardProps) {
  const [busyCmd, setBusyCmd] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'good' | 'warn'; text: string } | null>(null);

  const elpatronActive = nibe.electricalAdditionKw != null && nibe.electricalAdditionKw > 0.05;
  const hotWaterBoostOn = (nibe.moreHotWaterHours ?? 0) > 0;
  const tips = useMemo(() => buildNibeTips(nibe, currentPrice), [nibe, currentPrice]);

  const sendControl = async (payload: { type: 'hot_water'; hours: number } | { type: 'curve_offset'; offset: number }) => {
    setBusyCmd(payload.type);
    setFeedback(null);
    try {
      const res = await fetch('/api/nibe/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { ok: boolean; error?: string; demo?: boolean };
      if (!res.ok || !json.ok) {
        setFeedback({
          tone: 'warn',
          text: json.error || 'Kunde inte skriva till NIBE Modbus.',
        });
      } else {
        setFeedback({
          tone: 'good',
          text:
            payload.type === 'hot_water'
              ? payload.hours > 0
                ? 'Extra varmvatten (3h) aktiverat!'
                : 'Extra varmvatten avstängt.'
              : `Kurvförskjutning ändrad till ${payload.offset > 0 ? `+${payload.offset}` : payload.offset}.`,
        });
        setTimeout(() => onRefresh(), 800);
      }
    } catch {
      setFeedback({ tone: 'warn', text: 'Nätverksfel mot servern.' });
    } finally {
      setBusyCmd(null);
    }
  };

  return (
    <section className="panel" aria-label="NIBE S735-4 värmepump">
      <div className="panel-header">
        <div className="panel-title-group">
          <span className="panel-eyebrow">Frånluftsvärmepump · Modbus TCP</span>
          <h2 className="panel-heading">{nibe.name || 'NIBE S735-4'}</h2>
        </div>

        <span
          className={`tone-tag ${
            elpatronActive ? 'alert' : nibe.connected ? 'good' : 'neutral'
          }`}
        >
          {elpatronActive ? (
            <>
              <Flame size={13} />
              Elpatron ({nibe.electricalAdditionKw?.toFixed(1)} kW)
            </>
          ) : nibe.connected ? (
            nibe.operatingMode || 'Aktiv'
          ) : (
            'Ej ansluten'
          )}
        </span>
      </div>

      <div className="nibe-metrics-grid">
        <div className="nibe-metric">
          <span className="nibe-metric-label">Innetemp</span>
          <span className="nibe-metric-val">{formatTemp(nibe.indoorTemp)}</span>
          {nibe.indoorHumidity != null && (
            <span className="nibe-metric-sub">
              <Droplets size={11} /> {nibe.indoorHumidity.toFixed(0)} % RF
            </span>
          )}
        </div>
        <div className="nibe-metric">
          <span className="nibe-metric-label">Utetemp</span>
          <span className="nibe-metric-val">{formatTemp(nibe.outdoorTemp)}</span>
        </div>
        <div className="nibe-metric">
          <span className="nibe-metric-label">Varmvatten</span>
          <span className="nibe-metric-val good">{formatTemp(nibe.hotWaterTemp)}</span>
        </div>
        <div className="nibe-metric">
          <span className="nibe-metric-label">Elpatron</span>
          <span className={`nibe-metric-val ${elpatronActive ? 'alert' : 'good'}`}>
            {nibe.electricalAdditionKw == null
              ? '—'
              : elpatronActive
                ? `${nibe.electricalAdditionKw.toFixed(1)} kW`
                : 'Av'}
          </span>
        </div>
      </div>

      <div className="stat-row">
        <div className="stat-cell">
          <span>Framledning / Retur</span>
          <strong>
            {formatTemp(nibe.supplyTemp)} / {formatTemp(nibe.returnTemp)}
            {nibe.deltaT != null ? ` (Δ${nibe.deltaT.toFixed(1).replace('.', ',')}°)` : ''}
          </strong>
        </div>
        <div className="stat-cell">
          <span>Kompressor</span>
          <strong>
            {nibe.compressorHz != null
              ? `${nibe.compressorHz.toLocaleString('sv-SE', { maximumFractionDigits: 1 })} Hz`
              : '—'}
          </strong>
        </div>
        <div className="stat-cell">
          <span>Gradminuter</span>
          <strong>
            {nibe.degreeMinutes != null ? `${Math.round(nibe.degreeMinutes)} GM` : '—'}
          </strong>
        </div>
      </div>

      {/* Direct Modbus Quick Controls */}
      {nibe.connected && nibe.writable && (
        <div className="nibe-controls-row">
          <button
            id="btn-nibe-hotwater"
            type="button"
            className={`icon-btn ${hotWaterBoostOn ? 'is-primary' : ''}`}
            disabled={busyCmd !== null}
            onClick={() =>
              sendControl({ type: 'hot_water', hours: hotWaterBoostOn ? 0 : 3 })
            }
          >
            <Flame size={14} />
            {hotWaterBoostOn
              ? `Extra varmvatten på (${nibe.moreHotWaterHours}h) — Stäng av`
              : 'Extra varmvatten (3h)'}
          </button>

          {nibe.curveOffset != null && (
            <div className="stepper-control" aria-label="Värmekurva förskjutning">
              <span className="stepper-label">
                Kurva {nibe.heatingCurve ?? '—'} (
                {nibe.curveOffset > 0 ? `+${nibe.curveOffset}` : nibe.curveOffset})
              </span>
              <button
                type="button"
                className="icon-btn"
                style={{ height: 30, padding: '0 8px' }}
                disabled={busyCmd !== null || nibe.curveOffset <= -10}
                onClick={() =>
                  sendControl({
                    type: 'curve_offset',
                    offset: Math.round((nibe.curveOffset ?? 0) - 1),
                  })
                }
                aria-label="Sänk kurvförskjutning"
              >
                <Minus size={13} />
              </button>
              <button
                type="button"
                className="icon-btn"
                style={{ height: 30, padding: '0 8px' }}
                disabled={busyCmd !== null || nibe.curveOffset >= 10}
                onClick={() =>
                  sendControl({
                    type: 'curve_offset',
                    offset: Math.round((nibe.curveOffset ?? 0) + 1),
                  })
                }
                aria-label="Höj kurvförskjutning"
              >
                <Plus size={13} />
              </button>
            </div>
          )}
        </div>
      )}

      {feedback && (
        <div className={`inline-note ${feedback.tone}`}>
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Smart live coaching tips */}
      {tips.length > 0 && (
        <div className="tips-list" aria-label="Smarta tips för NIBE">
          {tips.map((tip) => (
            <div className={`tip-item ${tip.tone}`} key={tip.title}>
              <Lightbulb size={15} style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <strong>{tip.title}</strong>
                <p>{tip.detail}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {nibe.connected && nibe.indoorHumidity == null && status.nibeModbusConnected && (
        <div className="subtle-hint">
          <Thermometer size={13} />
          <span>
            Saknar du luftfuktighet från trådlösa givaren? Exportera register-CSV via USB i meny{' '}
            <code>7.5.9</code> och ange <code>NIBE_MODBUS_HUMIDITY_REG</code> i{' '}
            <code>.env.local</code>.
          </span>
        </div>
      )}
    </section>
  );
}
