import React, { useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, GitBranch, Lock, X } from 'lucide-react';
import { MidiPort, SharedPresetRecord } from '../types/midi';

interface DeviceRemappingModalProps {
  sharedPreset: SharedPresetRecord;
  localPorts: MidiPort[];
  onCancel: () => void;
  onConfirm: (sharedPreset: SharedPresetRecord, mapping: Record<string, string>) => void;
}

function pickBestLocalPortId(logicalPort: MidiPort, localPorts: MidiPort[]): string {
  // 1. Exact ID match
  const exactId = localPorts.find((p) => p.id === logicalPort.id);
  if (exactId) return exactId.id;

  // 2. Same transport + similar name keyword
  const keywords = logicalPort.name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  const nameAndTransport = localPorts.find(
    (p) =>
      p.transport === logicalPort.transport &&
      keywords.some((kw) => p.name.toLowerCase().includes(kw))
  );
  if (nameAndTransport) return nameAndTransport.id;

  // 3. Fallback: create a dedicated local virtual port for this logical role
  return '__create_virtual__';
}

export const DeviceRemappingModal: React.FC<DeviceRemappingModalProps> = ({
  sharedPreset,
  localPorts,
  onCancel,
  onConfirm,
}) => {
  const [mapping, setMapping] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const port of sharedPreset.profile.ports) {
      initial[port.id] = pickBestLocalPortId(port, localPorts);
    }
    return initial;
  });

  const activeRouteCount = useMemo(
    () => sharedPreset.profile.routes.filter((r) => r.enabled).length,
    [sharedPreset.profile.routes]
  );

  const mappedLocalCount = useMemo(
    () =>
      Object.values(mapping).filter((val) => val && val !== '__create_virtual__').length,
    [mapping]
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="remap-modal-title"
    >
      <div className="w-full max-w-2xl rounded-xl border border-slate-700 bg-surface shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 bg-sidebar px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-cyan-400 shrink-0" />
              <h2
                id="remap-modal-title"
                className="font-display text-base font-semibold text-slate-50"
              >
                Map Preset Devices to Your Local MIDI Ports
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Code{' '}
              <span className="font-mono font-bold text-cyan-300">
                {sharedPreset.shareCode}
              </span>{' '}
              · <strong className="text-slate-200">{sharedPreset.clientName}</strong> (
              {sharedPreset.venueRoom})
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close device remapping modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {sharedPreset.commissioningNotes && (
            <div className="rounded-lg border border-slate-800 bg-well px-3.5 py-2.5 text-xs text-slate-300 leading-relaxed">
              <span className="font-semibold text-slate-100">Integrator Notes: </span>
              {sharedPreset.commissioningNotes}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>
              Assign each logical role in this preset to an actual local MIDI port on your PC, or
              keep it as a new virtual port.
            </span>
            <span className="font-mono text-cyan-400">
              {sharedPreset.profile.ports.length} roles · {activeRouteCount} routes
            </span>
          </div>

          <div className="space-y-2.5">
            {sharedPreset.profile.ports.map((logicalPort) => (
              <div
                key={logicalPort.id}
                className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center gap-3 rounded-xl border border-slate-800 bg-well p-3.5"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-100 truncate">
                    {logicalPort.name}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-400 truncate">
                    {logicalPort.role} ·{' '}
                    <span className="font-mono uppercase">{logicalPort.transport}</span>
                  </p>
                </div>

                <ArrowRight className="hidden sm:block h-4 w-4 text-slate-500 shrink-0" />

                <select
                  aria-label={`Map ${logicalPort.name} to local port`}
                  value={mapping[logicalPort.id] || '__create_virtual__'}
                  onChange={(e) =>
                    setMapping((prev) => ({ ...prev, [logicalPort.id]: e.target.value }))
                  }
                  className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                >
                  <option value="__create_virtual__">
                    + Create Local Virtual Port ({logicalPort.shortName})
                  </option>
                  {localPorts.map((lp) => (
                    <option key={lp.id} value={lp.id}>
                      {lp.name} [{lp.transport.toUpperCase()}]
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 bg-sidebar px-6 py-4">
          <div className="text-xs text-slate-400 flex items-center gap-2">
            <span>
              {mappedLocalCount} mapped to existing local ports ·{' '}
              {sharedPreset.profile.ports.length - mappedLocalCount} new virtual
            </span>
            {sharedPreset.lockOnClientLoad && (
              <span className="inline-flex items-center gap-1 text-amber-300">
                <Lock className="h-3 w-3" /> Show Lock on load
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg border border-slate-700 bg-well px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-slate-100"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onConfirm(sharedPreset, mapping)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Apply {activeRouteCount} Remapped Routes</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
