// electron/preload.ts
var import_electron = require("electron");
var subscribe = (channel, cb) => {
  const listener = (_event, payload) => cb(payload);
  import_electron.ipcRenderer.on(channel, listener);
  return () => {
    import_electron.ipcRenderer.removeListener(channel, listener);
  };
};
var midiDirectorAPI = {
  isElectron: true,
  platform: process.platform,
  // Startup & Windows System Tray
  getStartupSettings: () => import_electron.ipcRenderer.invoke("midi-director:get-startup-settings"),
  setStartupSettings: (settings) => import_electron.ipcRenderer.invoke("midi-director:set-startup-settings", settings),
  minimizeToTray: () => import_electron.ipcRenderer.invoke("midi-director:minimize-to-tray"),
  onTrayPanic: (cb) => subscribe("midi-director:tray-panic", () => cb()),
  onSecondInstance: (cb) => subscribe("midi-director:second-instance", cb),
  getVirtualMidiStatus: () => import_electron.ipcRenderer.invoke("midi-director:get-virtual-midi-status"),
  onVirtualMidiStatus: (cb) => subscribe("midi-director:virtual-midi-status", cb),
  // Module 1: Local, DIN & USB Hardware MIDI (jzz — zero browser permission prompts)
  getNativeMidiPorts: () => import_electron.ipcRenderer.invoke("midi-director:get-midi-ports"),
  rescanNativeMidiPorts: () => import_electron.ipcRenderer.invoke("midi-director:rescan-midi-ports"),
  sendNativeMidi: (portId, bytes) => import_electron.ipcRenderer.invoke("midi-director:send-midi", { portId, bytes }),
  createVirtualMidiPort: (name) => import_electron.ipcRenderer.invoke("midi-director:create-virtual-port", name),
  suppressNativePorts: (portIds) => import_electron.ipcRenderer.invoke("midi-director:suppress-ports", portIds),
  unsuppressNativePorts: (portIds, clearAll = false) => import_electron.ipcRenderer.invoke("midi-director:unsuppress-ports", { portIds, clearAll }),
  onNativeMidiPorts: (cb) => subscribe("midi-director:midi-ports", cb),
  // Module 2: Wi-Fi rtpMIDI, BLE MIDI (@abandonware/noble), & Dante/NDI OSC UDP
  getEngineStatus: () => import_electron.ipcRenderer.invoke("midi-director:get-engine-status"),
  onEngineStatus: (cb) => subscribe("midi-director:engine-status", cb),
  startBleScan: () => import_electron.ipcRenderer.invoke("midi-director:ble-start-scan"),
  stopBleScan: () => import_electron.ipcRenderer.invoke("midi-director:ble-stop-scan"),
  connectBleDevice: (deviceId) => import_electron.ipcRenderer.invoke("midi-director:ble-connect", deviceId),
  sendOscUdp: (payload) => import_electron.ipcRenderer.invoke("midi-director:send-osc", payload),
  getRunningBoothApps: (force = false) => import_electron.ipcRenderer.invoke("midi-director:get-running-apps", force),
  getRtpMidiState: () => import_electron.ipcRenderer.invoke("midi-director:rtpmidi-get-state"),
  triggerBonjourScan: () => import_electron.ipcRenderer.invoke("midi-director:rtpmidi-trigger-bonjour-scan"),
  setRtpAutoAccept: (enabled) => import_electron.ipcRenderer.invoke("midi-director:rtpmidi-set-auto-accept", enabled),
  setBonjourName: (name) => import_electron.ipcRenderer.invoke("midi-director:rtpmidi-set-bonjour-name", name),
  onRtpMidiState: (cb) => subscribe("midi-director:rtpmidi-state", cb),
  onBonjourDiscovered: (cb) => subscribe("midi-director:bonjour-discovered", cb),
  createRtpSession: (name, port = 5004) => import_electron.ipcRenderer.invoke("midi-director:rtpmidi-create-session", name, port),
  addRtpPeer: (name, host, port = 5004) => import_electron.ipcRenderer.invoke("midi-director:rtpmidi-add-peer", name, host, port),
  connectRtpPeer: (sessionId, peerId) => import_electron.ipcRenderer.invoke("midi-director:rtpmidi-connect-peer", sessionId, peerId),
  disconnectRtpPeer: (sessionId, peerId) => import_electron.ipcRenderer.invoke("midi-director:rtpmidi-disconnect-peer", sessionId, peerId),
  // Module 3: Centralized Routing Matrix, Loop Guard, CC 123 & Cues/Translators
  syncRoutingWorkspace: (workspace) => import_electron.ipcRenderer.invoke("midi-director:sync-workspace", workspace),
  checkFeedbackLoop: (sourceId, destinationId) => import_electron.ipcRenderer.invoke("midi-director:check-feedback-loop", { sourceId, destinationId }),
  fireMacroNative: (macro) => import_electron.ipcRenderer.invoke("midi-director:fire-macro", macro),
  triggerMidiPanicNative: () => import_electron.ipcRenderer.invoke("midi-director:trigger-panic"),
  severRouteAllNotesOff: (route, reason) => import_electron.ipcRenderer.invoke("midi-director:sever-route-cc123", { route, reason }),
  onTransformHit: (cb) => subscribe("midi-director:transform-hit", cb),
  // Module 4: Live Monitor Millisecond Stream
  onMonitorEvent: (cb) => subscribe("midi-director:monitor-event", cb),
  // Module 5: Mobile App & Remote LAN + Port 8080 WebSocket
  getLanInfo: () => import_electron.ipcRenderer.invoke("midi-director:get-lan-info"),
  onLanInfo: (cb) => subscribe("midi-director:lan-info", cb),
  onStageRemoteCue: (cb) => subscribe("midi-director:remote-cue", cb),
  // Module 6: %APPDATA%/MidiDirector/presets.json Disk Persistence
  loadPresetsFromDisk: () => import_electron.ipcRenderer.invoke("midi-director:load-presets"),
  savePresetsToDisk: (payload) => import_electron.ipcRenderer.invoke("midi-director:save-presets", payload),
  // Module 6B: MIDI Director AI Assistant (Electron Main Process @google/genai + Offline Fallback)
  askAssistant: (payload) => import_electron.ipcRenderer.invoke("ask-ai-assistant", payload),
  getAiSettings: () => import_electron.ipcRenderer.invoke("get-ai-settings"),
  setAiApiKey: (apiKey) => import_electron.ipcRenderer.invoke("set-ai-api-key", apiKey),
  // Built-In Desktop Auto-Updater (electron-updater + Background Scheduler)
  getAppVersion: () => import_electron.ipcRenderer.invoke("get-app-version"),
  getUpdateSettings: () => import_electron.ipcRenderer.invoke("get-update-settings"),
  setUpdatePreferences: (prefs) => import_electron.ipcRenderer.invoke("set-update-preferences", prefs),
  setUpdateSource: (source) => import_electron.ipcRenderer.invoke("set-update-source", source),
  setUpdateFeedUrl: (url) => import_electron.ipcRenderer.invoke("set-update-feed-url", url),
  checkForUpdates: () => import_electron.ipcRenderer.invoke("check-for-updates"),
  downloadUpdate: () => import_electron.ipcRenderer.invoke("download-update"),
  quitAndInstall: () => import_electron.ipcRenderer.invoke("quit-and-install"),
  onCheckingForUpdate: (cb) => subscribe("checking-for-update", cb),
  onUpdateSettingsChanged: (cb) => subscribe("update-settings-changed", cb),
  onUpdateAvailable: (cb) => subscribe("update-available", cb),
  onDownloadProgress: (cb) => subscribe("download-progress", cb),
  onUpdateDownloaded: (cb) => subscribe("update-downloaded", cb),
  onUpdateNotAvailable: (cb) => subscribe("update-not-available", cb),
  onUpdateError: (cb) => subscribe("update-error", cb)
};
import_electron.contextBridge.exposeInMainWorld("midiDirectorAPI", midiDirectorAPI);
import_electron.contextBridge.exposeInMainWorld("midiDirectorDesktop", midiDirectorAPI);
