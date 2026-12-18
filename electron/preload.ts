/**
 * Electron Context-Isolated Preload Bridge
 * Synchronously exposes `window.midiDirectorAPI` (and backwards-compatible alias
 * `window.midiDirectorDesktop`) before React mounts, with strict contextIsolation: true
 * and nodeIntegration: false.
 */
import { contextBridge, ipcRenderer } from 'electron';

const subscribe = (channel: string, cb: (payload: unknown) => void) => {
  const listener = (_event: unknown, payload: unknown) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
};

const midiDirectorAPI = {
  isElectron: true,
  platform: process.platform,

  // Startup & Windows System Tray
  getStartupSettings: () => ipcRenderer.invoke('midi-director:get-startup-settings'),
  setStartupSettings: (settings: {
    launchMinimizedOnStartup: boolean;
    autoLoadLastProfile: boolean;
  }) => ipcRenderer.invoke('midi-director:set-startup-settings', settings),
  minimizeToTray: () => ipcRenderer.invoke('midi-director:minimize-to-tray'),
  onTrayPanic: (cb: () => void) => subscribe('midi-director:tray-panic', () => cb()),
  onSecondInstance: (cb: (payload: { message: string; at: number }) => void) =>
    subscribe('midi-director:second-instance', cb as (payload: unknown) => void),
  getVirtualMidiStatus: () => ipcRenderer.invoke('midi-director:get-virtual-midi-status'),
  onVirtualMidiStatus: (cb: (status: unknown) => void) =>
    subscribe('midi-director:virtual-midi-status', cb),

  // Module 1: Local, DIN & USB Hardware MIDI (jzz — zero browser permission prompts)
  getNativeMidiPorts: () => ipcRenderer.invoke('midi-director:get-midi-ports'),
  rescanNativeMidiPorts: () => ipcRenderer.invoke('midi-director:rescan-midi-ports'),
  sendNativeMidi: (portId: string, bytes: number[]) =>
    ipcRenderer.invoke('midi-director:send-midi', { portId, bytes }),
  createVirtualMidiPort: (name: string) =>
    ipcRenderer.invoke('midi-director:create-virtual-port', name),
  suppressNativePorts: (portIds: string[]) =>
    ipcRenderer.invoke('midi-director:suppress-ports', portIds),
  unsuppressNativePorts: (portIds?: string[], clearAll = false) =>
    ipcRenderer.invoke('midi-director:unsuppress-ports', { portIds, clearAll }),
  onNativeMidiPorts: (cb: (status: unknown) => void) =>
    subscribe('midi-director:midi-ports', cb),

  // Module 2: Wi-Fi rtpMIDI, BLE MIDI (@abandonware/noble), & Dante/NDI OSC UDP
  getEngineStatus: () => ipcRenderer.invoke('midi-director:get-engine-status'),
  onEngineStatus: (cb: (status: unknown) => void) =>
    subscribe('midi-director:engine-status', cb),
  startBleScan: () => ipcRenderer.invoke('midi-director:ble-start-scan'),
  stopBleScan: () => ipcRenderer.invoke('midi-director:ble-stop-scan'),
  connectBleDevice: (deviceId: string) =>
    ipcRenderer.invoke('midi-director:ble-connect', deviceId),
  sendOscUdp: (payload: {
    host: string;
    port: number;
    address: string;
    args?: (number | string)[];
    sourceLabel?: string;
  }) => ipcRenderer.invoke('midi-director:send-osc', payload),
  getRunningBoothApps: (force = false) =>
    ipcRenderer.invoke('midi-director:get-running-apps', force),
  getRtpMidiState: () => ipcRenderer.invoke('midi-director:rtpmidi-get-state'),
  triggerBonjourScan: () => ipcRenderer.invoke('midi-director:rtpmidi-trigger-bonjour-scan'),
  setRtpAutoAccept: (enabled: boolean) =>
    ipcRenderer.invoke('midi-director:rtpmidi-set-auto-accept', enabled),
  setBonjourName: (name: string) =>
    ipcRenderer.invoke('midi-director:rtpmidi-set-bonjour-name', name),
  onRtpMidiState: (cb: (state: unknown) => void) =>
    subscribe('midi-director:rtpmidi-state', cb),
  onBonjourDiscovered: (cb: (peer: unknown) => void) =>
    subscribe('midi-director:bonjour-discovered', cb),
  createRtpSession: (name: string, port = 5004) =>
    ipcRenderer.invoke('midi-director:rtpmidi-create-session', name, port),
  addRtpPeer: (name: string, host: string, port = 5004) =>
    ipcRenderer.invoke('midi-director:rtpmidi-add-peer', name, host, port),
  connectRtpPeer: (sessionId: string, peerId: string) =>
    ipcRenderer.invoke('midi-director:rtpmidi-connect-peer', sessionId, peerId),
  disconnectRtpPeer: (sessionId: string, peerId: string) =>
    ipcRenderer.invoke('midi-director:rtpmidi-disconnect-peer', sessionId, peerId),

  // Module 3: Centralized Routing Matrix, Loop Guard, CC 123 & Cues/Translators
  syncRoutingWorkspace: (workspace: unknown) =>
    ipcRenderer.invoke('midi-director:sync-workspace', workspace),
  checkFeedbackLoop: (sourceId: string, destinationId: string) =>
    ipcRenderer.invoke('midi-director:check-feedback-loop', { sourceId, destinationId }),
  fireMacroNative: (macro: unknown) =>
    ipcRenderer.invoke('midi-director:fire-macro', macro),
  triggerMidiPanicNative: () => ipcRenderer.invoke('midi-director:trigger-panic'),
  severRouteAllNotesOff: (route: unknown, reason: string) =>
    ipcRenderer.invoke('midi-director:sever-route-cc123', { route, reason }),
  onTransformHit: (cb: (hit: { ruleId: string; at: number }) => void) =>
    subscribe('midi-director:transform-hit', cb as (payload: unknown) => void),

  // Module 4: Live Monitor Millisecond Stream
  onMonitorEvent: (cb: (event: unknown) => void) =>
    subscribe('midi-director:monitor-event', cb),

  // Module 5: Mobile App & Remote LAN + Port 8080 WebSocket
  getLanInfo: () => ipcRenderer.invoke('midi-director:get-lan-info'),
  onLanInfo: (cb: (info: unknown) => void) => subscribe('midi-director:lan-info', cb),
  onStageRemoteCue: (
    cb: (payload: { deviceName: string; command: Record<string, unknown> }) => void
  ) => subscribe('midi-director:remote-cue', cb as (payload: unknown) => void),

  // Module 6: %APPDATA%/MidiDirector/presets.json Disk Persistence
  loadPresetsFromDisk: () => ipcRenderer.invoke('midi-director:load-presets'),
  savePresetsToDisk: (payload: Record<string, unknown>) =>
    ipcRenderer.invoke('midi-director:save-presets', payload),

  // Module 6B: MIDI Director AI Assistant (Electron Main Process @google/genai + Offline Fallback)
  askAssistant: (payload: {
    message: string;
    history?: { role: 'user' | 'assistant'; text: string }[];
    boothContext?: unknown;
  }) => ipcRenderer.invoke('ask-ai-assistant', payload),
  getAiSettings: () => ipcRenderer.invoke('get-ai-settings'),
  setAiApiKey: (apiKey: string) => ipcRenderer.invoke('set-ai-api-key', apiKey),

  // Built-In Desktop Auto-Updater (electron-updater + Background Scheduler)
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  getUpdateSettings: () => ipcRenderer.invoke('get-update-settings'),
  setUpdatePreferences: (prefs: {
    updateSource?: string;
    checkFrequency?: 'startup' | 'hourly' | '6hours' | 'daily' | 'weekly' | 'manual';
    updateBehavior?: 'notify' | 'exit' | 'immediate';
  }) => ipcRenderer.invoke('set-update-preferences', prefs),
  setUpdateSource: (source: string) => ipcRenderer.invoke('set-update-source', source),
  setUpdateFeedUrl: (url: string) => ipcRenderer.invoke('set-update-feed-url', url),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  quitAndInstall: () => ipcRenderer.invoke('quit-and-install'),
  onCheckingForUpdate: (
    cb: (info: { currentVersion: string; sourceLabel: string; checkedAt: string }) => void
  ) => subscribe('checking-for-update', cb as (payload: unknown) => void),
  onUpdateSettingsChanged: (cb: (settings: unknown) => void) =>
    subscribe('update-settings-changed', cb),
  onUpdateAvailable: (
    cb: (info: {
      version: string;
      currentVersion?: string;
      releaseDate?: string;
      releaseNotes?: string;
      behavior?: 'notify' | 'exit' | 'immediate';
      checkedAt?: string;
    }) => void
  ) => subscribe('update-available', cb as (payload: unknown) => void),
  onDownloadProgress: (
    cb: (progress: { percent: number; bytesPerSecond: number; transferred: number; total: number }) => void
  ) => subscribe('download-progress', cb as (payload: unknown) => void),
  onUpdateDownloaded: (
    cb: (info: {
      version: string;
      currentVersion?: string;
      releaseDate?: string;
      behavior?: 'notify' | 'exit' | 'immediate';
    }) => void
  ) => subscribe('update-downloaded', cb as (payload: unknown) => void),
  onUpdateNotAvailable: (
    cb: (info: { version: string; currentVersion?: string; checkedAt?: string }) => void
  ) => subscribe('update-not-available', cb as (payload: unknown) => void),
  onUpdateError: (cb: (err: { message: string; isNotFound?: boolean; checkedAt?: string }) => void) =>
    subscribe('update-error', cb as (payload: unknown) => void),
};

contextBridge.exposeInMainWorld('midiDirectorAPI', midiDirectorAPI);
contextBridge.exposeInMainWorld('midiDirectorDesktop', midiDirectorAPI);
