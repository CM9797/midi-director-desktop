import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Cable,
  Network,
  Play,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldCheck,
  Sliders,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  ConnectionManagerEvent,
  ConnectionManagerSnapshot,
  MidiPort,
  PatchRoute,
  PortDirection,
  PortTransport,
  RouteFilterConfig,
} from '../types/midi';
import { encodeMidiBytes } from '../engine/midiCodec';
import { midiConnectionManager } from '../engine/midiConnectionManager';
import { RouteFilterModal } from './RouteFilterModal';

interface ConnectionManagerViewProps {
  ports: MidiPort[];
  routes: PatchRoute[];
  showLocked: boolean;
  connectionManagerState: ConnectionManagerSnapshot;
  suppressedPortsCount: number;
  onRescanMidi: () => void;
  onAddPort: (port: Omit<MidiPort, 'id'>) => void;
  onTogglePortConnected: (portId: string) => void;
  onTogglePortMute: (portId: string) => void;
  onDeletePort: (portId: string) => void;
  onRestoreDeletedAutoReconnect: () => void;
  onToggleRoute: (sourceId: string, destinationId: string) => void;
  onSeverRoute: (routeId: string) => void;
  onUpdateRouteFilter: (routeId: string, filter: RouteFilterConfig, label: string) => void;
  onFireSourceTest: (sourceId: string, rawBytes: number[], customLabel?: string) => void;
  onClearConnectionEvents: () => void;
}

const TRANSPORT_LABELS: Record<PortTransport, string> = {
  'hardware-usb': 'USB MIDI',
  'hardware-din': '5-Pin DIN',
  loopback: 'Virtual Loopback',
  rtpmidi: 'rtpMIDI (Wi-Fi/LAN)',
  bluetooth: 'Bluetooth MIDI (BLE)',
  dante: 'Dante MIDI',
  ndi: 'NDI Bridge',
};

const TRANSPORT_OPTIONS: PortTransport[] = [
  'loopback',
  'hardware-usb',
  'hardware-din',
  'rtpmidi',
  'bluetooth',
];

const EVENT_LABEL: Record<ConnectionManagerEvent['kind'], string> = {
  scan: 'SCAN',
  'hotplug-connect': 'HOT-PLUG IN',
  'hotplug-disconnect': 'UNPLUGGED',
  'route-restored': 'AUTO-RESTORE',
  'loop-blocked': 'LOOP BLOCKED',
  'route-severed-cc123': 'CC 123 FLUSH',
};

const EVENT_TEXT_COLOR: Record<ConnectionManagerEvent['kind'], string> = {
  scan: 'text-cyan-400',
  'hotplug-connect': 'text-emerald-400',
  'hotplug-disconnect': 'text-amber-400',
  'route-restored': 'text-emerald-300',
  'loop-blocked': 'text-rose-400',
  'route-severed-cc123': 'text-sky-400',
};

export const ConnectionManagerView: React.FC<ConnectionManagerViewProps> = ({
  ports,
  routes,
  showLocked,
  connectionManagerState,
  suppressedPortsCount,
  onRescanMidi,
  onAddPort,
  onTogglePortConnected,
  onTogglePortMute,
  onDeletePort,
  onRestoreDeletedAutoReconnect,
  onToggleRoute,
  onSeverRoute,
  onUpdateRouteFilter,
  onFireSourceTest,
  onClearConnectionEvents,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddPortForm, setShowAddPortForm] = useState(false);
  const [newPortName, setNewPortName] = useState('');
  const [newPortDirection, setNewPortDirection] = useState<PortDirection>('duplex');
  const [newPortTransport, setNewPortTransport] = useState<PortTransport>('loopback');
  const [newPortRole, setNewPortRole] = useState<string>('Virtual Bus');

  const [draftSourceId, setDraftSourceId] = useState('');
  const [draftDestinationId, setDraftDestinationId] = useState('');
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);

  const inputPorts = useMemo(
    () => ports.filter((p) => p.direction === 'input' || p.direction === 'duplex'),
    [ports]
  );

  const outputPorts = useMemo(
    () => ports.filter((p) => p.direction === 'output' || p.direction === 'duplex'),
    [ports]
  );

  const filteredInputs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return inputPorts;
    return inputPorts.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        TRANSPORT_LABELS[p.transport].toLowerCase().includes(q) ||
        p.role.toLowerCase().includes(q)
    );
  }, [inputPorts, searchQuery]);

  const filteredOutputs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return outputPorts;
    return outputPorts.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        TRANSPORT_LABELS[p.transport].toLowerCase().includes(q) ||
        p.role.toLowerCase().includes(q)
    );
  }, [outputPorts, searchQuery]);

  const activeSourceId =
    (draftSourceId && inputPorts.some((p) => p.id === draftSourceId) ? draftSourceId : '') ||
    inputPorts[0]?.id ||
    '';

  const activeDestId =
    (draftDestinationId && outputPorts.some((p) => p.id === draftDestinationId)
      ? draftDestinationId
      : '') ||
    outputPorts.find((p) => p.id !== activeSourceId)?.id ||
    outputPorts[0]?.id ||
    '';

  const existingDraftRoute = useMemo(
    () =>
      routes.find(
        (r) => r.sourceId === activeSourceId && r.destinationId === activeDestId
      ) || null,
    [routes, activeSourceId, activeDestId]
  );

  const draftLoopCheck = useMemo(() => {
    if (!activeSourceId || !activeDestId) return { blocked: false, reason: '' };
    return midiConnectionManager.checkFeedbackLoop(
      activeSourceId,
      activeDestId,
      routes,
      ports,
      false
    );
  }, [activeSourceId, activeDestId, routes, ports]);

  const activeRoutesCount = useMemo(
    () => routes.filter((r) => r.enabled).length,
    [routes]
  );

  const connectedInputsCount = useMemo(
    () => inputPorts.filter((p) => p.connected).length,
    [inputPorts]
  );

  const connectedOutputsCount = useMemo(
    () => outputPorts.filter((p) => p.connected).length,
    [outputPorts]
  );

  const editingRoute = useMemo(
    () => routes.find((r) => r.id === editingRouteId) || null,
    [routes, editingRouteId]
  );

  const editingSource = editingRoute
    ? ports.find((p) => p.id === editingRoute.sourceId) || null
    : null;
  const editingDest = editingRoute
    ? ports.find((p) => p.id === editingRoute.destinationId) || null
    : null;

  const handleAddPortSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newPortName.trim();
    if (!cleaned) return;
    onAddPort({
      name: cleaned,
      shortName: cleaned.length > 20 ? cleaned.slice(0, 20) : cleaned,
      direction: newPortDirection,
      transport: newPortTransport,
      role: newPortRole,
      connected: true,
      muted: false,
      latencyMs: newPortTransport === 'loopback' ? 0.3 : 1.5,
      packetsIn: 0,
      packetsOut: 0,
      lastActivityAt: 0,
      hardwareConnector:
        newPortTransport === 'hardware-din'
          ? '5-Pin DIN'
          : newPortTransport === 'hardware-usb'
          ? 'USB-MIDI'
          : undefined,
    });
    setNewPortName('');
    setShowAddPortForm(false);
  };

  const handleCreateRoute = () => {
    if (!activeSourceId || !activeDestId || showLocked) return;
    if (draftLoopCheck.blocked) {
      midiConnectionManager.checkFeedbackLoop(
        activeSourceId,
        activeDestId,
        routes,
        ports,
        true
      );
      return;
    }
    if (existingDraftRoute && existingDraftRoute.enabled) return;
    onToggleRoute(activeSourceId, activeDestId);
  };

  const handleInlineFilterToggle = (
    route: PatchRoute,
    key: 'allowNotes' | 'allowCC' | 'allowPC' | 'allowClock' | 'allowSysEx'
  ) => {
    if (showLocked) return;
    onUpdateRouteFilter(
      route.id,
      { ...route.filter, [key]: !route.filter[key] },
      route.label || ''
    );
  };

  const handleInlineChannelChange = (
    route: PatchRoute,
    field: 'sourceChannel' | 'targetChannel',
    rawValue: string
  ) => {
    if (showLocked) return;
    if (field === 'sourceChannel') {
      onUpdateRouteFilter(
        route.id,
        {
          ...route.filter,
          sourceChannel: rawValue === 'all' ? 'all' : Number(rawValue),
        },
        route.label || ''
      );
    } else {
      onUpdateRouteFilter(
        route.id,
        {
          ...route.filter,
          targetChannel: rawValue === 'preserve' ? 'preserve' : Number(rawValue),
        },
        route.label || ''
      );
    }
  };

  const formatClockTime = (ts: number | null) => {
    if (!ts) return 'Never';
    return new Date(ts).toLocaleTimeString([], {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Network className="h-3.5 w-3.5 text-cyan-400 shrink-0" />
            <span>
              Centralized MIDI Engine · Hot-Plug Watcher{' '}
              {connectionManagerState.hotPlugSupported ? 'Active' : 'OS Bridge'} · Last scan{' '}
              <span className="font-mono tabular-nums text-slate-300">
                {formatClockTime(connectionManagerState.lastScanAt)}
              </span>
            </span>
          </div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-100">
            MIDI Connection Manager
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {suppressedPortsCount > 0 && (
            <button
              type="button"
              onClick={onRestoreDeletedAutoReconnect}
              disabled={showLocked}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Re-enable {suppressedPortsCount} Ignored</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowAddPortForm((v) => !v)}
            disabled={showLocked}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-surface px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/50 hover:text-cyan-300 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Virtual Port</span>
          </button>
          <button
            type="button"
            onClick={onRescanMidi}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{connectionManagerState.scanning ? 'Scanning...' : 'Rescan MIDI Ports'}</span>
          </button>
        </div>
      </div>

      {/* 4-Column Operational Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-800/90 bg-surface px-4 py-3.5">
          <p className="text-xs text-slate-400">MIDI Inputs</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-100">
            {connectedInputsCount}
            <span className="text-sm font-normal text-slate-500"> / {inputPorts.length}</span>
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            {connectionManagerState.webMidiPermission === 'granted'
              ? 'Web MIDI + Hot-Plug active'
              : connectionManagerState.webMidiPermission === 'unsupported'
              ? 'OS Bridge / Virtual mode'
              : 'Click Rescan to authorize'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-surface px-4 py-3.5">
          <p className="text-xs text-slate-400">MIDI Outputs</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-100">
            {connectedOutputsCount}
            <span className="text-sm font-normal text-slate-500"> / {outputPorts.length}</span>
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Hardware USB/DIN &amp; Virtual buses
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-surface px-4 py-3.5">
          <p className="text-xs text-slate-400">Many-to-Many Routes</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-cyan-400">
            {activeRoutesCount}
            <span className="text-sm font-normal text-slate-500"> / {routes.length}</span>
          </p>
          <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
            {connectionManagerState.restoredRoutesCount} hot-plug auto-restored
          </p>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-surface px-4 py-3.5">
          <p className="text-xs text-slate-400">Loop Guard &amp; CC 123</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-400">
            {connectionManagerState.cc123SeverCount}
            <span className="text-sm font-normal text-slate-500"> flushes</span>
          </p>
          <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
            {connectionManagerState.blockedLoopsCount} feedback loops blocked
          </p>
        </div>
      </div>

      {/* Inline Add Virtual / Hardware Port Form */}
      {showAddPortForm && (
        <form
          onSubmit={handleAddPortSubmit}
          className="rounded-xl border border-cyan-500/40 bg-surface p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Register Virtual or Hardware MIDI Endpoint
            </h2>
            <button
              type="button"
              onClick={() => setShowAddPortForm(false)}
              aria-label="Close add port form"
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label htmlFor="cm-port-name" className="block text-xs text-slate-400 mb-1">
                Port Name
              </label>
              <input
                id="cm-port-name"
                type="text"
                required
                value={newPortName}
                onChange={(e) => setNewPortName(e.target.value)}
                placeholder="e.g., Ableton Cue Bus"
                className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="cm-port-dir" className="block text-xs text-slate-400 mb-1">
                Direction
              </label>
              <select
                id="cm-port-dir"
                value={newPortDirection}
                onChange={(e) => setNewPortDirection(e.target.value as PortDirection)}
                className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
              >
                <option value="input">MIDI Input (Source)</option>
                <option value="output">MIDI Output (Destination)</option>
                <option value="duplex">Duplex (Input + Output)</option>
              </select>
            </div>
            <div>
              <label htmlFor="cm-port-transport" className="block text-xs text-slate-400 mb-1">
                Transport
              </label>
              <select
                id="cm-port-transport"
                value={newPortTransport}
                onChange={(e) => setNewPortTransport(e.target.value as PortTransport)}
                className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
              >
                {TRANSPORT_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {TRANSPORT_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="cm-port-role" className="block text-xs text-slate-400 mb-1">
                Production Role
              </label>
              <select
                id="cm-port-role"
                value={newPortRole}
                onChange={(e) => setNewPortRole(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
              >
                <option value="Playback">Playback</option>
                <option value="Lighting">Lighting</option>
                <option value="Slides">Slides</option>
                <option value="Audio Console">Audio Console</option>
                <option value="Video Switcher">Video Switcher</option>
                <option value="Controller">Controller</option>
                <option value="Virtual Bus">Virtual Bus</option>
              </select>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddPortForm(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-cyan-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 whitespace-nowrap shrink-0"
            >
              Add MIDI Port
            </button>
          </div>
        </form>
      )}

      {/* SECTION 1: Detected Hardware & Virtual MIDI Inputs / Outputs */}
      <section className="rounded-xl border border-slate-800/90 bg-surface overflow-hidden">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800/90 px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Hardware &amp; Virtual MIDI Ports
            </h2>
            <p className="text-xs text-slate-400">
              Scanned automatically on launch and updated live on USB or virtual driver hot-plug.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter inputs & outputs..."
              aria-label="Filter MIDI inputs and outputs"
              className="w-full rounded-lg border border-slate-800 bg-canvas pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>
        </div>

        {ports.length === 0 ? (
          <div className="px-6 py-10 text-center space-y-3">
            <Cable className="h-7 w-7 text-slate-600 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-slate-200">
                No MIDI inputs or outputs detected yet
              </p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Plug in a USB/DIN MIDI interface, launch a virtual loopback port (loopMIDI / IAC
                Driver), or add a virtual bus manually. Hot-plugged devices appear here
                automatically.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={onRescanMidi}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Scan Hardware / Virtual MIDI</span>
              </button>
              <button
                type="button"
                onClick={() => setShowAddPortForm(true)}
                disabled={showLocked}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-canvas px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/50 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Virtual Port</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-800/90">
            {/* MIDI Inputs Column */}
            <div className="p-4 space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  MIDI Inputs ({filteredInputs.length})
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {connectedInputsCount} online
                </span>
              </div>

              {filteredInputs.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-800 px-4 py-6 text-center text-xs text-slate-500">
                  No matching MIDI input ports.
                </p>
              ) : (
                <div className="divide-y divide-slate-800/70 rounded-lg border border-slate-800/80 bg-canvas">
                  {filteredInputs.map((port) => (
                    <div
                      key={port.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`text-xs font-medium truncate ${
                              port.connected ? 'text-slate-100' : 'text-slate-500'
                            }`}
                          >
                            {port.name}
                          </span>
                          {port.direction === 'duplex' && (
                            <span className="text-[10px] font-mono uppercase text-cyan-400 shrink-0">
                              Duplex
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 truncate">
                          {TRANSPORT_LABELS[port.transport]} · {port.role} ·{' '}
                          <span
                            className={
                              port.connected ? 'text-emerald-400' : 'text-amber-400'
                            }
                          >
                            {port.connected ? 'Online' : 'Offline'}
                          </span>
                          {port.muted ? ' · Muted' : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            onFireSourceTest(
                              port.id,
                              encodeMidiBytes('Note On', 1, 60, 100),
                              `Connection Manager Test · ${port.shortName}`
                            )
                          }
                          disabled={!port.connected || port.muted}
                          title="Send test Note On from this input"
                          aria-label={`Send test MIDI from ${port.name}`}
                          className="rounded-md p-1.5 text-cyan-400 hover:bg-slate-800 disabled:opacity-35"
                        >
                          <Play className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onTogglePortMute(port.id)}
                          title={port.muted ? 'Unmute port' : 'Mute port (sends CC 123)'}
                          aria-label={port.muted ? `Unmute ${port.name}` : `Mute ${port.name}`}
                          className={`rounded-md p-1.5 hover:bg-slate-800 ${
                            port.muted ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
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
                          onClick={() => onTogglePortConnected(port.id)}
                          disabled={showLocked}
                          title={
                            port.connected
                              ? 'Disconnect port (sends CC 123)'
                              : 'Reconnect port'
                          }
                          aria-label={
                            port.connected
                              ? `Disconnect ${port.name}`
                              : `Reconnect ${port.name}`
                          }
                          className={`rounded-md p-1.5 hover:bg-slate-800 disabled:opacity-35 ${
                            port.connected
                              ? 'text-emerald-400'
                              : 'text-slate-500 hover:text-slate-200'
                          }`}
                        >
                          <Power className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePort(port.id)}
                          disabled={showLocked}
                          title="Delete port & disable auto-reconnect"
                          aria-label={`Delete ${port.name}`}
                          className="rounded-md p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400 disabled:opacity-35"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* MIDI Outputs Column */}
            <div className="p-4 space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  MIDI Outputs ({filteredOutputs.length})
                </span>
                <span className="text-[11px] font-mono tabular-nums text-slate-500">
                  {connectedOutputsCount} online
                </span>
              </div>

              {filteredOutputs.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-800 px-4 py-6 text-center text-xs text-slate-500">
                  No matching MIDI output ports.
                </p>
              ) : (
                <div className="divide-y divide-slate-800/70 rounded-lg border border-slate-800/80 bg-canvas">
                  {filteredOutputs.map((port) => (
                    <div
                      key={port.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`text-xs font-medium truncate ${
                              port.connected ? 'text-slate-100' : 'text-slate-500'
                            }`}
                          >
                            {port.name}
                          </span>
                          {port.direction === 'duplex' && (
                            <span className="text-[10px] font-mono uppercase text-cyan-400 shrink-0">
                              Duplex
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 truncate">
                          {TRANSPORT_LABELS[port.transport]} · {port.role} ·{' '}
                          <span
                            className={
                              port.connected ? 'text-emerald-400' : 'text-amber-400'
                            }
                          >
                            {port.connected ? 'Online' : 'Offline'}
                          </span>
                          {port.muted ? ' · Muted' : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onTogglePortMute(port.id)}
                          title={port.muted ? 'Unmute output' : 'Mute output (sends CC 123)'}
                          aria-label={port.muted ? `Unmute ${port.name}` : `Mute ${port.name}`}
                          className={`rounded-md p-1.5 hover:bg-slate-800 ${
                            port.muted ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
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
                          onClick={() => onTogglePortConnected(port.id)}
                          disabled={showLocked}
                          title={
                            port.connected
                              ? 'Disconnect output (sends CC 123)'
                              : 'Reconnect output'
                          }
                          aria-label={
                            port.connected
                              ? `Disconnect ${port.name}`
                              : `Reconnect ${port.name}`
                          }
                          className={`rounded-md p-1.5 hover:bg-slate-800 disabled:opacity-35 ${
                            port.connected
                              ? 'text-emerald-400'
                              : 'text-slate-500 hover:text-slate-200'
                          }`}
                        >
                          <Power className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePort(port.id)}
                          disabled={showLocked}
                          title="Delete port & disable auto-reconnect"
                          aria-label={`Delete ${port.name}`}
                          className="rounded-md p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400 disabled:opacity-35"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* SECTION 2: Many-to-Many Routing with Channel Remapping, Filtering, Loop Guard & CC 123 */}
      <section className="rounded-xl border border-slate-800/90 bg-surface overflow-hidden">
        <div className="border-b border-slate-800/90 px-5 py-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-100">
                Many-to-Many Routing &amp; Message Filters
              </h2>
              <p className="text-xs text-slate-400">
                Patch any input to multiple outputs with per-route channel remapping, Note/CC/Clock/SysEx
                filtering, automatic feedback loop prevention, and CC 123 All Notes Off on sever.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400 shrink-0">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Loop Guard + Auto CC 123</span>
            </span>
          </div>

          {/* Inline Create Route Bar */}
          {inputPorts.length > 0 && outputPorts.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5 rounded-lg border border-slate-800 bg-canvas p-3">
                <select
                  aria-label="Select source MIDI input"
                  value={activeSourceId}
                  disabled={showLocked}
                  onChange={(e) => setDraftSourceId(e.target.value)}
                  className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-surface px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
                >
                  {inputPorts.map((p) => (
                    <option key={p.id} value={p.id}>
                      IN: {p.name} ({TRANSPORT_LABELS[p.transport]})
                    </option>
                  ))}
                </select>

                <ArrowRight className="h-4 w-4 text-slate-500 shrink-0 self-center rotate-90 md:rotate-0" />

                <select
                  aria-label="Select destination MIDI output"
                  value={activeDestId}
                  disabled={showLocked}
                  onChange={(e) => setDraftDestinationId(e.target.value)}
                  className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-surface px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
                >
                  {outputPorts.map((p) => (
                    <option key={p.id} value={p.id}>
                      OUT: {p.name} ({TRANSPORT_LABELS[p.transport]})
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={handleCreateRoute}
                  disabled={
                    showLocked ||
                    !activeSourceId ||
                    !activeDestId ||
                    draftLoopCheck.blocked ||
                    Boolean(existingDraftRoute?.enabled)
                  }
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>
                    {existingDraftRoute?.enabled
                      ? 'Route Active'
                      : existingDraftRoute
                      ? 'Re-enable Route'
                      : 'Connect Route'}
                  </span>
                </button>
              </div>

              {draftLoopCheck.blocked && (
                <div className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                  <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>
                    <strong className="text-rose-300">Feedback Loop Blocked:</strong>{' '}
                    {draftLoopCheck.reason}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Active & Saved Routes Table */}
        {routes.length === 0 ? (
          <div className="px-6 py-8 text-center text-xs text-slate-400">
            No MIDI routes configured yet. Select a Source Input and Destination Output above to
            patch a many-to-many connection — saved routes automatically restore if a USB device
            is unplugged and reconnected.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800/90 bg-canvas/60 text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-2.5">Route (Input &rarr; Output)</th>
                  <th className="px-3 py-2.5">In Ch</th>
                  <th className="px-3 py-2.5">Out Ch</th>
                  <th className="px-3 py-2.5">Message Filters</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-xs">
                {routes.map((route) => {
                  const src = ports.find((p) => p.id === route.sourceId);
                  const dst = ports.find((p) => p.id === route.destinationId);
                  const bothOnline = Boolean(src?.connected && dst?.connected);
                  const filterFlags: {
                    key: 'allowNotes' | 'allowCC' | 'allowPC' | 'allowClock' | 'allowSysEx';
                    label: string;
                  }[] = [
                    { key: 'allowNotes', label: 'Note' },
                    { key: 'allowCC', label: 'CC' },
                    { key: 'allowPC', label: 'PC' },
                    { key: 'allowClock', label: 'Clock' },
                    { key: 'allowSysEx', label: 'SysEx' },
                  ];

                  return (
                    <tr
                      key={route.id}
                      className={route.enabled ? 'bg-surface' : 'bg-canvas/40 opacity-75'}
                    >
                      <td className="px-4 py-3 min-w-[220px]">
                        <div className="flex items-center gap-1.5 font-medium text-slate-100">
                          <span className="truncate max-w-[140px]">
                            {src?.shortName || route.sourceId}
                          </span>
                          <ArrowRight className="h-3 w-3 text-slate-500 shrink-0" />
                          <span className="truncate max-w-[140px]">
                            {dst?.shortName || route.destinationId}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-500">
                          {route.enabled ? (
                            <span className={bothOnline ? 'text-emerald-400' : 'text-amber-400'}>
                              {bothOnline ? 'Live' : 'Waiting for hot-plug'}
                            </span>
                          ) : (
                            <span className="text-slate-500">Severed (CC 123 sent)</span>
                          )}
                          {route.filter.delayMs > 0 ? ` · ${route.filter.delayMs}ms delay` : ''}
                          {route.label ? ` · ${route.label}` : ''}
                        </p>
                      </td>

                      <td className="px-3 py-3">
                        <select
                          aria-label={`Input channel for ${src?.name || 'route'}`}
                          value={route.filter.sourceChannel}
                          disabled={showLocked}
                          onChange={(e) =>
                            handleInlineChannelChange(route, 'sourceChannel', e.target.value)
                          }
                          className="rounded-md border border-slate-700 bg-canvas px-2 py-1 font-mono text-[11px] tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
                        >
                          <option value="all">All</option>
                          {Array.from({ length: 16 }, (_, idx) => idx + 1).map((ch) => (
                            <option key={ch} value={ch}>
                              Ch {ch}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="px-3 py-3">
                        <select
                          aria-label={`Output channel remap for ${dst?.name || 'route'}`}
                          value={route.filter.targetChannel}
                          disabled={showLocked}
                          onChange={(e) =>
                            handleInlineChannelChange(route, 'targetChannel', e.target.value)
                          }
                          className="rounded-md border border-slate-700 bg-canvas px-2 py-1 font-mono text-[11px] tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
                        >
                          <option value="preserve">Keep</option>
                          {Array.from({ length: 16 }, (_, idx) => idx + 1).map((ch) => (
                            <option key={ch} value={ch}>
                              &rarr; Ch {ch}
                            </option>
                          ))}
                        </select>
                      </td>

                      <td className="px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1">
                          {filterFlags.map(({ key, label }) => {
                            const active = route.filter[key];
                            return (
                              <button
                                key={key}
                                type="button"
                                disabled={showLocked}
                                onClick={() => handleInlineFilterToggle(route, key)}
                                className={`rounded-md border px-2 py-1 font-mono text-[10px] font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                                  active
                                    ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-300'
                                    : 'border-slate-800 bg-canvas text-slate-500 hover:text-slate-300'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() => setEditingRouteId(route.id)}
                            title="Advanced velocity scale & sync delay settings"
                            aria-label="Edit advanced route filter"
                            className="rounded-md border border-slate-800 bg-canvas p-1 text-slate-400 hover:border-slate-600 hover:text-slate-100"
                          >
                            <Sliders className="h-3 w-3" />
                          </button>
                        </div>
                      </td>

                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={showLocked}
                            onClick={() =>
                              onToggleRoute(route.sourceId, route.destinationId)
                            }
                            className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 ${
                              route.enabled
                                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                            }`}
                          >
                            {route.enabled ? 'Sever (CC 123)' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            disabled={showLocked}
                            onClick={() => onSeverRoute(route.id)}
                            title="Delete route & send All Notes Off (CC 123)"
                            aria-label="Delete route and send All Notes Off"
                            className="rounded-md border border-slate-800 p-1.5 text-slate-400 hover:border-rose-500/50 hover:text-rose-400 disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* SECTION 3: Hot-Plug, Loop Guard & CC 123 Event Feed */}
      <section className="rounded-xl border border-slate-800/90 bg-surface overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800/90 px-5 py-3.5">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-100">
              Hot-Plug, Loop Guard &amp; CC 123 Activity
            </h2>
            <p className="text-[11px] text-slate-400">
              Real-time log of hardware scans, auto-restored routes, blocked feedback loops, and All
              Notes Off flushes.
            </p>
          </div>
          {connectionManagerState.events.length > 0 && (
            <button
              type="button"
              onClick={onClearConnectionEvents}
              className="rounded-lg border border-slate-800 px-2.5 py-1 text-[11px] text-slate-400 hover:border-slate-700 hover:text-slate-200 whitespace-nowrap shrink-0"
            >
              Clear Log
            </button>
          )}
        </div>

        {connectionManagerState.events.length === 0 ? (
          <p className="px-5 py-6 text-center text-xs text-slate-500">
            Connection Manager events appear here as devices are scanned, hot-plugged, or routes
            are severed.
          </p>
        ) : (
          <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70">
            {connectionManagerState.events.map((evt) => (
              <div
                key={evt.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 px-5 py-2.5 text-xs"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="font-mono text-[11px] tabular-nums text-slate-500 shrink-0">
                    {evt.timestamp}
                  </span>
                  <span
                    className={`font-mono text-[10px] font-semibold uppercase tracking-wide shrink-0 ${
                      EVENT_TEXT_COLOR[evt.kind]
                    }`}
                  >
                    {EVENT_LABEL[evt.kind]}
                  </span>
                  <span className="text-slate-200 truncate">{evt.title}</span>
                </div>
                {evt.detail && (
                  <span className="text-[11px] font-mono text-slate-500 truncate sm:text-right">
                    {evt.detail}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Advanced Route Filter Modal */}
      {editingRoute && editingSource && editingDest && (
        <RouteFilterModal
          route={editingRoute}
          sourcePort={editingSource}
          destPort={editingDest}
          showLocked={showLocked}
          onSave={onUpdateRouteFilter}
          onClose={() => setEditingRouteId(null)}
        />
      )}
    </div>
  );
};
