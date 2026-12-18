import React, { useMemo, useState } from 'react';
import {
  Bluetooth,
  Globe,
  Network,
  Plus,
  Radio,
  RefreshCw,
  Trash2,
  Tv,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { MidiPort, PortTransport, WindowsSystemConfig } from '../types/midi';
import { encodeMidiBytes } from '../engine/midiCodec';

interface RtpMidiViewProps {
  ports: MidiPort[];
  showLocked: boolean;
  winConfig: WindowsSystemConfig;
  onUpdateWinConfig: (updater: (prev: WindowsSystemConfig) => WindowsSystemConfig) => void;
  onConnectBluetooth: () => void;
  onAddPeer: (
    port: Omit<MidiPort, 'id' | 'packetsIn' | 'packetsOut' | 'lastActivityAt'>
  ) => void;
  onToggleConnected: (portId: string) => void;
  onDeletePeer: (portId: string) => void;
  onSendTest: (portId: string, bytes: number[], summary: string) => void;
}


export const RtpMidiView: React.FC<RtpMidiViewProps> = ({
  ports,
  showLocked,
  winConfig,
  onUpdateWinConfig,
  onConnectBluetooth,
  onAddPeer,
  onToggleConnected,
  onDeletePeer,
  onSendTest,
}) => {
  const [peerName, setPeerName] = useState('');
  const [peerTransport, setPeerTransport] = useState<'rtpmidi' | 'bluetooth' | 'dante' | 'ndi'>(
    'rtpmidi'
  );
  const [peerIp, setPeerIp] = useState('10.10.24.80');
  const [peerPort, setPeerPort] = useState(String(winConfig.rtpMidiDefaultPort));
  const [peerInterface, setPeerInterface] = useState('Production Wi-Fi / LAN');
  const [transportFilter, setTransportFilter] = useState<'all' | 'rtpmidi' | 'bluetooth' | 'dante' | 'ndi'>('all');
  const [scanning, setScanning] = useState(false);

  const networkPeers = useMemo(
    () =>
      ports.filter((p) =>
        p.transport === 'rtpmidi' ||
        p.transport === 'bluetooth' ||
        p.transport === 'dante' ||
        p.transport === 'ndi'
      ),
    [ports]
  );

  const filteredPeers = useMemo(() => {
    if (transportFilter === 'all') return networkPeers;
    return networkPeers.filter((p) => p.transport === transportFilter);
  }, [networkPeers, transportFilter]);

  const handleTransportSelect = (next: 'rtpmidi' | 'bluetooth' | 'dante' | 'ndi') => {
    setPeerTransport(next);
    if (next === 'rtpmidi') {
      setPeerPort('5004');
      setPeerInterface('Production Wi-Fi 5GHz');
    } else if (next === 'dante') {
      setPeerPort('5006');
      setPeerInterface('Dante Primary VLAN 20');
    } else if (next === 'ndi') {
      setPeerPort('5961');
      setPeerInterface('NDI Broadcast VLAN 30');
    } else {
      setPeerInterface('Bluetooth LE MIDI (GATT)');
    }
  };

  const handleAddPeer = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = peerName.trim();
    if (!cleaned) return;
    const parsedPort = Number(peerPort) || (peerTransport === 'ndi' ? 5961 : 5004);
    onAddPeer({
      name: cleaned,
      shortName: cleaned.slice(0, 16),
      transport: peerTransport,
      direction: 'duplex',
      role:
        peerTransport === 'bluetooth'
          ? 'Bluetooth LE MIDI · Bidirectional Wireless Peripheral'
          : peerTransport === 'dante'
          ? 'Dante Network MIDI Bridge · Primary/Secondary VLAN'
          : peerTransport === 'ndi'
          ? 'NDI Network Bridge · Tally & Cue Automation'
          : 'Wi-Fi / LAN rtpMIDI · Bidirectional Session',
      connected: true,
      muted: false,
      latencyMs:
        peerTransport === 'bluetooth'
          ? 6.1
          : peerTransport === 'dante'
          ? 0.9
          : peerTransport === 'ndi'
          ? 1.4
          : 1.8,
      jitterMs: peerTransport === 'bluetooth' ? undefined : 0.2,
      hostIp: peerTransport === 'bluetooth' ? undefined : peerIp.trim() || '10.10.24.80',
      networkPort: peerTransport === 'bluetooth' ? undefined : parsedPort,
      networkInterface: peerInterface.trim() || 'Auto NIC',
      bleDeviceId:
        peerTransport === 'bluetooth'
          ? `BLE-${Math.random().toString(16).slice(2, 6).toUpperCase()}`
          : undefined,
      signalStrengthDbm: peerTransport === 'bluetooth' ? -55 : undefined,
      bonjourName:
        peerTransport === 'rtpmidi'
          ? `${cleaned.toLowerCase().replace(/[^a-z0-9]+/g, '-')}._apple-midi._udp`
          : undefined,
    });
    setPeerName('');
  };

  const handleScanAll = () => {
    setScanning(true);
    window.setTimeout(() => setScanning(false), 750);
  };

  const toggleDiscovery = (
    key:
      | 'bonjourAutoDiscover'
      | 'bleMidiAdvertise'
      | 'danteMidiBridgeEnabled'
      | 'ndiDiscoveryBridgeEnabled'
      | 'exposeToLocalWindowsApps'
  ) => {
    onUpdateWinConfig((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const renderTransportIcon = (transport: PortTransport, connected = true) => {
    if (!connected) return <WifiOff className="h-4 w-4 text-slate-500 shrink-0" />;
    switch (transport) {
      case 'bluetooth':
        return <Bluetooth className="h-4 w-4 text-sky-400 shrink-0" />;
      case 'dante':
        return <Network className="h-4 w-4 text-amber-400 shrink-0" />;
      case 'ndi':
        return <Tv className="h-4 w-4 text-violet-400 shrink-0" />;
      default:
        return <Wifi className="h-4 w-4 text-cyan-400 shrink-0" />;
    }
  };

  const getTransportBadgeText = (transport: PortTransport) => {
    switch (transport) {
      case 'bluetooth':
        return 'Bluetooth BLE';
      case 'dante':
        return 'Dante VLAN';
      case 'ndi':
        return 'NDI Bridge';
      default:
        return 'Wi-Fi rtpMIDI';
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
            Wi-Fi, Bluetooth, Dante &amp; NDI Networks
          </h1>
          <p className="mt-1 text-sm text-slate-400 max-w-2xl">
            Send and receive MIDI across Wi-Fi rtpMIDI, Bluetooth LE MIDI, Dante audio networks, and
            NDI video networks—while broadcasting MIDI Director so every external app and device can
            detect it automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onConnectBluetooth}
            className="inline-flex items-center gap-2 rounded-lg border border-sky-500/50 bg-sky-500/10 px-3.5 py-2 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 transition-colors whitespace-nowrap shrink-0"
          >
            <Bluetooth className="h-3.5 w-3.5" />
            <span>Pair Bluetooth MIDI</span>
          </button>

          <button
            type="button"
            onClick={handleScanAll}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-surface px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin text-cyan-400' : ''}`} />
            <span>{scanning ? 'Scanning Networks...' : 'Scan All Networks'}</span>
          </button>
        </div>
      </div>

      {/* Universal Discoverability & Broadcast Visibility Panel */}
      <section className="rounded-xl border border-slate-800 bg-surface p-5 space-y-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2.5">
            <Radio className="h-4 w-4 text-cyan-400 shrink-0" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-100">
                App &amp; Device Discoverability (Broadcast Identity)
              </h2>
              <p className="text-xs text-slate-400">
                Controls how MIDI Director advertises itself to other Windows apps, iPads, Macs,
                Bluetooth controllers, Dante consoles, and NDI production gear.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label htmlFor="broadcast-id" className="text-xs text-slate-400 whitespace-nowrap">
              Visible Name:
            </label>
            <input
              id="broadcast-id"
              type="text"
              value={winConfig.broadcastDeviceName}
              onChange={(e) =>
                onUpdateWinConfig((prev) => ({
                  ...prev,
                  broadcastDeviceName: e.target.value,
                }))
              }
              className="w-52 rounded-lg border border-slate-700 bg-canvas px-3 py-1.5 text-xs font-mono text-cyan-300 focus:border-cyan-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {(
            [
              {
                key: 'exposeToLocalWindowsApps' as const,
                title: 'Local MIDI Apps',
                detail: 'Visible in Presenter, ProPresenter, Onyx, OBS',
              },
              {
                key: 'bonjourAutoDiscover' as const,
                title: 'Wi-Fi Bonjour / mDNS',
                detail: '_apple-midi._udp · UDP 5004',
              },
              {
                key: 'bleMidiAdvertise' as const,
                title: 'Bluetooth LE Peripheral',
                detail: 'GATT 03B80E5A · iOS / Pedals',
              },
              {
                key: 'danteMidiBridgeEnabled' as const,
                title: 'Dante Network Bridge',
                detail: 'Primary/Secondary VLAN MIDI',
              },
              {
                key: 'ndiDiscoveryBridgeEnabled' as const,
                title: 'NDI Discovery Bridge',
                detail: 'Tally & Studio Metadata MIDI',
              },
            ] as const
          ).map((item) => {
            const active = Boolean(winConfig[item.key]);
            return (
              <button
                key={item.key}
                type="button"
                role="switch"
                aria-checked={active}
                onClick={() => toggleDiscovery(item.key)}
                className={`flex flex-col justify-between rounded-lg border p-3 text-left transition-colors ${
                  active
                    ? 'border-cyan-500/50 bg-cyan-500/10'
                    : 'border-slate-800 bg-well hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 w-full">
                  <span className="text-xs font-semibold text-slate-100">{item.title}</span>
                  <span
                    className={`font-mono text-[11px] font-semibold ${
                      active ? 'text-emerald-400' : 'text-slate-500'
                    }`}
                  >
                    {active ? 'VISIBLE' : 'OFF'}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-400 leading-snug">{item.detail}</p>
              </button>
            );
          })}
        </div>
      </section>

      {/* Manual Endpoint Builder + Zero-Config Discovery List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 rounded-xl border border-slate-800 bg-surface p-5 space-y-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-100">
              Add Any Network or Wireless MIDI Peer
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Connect Wi-Fi rtpMIDI, Bluetooth LE MIDI, Dante audio VLAN bridges, or NDI video
              networks for full two-way send and receive.
            </p>
          </div>

          <form onSubmit={handleAddPeer} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
            <div className="sm:col-span-5">
              <label htmlFor="rtp-name" className="block text-xs font-medium text-slate-300 mb-1.5">
                Device / Bridge Name
              </label>
              <input
                id="rtp-name"
                type="text"
                required
                disabled={showLocked}
                value={peerName}
                onChange={(e) => setPeerName(e.target.value)}
                placeholder="e.g., Stage iPad, Dante SQ-6, NDI vMix"
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              />
            </div>

            <div className="sm:col-span-4">
              <label htmlFor="rtp-transport" className="block text-xs font-medium text-slate-300 mb-1.5">
                Network / Wireless Type
              </label>
              <select
                id="rtp-transport"
                disabled={showLocked}
                value={peerTransport}
                onChange={(e) =>
                  handleTransportSelect(
                    e.target.value as 'rtpmidi' | 'bluetooth' | 'dante' | 'ndi'
                  )
                }
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              >
                <option value="rtpmidi">Wi-Fi / LAN rtpMIDI</option>
                <option value="bluetooth">Bluetooth LE MIDI</option>
                <option value="dante">Dante Network MIDI Bridge</option>
                <option value="ndi">NDI Network / Tally Bridge</option>
              </select>
            </div>

            <div className="sm:col-span-3">
              <label htmlFor="rtp-nic" className="block text-xs font-medium text-slate-300 mb-1.5">
                Adapter / VLAN
              </label>
              <input
                id="rtp-nic"
                type="text"
                disabled={showLocked}
                value={peerInterface}
                onChange={(e) => setPeerInterface(e.target.value)}
                className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
              />
            </div>

            {peerTransport !== 'bluetooth' && (
              <>
                <div className="sm:col-span-5">
                  <label htmlFor="rtp-ip" className="block text-xs font-medium text-slate-300 mb-1.5">
                    IPv4 / Multicast Address
                  </label>
                  <input
                    id="rtp-ip"
                    type="text"
                    required
                    disabled={showLocked}
                    value={peerIp}
                    onChange={(e) => setPeerIp(e.target.value)}
                    className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
                  />
                </div>

                <div className="sm:col-span-3">
                  <label htmlFor="rtp-port" className="block text-xs font-medium text-slate-300 mb-1.5">
                    UDP / TCP Port
                  </label>
                  <input
                    id="rtp-port"
                    type="number"
                    min={1024}
                    max={65535}
                    disabled={showLocked}
                    value={peerPort}
                    onChange={(e) => setPeerPort(e.target.value)}
                    className="w-full rounded-lg border border-slate-700/80 bg-canvas px-3 py-2 text-sm font-mono tabular-nums text-slate-100 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
                  />
                </div>
              </>
            )}

            <div
              className={
                peerTransport === 'bluetooth'
                  ? 'sm:col-span-12 flex justify-end pt-1'
                  : 'sm:col-span-4 flex justify-end'
              }
            >
              <button
                type="submit"
                disabled={showLocked}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Bidirectional Peer</span>
              </button>
            </div>
          </form>
        </section>

        {/* Live LAN / Bluetooth Discovery Status (Zero Dummy Peers) */}
        <section className="lg:col-span-5 rounded-xl border border-slate-800 bg-surface p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Globe className="h-4 w-4 text-cyan-400" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Live Network &amp; BLE Discovery
                </h2>
              </div>
              <span className="text-xs font-mono text-slate-500">UDP :{winConfig.rtpMidiDefaultPort}</span>
            </div>

            <div className="rounded-lg border border-dashed border-slate-800 bg-well p-4 space-y-2 text-xs text-slate-400">
              <p className="font-medium text-slate-200">
                No hardcoded sample peers — real devices only
              </p>
              <p className="leading-relaxed">
                Enter your real remote PC, iPad, Dante, or NDI host IP on the left, or scan for a
                physical Bluetooth LE MIDI adapter below.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={showLocked}
            onClick={onConnectBluetooth}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-2.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 transition-colors disabled:opacity-50"
          >
            <Bluetooth className="h-4 w-4" />
            <span>Scan Real Bluetooth LE MIDI Devices</span>
          </button>
        </section>
      </div>

      {/* Active Network & Wireless Sessions Table */}
      <section className="rounded-xl border border-slate-800 bg-surface overflow-hidden">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Wifi className="h-4 w-4 text-cyan-400" />
            <h2 className="font-display text-base font-semibold text-slate-100">
              Active Network &amp; Wireless Endpoints ({filteredPeers.length})
            </h2>
          </div>

          <div className="inline-flex items-center rounded-lg border border-slate-800 bg-canvas p-0.5">
            {(
              [
                ['all', 'All'],
                ['rtpmidi', 'Wi-Fi'],
                ['bluetooth', 'Bluetooth'],
                ['dante', 'Dante'],
                ['ndi', 'NDI'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTransportFilter(key)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  transportFilter === key
                    ? 'bg-slate-800 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800/80 bg-chrome text-xs text-slate-400">
                <th className="px-5 py-2.5 font-medium">Endpoint</th>
                <th className="px-4 py-2.5 font-medium">Transport &amp; Address</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5 font-medium text-right">Latency</th>
                <th className="px-4 py-2.5 font-medium text-right">RX / TX</th>
                <th className="px-5 py-2.5 font-medium text-right">Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-sm">
              {filteredPeers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-400">
                    No network or wireless MIDI endpoints configured yet. Add an rtpMIDI, Bluetooth
                    LE, Dante, or NDI peer above.
                  </td>
                </tr>
              ) : (
                filteredPeers.map((peer) => (
                <tr key={peer.id} className="hover:bg-slate-900/40 transition-colors">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-2.5">
                      {renderTransportIcon(peer.transport, peer.connected)}
                      <div>
                        <p className="font-medium text-slate-100">{peer.name}</p>
                        <p className="text-xs text-slate-500">{peer.role}</p>
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <p className="font-medium text-slate-300">
                      {getTransportBadgeText(peer.transport)}
                      {peer.networkInterface ? ` · ${peer.networkInterface}` : ''}
                    </p>
                    <p className="font-mono tabular-nums text-slate-500">
                      {peer.transport === 'bluetooth'
                        ? `${peer.bleDeviceId || 'BLE-GATT'} · ${peer.signalStrengthDbm ?? -55} dBm`
                        : `${peer.hostIp || '10.10.24.10'}:${peer.networkPort || 5004}`}
                    </p>
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <span
                      className={`font-medium ${
                        peer.connected ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {peer.connected ? 'Connected Duplex' : 'Standby'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-cyan-400">
                    {peer.latencyMs.toFixed(1)} ms
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-300">
                    {peer.packetsIn.toLocaleString()} / {peer.packetsOut.toLocaleString()}
                  </td>
                  <td className="px-5 py-3 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onSendTest(
                            peer.id,
                            encodeMidiBytes('MSC Cue', 1, 10, 1),
                            `${getTransportBadgeText(peer.transport)} Test Cue (${peer.shortName})`
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-well px-2.5 py-1 text-xs text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Zap className="h-3 w-3" />
                        <span>Test Cue</span>
                      </button>
                      <button
                        type="button"
                        disabled={showLocked}
                        onClick={() => onToggleConnected(peer.id)}
                        className="rounded-md border border-slate-800 bg-well px-2.5 py-1 text-xs text-slate-300 hover:border-slate-600 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        {peer.connected ? 'Disconnect' : 'Reconnect'}
                      </button>
                      <button
                        type="button"
                        disabled={showLocked}
                        onClick={() => onDeletePeer(peer.id)}
                        aria-label={`Remove ${peer.name}`}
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
    </div>
  );
};
