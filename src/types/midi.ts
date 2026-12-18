export type PortTransport =
  | 'hardware-usb'
  | 'hardware-din'
  | 'loopback'
  | 'rtpmidi'
  | 'bluetooth'
  | 'dante'
  | 'ndi';

export type PortDirection = 'input' | 'output' | 'duplex';

export type MidiMessageType =
  | 'Note On'
  | 'Note Off'
  | 'Control Change'
  | 'Program Change'
  | 'MSC Cue'
  | 'SysEx'
  | 'Clock';

export interface MidiPort {
  id: string;
  name: string;
  shortName: string;
  transport: PortTransport;
  direction: PortDirection;
  role: string;
  connected: boolean;
  muted: boolean;
  isWebMidiHardware?: boolean;
  webMidiId?: string;
  isNativeDesktopPort?: boolean;
  nativePortId?: string;
  latencyMs: number;
  packetsIn: number;
  packetsOut: number;
  lastActivityAt: number;
  /** Network / rtpMIDI / Dante / NDI fields */
  hostIp?: string;
  networkPort?: number;
  bonjourName?: string;
  jitterMs?: number;
  networkInterface?: string;
  /** Bluetooth LE MIDI fields */
  bleDeviceId?: string;
  signalStrengthDbm?: number;
  /** Hardware USB / 5-Pin DIN fields */
  hardwareConnector?: 'USB-MIDI' | '5-Pin DIN' | 'TRS-MIDI Type A';
  midiThruEnabled?: boolean;
  /** Optional loopMIDI fields */
  loopbackBreakerTripped?: boolean;
  autoMuteOnLoop?: boolean;
}

export interface RouteFilterConfig {
  sourceChannel: number | 'all'; // 1-16 or 'all'
  targetChannel: number | 'preserve'; // 1-16 or 'preserve'
  allowNotes: boolean;
  allowCC: boolean;
  allowPC: boolean;
  allowSysEx: boolean;
  allowClock: boolean;
  delayMs: number;
  velocityScale: number; // 0.25 to 2.0
}

export interface PatchRoute {
  id: string;
  sourceId: string;
  destinationId: string;
  enabled: boolean;
  label?: string;
  filter: RouteFilterConfig;
  packetCount: number;
  lastTriggeredAt: number;
  loopWarning?: boolean;
}

export interface TransformRule {
  id: string;
  name: string;
  enabled: boolean;
  sourcePortId: string | 'any';
  matchType: MidiMessageType;
  matchChannel: number | 'all';
  matchData1: number | 'any';
  actionType:
    | 'remap-channel'
    | 'convert-to-pc'
    | 'convert-to-cc'
    | 'scale-velocity'
    | 'block'
    | 'send-osc-udp';
  targetChannel: number;
  targetData1: number;
  targetData2: number;
  oscHost?: string;
  oscPort?: number;
  oscAddress?: string;
  oscValue?: string;
  hits: number;
}

export interface ShowMacroCue {
  id: string;
  name: string;
  category: 'Worship' | 'Sermon' | 'Theater' | 'Broadcast' | 'Safety';
  description: string;
  hotkey: string;
  steps: {
    destinationId: string;
    messageType: MidiMessageType;
    channel: number;
    data1: number;
    data2: number;
    summary: string;
    delayMs?: number;
  }[];
  lastFiredAt?: number;
}

export interface MidiPacketLog {
  id: string;
  timestamp: string;
  epochMs: number;
  direction: 'IN' | 'OUT' | 'FAN';
  sourcePortName: string;
  destinationPortName: string;
  channel: number | null;
  type: MidiMessageType;
  summary: string;
  rawHex: string;
  latencyMs: number;
  transformed?: boolean;
}

export interface WindowsSystemConfig {
  startWithWindows: boolean;
  launchMinimizedToTray: boolean;
  launchMinimizedAutoLoadLast: boolean;
  runAsBackgroundService: boolean;
  highPriorityMidiThread: boolean;
  ultraLightLegacyMode: boolean;
  autoMuteLoopbackStorm: boolean;
  loopStormThresholdPerSec: number;
  bonjourAutoDiscover: boolean;
  bleMidiAdvertise: boolean;
  danteMidiBridgeEnabled: boolean;
  ndiDiscoveryBridgeEnabled: boolean;
  exposeToLocalWindowsApps: boolean;
  broadcastDeviceName: string;
  rtpMidiDefaultPort: number;
  showTrayNotifications: boolean;
  autoReconnectPeers: boolean;
  showLockPin: string;
}

export interface ClientPresetPackage {
  id: string;
  clientName: string;
  venueRoom: string;
  integratorCompany: string;
  supportContact: string;
  commissioningNotes: string;
  lockOnClientLoad: boolean;
  defaultSimpleView: boolean;
  includeWindowsStartup: boolean;
  createdAt: string;
  shareCode?: string;
  profile: ShowProfile;
}

export interface SharedPresetRecord {
  shareCode: string;
  ownerId: string;
  clientName: string;
  venueRoom: string;
  integratorCompany: string;
  commissioningNotes: string;
  lockOnClientLoad: boolean;
  profile: ShowProfile;
  createdAt?: string;
}

export interface DiagnosticDestinationStatus {
  portId: string;
  verifiedAt: number;
  latencyMs: number;
  routeCount: number;
}

export interface LiveTelemetryMetrics {
  avgMeasuredLatencyMs: number | null;
  lastMeasuredLatencyMs: number | null;
  totalRoutedPackets: number;
  packetsPerSec: number;
  backendDriver: string;
  backendConnected: boolean;
  nativeEndpointsCount: number;
  silentReconnectCount: number;
  lastPollAt: number | null;
  offlineCachePath: string;
  offlineCachedAt: string | null;
  isOnline: boolean;
  pendingCloudSync: boolean;
}

export type ConnectionManagerEventKind =
  | 'scan'
  | 'hotplug-connect'
  | 'hotplug-disconnect'
  | 'route-restored'
  | 'loop-blocked'
  | 'route-severed-cc123';

export interface ConnectionManagerEvent {
  id: string;
  timestamp: string;
  epochMs: number;
  kind: ConnectionManagerEventKind;
  title: string;
  detail: string;
  deviceName?: string;
  channels?: number[];
}

export interface SavedRouteBlueprint {
  routeId: string;
  sourceId: string;
  sourceDeviceKey: string;
  sourceName: string;
  destinationId: string;
  destinationDeviceKey: string;
  destinationName: string;
  filter: RouteFilterConfig;
  label?: string;
}

export interface ConnectionManagerSnapshot {
  initialized: boolean;
  scanning: boolean;
  lastScanAt: number | null;
  hotPlugSupported: boolean;
  webMidiPermission: 'idle' | 'granted' | 'denied' | 'unsupported';
  restoredRoutesCount: number;
  blockedLoopsCount: number;
  cc123SeverCount: number;
  events: ConnectionManagerEvent[];
}

export type LanAdapterKind = 'wifi' | 'ethernet' | 'dante' | 'other';

export interface LanNetworkAdapter {
  name: string;
  address: string;
  isPrivateLan: boolean;
  kind?: LanAdapterKind;
  lanBaseUrl?: string;
  mobileUrl?: string;
  wsUrl?: string;
  remoteWsUrl?: string;
}

export interface LanHostInfo {
  port: number;
  remoteWsPort?: number;
  hostname: string;
  primaryLanIp: string;
  lanBaseUrl: string;
  mobileUrl?: string;
  wsUrl?: string;
  remoteWsUrl?: string;
  interfaces: LanNetworkAdapter[];
}

export interface NativeEngineStatusSnapshot {
  midiDriver: string;
  rtpMidiDriver: 'rtpmidi' | 'rfc6295-udp';
  bleAvailable: boolean;
  bleScanning: boolean;
  bleState: string;
  bleDevices: { id: string; name: string; rssi: number; connected: boolean }[];
  oscDriver: 'osc' | 'dgram-udp';
  oscListening: boolean;
  oscListenPort: number;
  activeRoutesCount: number;
  activeTransformsCount: number;
  wsRemotePort: number;
  presetsFilePath: string;
  mergedFramesCount?: number;
  activeMergeTargets?: number;
  bonjourActive?: boolean;
  bonjourBroadcastName?: string;
  autoAcceptIncoming?: boolean;
}

export interface RtpMidiBridgeStateSnapshot {
  sessions: {
    id: string;
    name: string;
    port: number;
    enabled: boolean;
    bound: boolean;
    txPackets: number;
    rxPackets: number;
    rttMs: number | null;
    participants: {
      peerId: string;
      name: string;
      host: string;
      port: number;
      status: 'inviting' | 'connected' | 'disconnected';
      rttMs: number | null;
      txPackets: number;
      rxPackets: number;
    }[];
  }[];
  directoryPeers: {
    id: string;
    name: string;
    host: string;
    port: number;
    discovered: boolean;
    isLocalBoothHost?: boolean;
  }[];
  boothLanHost: { name: string; host: string; port: number } | null;
  autoAcceptIncoming?: boolean;
  bonjourActive?: boolean;
  bonjourBroadcastName?: string;
}

export type VirtualDriverStatus =
  | 'active'
  | 'handle_null'
  | 'unverified_winmm'
  | 'missing_dll'
  | 'driver_not_installed';

export interface VirtualPortDiagnostic {
  id: string;
  name: string;
  direction: 'input' | 'output' | 'duplex';
  created: boolean;
  handleStatus: 'NON-NULL' | 'NULL';
  handleHex?: string;
  winmmVerified?: boolean;
  detail: string;
}

export interface VirtualMidiWinMmVerification {
  checked: boolean;
  jzzEngine: string;
  allVerified: boolean;
  foundInputs: string[];
  foundOutputs: string[];
  outPortInWinmm: boolean;
  inPortInWinmm: boolean;
  error?: string;
}

export interface VirtualMidiStatusSnapshot {
  virtualDriverStatus: VirtualDriverStatus;
  statusLabel?: string;
  available: boolean;
  driverLoaded: boolean;
  driverVersion: string;
  dllPath: string | null;
  testedPaths?: { path: string; exists: boolean }[];
  lastError?: string | null;
  fallbackMode: 'none' | 'jzz-loopmidi';
  fallbackNote: string;
  ports: {
    id: string;
    name: string;
    direction: 'input' | 'output' | 'duplex';
    connected: boolean;
  }[];
  portDiagnostics?: VirtualPortDiagnostic[];
  winmmVerification?: VirtualMidiWinMmVerification;
}

export type UpdateCheckFrequency = 'startup' | 'hourly' | '6hours' | 'daily' | 'weekly' | 'manual';
export type AutoUpdateBehavior = 'notify' | 'exit' | 'immediate';

export interface DesktopUpdateSettingsSnapshot {
  currentVersion: string;
  isPackaged: boolean;
  updateSource?: string;
  customFeedUrl: string;
  resolvedLabel?: string;
  defaultRepo?: string;
  checkFrequency?: UpdateCheckFrequency;
  updateBehavior?: AutoUpdateBehavior;
  lastCheckedAt?: string | null;
  latestKnownVersion?: string | null;
}

export interface ElectronDesktopBridge {
  isElectron?: boolean;
  platform?: string;
  getStartupSettings?: () => Promise<{ launchMinimizedOnStartup: boolean; autoLoadLastProfile: boolean }>;
  setStartupSettings?: (s: { launchMinimizedOnStartup: boolean; autoLoadLastProfile: boolean }) => Promise<unknown>;
  minimizeToTray?: () => Promise<boolean>;
  onTrayPanic?: (cb: () => void) => () => void;
  onSecondInstance?: (cb: (payload: { message: string; at: number }) => void) => () => void;
  getNativeMidiPorts?: () => Promise<unknown>;
  rescanNativeMidiPorts?: () => Promise<unknown>;
  sendNativeMidi?: (portId: string, bytes: number[]) => Promise<{ sent: boolean; measuredLatencyMs: number }>;
  createVirtualMidiPort?: (name: string) => Promise<unknown>;
  suppressNativePorts?: (portIds: string[]) => Promise<unknown>;
  unsuppressNativePorts?: (portIds?: string[], clearAll?: boolean) => Promise<unknown>;
  onNativeMidiPorts?: (cb: (status: unknown) => void) => () => void;
  getEngineStatus?: () => Promise<NativeEngineStatusSnapshot>;
  onEngineStatus?: (cb: (status: NativeEngineStatusSnapshot) => void) => () => void;
  getRunningBoothApps?: (force?: boolean) => Promise<
    {
      appId: string;
      displayName: string;
      shortBadge: string;
      category: string;
      processName: string;
      running: boolean;
    }[]
  >;
  getRtpMidiState?: () => Promise<RtpMidiBridgeStateSnapshot>;
  triggerBonjourScan?: () => Promise<RtpMidiBridgeStateSnapshot>;
  setRtpAutoAccept?: (enabled: boolean) => Promise<RtpMidiBridgeStateSnapshot>;
  setBonjourName?: (name: string) => Promise<RtpMidiBridgeStateSnapshot>;
  onRtpMidiState?: (cb: (state: RtpMidiBridgeStateSnapshot) => void) => () => void;
  onBonjourDiscovered?: (
    cb: (peer: { id: string; name: string; host: string; port: number; discovered: boolean }) => void
  ) => () => void;
  createRtpSession?: (name: string, port?: number) => Promise<unknown>;
  addRtpPeer?: (name: string, host: string, port?: number) => Promise<unknown>;
  connectRtpPeer?: (sessionId: string, peerId: string) => Promise<RtpMidiBridgeStateSnapshot>;
  disconnectRtpPeer?: (sessionId: string, peerId: string) => Promise<RtpMidiBridgeStateSnapshot>;
  startBleScan?: () => Promise<{ ok: boolean; message: string }>;
  stopBleScan?: () => Promise<boolean>;
  connectBleDevice?: (deviceId: string) => Promise<{ ok: boolean; name?: string; error?: string }>;
  sendOscUdp?: (payload: {
    host: string;
    port: number;
    address: string;
    args?: (number | string)[];
    sourceLabel?: string;
  }) => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  syncRoutingWorkspace?: (workspace: unknown) => Promise<NativeEngineStatusSnapshot>;
  checkFeedbackLoop?: (
    sourceId: string,
    destinationId: string
  ) => Promise<{ blocked: boolean; reason: string }>;
  fireMacroNative?: (macro: unknown) => Promise<boolean>;
  triggerMidiPanicNative?: () => Promise<boolean>;
  severRouteAllNotesOff?: (route: unknown, reason: string) => Promise<boolean>;
  onTransformHit?: (cb: (hit: { ruleId: string; at: number }) => void) => () => void;
  onMonitorEvent?: (cb: (event: MidiPacketLog) => void) => () => void;
  getLanInfo?: () => Promise<LanHostInfo>;
  onLanInfo?: (cb: (info: LanHostInfo) => void) => () => void;
  onStageRemoteCue?: (cb: (payload: { deviceName: string; command: Record<string, unknown> }) => void) => () => void;
  loadPresetsFromDisk?: () => Promise<{ exists: boolean; data: unknown; filePath: string }>;
  savePresetsToDisk?: (payload: Record<string, unknown>) => Promise<{ ok: boolean; cachedAt: string; filePath: string }>;
  // Built-in desktop auto-updater (electron-updater + background scheduler)
  getAppVersion?: () => Promise<string>;
  getUpdateSettings?: () => Promise<DesktopUpdateSettingsSnapshot>;
  setUpdatePreferences?: (prefs: {
    updateSource?: string;
    checkFrequency?: UpdateCheckFrequency;
    updateBehavior?: AutoUpdateBehavior;
  }) => Promise<DesktopUpdateSettingsSnapshot & { ok: boolean; error?: string }>;
  setUpdateSource?: (source: string) => Promise<
    Partial<DesktopUpdateSettingsSnapshot> & {
      ok: boolean;
      error?: string;
    }
  >;
  setUpdateFeedUrl?: (url: string) => Promise<
    Partial<DesktopUpdateSettingsSnapshot> & {
      ok: boolean;
      error?: string;
    }
  >;
  checkForUpdates?: () => Promise<{
    ok: boolean;
    isDevMode?: boolean;
    isNotFound?: boolean;
    currentVersion?: string;
    checkedAt?: string;
    message?: string;
    error?: string;
    updateInfo?: { version: string; releaseDate?: string; releaseNotes?: string } | null;
  }>;
  downloadUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  quitAndInstall?: () => Promise<{ ok: boolean; error?: string }>;
  onCheckingForUpdate?: (
    cb: (info: { currentVersion: string; sourceLabel: string; checkedAt: string }) => void
  ) => () => void;
  onUpdateSettingsChanged?: (cb: (settings: DesktopUpdateSettingsSnapshot) => void) => () => void;
  onUpdateAvailable?: (
    cb: (info: {
      version: string;
      currentVersion?: string;
      releaseDate?: string;
      releaseNotes?: string;
      behavior?: AutoUpdateBehavior;
      checkedAt?: string;
    }) => void
  ) => () => void;
  onDownloadProgress?: (
    cb: (progress: { percent: number; bytesPerSecond: number; transferred: number; total: number }) => void
  ) => () => void;
  onUpdateDownloaded?: (
    cb: (info: {
      version: string;
      currentVersion?: string;
      releaseDate?: string;
      behavior?: AutoUpdateBehavior;
    }) => void
  ) => () => void;
  onUpdateNotAvailable?: (
    cb: (info: { version: string; currentVersion?: string; checkedAt?: string }) => void
  ) => () => void;
  onUpdateError?: (cb: (err: { message: string; isNotFound?: boolean; checkedAt?: string }) => void) => () => void;
  getVirtualMidiStatus?: () => Promise<VirtualMidiStatusSnapshot>;
  onVirtualMidiStatus?: (cb: (status: VirtualMidiStatusSnapshot) => void) => () => void;
  // Built-In MIDI Director AI Assistant (Electron Main Process @google/genai + Offline Fallback)
  askAssistant?: (payload: {
    message: string;
    history?: { role: 'user' | 'assistant'; text: string }[];
    boothContext?: {
      profileName?: string;
      portsCount?: number;
      activeRoutesCount?: number;
      portSummary?: string[];
      routeSummary?: string[];
    };
  }) => Promise<AiAssistantReply>;
  getAiSettings?: () => Promise<AiAssistantSettingsSnapshot>;
  setAiApiKey?: (apiKey: string) => Promise<AiAssistantSettingsSnapshot & { ok: boolean }>;
}

export interface AiAssistantSettingsSnapshot {
  hasApiKey: boolean;
  maskedKey: string;
  source: 'settings' | 'env' | 'none';
  model: string;
  settingsFilePath?: string;
}

export interface AiAssistantReply {
  ok: boolean;
  answer: string;
  mode: 'gemini' | 'offline';
  model?: string;
  reason?: 'no-api-key' | 'invalid-api-key' | 'rate-limited' | 'offline-network';
  notice?: string;
  matchedTopic?: string;
}

declare global {
  interface Window {
    midiDirectorAPI?: ElectronDesktopBridge;
    midiDirectorDesktop?: ElectronDesktopBridge;
  }
}

export type RemoteUiRole = 'stage' | 'foh';

export interface ShowProfile {
  id: string;
  name: string;
  venue: string;
  description: string;
  ports: MidiPort[];
  routes: PatchRoute[];
  transforms: TransformRule[];
  macros: ShowMacroCue[];
}

export type RemoteAccessScope = 'cue-only' | 'full-control';

export type RemoteDevicePlatform = 'iOS' | 'iPadOS' | 'Android' | 'Web';

export interface PendingPermissionRequest {
  requestId: string;
  deviceName: string;
  platform: RemoteDevicePlatform;
  requestedScope: RemoteAccessScope;
  requestedAt: number;
  targetEmail: string;
  deliveryMode: 'in-app';
  inAppCode: string;
  expiresAt: number;
}

export interface ApprovedRemoteDevice {
  sessionId: string;
  deviceName: string;
  platform: RemoteDevicePlatform;
  scope: RemoteAccessScope;
  approvedAt: number;
  lastCommandAt?: number;
}

export type RemoteCommandPayload =
  | { action: 'fire_macro'; macroId: string }
  | { action: 'fire_test_cue'; sourceId: string; note?: number; channel?: number; label?: string }
  | { action: 'diagnostic_ping' }
  | { action: 'midi_panic' }
  | { action: 'toggle_mute'; portId: string }
  | { action: 'toggle_route'; sourceId: string; destinationId: string }
  | { action: 'toggle_show_lock' }
  | { action: 'switch_profile'; profileId: string };

export interface HostStateSnapshot {
  hostName: string;
  profileId: string;
  profileName: string;
  venue: string;
  profiles: { id: string; name: string; venue: string }[];
  showLocked: boolean;
  ports: MidiPort[];
  routes: PatchRoute[];
  macros: ShowMacroCue[];
  recentLogs: MidiPacketLog[];
}

export type ConsoleView =
  | 'patchbay'
  | 'connections'
  | 'loopback'
  | 'rtpmidi'
  | 'transforms'
  | 'monitor'
  | 'clients'
  | 'mobile'
  | 'windows'
  | 'help';
