import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  EyeOff,
  GripVertical,
} from 'lucide-react';
import type { ReactNode } from 'react';

export type WidgetId =
  | 'live'
  | 'strategy'
  | 'price'
  | 'nibe'
  | 'solar'
  | 'ev'
  | 'history'
  | 'calendar'
  | 'weather'
  | 'appliances';

export type WidgetSpan = 3 | 4 | 5 | 6 | 7 | 8 | 9 | 12;

export interface WidgetConfig {
  id: WidgetId;
  span: WidgetSpan;
  collapsed: boolean;
  hidden: boolean;
}

export const WIDGET_TITLES: Record<WidgetId, string> = {
  live: 'Realtid & energiflöde',
  strategy: 'Smart strategi & planering',
  price: 'Elpris & förbrukning',
  nibe: 'NIBE S735-4',
  solar: 'Solceller & prognos',
  ev: 'Elbil, laddbox & Grid Rewards',
  history: 'Förbrukningshistorik',
  calendar: 'Familjekalender',
  weather: 'Väder · SMHI',
  appliances: 'Vitvaror · Siemens',
};

export const DEFAULT_WIDGET_LAYOUT: WidgetConfig[] = [
  { id: 'live', span: 7, collapsed: false, hidden: false },
  { id: 'strategy', span: 5, collapsed: false, hidden: false },
  { id: 'price', span: 12, collapsed: false, hidden: false },
  { id: 'nibe', span: 6, collapsed: false, hidden: false },
  { id: 'solar', span: 6, collapsed: false, hidden: false },
  { id: 'ev', span: 6, collapsed: false, hidden: false },
  { id: 'history', span: 6, collapsed: false, hidden: false },
  { id: 'weather', span: 6, collapsed: false, hidden: false },
  { id: 'calendar', span: 6, collapsed: false, hidden: false },
  { id: 'appliances', span: 12, collapsed: false, hidden: false },
];

const SIZE_OPTIONS: Array<{ span: WidgetSpan; label: string }> = [
  { span: 3, label: '1/4' },
  { span: 4, label: '1/3' },
  { span: 6, label: '1/2' },
  { span: 8, label: '2/3' },
  { span: 9, label: '3/4' },
  { span: 12, label: 'Hel' },
];

interface DashboardWidgetProps {
  cfg: WidgetConfig;
  editMode: boolean;
  isDragging: boolean;
  isDragOver: boolean;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  onDragStart: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: () => void;
  onMove: (dir: -1 | 1) => void;
  onChangeSpan: (span: WidgetSpan) => void;
  onToggleCollapse: () => void;
  onHide: () => void;
  children: ReactNode;
}

export function DashboardWidget({
  cfg,
  editMode,
  isDragging,
  isDragOver,
  canMoveLeft,
  canMoveRight,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onMove,
  onChangeSpan,
  onToggleCollapse,
  onHide,
  children,
}: DashboardWidgetProps) {
  const title = WIDGET_TITLES[cfg.id];
  const displaySpan = cfg.span === 5 ? 6 : cfg.span === 7 ? 6 : cfg.span;

  return (
    <div
      className={`widget-slot ${editMode ? 'is-editing' : ''} ${
        isDragging ? 'is-dragging' : ''
      } ${isDragOver ? 'is-drag-over' : ''} ${cfg.collapsed ? 'is-collapsed' : ''}`}
      style={{ '--col-span': cfg.span } as React.CSSProperties}
      draggable={editMode}
      onDragStart={(e) => {
        if (!editMode) return;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', cfg.id);
        onDragStart();
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      {editMode && (
        <div className="widget-toolbar" aria-label={`Anpassa ${title}`}>
          <div className="widget-toolbar-left">
            <span className="widget-drag-handle" title="Dra för att flytta">
              <GripVertical size={14} />
              <strong>{title}</strong>
            </span>
            <div className="widget-move-btns">
              <button
                type="button"
                className="widget-mini-btn"
                disabled={!canMoveLeft}
                onClick={() => onMove(-1)}
                title="Flytta bakåt"
                aria-label="Flytta bakåt"
              >
                <ArrowLeft size={12} />
              </button>
              <button
                type="button"
                className="widget-mini-btn"
                disabled={!canMoveRight}
                onClick={() => onMove(1)}
                title="Flytta framåt"
                aria-label="Flytta framåt"
              >
                <ArrowRight size={12} />
              </button>
            </div>
          </div>

          <div className="widget-toolbar-right">
            <div className="widget-size-group" role="group" aria-label="Bredd">
              {SIZE_OPTIONS.map((opt) => (
                <button
                  key={opt.span}
                  type="button"
                  className={`widget-size-btn ${
                    cfg.span === opt.span || (displaySpan === opt.span && cfg.span !== 5 && cfg.span !== 7)
                      ? 'active'
                      : ''
                  }`}
                  onClick={() => onChangeSpan(opt.span)}
                  title={`Bredd: ${opt.label}`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="widget-mini-btn"
              onClick={onToggleCollapse}
              title={cfg.collapsed ? 'Expandera kort' : 'Minimera kort'}
              aria-label={cfg.collapsed ? 'Expandera kort' : 'Minimera kort'}
            >
              {cfg.collapsed ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
            </button>

            <button
              type="button"
              className="widget-mini-btn is-danger"
              onClick={onHide}
              title="Dölj kort"
              aria-label="Dölj kort"
            >
              <EyeOff size={13} />
            </button>
          </div>
        </div>
      )}

      {cfg.collapsed ? (
        <button
          type="button"
          className="widget-collapsed-bar panel"
          onClick={onToggleCollapse}
          title="Klicka för att visa hela kortet"
        >
          <span className="widget-collapsed-title">{title}</span>
          <span className="widget-collapsed-action">
            Visa
            <ChevronDown size={14} />
          </span>
        </button>
      ) : (
        <div className="widget-body">{children}</div>
      )}
    </div>
  );
}
