import {
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Sun,
} from 'lucide-react';

export function compassDirection(deg: number | null): string {
  if (deg == null || !Number.isFinite(deg)) return '';
  const dirs = ['N', 'NO', 'O', 'SO', 'S', 'SV', 'V', 'NV'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

export function formatSignedTemp(tempC: number | null): string {
  if (tempC == null || !Number.isFinite(tempC)) return '—';
  const rounded = Number(tempC.toFixed(1));
  const absStr = Math.abs(rounded).toFixed(1).replace('.', ',');
  if (rounded < 0) return `−${absStr}°`;
  return `${absStr}°`;
}

export function formatShortTemp(tempC: number | null): string {
  if (tempC == null || !Number.isFinite(tempC)) return '—';
  const rounded = Math.round(tempC);
  if (rounded < 0) return `−${Math.abs(rounded)}°`;
  return `${rounded}°`;
}

export function shortConditionLabel(text: string): string {
  return text
    .replace(/^Växlande molnighet$/i, 'Växlande')
    .replace(/^Lätt snöblandat regn$/i, 'Snöblandat')
    .replace(/^Kraftigt snöblandat regn$/i, 'Snöblandat')
    .replace(/^Snöblandad skur$/i, 'Snöbl. skur')
    .replace(/^Lätt snöblandad skur$/i, 'Snöbl. skur')
    .replace(/^Kraftig snöblandad skur$/i, 'Snöbl. skur');
}

export function WeatherSymbolIcon({
  code,
  size = 18,
}: {
  code: number | null;
  size?: number;
}) {
  if (code == null) {
    return <Cloud size={size} className="wx-icon is-cloud" />;
  }
  if (code === 1 || code === 2) {
    return <Sun size={size} className="wx-icon is-sun" />;
  }
  if (code === 3 || code === 4) {
    return <CloudSun size={size} className="wx-icon is-partly" />;
  }
  if (code === 5 || code === 6) {
    return <Cloud size={size} className="wx-icon is-cloud" />;
  }
  if (code === 7) {
    return <CloudFog size={size} className="wx-icon is-cloud" />;
  }
  if (code === 11 || code === 21) {
    return <CloudLightning size={size} className="wx-icon is-storm" />;
  }
  if ((code >= 12 && code <= 17) || (code >= 22 && code <= 27)) {
    return <CloudSnow size={size} className="wx-icon is-snow" />;
  }
  return <CloudRain size={size} className="wx-icon is-rain" />;
}
