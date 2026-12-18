import React, { useState } from 'react';
import { X, Sliders, AlertTriangle } from 'lucide-react';
import { MidiPort, PatchRoute, RouteFilterConfig } from '../types/midi';

interface RouteFilterModalProps {
  route: PatchRoute;
  sourcePort: MidiPort;
  destPort: MidiPort;
  showLocked: boolean;
  onSave: (routeId: string, filter: RouteFilterConfig, label: string) => void;
  onClose: () => void;
}

export const RouteFilterModal: React.FC<RouteFilterModalProps> = ({
  route,
  sourcePort,
  destPort,
  showLocked,
  onSave,
  onClose,
}) => {
  const [filter, setFilter] = useState<RouteFilterConfig>({ ...route.filter });
  const [label, setLabel] = useState<string>(route.label || '');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(route.id, filter, label.trim());
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="route-filter-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-800 bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Sliders className="h-4 w-4 text-cyan-400 shrink-0" />
            <div className="min-w-0">
              <h2
                id="route-filter-title"
                className="font-display text-base font-semibold text-slate-100 truncate"
              >
                Route Filter & Channel Map
              </h2>
              <p className="text-xs text-slate-400 truncate">
                {sourcePort.shortName} &rarr; {destPort.shortName}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close route filter settings"
            className="rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5 p-6">
          {route.loopWarning && (
            <div className="flex items-start gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 text-amber-400 shrink-0" />
              <div>
                <p className="font-semibold text-amber-300">Feedback Loop Detected</p>
                <p className="mt-0.5 text-amber-200/80">
                  This connection forms a cycle across duplex loopback or Wi-Fi ports. Loop Storm
                  Protection automatically pauses infinite packet loops.
                </p>
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="route-label"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Route Description
            </label>
            <input
              id="route-label"
              type="text"
              value={label}
              disabled={showLocked}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g., Prime iPad Cues -> Local Lighting Scenes"
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="source-ch"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Listen to Input Channel
              </label>
              <select
                id="source-ch"
                disabled={showLocked}
                value={filter.sourceChannel}
                onChange={(e) =>
                  setFilter((prev) => ({
                    ...prev,
                    sourceChannel: e.target.value === 'all' ? 'all' : Number(e.target.value),
                  }))
                }
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
              >
                <option value="all">All Channels (1–16)</option>
                {Array.from({ length: 16 }, (_, i) => i + 1).map((ch) => (
                  <option key={ch} value={ch}>
                    Channel {ch}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="target-ch"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Remap Output Channel
              </label>
              <select
                id="target-ch"
                disabled={showLocked}
                value={filter.targetChannel}
                onChange={(e) =>
                  setFilter((prev) => ({
                    ...prev,
                    targetChannel:
                      e.target.value === 'preserve' ? 'preserve' : Number(e.target.value),
                  }))
                }
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-60"
              >
                <option value="preserve">Preserve Original</option>
                {Array.from({ length: 16 }, (_, i) => i + 1).map((ch) => (
                  <option key={ch} value={ch}>
                    Force to Channel {ch}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <span className="block text-xs font-medium text-slate-300 mb-2">
              Allowed MIDI Message Types
            </span>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {(
                [
                  ['allowNotes', 'Notes (On/Off)'],
                  ['allowCC', 'Control Change'],
                  ['allowPC', 'Program Change'],
                  ['allowSysEx', 'MSC & SysEx'],
                  ['allowClock', 'MIDI Clock'],
                ] as const
              ).map(([key, title]) => (
                <label
                  key={key}
                  className="flex items-center gap-2 rounded-lg border border-slate-800 bg-canvas px-3 py-2 text-xs text-slate-200 cursor-pointer hover:border-slate-700"
                >
                  <input
                    type="checkbox"
                    disabled={showLocked}
                    checked={filter[key]}
                    onChange={(e) =>
                      setFilter((prev) => ({ ...prev, [key]: e.target.checked }))
                    }
                    className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 accent-cyan-500"
                  />
                  <span>{title}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <label htmlFor="delay-ms" className="font-medium text-slate-300">
                  Sync Delay Offset
                </label>
                <span className="font-mono tabular-nums text-cyan-400">
                  {filter.delayMs} ms
                </span>
              </div>
              <input
                id="delay-ms"
                type="range"
                min={0}
                max={250}
                step={5}
                disabled={showLocked}
                value={filter.delayMs}
                onChange={(e) =>
                  setFilter((prev) => ({ ...prev, delayMs: Number(e.target.value) }))
                }
                className="w-full accent-cyan-500"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Useful for aligning lighting hits with video switcher latency.
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <label htmlFor="vel-scale" className="font-medium text-slate-300">
                  Velocity Scale
                </label>
                <span className="font-mono tabular-nums text-cyan-400">
                  {Math.round(filter.velocityScale * 100)}%
                </span>
              </div>
              <input
                id="vel-scale"
                type="range"
                min={0.25}
                max={2}
                step={0.05}
                disabled={showLocked}
                value={filter.velocityScale}
                onChange={(e) =>
                  setFilter((prev) => ({ ...prev, velocityScale: Number(e.target.value) }))
                }
                className="w-full accent-cyan-500"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={showLocked}
              className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              Apply Route Settings
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
