import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Bluetooth,
  Cable,
  Check,
  CheckCircle2,
  CircleDot,
  FolderOpen,
  Laptop,
  Layers,
  Lock,
  Network,
  Play,
  Plus,
  Radio,
  Sliders,
  Sparkles,
  Trash2,
  Tv,
  Unlock,
  Usb,
  Volume2,
  VolumeX,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import {
  DiagnosticDestinationStatus,
  LiveTelemetryMetrics,
  MidiPort,
  PatchRoute,
  PortTransport,
  RouteFilterConfig,
  RtpMidiBridgeStateSnapshot,
} from '../types/midi';
import { encodeMidiBytes } from '../engine/midiCodec';
import { RouteFilterModal } from './RouteFilterModal';
import {
  DetectedWindowsApp,
  getFriendlyPortName,
  getPlainEnglishPortStatus,
  hasVirtualMidiCable,
} from '../utils/appRecognition';

interface PatchbayViewProps {
  boothMode?: 'simple' | 'pro';
  ports: MidiPort[];
  routes: PatchRoute[];
  runningApps?: DetectedWindowsApp[];
  rtpState?: RtpMidiBridgeStateSnapshot | null;
  showLocked: boolean;
  rehearsalPulse: boolean;
  liveTelemetry: LiveTelemetryMetrics;
  diagnosticVerified: Record<string, DiagnosticDestinationStatus>;
  onToggleRehearsalPulse: () => void;
  onToggleRoute: (sourceId: string, destId: string) => void;
  onUpdateRouteFilter: (routeId: string, filter: RouteFilterConfig, label?: string) => void;
  onTogglePortMute: (portId: string) => void;
  onFireSourceTest: (sourceId: string, bytes: number[], summary: string) => void;
  onFireSimultaneousMultiSource: (sourceIds: string[]) => void;
  onQuickAddPort: (
    port: Omit<MidiPort, 'id' | 'packetsIn' | 'packetsOut' | 'lastActivityAt'>
  ) => void;
  onDeletePort: (portId: string) => void;
  onClearAllPorts: (keepDetectedHardware?: boolean) => void;
  onStartEmptyWorkspace: () => void;
  onScanHardwareMidi?: () => void;
  onOpenSavedPresets?: () => void;
  onBrowseStarterTemplates?: () => void;
  onOpenQuickWizard?: () => void;
  onOpenVirtualCableHelp?: () => void;
  onTriggerPanic?: () => void;
  onToggleShowLock?: () => void;
  suppressedPortsCount?: number;
  onRestoreDeletedAutoReconnect?: () => void;
}

export const PatchbayView: React.FC<PatchbayViewProps> = ({
  boothMode = 'simple',
  ports,
  routes,
  runningApps = [],
  rtpState = null,
  showLocked,
  rehearsalPulse,
  liveTelemetry,
  diagnosticVerified,
  onToggleRehearsalPulse,
  onToggleRoute,
  onUpdateRouteFilter,
  onTogglePortMute,
  onFireSourceTest,
  onFireSimultaneousMultiSource,
  onQuickAddPort,
  onDeletePort,
  onClearAllPorts,
  onStartEmptyWorkspace,
  onScanHardwareMidi,
  onOpenSavedPresets,
  onBrowseStarterTemplates,
  onOpenQuickWizard,
  onOpenVirtualCableHelp,
  onTriggerPanic,
  onToggleShowLock,
  suppressedPortsCount = 0,
  onRestoreDeletedAutoReconnect,
}) => {
  const [viewMode, setViewMode] = useState<'simple' | 'pro'>(boothMode);
  const [selectedSourceId, setSelectedSourceId] = useState<string>(ports[0]?.id || '');
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [newDeviceName, setNewDeviceName] = useState('');
  const [newDeviceKind, setNewDeviceKind] = useState<PortTransport>('loopback');
  const [newDeviceIp, setNewDeviceIp] = useState('10.10.24.60');
  const [nowTick, setNowTick] = useState(() => Date.now());

  useEffect(() => {
    setViewMode(boothMode);
  }, [boothMode]);

  const effectiveViewMode = boothMode === 'simple' ? 'simple' : viewMode;
  const virtualCableReady = useMemo(
    () => hasVirtualMidiCable(ports, runningApps),
    [ports, runningApps]
  );
  const liveRunningApps = useMemo(
    () => runningApps.filter((a) => a.running && a.appId !== 'virtual-cable'),
    [runningApps]
  );

  // Zero-idle-CPU LED decay: only runs a single one-shot timer when an actual MIDI packet arrives
  const latestActivityAt = useMemo(() => {
    let maxTs = 0;
    for (const p of ports) {
      if (p.lastActivityAt > maxTs) maxTs = p.lastActivityAt;
    }
    for (const r of routes) {
      if (r.lastTriggeredAt > maxTs) maxTs = r.lastTriggeredAt;
    }
    return maxTs;
  }, [ports, routes]);

  useEffect(() => {
    if (latestActivityAt === 0) return;
    setNowTick(Date.now());
    const timeout = window.setTimeout(() => {
      setNowTick(Date.now());
    }, 480);
    return () => window.clearTimeout(timeout);
  }, [latestActivityAt]);

  const inputPorts = useMemo(
    () => ports.filter((p) => p.direction === 'input' || p.direction === 'duplex'),
    [ports]
  );

  const outputPorts = useMemo(
    () => ports.filter((p) => p.direction === 'output' || p.direction === 'duplex'),
    [ports]
  );

  useEffect(() => {
    if (!inputPorts.some((p) => p.id === selectedSourceId) && inputPorts.length > 0) {
      setSelectedSourceId(inputPorts[0].id);
    }
  }, [inputPorts, selectedSourceId]);

  const activeRoutes = useMemo(() => routes.filter((r) => r.enabled), [routes]);
  const connectedPortsCount = useMemo(
    () => ports.filter((p) => p.connected).length,
    [ports]
  );
  const measuredLatencyDisplay =
    liveTelemetry.avgMeasuredLatencyMs !== null
      ? `${liveTelemetry.avgMeasuredLatencyMs.toFixed(2)} ms`
      : '—';

  const totalPackets = useMemo(
    () =>
      Math.max(
        liveTelemetry.totalRoutedPackets,
        routes.reduce((acc, r) => acc + r.packetCount, 0)
      ),
    [liveTelemetry.totalRoutedPackets, routes]
  );

  const diagnosticVerifiedCount = Object.keys(diagnosticVerified).length;

  const editingRoute = editingRouteId
    ? routes.find((r) => r.id === editingRouteId) || null
    : null;

  const getTransportLabel = (transport: PortTransport) => {
    switch (transport) {
      case 'rtpmidi':
        return 'Wi-Fi / LAN';
      case 'bluetooth':
        return 'Bluetooth BLE';
      case 'dante':
        return 'Dante VLAN';
      case 'ndi':
        return 'NDI Bridge';
      case 'hardware-usb':
        return 'USB MIDI';
      case 'hardware-din':
        return '5-Pin DIN';
      default:
        return 'This PC App';
    }
  };

  const getTransportIcon = (transport: PortTransport) => {
    switch (transport) {
      case 'rtpmidi':
        return <Wifi className="h-3.5 w-3.5 text-cyan-400 shrink-0" />;
      case 'bluetooth':
        return <Bluetooth className="h-3.5 w-3.5 text-sky-400 shrink-0" />;
      case 'dante':
        return <Network className="h-3.5 w-3.5 text-amber-400 shrink-0" />;
      case 'ndi':
        return <Tv className="h-3.5 w-3.5 text-violet-400 shrink-0" />;
      case 'hardware-usb':
        return <Usb className="h-3.5 w-3.5 text-amber-300 shrink-0" />;
      case 'hardware-din':
        return <CircleDot className="h-3.5 w-3.5 text-amber-400 shrink-0" />;
      default:
        return <Laptop className="h-3.5 w-3.5 text-emerald-400 shrink-0" />;
    }
  };

  const needsIpField =
    newDeviceKind === 'rtpmidi' || newDeviceKind === 'dante' || newDeviceKind === 'ndi';

  const handleQuickAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newDeviceName.trim();
    if (!cleaned) return;

    onQuickAddPort({
      name: cleaned,
      shortName: cleaned.slice(0, 16),
      transport: newDeviceKind,
      direction: 'duplex',
      role: `${getTransportLabel(newDeviceKind)} · Bidirectional Endpoint`,
      connected: true,
      muted: false,
      latencyMs: 0,
      jitterMs: needsIpField ? 0 : undefined,
      hostIp: needsIpField ? newDeviceIp.trim() || '10.10.24.60' : undefined,
      networkPort:
        newDeviceKind === 'ndi'
          ? 5961
          : newDeviceKind === 'dante'
          ? 5006
          : newDeviceKind === 'rtpmidi'
          ? 5004
          : undefined,
      bleDeviceId:
        newDeviceKind === 'bluetooth'
          ? `BLE-${Math.random().toString(16).slice(2, 6).toUpperCase()}`
          : undefined,
      signalStrengthDbm: newDeviceKind === 'bluetooth' ? -54 : undefined,
      hardwareConnector:
        newDeviceKind === 'hardware-din'
          ? '5-Pin DIN'
          : newDeviceKind === 'hardware-usb'
          ? 'USB-MIDI'
          : undefined,
      autoMuteOnLoop: newDeviceKind === 'loopback',
    });

    setNewDeviceName('');
    setQuickAddOpen(false);
  };

  const selectedSource = inputPorts.find((p) => p.id === selectedSourceId) || inputPorts[0];
  const selectedSourceDestinations = useMemo(() => {
    if (!selectedSource) return [];
    return activeRoutes
      .filter((r) => r.sourceId === selectedSource.id)
      .map((r) => r.destinationId);
  }, [activeRoutes, selectedSource]);

  const sendFriendlyTestCue = (sourcePort: MidiPort) => {
    const bytes = encodeMidiBytes('Note On', 1, 60, 127);
    onFireSourceTest(
      sourcePort.id,
      bytes,
      `Test Cue from ${sourcePort.shortName} (Note C3 -> Multi-Destination Fan-Out)`
    );
  };

  // Group active routes by source
  const groupedSourceRoutes = useMemo(() => {
    return inputPorts
      .map((src) => {
        const outgoing = activeRoutes
          .filter((r) => r.sourceId === src.id)
          .map((r) => ({
            route: r,
            dest: ports.find((p) => p.id === r.destinationId),
          }))
          .filter((item): item is { route: PatchRoute; dest: MidiPort } => Boolean(item.dest));
        return { source: src, outgoing };
      })
      .filter((g) => g.outgoing.length > 0);
  }, [activeRoutes, inputPorts, ports]);

  // Identify Many-to-One Merge targets (destinations receiving from 2+ simultaneous senders!)
  const mergedDestinations = useMemo(() => {
    return outputPorts
      .map((dest) => {
        const senders = activeRoutes
          .filter((r) => r.destinationId === dest.id)
          .map((r) => ports.find((p) => p.id === r.sourceId))
          .filter((p): p is MidiPort => Boolean(p));
        return { dest, senders };
      })
      .filter((item) => item.senders.length >= 2);
  }, [activeRoutes, outputPorts, ports]);

  return (
    <div className="space-y-6">
      {/* Workspace Header & Beginner/Pro Mode Switch */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
            {boothMode === 'simple'
              ? 'Booth Patchbay — Simple Setup'
              : 'MIDI Patchbay & All-Transport Routing'}
          </h1>
          <p className="mt-1 text-sm text-slate-400 max-w-2xl">
            {boothMode === 'simple'
              ? 'Clean volunteer view: connect your Wi-Fi iPad (Prime) and PC apps straight to lighting, slides, or audio with zero hex or channel math.'
              : 'Merge multiple senders (Wi-Fi iPads, local Windows apps, Bluetooth, 5-Pin DIN, USB) and send to one or multiple destinations across Local, Wi-Fi, Bluetooth, Dante, and NDI simultaneously.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onOpenQuickWizard && (
            <button
              type="button"
              disabled={showLocked}
              onClick={onOpenQuickWizard}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Zap className="h-3.5 w-3.5 fill-current" />
              <span>Quick Setup</span>
            </button>
          )}

          {boothMode === 'pro' && (
            <div
              className="inline-flex items-center rounded-lg border border-slate-800 bg-surface p-1"
              role="tablist"
              aria-label="Console Complexity Mode"
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveViewMode === 'simple'}
                onClick={() => setViewMode('simple')}
                className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  effectiveViewMode === 'simple'
                    ? 'bg-cyan-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Simple Setup
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveViewMode === 'pro'}
                onClick={() => setViewMode('pro')}
                className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  effectiveViewMode === 'pro'
                    ? 'bg-cyan-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                Pro Matrix
              </button>
            </div>
          )}

          {boothMode === 'pro' && (
            <button
              type="button"
              onClick={onToggleRehearsalPulse}
              className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                rehearsalPulse
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700/80 bg-surface text-slate-300 hover:border-slate-600 hover:text-slate-100'
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              <span>{rehearsalPulse ? 'Stop Live Traffic' : 'Simulate Live Traffic'}</span>
            </button>
          )}

          <button
            type="button"
            disabled={showLocked}
            onClick={() => setQuickAddOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-surface px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Device or App</span>
          </button>

          {onBrowseStarterTemplates && (
            <button
              type="button"
              disabled={showLocked}
              onClick={onBrowseStarterTemplates}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-surface px-3.5 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Starter Templates</span>
            </button>
          )}

          {ports.length > 0 && boothMode === 'pro' && (
            <button
              type="button"
              disabled={showLocked}
              onClick={() => setClearModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 hover:border-rose-500/60 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear Workspace</span>
            </button>
          )}
        </div>
      </div>

      {/* Plain-English Virtual MIDI Cable First-Launch Check & Zero-Config Wi-Fi Strip */}
      {!virtualCableReady && onOpenVirtualCableHelp && (
        <div className="rounded-xl border border-amber-500/45 bg-amber-500/10 px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <Cable className="h-4 w-4 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
            <div className="text-xs">
              <p className="font-semibold text-amber-200">
                No Virtual Cable Found — Click Here for 1-Minute Setup
              </p>
              <p className="text-slate-300 mt-0.5">
                Connect local Windows apps like QLC+, Presenter, ProPresenter, and OBS on this PC
                with a virtual MIDI cable.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onOpenVirtualCableHelp}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0"
          >
            <Cable className="h-3.5 w-3.5" />
            <span>1-Minute Setup Guide</span>
          </button>
        </div>
      )}

      {/* Simple Booth Mode Volunteer Safety Bar (Big Panic + Lock Route + Live Bonjour Status) */}
      {boothMode === 'simple' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          <div className="lg:col-span-6 rounded-xl border border-slate-800 bg-surface px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <Wifi className="h-4 w-4 text-cyan-400 shrink-0" />
              <div className="min-w-0">
                <p className="font-semibold text-slate-100 truncate">
                  Wi-Fi Auto-Discovery: &ldquo;{rtpState?.bonjourBroadcastName || 'Midi Director'}&rdquo;
                </p>
                <p className="text-slate-400 truncate">
                  {rtpState?.sessions?.length
                    ? `${rtpState.sessions.length} Wi-Fi device(s) connected — Auto-Accept ON`
                    : liveRunningApps.length > 0
                    ? `Detected on PC: ${liveRunningApps.map((a) => a.shortBadge).join(' · ')}`
                    : 'Auto-Accept Incoming iPad / Prime Wi-Fi Sessions: ON'}
                </p>
              </div>
            </div>
          </div>

          <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
            {onToggleShowLock && (
              <button
                type="button"
                onClick={onToggleShowLock}
                className={`flex items-center justify-center gap-2 rounded-xl border px-4 py-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                  showLocked
                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-200 hover:bg-amber-500/20'
                    : 'border-slate-800 bg-surface text-slate-200 hover:border-slate-700'
                }`}
              >
                {showLocked ? (
                  <Lock className="h-4 w-4 text-amber-400 shrink-0" />
                ) : (
                  <Unlock className="h-4 w-4 text-slate-400 shrink-0" />
                )}
                <span>
                  {showLocked ? 'Routes Locked (Safe)' : 'Lock Route (Prevent Edits)'}
                </span>
              </button>
            )}

            {onTriggerPanic && (
              <button
                type="button"
                onClick={onTriggerPanic}
                className="flex items-center justify-center gap-2 rounded-xl border border-rose-500/50 bg-rose-500/15 px-4 py-3 text-xs font-bold text-rose-200 hover:bg-rose-500/25 hover:border-rose-400 transition-colors whitespace-nowrap"
              >
                <AlertOctagon className="h-4 w-4 text-rose-400 shrink-0" />
                <span>PANIC — All Notes Off</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Quick Add Device / App Drawer Supporting ALL 7 Transports */}
      {quickAddOpen && (
        <form
          onSubmit={handleQuickAddSubmit}
          className="rounded-xl border border-cyan-500/30 bg-surface p-5"
        >
          <div className="flex flex-col gap-4 lg:flex-row lg:items-end">
            <div className="flex-1 min-w-[200px]">
              <label
                htmlFor="quick-dev-name"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                App, Hardware, or Network Device Name
              </label>
              <input
                id="quick-dev-name"
                type="text"
                required
                value={newDeviceName}
                onChange={(e) => setNewDeviceName(e.target.value)}
                placeholder="e.g., Lightkey DMX, Prime iPad, WIDI Pedal, Dante SQ-6, NDI vMix"
                className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>

            <div className="w-full lg:w-64">
              <label
                htmlFor="quick-dev-kind"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Connection Transport
              </label>
              <select
                id="quick-dev-kind"
                value={newDeviceKind}
                onChange={(e) => setNewDeviceKind(e.target.value as PortTransport)}
                className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
              >
                <option value="loopback">App on This PC (Virtual Loopback)</option>
                <option value="rtpmidi">Wi-Fi / Ethernet (rtpMIDI)</option>
                <option value="bluetooth">Bluetooth LE MIDI</option>
                <option value="dante">Dante Network MIDI Bridge</option>
                <option value="ndi">NDI Video / Tally Bridge</option>
                <option value="hardware-usb">USB-MIDI Hardware Device</option>
                <option value="hardware-din">5-Pin DIN MIDI Port</option>
              </select>
            </div>

            {needsIpField && (
              <div className="w-full lg:w-44">
                <label
                  htmlFor="quick-dev-ip"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Network IP Address
                </label>
                <input
                  id="quick-dev-ip"
                  type="text"
                  value={newDeviceIp}
                  onChange={(e) => setNewDeviceIp(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-canvas px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-500 focus:outline-none"
                />
              </div>
            )}

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="submit"
                className="rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
              >
                Add to Patchbay
              </button>
              <button
                type="button"
                onClick={() => setQuickAddOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-400 hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      {/* 4-Column Live Measured Telemetry Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-800/90 rounded-xl border border-slate-800 bg-surface">
        <div className="px-5 py-4">
          <p className="text-xs text-slate-400">Active Routes</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-50">
            {activeRoutes.length}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {diagnosticVerifiedCount > 0 ? (
              <span className="text-emerald-400 font-medium">
                {diagnosticVerifiedCount} destination(s) verified green
              </span>
            ) : (
              'Fire Test Show Cue to verify all'
            )}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-400">Connected Endpoints</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-50">
            {connectedPortsCount} / {ports.length}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 flex items-center flex-wrap gap-x-1.5 gap-y-0.5">
            <span>
              {liveTelemetry.nativeEndpointsCount > 0
                ? `${liveTelemetry.nativeEndpointsCount} native OS · Auto-reconnect on`
                : 'Silent auto-reconnect polling active'}
            </span>
            {suppressedPortsCount > 0 && onRestoreDeletedAutoReconnect && (
              <button
                type="button"
                onClick={onRestoreDeletedAutoReconnect}
                className="text-cyan-400 hover:text-cyan-300 underline underline-offset-2 font-medium"
                title="Re-enable auto-reconnect for deleted MIDI devices"
              >
                Re-enable {suppressedPortsCount} ignored
              </button>
            )}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-400">Measured Latency</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-cyan-400">
            {measuredLatencyDisplay}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {liveTelemetry.lastMeasuredLatencyMs !== null
              ? `Last cue: ${liveTelemetry.lastMeasuredLatencyMs.toFixed(2)} ms (${liveTelemetry.backendDriver})`
              : `Awaiting MIDI cue (${liveTelemetry.backendDriver})`}
          </p>
        </div>
        <div className="px-5 py-4">
          <p className="text-xs text-slate-400">Live Routed Packets</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-50">
            {totalPackets.toLocaleString()}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
            {liveTelemetry.packetsPerSec.toFixed(1)} pkt/s ·{' '}
            {liveTelemetry.isOnline ? 'Cloud + Disk Sync' : 'Offline Disk Mode'}
          </p>
        </div>
      </div>

      {/* EMPTY WORKSPACE STATE (100% BLANK ON FRESH LAUNCH) */}
      {ports.length === 0 && (
        <section className="rounded-xl border border-dashed border-slate-700 bg-surface p-10 text-center space-y-5">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-cyan-400">
            <Plus className="h-6 w-6" />
          </div>
          <div className="space-y-1.5 max-w-lg mx-auto">
            <h2 className="font-display text-lg font-semibold text-slate-100">
              No active devices or presets loaded
            </h2>
            <p className="text-xs leading-relaxed text-slate-400">
              Add a MIDI Device or Load a Saved Preset to start routing. Real hardware USB/DIN or
              OS virtual MIDI ports connected to this PC appear automatically.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            {onOpenQuickWizard && (
              <button
                type="button"
                disabled={showLocked}
                onClick={onOpenQuickWizard}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors disabled:opacity-50"
              >
                <Zap className="h-3.5 w-3.5 fill-current" />
                <span>Launch 3-Step Quick Setup</span>
              </button>
            )}
            <button
              type="button"
              disabled={showLocked}
              onClick={() => setQuickAddOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add a MIDI Device</span>
            </button>
            {onScanHardwareMidi && (
              <button
                type="button"
                onClick={onScanHardwareMidi}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-4 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors"
              >
                <Usb className="h-3.5 w-3.5" />
                <span>Scan USB / Hardware MIDI</span>
              </button>
            )}
            {onOpenSavedPresets && (
              <button
                type="button"
                onClick={onOpenSavedPresets}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-4 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>Load a Saved Preset</span>
              </button>
            )}
            {onBrowseStarterTemplates && (
              <button
                type="button"
                disabled={showLocked}
                onClick={onBrowseStarterTemplates}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-4 py-2 text-xs font-medium text-slate-300 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Browse Starter Templates</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* MODE 1: SIMPLE SETUP (BEGINNER & VOLUNTEER FRIENDLY) */}
      {effectiveViewMode === 'simple' && ports.length > 0 && selectedSource && (
        <div className="space-y-6">
          {/* Guided 3-Step Visual Connector */}
          <section className="rounded-xl border border-slate-800 bg-surface p-6">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 pb-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-50">
                  Quick Connection Builder
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Pick any sender on the left and check every local app, Wi-Fi device, Bluetooth
                  peripheral, Dante console, NDI switcher, or DIN port on the right.
                </p>
              </div>
              <button
                type="button"
                onClick={() => sendFriendlyTestCue(selectedSource)}
                className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Test Signal From {selectedSource.shortName}</span>
              </button>
            </div>

            <div className="mt-5 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Step 1: Choose Sender */}
              <div className="lg:col-span-5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-300">
                    1. MIDI Coming From (Sender)
                  </span>
                  <span className="text-xs text-slate-500">{inputPorts.length} available</span>
                </div>

                <div className="space-y-2">
                  {inputPorts.map((port) => {
                    const isSelected = port.id === selectedSource.id;
                    const outCount = activeRoutes.filter((r) => r.sourceId === port.id).length;
                    const isFlashing = nowTick - port.lastActivityAt < 450;

                    return (
                      <div
                        key={port.id}
                        className={`w-full flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 transition-colors ${
                          isSelected
                            ? 'border-cyan-500 bg-cyan-500/10'
                            : 'border-slate-800 bg-well hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedSourceId(port.id)}
                          className="flex items-center gap-3 min-w-0 flex-1 text-left"
                        >
                          {getTransportIcon(port.transport)}
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-slate-100 truncate">
                              {getFriendlyPortName(port, runningApps)}
                            </p>
                            <p className="text-xs text-slate-400 truncate">
                              {boothMode === 'simple'
                                ? getPlainEnglishPortStatus(port, routes, nowTick, runningApps).label
                                : `${getTransportLabel(port.transport)}${
                                    port.hostIp ? ` · ${port.hostIp}` : ''
                                  } · ${port.latencyMs}ms`}
                            </p>
                          </div>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isFlashing && (
                            <span className="text-[11px] font-semibold text-emerald-400">
                              Signal Active
                            </span>
                          )}
                          <span className="font-mono text-xs tabular-nums text-slate-400 mr-1">
                            &rarr; {outCount}
                          </span>
                          <button
                            type="button"
                            disabled={showLocked}
                            onClick={() => onDeletePort(port.id)}
                            aria-label={`Delete ${port.name}`}
                            title={`Delete ${port.name} and its attached routes`}
                            className="rounded-md p-1.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400 transition-colors disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Flow Arrow Divider */}
              <div className="hidden lg:flex lg:col-span-1 flex-col items-center justify-center pt-16 text-slate-500">
                <div className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-800 bg-canvas text-cyan-400">
                  <ArrowRight className="h-4 w-4" />
                </div>
                <span className="mt-2 text-[11px] text-center text-slate-500">
                  Many-to-Many
                </span>
              </div>

              {/* Step 2: Check Destinations */}
              <div className="lg:col-span-6 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-300">
                    2. Send Simultaneously To (Check Any Destinations)
                  </span>
                  <span className="text-xs font-mono tabular-nums text-cyan-400">
                    {selectedSourceDestinations.length} selected
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {outputPorts.map((dest) => {
                    const isSelf = dest.id === selectedSource.id;
                    const existingRoute = routes.find(
                      (r) => r.sourceId === selectedSource.id && r.destinationId === dest.id
                    );
                    const isPatched = Boolean(existingRoute?.enabled);
                    const diagStatus = diagnosticVerified[dest.id];
                    const isFlashing =
                      existingRoute && nowTick - existingRoute.lastTriggeredAt < 450;

                    return (
                      <div
                        key={dest.id}
                        className={`flex items-start justify-between gap-2 rounded-lg border px-3.5 py-3 transition-colors ${
                          isSelf
                            ? 'border-slate-800/50 bg-well/40 opacity-45'
                            : diagStatus
                            ? 'border-emerald-400 bg-emerald-500/20 shadow-[0_0_16px_rgba(16,185,129,0.22)]'
                            : isPatched
                            ? existingRoute?.loopWarning
                              ? 'border-amber-500/60 bg-amber-500/10'
                              : isFlashing
                              ? 'border-emerald-400 bg-emerald-500/15'
                              : 'border-cyan-500/60 bg-cyan-500/10'
                            : 'border-slate-800 bg-well hover:border-slate-700'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={isSelf}
                          onClick={() => onToggleRoute(selectedSource.id, dest.id)}
                          className="flex items-start gap-2.5 text-left min-w-0 flex-1 disabled:cursor-not-allowed"
                        >
                          <span
                            className={`mt-0.5 flex h-4 w-4 items-center justify-center rounded border shrink-0 transition-colors ${
                              diagStatus
                                ? 'border-emerald-300 bg-emerald-400 text-slate-950'
                                : isPatched
                                ? 'border-cyan-400 bg-cyan-500 text-slate-950'
                                : 'border-slate-600 bg-canvas'
                            }`}
                          >
                            {(isPatched || diagStatus) && <Check className="h-3 w-3 stroke-[3]" />}
                          </span>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p
                                className={`text-sm font-medium truncate ${
                                  diagStatus ? 'text-emerald-200' : 'text-slate-100'
                                }`}
                              >
                                {getFriendlyPortName(dest, runningApps)}
                              </p>
                              {diagStatus && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/25 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300 shrink-0">
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                  OK {diagStatus.latencyMs}ms
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-400 truncate">
                              {boothMode === 'simple'
                                ? getPlainEnglishPortStatus(dest, routes, nowTick, runningApps).label
                                : `${getTransportLabel(dest.transport)} · ${
                                    dest.latencyMs > 0 ? `${dest.latencyMs}ms` : 'ready'
                                  }${existingRoute?.loopWarning ? ' · Loop Guard' : ''}`}
                            </p>
                          </div>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          {boothMode === 'pro' && isPatched && existingRoute && (
                            <button
                              type="button"
                              onClick={() => setEditingRouteId(existingRoute.id)}
                              title="Channel filter & delay settings"
                              className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-cyan-300 transition-colors"
                            >
                              <Sliders className="h-3.5 w-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={showLocked}
                            onClick={() => onDeletePort(dest.id)}
                            aria-label={`Delete ${dest.name}`}
                            title={`Delete ${dest.name} and its attached routes`}
                            className="rounded p-1.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400 transition-colors disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* Simultaneous Many-to-One / Many-to-Many Merge Groups */}
          {mergedDestinations.length > 0 && (
            <section className="rounded-xl border border-slate-800 bg-surface p-5 space-y-3.5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-cyan-400 shrink-0" />
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-100">
                      Simultaneous Multi-Device Merge Buses
                    </h2>
                    <p className="text-xs text-slate-400">
                      Multiple devices are actively merged and delivering cues simultaneously to the
                      same target without MIDI packet collisions.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    onFireSimultaneousMultiSource(
                      Array.from(
                        new Set(
                          mergedDestinations.flatMap((m) => m.senders.map((s) => s.id))
                        )
                      )
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3.5 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 transition-colors whitespace-nowrap shrink-0"
                >
                  <Zap className="h-3.5 w-3.5" />
                  <span>Test All Senders Simultaneously</span>
                </button>
              </div>

              <div className="divide-y divide-slate-800/80 border-t border-slate-800/80 pt-2">
                {mergedDestinations.map(({ dest, senders }) => (
                  <div
                    key={dest.id}
                    className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-300">
                      {senders.map((s, idx) => (
                        <span key={s.id} className="inline-flex items-center gap-1.5">
                          {idx > 0 && <span className="text-slate-600">+</span>}
                          {getTransportIcon(s.transport)}
                          <span className="font-medium text-slate-200">{s.shortName}</span>
                        </span>
                      ))}
                      <ArrowRight className="h-3.5 w-3.5 text-cyan-400 mx-1 shrink-0" />
                      <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-300">
                        {getTransportIcon(dest.transport)}
                        <span>{dest.name}</span>
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => onFireSimultaneousMultiSource(senders.map((s) => s.id))}
                      className="rounded-md border border-slate-700 bg-well px-3 py-1 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
                    >
                      Merge Burst ({senders.length} &rarr; 1)
                    </button>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Active Multi-Destination Signal Pathways Summary */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-slate-100">
                Active Booth Signal Pathways
              </h2>
              <span className="text-xs text-slate-400">
                Each sender can fan out simultaneously to Local, Wi-Fi, Bluetooth, Dante &amp; NDI
              </span>
            </div>

            {groupedSourceRoutes.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-surface p-8 text-center">
                <p className="text-sm font-medium text-slate-200">No active MIDI pathways yet</p>
                <p className="mt-1 text-xs text-slate-400">
                  Select any sender above and check one or more destinations.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-800/90 rounded-xl border border-slate-800 bg-surface">
                {groupedSourceRoutes.map(({ source, outgoing }) => {
                  const isFlashing = nowTick - source.lastActivityAt < 450;
                  return (
                    <div
                      key={source.id}
                      className="flex flex-col gap-3 px-5 py-4 lg:flex-row lg:items-center lg:justify-between"
                    >
                      <div className="flex items-center gap-3 min-w-0 lg:w-72 shrink-0">
                        {getTransportIcon(source.transport)}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-semibold text-slate-100 truncate">
                              {getFriendlyPortName(source, runningApps)}
                            </p>
                            {isFlashing && (
                              <span className="text-[11px] font-semibold text-emerald-400">
                                Signal Active
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-400 truncate">
                            {boothMode === 'simple'
                              ? getPlainEnglishPortStatus(source, routes, nowTick, runningApps).label
                              : `${getTransportLabel(source.transport)} · ${source.packetsIn.toLocaleString()} cues in`}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 flex-1 text-xs text-slate-300">
                        <ArrowRight className="h-3.5 w-3.5 text-cyan-500 shrink-0 hidden lg:block" />
                        {outgoing.map(({ route, dest }, idx) => {
                          const diagStatus = diagnosticVerified[dest.id];
                          return (
                            <span key={route.id} className="inline-flex items-center gap-1.5">
                              {idx > 0 && (
                                <span aria-hidden="true" className="text-slate-600">
                                  +
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  if (boothMode === 'pro') setEditingRouteId(route.id);
                                }}
                                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 transition-colors ${
                                  diagStatus
                                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200 font-semibold'
                                    : boothMode === 'pro'
                                    ? 'border-transparent text-slate-200 hover:text-cyan-300'
                                    : 'border-transparent text-slate-200 cursor-default'
                                }`}
                              >
                                {diagStatus ? (
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                                ) : (
                                  getTransportIcon(dest.transport)
                                )}
                                <span className="font-medium">
                                  {getFriendlyPortName(dest, runningApps)}
                                </span>
                                {diagStatus && (
                                  <span className="font-mono text-[10px] text-emerald-300">
                                    {diagStatus.latencyMs}ms
                                  </span>
                                )}
                                {boothMode === 'pro' && route.filter.targetChannel !== 'preserve' && (
                                  <span className="font-mono text-[11px] text-slate-500">
                                    Ch.{route.filter.targetChannel}
                                  </span>
                                )}
                              </button>
                            </span>
                          );
                        })}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => sendFriendlyTestCue(source)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-well px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                        >
                          <Zap className="h-3 w-3" />
                          <span>Test</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onTogglePortMute(source.id)}
                          aria-label={source.muted ? `Unmute ${source.name}` : `Mute ${source.name}`}
                          className={`rounded-lg border p-1.5 transition-colors ${
                            source.muted
                              ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                              : 'border-slate-800 bg-well text-slate-400 hover:text-slate-100'
                          }`}
                        >
                          {source.muted ? (
                            <VolumeX className="h-3.5 w-3.5" />
                          ) : (
                            <Volume2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={showLocked}
                          onClick={() => onDeletePort(source.id)}
                          aria-label={`Delete ${source.name}`}
                          title={`Delete ${source.name} and its attached routes`}
                          className="rounded-lg border border-slate-800 bg-well p-1.5 text-slate-500 hover:border-rose-500/50 hover:text-rose-400 transition-colors disabled:opacity-40"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* MODE 2: PRO MATRIX (PRECISION LED CROSSPOINT PATCHBAY) */}
      {effectiveViewMode === 'pro' && ports.length > 0 && (
        <section className="rounded-xl border border-slate-800 bg-surface overflow-hidden">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 px-5 py-4">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-100">
                Crosspoint LED Patchbay Matrix (Many-to-Many)
              </h2>
              <p className="text-xs text-slate-400">
                Patch any Input Row (Wi-Fi, Bluetooth, Local, 5-Pin DIN, USB, Dante, NDI) to as many
                Output Columns as needed simultaneously.
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-400 whitespace-nowrap shrink-0">
              <span>Cyan: Patched</span>
              <span aria-hidden="true">·</span>
              <span>Emerald Flash: Live Signal</span>
              <span aria-hidden="true">·</span>
              <span>Amber: Loop Guard</span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-slate-800 bg-chrome">
                  <th className="sticky left-0 z-10 min-w-[250px] border-r border-slate-800 bg-chrome px-4 py-3 text-xs font-semibold text-slate-300">
                    MIDI Input Source (Rows) &rarr;
                  </th>
                  {outputPorts.map((outPort) => {
                    const outFlashing = nowTick - outPort.lastActivityAt < 400;
                    const diagStatus = diagnosticVerified[outPort.id];
                    return (
                      <th
                        key={outPort.id}
                        className={`min-w-[138px] border-r border-slate-800/70 px-3 py-3 align-bottom transition-colors ${
                          diagStatus ? 'bg-emerald-500/15' : ''
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {diagStatus ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                            ) : (
                              getTransportIcon(outPort.transport)
                            )}
                            <span
                              className={`text-xs font-semibold truncate ${
                                diagStatus || outFlashing ? 'text-emerald-300' : 'text-slate-200'
                              }`}
                            >
                              {outPort.shortName}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={showLocked}
                            onClick={() => onDeletePort(outPort.id)}
                            aria-label={`Delete ${outPort.name}`}
                            title={`Delete ${outPort.name} and its attached routes`}
                            className="rounded p-1 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400 transition-colors disabled:opacity-40 shrink-0"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                          <span>{diagStatus ? 'VERIFIED' : getTransportLabel(outPort.transport)}</span>
                          <span className={diagStatus ? 'text-emerald-300' : ''}>
                            {diagStatus
                              ? `${diagStatus.latencyMs}ms`
                              : outPort.latencyMs > 0
                              ? `${outPort.latencyMs}ms`
                              : '—'}
                          </span>
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {inputPorts.map((inPort) => {
                  const inFlashing = nowTick - inPort.lastActivityAt < 400;
                  return (
                    <tr key={inPort.id} className="hover:bg-slate-900/40 transition-colors">
                      <td className="sticky left-0 z-10 border-r border-slate-800 bg-surface px-4 py-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              {getTransportIcon(inPort.transport)}
                              <span
                                className={`text-xs font-semibold truncate ${
                                  inFlashing ? 'text-emerald-300' : 'text-slate-100'
                                }`}
                              >
                                {inPort.shortName}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums truncate">
                              {getTransportLabel(inPort.transport)} · {inPort.packetsIn} in
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => sendFriendlyTestCue(inPort)}
                              title={`Send test MIDI note from ${inPort.name}`}
                              className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-cyan-300 transition-colors"
                            >
                              <Zap className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onTogglePortMute(inPort.id)}
                              title={inPort.muted ? 'Unmute input' : 'Mute input'}
                              className={`rounded p-1.5 transition-colors ${
                                inPort.muted
                                  ? 'text-amber-400 bg-amber-500/15'
                                  : 'text-slate-500 hover:bg-slate-800 hover:text-slate-200'
                              }`}
                            >
                              {inPort.muted ? (
                                <VolumeX className="h-3.5 w-3.5" />
                              ) : (
                                <Volume2 className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={showLocked}
                              onClick={() => onDeletePort(inPort.id)}
                              aria-label={`Delete ${inPort.name}`}
                              title={`Delete ${inPort.name} and its attached routes`}
                              className="rounded p-1.5 text-slate-500 hover:bg-rose-500/15 hover:text-rose-400 transition-colors disabled:opacity-40"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </td>

                      {outputPorts.map((outPort) => {
                        const isSelf = inPort.id === outPort.id;
                        const route = routes.find(
                          (r) => r.sourceId === inPort.id && r.destinationId === outPort.id
                        );
                        const isPatched = Boolean(route?.enabled);
                        const isRouteFlashing =
                          route && nowTick - route.lastTriggeredAt < 400;
                        const hasCustomFilter =
                          route &&
                          (route.filter.sourceChannel !== 'all' ||
                            route.filter.targetChannel !== 'preserve' ||
                            route.filter.delayMs > 0 ||
                            !route.filter.allowNotes ||
                            !route.filter.allowCC);

                        return (
                          <td
                            key={outPort.id}
                            className="border-r border-slate-800/50 p-2 text-center align-middle"
                          >
                            {isSelf ? (
                              <div
                                title="Self-loop blocked by Loop Guard"
                                className="mx-auto flex h-10 w-full items-center justify-center rounded-md bg-slate-900/40 text-[11px] font-mono text-slate-700 select-none"
                              >
                                &mdash;
                              </div>
                            ) : (
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => onToggleRoute(inPort.id, outPort.id)}
                                  aria-label={`Route ${inPort.shortName} to ${outPort.shortName}: ${
                                    isPatched ? 'Patched' : 'Unpatched'
                                  }`}
                                  className={`group flex h-10 flex-1 items-center justify-center gap-1.5 rounded-md border font-mono text-xs tabular-nums transition-all ${
                                    isPatched
                                      ? route?.loopWarning
                                        ? 'border-amber-500/70 bg-amber-500/20 text-amber-300'
                                        : isRouteFlashing
                                        ? 'border-emerald-400 bg-emerald-500/25 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.35)]'
                                        : 'border-cyan-500/70 bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30'
                                      : 'border-slate-800 bg-well text-slate-600 hover:border-slate-600 hover:text-slate-300'
                                  }`}
                                >
                                  {isPatched ? (
                                    route?.loopWarning ? (
                                      <>
                                        <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                                        <span>LOOP</span>
                                      </>
                                    ) : (
                                      <>
                                        <span
                                          className={`h-2 w-2 rounded-xs ${
                                            isRouteFlashing ? 'bg-emerald-300' : 'bg-cyan-400'
                                          }`}
                                        />
                                        <span>
                                          {hasCustomFilter
                                            ? route?.filter.targetChannel !== 'preserve'
                                              ? `Ch${route?.filter.targetChannel}`
                                              : 'FLT'
                                            : 'ON'}
                                        </span>
                                      </>
                                    )
                                  ) : (
                                    <span>&middot;</span>
                                  )}
                                </button>

                                {isPatched && route && (
                                  <button
                                    type="button"
                                    onClick={() => setEditingRouteId(route.id)}
                                    title="Configure route channel remap, filters, and delay"
                                    className="flex h-10 w-7 items-center justify-center rounded-md border border-slate-800 bg-well text-slate-400 hover:border-cyan-500/50 hover:text-cyan-300 transition-colors shrink-0"
                                  >
                                    <Sliders className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Route Filter Configuration Modal */}
      {editingRoute && (
        <RouteFilterModal
          route={editingRoute}
          sourcePort={ports.find((p) => p.id === editingRoute.sourceId) || ports[0]}
          destPort={ports.find((p) => p.id === editingRoute.destinationId) || ports[0]}
          showLocked={showLocked}
          onSave={onUpdateRouteFilter}
          onClose={() => setEditingRouteId(null)}
        />
      )}

      {/* Clear Sample Devices / Start Empty Confirmation Modal */}
      {clearModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-devices-modal-title"
          onClick={() => setClearModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-800 bg-surface p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="clear-devices-modal-title"
                  className="font-display text-base font-semibold text-slate-50"
                >
                  Clear Workspace or Reset All Presets
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  Remove endpoints and routes from the active workspace or wipe all saved presets
                  back to a completely blank state. Changes sync to local storage and cloud.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setClearModalOpen(false)}
                aria-label="Close clear devices dialog"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 shrink-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => {
                  onClearAllPorts(true);
                  setClearModalOpen(false);
                }}
                className="w-full rounded-xl border border-cyan-500/40 bg-cyan-500/10 p-3.5 text-left hover:bg-cyan-500/20 transition-colors"
              >
                <p className="text-xs font-semibold text-cyan-300">
                  Clear Virtual &amp; Network Devices (Keep Detected Hardware)
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Removes manual endpoints &amp; routes while keeping any plugged-in real OS/USB
                  MIDI devices.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  onClearAllPorts(false);
                  setClearModalOpen(false);
                }}
                className="w-full rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-left hover:bg-amber-500/20 transition-colors"
              >
                <p className="text-xs font-semibold text-amber-300">
                  Clear Every Device in Active Workspace ({ports.length} endpoints)
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Empties all devices, routes, translators, and macro steps from the active view.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  onStartEmptyWorkspace();
                  setClearModalOpen(false);
                }}
                className="w-full rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-left hover:bg-rose-500/20 transition-colors"
              >
                <p className="text-xs font-semibold text-rose-300">
                  Reset Everything to Completely Empty
                </p>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Deletes all saved show presets from this PC and cloud, returning to a 100% blank
                  workspace.
                </p>
              </button>
            </div>

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setClearModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
