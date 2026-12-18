import React, { useState } from 'react';
import {
  Cable,
  CircleDot,
  Laptop,
  Plus,
  ShieldCheck,
  Trash2,
  Usb,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import { MidiPort } from '../types/midi';
import { encodeMidiBytes } from '../engine/midiCodec';

interface LoopbackViewProps {
  ports: MidiPort[];
  showLocked: boolean;
  webMidiSupported: boolean;
  webMidiPermission: 'idle' | 'granted' | 'denied' | 'unsupported';
  hardwareCounts: { inputs: number; outputs: number };
  onConnectWebMidi: () => void;
  onAddPort: (
    port: Omit<MidiPort, 'id' | 'packetsIn' | 'packetsOut' | 'lastActivityAt'>
  ) => void;
  onToggleMute: (portId: string) => void;
  onToggleConnected: (portId: string) => void;
  onDeletePort: (portId: string) => void;
  onSendTest: (portId: string, bytes: number[], summary: string) => void;
}

const LOOPBACK_TEMPLATES = [
  {
    name: 'Presenter by WorshipTools',
    role: 'Local Virtual Loopback · Lyrics & Lighting Scene Notes',
  },
  {
    name: 'Local Lighting App (Onyx / Lightkey)',
    role: 'Local Virtual Loopback · Same-PC DMX Scene Trigger',
  },
  {
    name: 'ProPresenter 7 MIDI Bus',
    role: 'Local Virtual Loopback · Slides & Stage Display',
  },
  {
    name: 'Ableton Live Playback Bus',
    role: 'Local Virtual Loopback · Multitrack Cue Automation',
  },
  {
    name: 'OBS / vMix Broadcast Bus',
    role: 'Local Virtual Loopback · Automated Camera Switching',
  },
];

export const LoopbackView: React.FC<LoopbackViewProps> = ({
  ports,
  showLocked,
  webMidiSupported,
  webMidiPermission,
  hardwareCounts,
  onConnectWebMidi,
  onAddPort,
  onToggleMute,
  onToggleConnected,
  onDeletePort,
  onSendTest,
}) => {
  const [portName, setPortName] = useState('');
  const [portRole, setPortRole] = useState('Local Virtual Loopback · App-to-App Cable');
  const [autoMuteLoop, setAutoMuteLoop] = useState(true);

  // Add physical USB / 5-Pin DIN MIDI hardware form state
  const [hwName, setHwName] = useState('');
  const [hwType, setHwType] = useState<'hardware-din' | 'hardware-usb'>('hardware-din');
  const [hwDirection, setHwDirection] = useState<'duplex' | 'input' | 'output'>('duplex');
  const [hwThru, setHwThru] = useState(true);

  const loopbackPorts = ports.filter((p) => p.transport === 'loopback');
  const hardwarePorts = ports.filter(
    (p) => p.transport === 'hardware-usb' || p.transport === 'hardware-din'
  );

  const handleCreatePort = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = portName.trim();
    if (!cleaned) return;
    onAddPort({
      name: cleaned,
      shortName: cleaned.slice(0, 16),
      transport: 'loopback',
      direction: 'duplex',
      role: portRole.trim() || 'Local Virtual Loopback · App-to-App Cable',
      connected: true,
      muted: false,
      latencyMs: 0.2,
      autoMuteOnLoop: autoMuteLoop,
    });
    setPortName('');
  };

  const handleAddHardware = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = hwName.trim();
    if (!cleaned) return;
    onAddPort({
      name: cleaned,
      shortName: cleaned.slice(0, 16),
      transport: hwType,
      direction: hwDirection,
      role:
        hwType === 'hardware-din'
          ? `5-Pin DIN Hardware MIDI Port${hwThru ? ' · Hardware Thru Active' : ''}`
          : 'USB-MIDI Class-Compliant Hardware Interface',
      hardwareConnector: hwType === 'hardware-din' ? '5-Pin DIN' : 'USB-MIDI',
      midiThruEnabled: hwThru,
      connected: true,
      muted: false,
      latencyMs: hwType === 'hardware-din' ? 0.8 : 0.4,
    });
    setHwName('');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
            Local Loopback, 5-Pin DIN &amp; USB Hardware
          </h1>
          <p className="mt-1 text-sm text-slate-400 max-w-2xl">
            Manage virtual Windows cables between local apps and handle every physical USB-MIDI
            interface or 5-Pin DIN MIDI port attached to the booth computer.
          </p>
        </div>

        <button
          type="button"
          onClick={onConnectWebMidi}
          disabled={!webMidiSupported}
          className="inline-flex items-center gap-2 rounded-lg border border-cyan-500/50 bg-cyan-500/10 px-4 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
        >
          <Usb className="h-3.5 w-3.5" />
          <span>
            {webMidiPermission === 'granted'
              ? `Rescan OS MIDI Hardware (${hardwareCounts.inputs} In / ${hardwareCounts.outputs} Out)`
              : 'Auto-Detect Plugged-In USB & DIN MIDI'}
          </span>
        </button>
      </div>

      {/* Create New Virtual Loopback Cable */}
      <section className="rounded-xl border border-slate-800 bg-surface p-5 space-y-4">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Create Virtual Loopback Port (Detectable by Local Windows Apps)
            </h2>
            <p className="text-xs text-slate-400">
              Exposed to Windows Core MIDI so Presenter, ProPresenter, Onyx, Lightkey, Ableton, and
              OBS can all select it simultaneously.
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-emerald-400">
            <ShieldCheck className="h-4 w-4" />
            <span>Loop-storm auto-mute enabled</span>
          </div>
        </div>

        <form onSubmit={handleCreatePort} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-5">
            <label htmlFor="lb-name" className="block text-xs font-medium text-slate-300 mb-1.5">
              Virtual Cable Name
            </label>
            <input
              id="lb-name"
              type="text"
              required
              disabled={showLocked}
              value={portName}
              onChange={(e) => setPortName(e.target.value)}
              placeholder="e.g., WorshipTools -> DMX Lighting Bus"
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            />
          </div>

          <div className="md:col-span-4">
            <label htmlFor="lb-role" className="block text-xs font-medium text-slate-300 mb-1.5">
              Booth Purpose / App Note
            </label>
            <input
              id="lb-role"
              type="text"
              disabled={showLocked}
              value={portRole}
              onChange={(e) => setPortRole(e.target.value)}
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            />
          </div>

          <div className="md:col-span-3 flex items-center gap-2">
            <button
              type="submit"
              disabled={showLocked}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create Virtual Port</span>
            </button>
          </div>
        </form>

        <div className="border-t border-slate-800/80 pt-3.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500 mr-1">Quick presets:</span>
            {LOOPBACK_TEMPLATES.map((tpl) => (
              <button
                key={tpl.name}
                type="button"
                disabled={showLocked}
                onClick={() => {
                  setPortName(tpl.name);
                  setPortRole(tpl.role);
                }}
                className="rounded-md border border-slate-800 bg-well px-2.5 py-1 text-xs text-slate-300 hover:border-cyan-500/50 hover:text-cyan-300 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                + {tpl.name}
              </button>
            ))}
          </div>
          <label className="mt-3 inline-flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              checked={autoMuteLoop}
              onChange={(e) => setAutoMuteLoop(e.target.checked)}
              className="h-3.5 w-3.5 accent-cyan-500"
            />
            <span>Automatically mute port if feedback loop exceeds 180 msgs/sec</span>
          </label>
        </div>
      </section>

      {/* Active Virtual Loopback Cables Table */}
      <section className="rounded-xl border border-slate-800 bg-surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Cable className="h-4 w-4 text-emerald-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Virtual Loopback Buses ({loopbackPorts.length})
            </h2>
          </div>
          <span className="text-xs text-slate-400">
            Bidirectional (In + Out) · Unlimited simultaneous local apps
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800/80 bg-chrome text-xs text-slate-400">
                <th className="px-5 py-2.5 font-medium">Port Name</th>
                <th className="px-4 py-2.5 font-medium">State</th>
                <th className="px-4 py-2.5 font-medium text-right">Latency</th>
                <th className="px-4 py-2.5 font-medium text-right">Packets In / Out</th>
                <th className="px-5 py-2.5 font-medium text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-sm">
              {loopbackPorts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-400">
                    No virtual loopback ports created yet. Enter a name above to create your first
                    local app-to-app MIDI bus.
                  </td>
                </tr>
              ) : (
                loopbackPorts.map((port) => (
                <tr key={port.id} className="hover:bg-slate-900/40 transition-colors">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-2.5">
                      <Laptop className="h-4 w-4 text-emerald-400 shrink-0" />
                      <div>
                        <p className="font-medium text-slate-100">{port.name}</p>
                        <p className="text-xs text-slate-500">{port.role}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <span
                      className={`font-medium ${
                        !port.connected
                          ? 'text-slate-500'
                          : port.muted
                          ? 'text-amber-400'
                          : 'text-emerald-400'
                      }`}
                    >
                      {!port.connected ? 'Offline' : port.muted ? 'Muted' : 'Active Duplex'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-cyan-400">
                    {port.latencyMs.toFixed(1)} ms
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-300">
                    {port.packetsIn.toLocaleString()} / {port.packetsOut.toLocaleString()}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onSendTest(
                            port.id,
                            encodeMidiBytes('Note On', 1, 60, 127),
                            `Loopback Test Pulse (${port.shortName})`
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-well px-2.5 py-1 text-xs text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Zap className="h-3 w-3" />
                        <span>Ping</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleMute(port.id)}
                        aria-label={port.muted ? 'Unmute port' : 'Mute port'}
                        className={`rounded-md border p-1.5 transition-colors ${
                          port.muted
                            ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                            : 'border-slate-800 bg-well text-slate-400 hover:text-slate-100'
                        }`}
                      >
                        {port.muted ? (
                          <VolumeX className="h-3.5 w-3.5" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={showLocked}
                        onClick={() => onToggleConnected(port.id)}
                        className="rounded-md border border-slate-800 bg-well px-2.5 py-1 text-xs text-slate-300 hover:border-slate-600 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        {port.connected ? 'Disable' : 'Enable'}
                      </button>
                      <button
                        type="button"
                        disabled={showLocked}
                        onClick={() => onDeletePort(port.id)}
                        aria-label={`Delete ${port.name}`}
                        className="rounded-md border border-slate-800 bg-well p-1.5 text-slate-500 hover:border-rose-500/50 hover:text-rose-400 transition-colors disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Physical 5-Pin DIN & USB-MIDI Hardware Interfaces */}
      <section className="rounded-xl border border-slate-800 bg-surface overflow-hidden">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <CircleDot className="h-4 w-4 text-amber-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Physical 5-Pin DIN &amp; USB-MIDI Hardware ({hardwarePorts.length})
            </h2>
          </div>
          <span className="text-xs text-slate-400">
            Supports 5-Pin DIN interfaces (mioXL, UM-ONE, MOTU), USB controllers, and hardware MIDI Thru
          </span>
        </div>

        {/* Register / Configure Physical 5-Pin DIN or USB Port */}
        <form
          onSubmit={handleAddHardware}
          className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end border-b border-slate-800/80 bg-chrome px-5 py-4"
        >
          <div className="md:col-span-4">
            <label htmlFor="hw-name" className="block text-xs font-medium text-slate-300 mb-1.5">
              Hardware Device / Interface Port
            </label>
            <input
              id="hw-name"
              type="text"
              required
              disabled={showLocked}
              value={hwName}
              onChange={(e) => setHwName(e.target.value)}
              placeholder="e.g., Roland UM-ONE 5-Pin DIN, mioXM Port 2"
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            />
          </div>

          <div className="md:col-span-3">
            <label htmlFor="hw-type" className="block text-xs font-medium text-slate-300 mb-1.5">
              Physical Connector
            </label>
            <select
              id="hw-type"
              disabled={showLocked}
              value={hwType}
              onChange={(e) => setHwType(e.target.value as 'hardware-din' | 'hardware-usb')}
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            >
              <option value="hardware-din">5-Pin DIN MIDI Port (In / Out / Thru)</option>
              <option value="hardware-usb">USB-MIDI Hardware Interface</option>
            </select>
          </div>

          <div className="md:col-span-2">
            <label htmlFor="hw-dir" className="block text-xs font-medium text-slate-300 mb-1.5">
              Direction
            </label>
            <select
              id="hw-dir"
              disabled={showLocked}
              value={hwDirection}
              onChange={(e) =>
                setHwDirection(e.target.value as 'duplex' | 'input' | 'output')
              }
              className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            >
              <option value="duplex">In + Out (Duplex)</option>
              <option value="input">MIDI In Only</option>
              <option value="output">MIDI Out Only</option>
            </select>
          </div>

          <div className="md:col-span-3 flex items-center gap-2">
            <button
              type="submit"
              disabled={showLocked}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/15 px-3.5 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Hardware Port</span>
            </button>
          </div>

          <div className="md:col-span-12">
            <label className="inline-flex items-center gap-2 text-xs text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={hwThru}
                onChange={(e) => setHwThru(e.target.checked)}
                className="h-3.5 w-3.5 accent-amber-500"
              />
              <span>Enable low-latency soft MIDI Thru &amp; Active Sensing filter on 5-Pin DIN ports</span>
            </label>
          </div>
        </form>

        <div className="divide-y divide-slate-800/70">
          {hardwarePorts.map((port) => {
            const isDin = port.transport === 'hardware-din';
            return (
              <div
                key={port.id}
                className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-5 py-3.5"
              >
                <div className="flex items-center gap-3">
                  {isDin ? (
                    <CircleDot className="h-4 w-4 text-amber-400 shrink-0" />
                  ) : (
                    <Usb className="h-4 w-4 text-amber-300 shrink-0" />
                  )}
                  <div>
                    <p className="text-sm font-medium text-slate-100">
                      {port.name}
                      {port.isWebMidiHardware ? ' · Live OS Hardware' : ''}
                    </p>
                    <p className="text-xs text-slate-500">
                      {isDin ? '5-Pin DIN Port' : 'USB-MIDI'} · {port.role} ·{' '}
                      <span className="font-mono tabular-nums">{port.latencyMs} ms</span>
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      onSendTest(
                        port.id,
                        encodeMidiBytes('Control Change', 1, 7, 100),
                        `${isDin ? '5-Pin DIN' : 'USB-MIDI'} Test CC #7 (${port.shortName})`
                      )
                    }
                    className="rounded-md border border-slate-700 bg-well px-3 py-1 text-xs text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    Test Port
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleMute(port.id)}
                    className={`rounded-md border px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 ${
                      port.muted
                        ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                        : 'border-slate-800 bg-well text-slate-400 hover:text-slate-100'
                    }`}
                  >
                    {port.muted ? 'Muted' : 'Mute'}
                  </button>
                  <button
                    type="button"
                    disabled={showLocked}
                    onClick={() => onDeletePort(port.id)}
                    aria-label={`Remove ${port.name}`}
                    className="rounded-md border border-slate-800 bg-well p-1.5 text-slate-500 hover:border-rose-500/50 hover:text-rose-400 transition-colors disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
