import React, { useState } from 'react';
import { Cable, CheckCircle2, ExternalLink, Plus, RefreshCw, X } from 'lucide-react';

interface VirtualCableHelpModalProps {
  onCreateBuiltInBus: (busName: string) => void;
  onRescanPorts: () => void;
  onClose: () => void;
}

export const VirtualCableHelpModal: React.FC<VirtualCableHelpModalProps> = ({
  onCreateBuiltInBus,
  onRescanPorts,
  onClose,
}) => {
  const [busName, setBusName] = useState('QLC+ Virtual MIDI Cable');
  const [created, setCreated] = useState(false);

  const handleCreate = () => {
    onCreateBuiltInBus(busName.trim() || 'QLC+ Virtual MIDI Cable');
    setCreated(true);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="virtual-cable-help-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-xl border border-slate-800 bg-surface shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-6 py-4">
          <div>
            <h2
              id="virtual-cable-help-title"
              className="font-display text-base font-semibold text-slate-50 flex items-center gap-2"
            >
              <Cable className="h-4 w-4 text-amber-400 shrink-0" />
              <span>1-Minute Windows Virtual MIDI Cable Setup</span>
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Windows needs a free virtual MIDI cable so apps on the same PC (like QLC+, Presenter,
              ProPresenter, and OBS) can talk to each other.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close virtual cable guide"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 text-xs text-slate-300">
          {/* Option 1: Built-in MIDI Director Bus */}
          <div className="rounded-xl border border-cyan-500/35 bg-cyan-500/10 p-4 space-y-3">
            <p className="text-sm font-semibold text-slate-100">
              Option 1: Create a Built-In Midi Director Bus (Instant)
            </p>
            <p className="text-xs text-slate-300">
              Add an internal virtual routing cable right now so you can test and wire routes
              immediately.
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={busName}
                onChange={(e) => setBusName(e.target.value)}
                className="flex-1 rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                placeholder="e.g., QLC+ Virtual MIDI Cable"
              />
              <button
                type="button"
                onClick={handleCreate}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create Cable Now</span>
              </button>
            </div>
            {created && (
              <p className="flex items-center gap-1.5 text-emerald-300 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>Created "{busName}" and added it to your Patchbay.</span>
              </p>
            )}
          </div>

          {/* Option 2: Free Tobias Erichsen loopMIDI for Windows OS-wide apps */}
          <div className="rounded-xl border border-slate-800 bg-well p-4 space-y-2.5">
            <p className="text-sm font-semibold text-slate-100">
              Option 2: Install Free Windows Driver (loopMIDI) for QLC+ / ProPresenter / OBS
            </p>
            <ol className="space-y-2 text-xs text-slate-300 list-decimal list-inside">
              <li>
                Download free <strong className="text-slate-100">loopMIDI</strong> by Tobias Erichsen
                from <span className="font-mono text-cyan-300">tobias-erichsen.de/software/loopmidi.html</span>.
              </li>
              <li>
                Open loopMIDI, type <strong className="text-slate-100">QLC+ Lighting</strong> in the
                port name box, and click the <strong className="text-slate-100">+</strong> button.
              </li>
              <li>
                Come back here and click <strong className="text-slate-100">Scan Ports Again</strong>
                —Midi Director automatically recognizes it and labels it for you.
              </li>
            </ol>
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  onRescanPorts();
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-canvas px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Scan Ports Again</span>
              </button>
              <a
                href="https://www.tobias-erichsen.de/software/loopmidi.html"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-canvas px-3.5 py-2 text-xs font-medium text-cyan-300 hover:border-cyan-500/60"
              >
                <span>Open loopMIDI Download Page</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-800 bg-canvas/60 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-700 px-4 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
