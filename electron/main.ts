/**
 * MIDI Director — Electron Desktop Main Process
 * - Zero Express dependency (uses Node's built-in `http.createServer` bound to 0.0.0.0)
 * - Runs the Unified Main Process Routing Engine (`jzz` + zero-prompt Electron Web MIDI,
 *   pure-Node RFC 6295 UDP rtpMIDI, and `osc` UDP) with ZERO `jazz-midi` / `node-gyp` C++ build tools
 * - Automatically grants `midi`, `midiSysex`, and `bluetooth` permissions via Electron `session`
 *   so hardware USB/DIN/loopback MIDI works out of the box with zero browser permission popups
 * - Hosts a dedicated `ws` WebSocket + HTTP server on port 8080 (bound to 0.0.0.0 / LAN IP) for stage remotes
 *   and direct local Wi-Fi Android APK download (GET /download/MidiDirector.apk)
 * - Built-in desktop auto-updater (`electron-updater`) with one-click background download & restart-to-install
 * - Persists Client Presets and Patchbay routes locally to %APPDATA%/MidiDirector/presets.json via `fs`
 * - Zero visible terminal, cmd.exe, or PowerShell windows during install, launch, or background operation
 */
import path from 'path';
import fs from 'fs';
import http from 'http';
import { performance } from 'perf_hooks';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { desktopMidiBackend } from './midiBackend.js';
import { getLocalLanInfo } from './lanUtils.js';
import { attachRemoteWebSocketServer, sanitizeLabel } from './remoteWsServer.js';
import { rtpMidiBridge } from './rtpMidiBridge.js';
import { detectRunningBoothApps } from './appRecognition.js';
import {
  EngineMacroCue,
  EnginePatchRoute,
  EnginePortConfig,
  EngineTransformRule,
  unifiedRoutingEngine,
} from './routingEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface ElectronTraySettings {
  launchMinimizedOnStartup: boolean;
  autoLoadLastProfile: boolean;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive',
};

function sendJsonResponse(res: http.ServerResponse, statusCode: number, payload: unknown) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req: http.IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });

    req.on('error', (err) => reject(err));
  });
}

function probeLocalServerPort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(
      { hostname: '127.0.0.1', port, path: '/api/lan-info', timeout: 450 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function listenOnAllInterfaces(server: http.Server, preferredPort: number): Promise<number> {
  const portsToTry = [
    preferredPort,
    ...Array.from({ length: 15 }, (_, idx) => preferredPort + idx + 1),
    0,
  ];

  return new Promise((resolve, reject) => {
    let attemptIndex = 0;

    const tryBind = () => {
      const candidatePort = portsToTry[attemptIndex];
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening);
        if (err.code === 'EADDRINUSE' && attemptIndex < portsToTry.length - 1) {
          attemptIndex += 1;
          tryBind();
          return;
        }
        reject(err);
      };

      const onListening = () => {
        server.removeListener('error', onError);
        const addr = server.address();
        const boundPort =
          typeof addr === 'object' && addr && typeof addr.port === 'number'
            ? addr.port
            : candidatePort;
        resolve(boundPort);
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(candidatePort, '0.0.0.0');
    };

    tryBind();
  });
}

function readPresetsFile(presetsFilePath: string): { exists: boolean; data: unknown; filePath: string } {
  try {
    if (!fs.existsSync(presetsFilePath)) {
      return { exists: false, data: null, filePath: presetsFilePath };
    }
    const raw = fs.readFileSync(presetsFilePath, 'utf8');
    return {
      exists: true,
      data: JSON.parse(raw),
      filePath: presetsFilePath,
    };
  } catch {
    return { exists: false, data: null, filePath: presetsFilePath };
  }
}

function writePresetsFile(
  presetsFilePath: string,
  payload: Record<string, unknown>
): { ok: boolean; cachedAt: string; filePath: string } {
  const dir = path.dirname(presetsFilePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = `${presetsFilePath}.tmp`;
  const wrapped = {
    ...payload,
    cachedAt: new Date().toISOString(),
  };
  fs.writeFileSync(tmpFile, JSON.stringify(wrapped, null, 2), 'utf8');
  fs.renameSync(tmpFile, presetsFilePath);
  return {
    ok: true,
    cachedAt: wrapped.cachedAt,
    filePath: presetsFilePath,
  };
}

function resolveMobileApkFilePath(): string | null {
  const resourcesRoot = typeof process.resourcesPath === 'string' ? process.resourcesPath : '';
  const candidates = [
    path.resolve(__dirname, '../assets/mobile/MidiDirector.apk'),
    path.resolve(__dirname, 'assets/mobile/MidiDirector.apk'),
    ...(resourcesRoot
      ? [
          path.resolve(resourcesRoot, 'assets/mobile/MidiDirector.apk'),
          path.resolve(resourcesRoot, 'app.asar.unpacked/assets/mobile/MidiDirector.apk'),
        ]
      : []),
    path.resolve(__dirname, '../public/downloads/MidiDirector.apk'),
    path.resolve(__dirname, '../dist/downloads/MidiDirector.apk'),
    path.resolve(__dirname, '../public/downloads/MIDI-Director-Mobile.apk'),
    path.resolve(__dirname, '../dist/downloads/MIDI-Director-Mobile.apk'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore inaccessible candidate path
    }
  }
  return null;
}

function serveMobileApkResponse(req: http.IncomingMessage, res: http.ServerResponse) {
  const method = (req.method || 'GET').toUpperCase();
  const apkPath = resolveMobileApkFilePath();
  if (!apkPath) {
    res.writeHead(404, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(
      'MidiDirector.apk is not bundled in assets/mobile/MidiDirector.apk yet. Build it with BUILD-ANDROID-APK.bat before packaging.'
    );
    return;
  }
  const stat = fs.statSync(apkPath);
  res.writeHead(200, {
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Disposition': 'attachment; filename="MidiDirector.apk"',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(apkPath).pipe(res);
}

/**
 * Module 5: Dedicated Stage Remote WebSocket & Mobile APK HTTP Server on port 8080 bound to 0.0.0.0 (LAN IP).
 * - Stage phones/iPads connect to ws://<LAN_IP>:8080 to trigger cues, macros, MIDI, or OSC
 * - Android devices scan the QR code to download http://<LAN_IP>:8080/download/MidiDirector.apk directly over booth Wi-Fi
 */
async function startStageRemoteWebSocketServer(options: {
  preferredPort: number;
  onRemoteCue: (deviceName: string, command: Record<string, unknown>) => void;
}): Promise<{ server: http.Server; wss: WebSocketServer; port: number }> {
  const httpServer = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const reqPath = (req.url || '/').split('?')[0];

    // Direct native Android .APK download over local booth Wi-Fi (http://<LAN_IP>:8080/download/MidiDirector.apk)
    if (
      (method === 'GET' || method === 'HEAD') &&
      (reqPath === '/download/MidiDirector.apk' ||
        reqPath === '/downloads/MidiDirector.apk' ||
        reqPath === '/downloads/MIDI-Director-Mobile.apk')
    ) {
      serveMobileApkResponse(req, res);
      return;
    }

    if (method === 'GET' && reqPath === '/api/apk-status') {
      const apkPath = resolveMobileApkFilePath();
      const sizeBytes = apkPath ? fs.statSync(apkPath).size : 0;
      const body = JSON.stringify({
        available: Boolean(apkPath),
        sizeBytes,
        fileName: 'MidiDirector.apk',
        downloadPath: '/download/MidiDirector.apk',
        wsPort: activePort,
      });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Access-Control-Allow-Origin': '*',
      });
      res.end(body);
      return;
    }

    if (reqPath === '/health' || reqPath === '/') {
      sendJsonResponse(res, 200, {
        ok: true,
        service: 'MIDI Director Stage Remote & Mobile APK Server',
        wsPort: activePort,
        apkDownloadPath: '/download/MidiDirector.apk',
      });
      return;
    }
    sendJsonResponse(res, 404, {
      error: 'Connect via WebSocket ws://<LAN_IP>:8080 or download /download/MidiDirector.apk',
    });
  });

  // Also attach full pairing/remote protocol on /ws/remote and /ws
  attachRemoteWebSocketServer(httpServer);

  const stageWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  httpServer.on('upgrade', (req, socket, head) => {
    const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (reqUrl.pathname === '/stage' || reqUrl.pathname === '/cues') {
      stageWss.handleUpgrade(req, socket, head, (ws) => {
        stageWss.emit('connection', ws, req);
      });
    }
  });

  stageWss.on('connection', (ws: WebSocket) => {
    ws.send(
      JSON.stringify({
        type: 'stage:connected',
        engine: unifiedRoutingEngine.getStatus(),
      })
    );

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', ts: typeof msg.ts === 'number' ? msg.ts : Date.now() }));
          return;
        }
        const deviceName = sanitizeLabel(msg.deviceName, 'Stage Remote (Port 8080)', 40);
        const command =
          msg.command && typeof msg.command === 'object'
            ? (msg.command as Record<string, unknown>)
            : msg;
        const result = unifiedRoutingEngine.executeMobileStageCommand(deviceName, command);
        options.onRemoteCue(deviceName, command);
        ws.send(JSON.stringify({ type: 'stage:ack', ok: result.ok, handledInMain: result.handledInMain }));
      } catch {
        ws.send(JSON.stringify({ type: 'stage:error', error: 'Invalid stage cue JSON payload.' }));
      }
    });
  });

  let activePort = options.preferredPort;
  activePort = await listenOnAllInterfaces(httpServer, options.preferredPort);
  return { server: httpServer, wss: stageWss, port: activePort };
}

async function startBuiltInDesktopServer(options: {
  preferredPort: number;
  remoteWsPort: number;
  presetsFilePath: string;
  getVirtualMidiStatus?: () => VirtualMidiStatusPayload;
}): Promise<{ server: http.Server; port: number }> {
  const distDir = fs.existsSync(path.resolve(__dirname, '../dist'))
    ? path.resolve(__dirname, '../dist')
    : path.resolve(__dirname, 'dist');

  let activePort = options.preferredPort;

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = reqUrl.pathname;

      // 1. Local Wi-Fi LAN IP & adapter discovery (includes port 8080 remote WS & APK endpoint)
      if (method === 'GET' && pathname === '/api/lan-info') {
        sendJsonResponse(res, 200, getLocalLanInfo(activePort, options.remoteWsPort));
        return;
      }

      // 1A. Smart Windows Booth App Recognition (QLC+, Presenter, ProPresenter, OBS, FL Studio, Ableton)
      if (method === 'GET' && pathname === '/api/running-apps') {
        const apps = await detectRunningBoothApps();
        sendJsonResponse(res, 200, { apps });
        return;
      }

      // 1A-2. Native Windows teVirtualMIDI Virtual Driver Status (active | missing_dll | driver_not_installed)
      if (method === 'GET' && pathname === '/api/virtual-midi-status') {
        sendJsonResponse(
          res,
          200,
          options.getVirtualMidiStatus
            ? options.getVirtualMidiStatus()
            : {
                virtualDriverStatus: 'missing_dll',
                available: false,
                driverLoaded: false,
                driverVersion: '',
                dllPath: null,
                fallbackMode: 'jzz-loopmidi',
                fallbackNote: 'Virtual MIDI driver status unavailable.',
                ports: [],
              }
        );
        return;
      }

      // 1B. Direct Android APK availability & download endpoint
      if (method === 'GET' && pathname === '/api/apk-status') {
        const apkPath = resolveMobileApkFilePath();
        const sizeBytes = apkPath ? fs.statSync(apkPath).size : 0;
        sendJsonResponse(res, 200, {
          available: Boolean(apkPath),
          sizeBytes,
          fileName: 'MidiDirector.apk',
          downloadPath: '/download/MidiDirector.apk',
          wsPort: options.remoteWsPort,
        });
        return;
      }

      if (
        (method === 'GET' || method === 'HEAD') &&
        (pathname === '/download/MidiDirector.apk' ||
          pathname === '/downloads/MidiDirector.apk' ||
          pathname === '/downloads/MIDI-Director-Mobile.apk')
      ) {
        serveMobileApkResponse(req, res);
        return;
      }

      // 2. Native Node.js Desktop MIDI endpoints (jzz primary)
      if (method === 'GET' && pathname === '/api/midi/ports') {
        sendJsonResponse(res, 200, desktopMidiBackend.getStatus());
        return;
      }

      if (method === 'POST' && pathname === '/api/midi/send') {
        const body = (await readJsonBody(req)) as { portId?: string; bytes?: unknown };
        if (
          typeof body?.portId !== 'string' ||
          !body.portId.trim() ||
          !Array.isArray(body.bytes) ||
          body.bytes.length === 0 ||
          body.bytes.length > 64 ||
          !body.bytes.every((b) => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255)
        ) {
          sendJsonResponse(res, 400, { error: 'Invalid MIDI send payload.' });
          return;
        }
        const result = desktopMidiBackend.sendBytes(body.portId, body.bytes as number[]);
        sendJsonResponse(res, 200, { ok: true, ...result });
        return;
      }

      if (method === 'POST' && pathname === '/api/midi/virtual-port') {
        const body = (await readJsonBody(req)) as { name?: unknown };
        const name = sanitizeLabel(body?.name, '', 48);
        if (!name) {
          sendJsonResponse(res, 400, { error: 'Virtual port name is required.' });
          return;
        }
        const endpoint = desktopMidiBackend.createVirtualLoopbackPort(name);
        sendJsonResponse(res, 200, { ok: true, endpoint });
        return;
      }

      if (method === 'POST' && pathname === '/api/midi/suppress') {
        const body = (await readJsonBody(req)) as { portIds?: unknown };
        const ids = Array.isArray(body?.portIds)
          ? body.portIds.filter((id): id is string => typeof id === 'string')
          : [];
        desktopMidiBackend.suppressPorts(ids);
        sendJsonResponse(res, 200, { ok: true, status: desktopMidiBackend.getStatus() });
        return;
      }

      if (method === 'POST' && pathname === '/api/midi/unsuppress') {
        const body = (await readJsonBody(req)) as { portIds?: unknown; clearAll?: unknown };
        const ids = Array.isArray(body?.portIds)
          ? body.portIds.filter((id): id is string => typeof id === 'string')
          : undefined;
        desktopMidiBackend.unsuppressPorts(ids, Boolean(body?.clearAll));
        sendJsonResponse(res, 200, { ok: true, status: desktopMidiBackend.getStatus() });
        return;
      }

      // 2B. Native OSC / UDP trigger endpoint (Dante / NDI / QLab / Lighting)
      if (method === 'POST' && pathname === '/api/osc/send') {
        const body = (await readJsonBody(req)) as {
          host?: string;
          port?: number;
          address?: string;
          args?: (number | string)[];
        };
        const result = unifiedRoutingEngine.sendOscUdp({
          host: typeof body?.host === 'string' ? body.host : '127.0.0.1',
          port: typeof body?.port === 'number' ? body.port : 8000,
          address: typeof body?.address === 'string' ? body.address : '/midi/cue',
          args: Array.isArray(body?.args) ? body.args : [],
        });
        sendJsonResponse(res, result.ok ? 200 : 500, result);
        return;
      }

      // 3. Offline-First Local JSON Preset Cache (%APPDATA%/MidiDirector/presets.json)
      if (method === 'GET' && pathname === '/api/offline-cache') {
        sendJsonResponse(res, 200, readPresetsFile(options.presetsFilePath));
        return;
      }

      if (method === 'POST' && pathname === '/api/offline-cache') {
        const payload = await readJsonBody(req);
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          sendJsonResponse(res, 400, { error: 'Invalid offline cache payload.' });
          return;
        }
        sendJsonResponse(
          res,
          200,
          writePresetsFile(options.presetsFilePath, payload as Record<string, unknown>)
        );
        return;
      }

      // 4. Static SPA asset serving from dist/ (supports /, /mobile, /?mode=mobile, PWA manifest/SW)
      if (method !== 'GET' && method !== 'HEAD') {
        sendJsonResponse(res, 405, { error: 'Method not allowed.' });
        return;
      }

      const decodedPath = decodeURIComponent(pathname);
      const cleanRelPath =
        decodedPath === '/' || decodedPath === '/mobile' || decodedPath === '/mobile/'
          ? 'index.html'
          : decodedPath.replace(/^\/+/, '');
      const candidate = path.resolve(distDir, cleanRelPath);
      const isStaticFile =
        candidate.startsWith(distDir) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile();

      const targetFile = isStaticFile ? candidate : path.join(distDir, 'index.html');
      if (!fs.existsSync(targetFile)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('dist/index.html not found. Run npm run build first.');
        return;
      }

      const ext = path.extname(targetFile).toLowerCase();
      const baseName = path.basename(targetFile).toLowerCase();
      const contentType =
        baseName === 'manifest.json'
          ? 'application/manifest+json; charset=utf-8'
          : MIME_TYPES[ext] || 'application/octet-stream';
      const isNoCacheAsset =
        ext === '.html' ||
        baseName === 'sw.js' ||
        baseName === 'registersw.js' ||
        baseName === 'manifest.json';
      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Cache-Control': isNoCacheAsset ? 'no-cache, no-store, must-revalidate' : 'public, max-age=3600',
      };
      if (baseName === 'sw.js') {
        headers['Service-Worker-Allowed'] = '/';
      }
      res.writeHead(200, headers);
      if (method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(targetFile).pipe(res);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Internal server error.';
      sendJsonResponse(res, 500, { error: message });
    }
  });

  attachRemoteWebSocketServer(server);
  activePort = await listenOnAllInterfaces(server, options.preferredPort);

  return { server, port: activePort };
}

// =============================================================================
// Native Windows WinMM Virtual MIDI Port Engine (`VirtualMidiDriver` via `koffi`)
// Automatically spawns two system-wide Windows WinMM virtual MIDI ports:
//   1. "Midi Director Out" (visible as a standard MIDI Input in QLC+, Presenter, DAWs)
//   2. "Midi Director In"  (visible as a standard MIDI Output in Windows booth apps)
// =============================================================================
const TE_VM_FLAGS_PARSE_RX = 1;
const TE_VM_FLAGS_PARSE_TX = 2;
const TE_VM_FLAGS_INSTANTIATE_RX_ONLY = 4;
const TE_VM_FLAGS_INSTANTIATE_TX_ONLY = 8;
const TE_VM_MAX_SYSEX_LENGTH = 65535;

const TE_VM_OUT_PORT_ID = 'tevm-midi-director-out';
const TE_VM_IN_PORT_ID = 'tevm-midi-director-in';
const TE_VM_OUT_PORT_NAME = 'Midi Director Out';
const TE_VM_IN_PORT_NAME = 'Midi Director In';

type VirtualDriverStatus = 'active' | 'missing_dll' | 'driver_not_installed';

interface VirtualMidiStatusPayload {
  virtualDriverStatus: VirtualDriverStatus;
  available: boolean;
  driverLoaded: boolean;
  driverVersion: string;
  dllPath: string | null;
  fallbackMode: 'none' | 'jzz-loopmidi';
  fallbackNote: string;
  ports: {
    id: string;
    name: string;
    direction: 'input' | 'output' | 'duplex';
    connected: boolean;
  }[];
}

interface TeVirtualMidiPortHandle {
  id: string;
  name: string;
  direction: 'input' | 'output' | 'duplex';
  handle: unknown;
  callbackPtr: unknown | null;
}

class VirtualMidiDriver {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private koffi: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private callbackProto: any = null;
  private virtualMIDICreatePortEx2:
    | ((
        portName: string,
        callback: unknown,
        dwCallbackInstance: number,
        maxSysexLength: number,
        flags: number
      ) => unknown)
    | null = null;
  private virtualMIDISendData:
    | ((midiPort: unknown, midiDataBytes: Uint8Array, length: number) => boolean)
    | null = null;
  private virtualMIDIClosePort: ((midiPort: unknown) => void) | null = null;

  private ports = new Map<string, TeVirtualMidiPortHandle>();
  private status: VirtualDriverStatus = 'missing_dll';
  private driverLoaded = false;
  private driverVersion = '';
  private dllPath: string | null = null;
  private fallbackNote = '';

  /**
   * Dynamically resolves teVirtualMIDI64.dll in exact priority order:
   *   1. path.join(process.resourcesPath, 'drivers', 'teVirtualMIDI64.dll')   (packaged production app)
   *   2. path.join(__dirname, 'resources', 'drivers', 'teVirtualMIDI64.dll')  (development mode)
   *      (+ ../resources/drivers/teVirtualMIDI64.dll when running compiled dist-electron/main.js)
   *   3. path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'teVirtualMIDI64.dll') (system driver)
   */
  resolveDllPath(): string | null {
    const resourcesRoot = typeof process.resourcesPath === 'string' ? process.resourcesPath : '';
    const winRoot = process.env.SystemRoot || 'C:\\Windows';

    const candidates = [
      // Priority 1: Packaged production app (extraResources -> resources/drivers)
      ...(resourcesRoot ? [path.join(resourcesRoot, 'drivers', 'teVirtualMIDI64.dll')] : []),
      // Priority 2: Local development mode
      path.join(__dirname, 'resources', 'drivers', 'teVirtualMIDI64.dll'),
      path.resolve(__dirname, '../resources/drivers/teVirtualMIDI64.dll'),
      // Priority 3: System-installed Windows driver
      path.join(winRoot, 'System32', 'teVirtualMIDI64.dll'),
    ];

    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // Ignore inaccessible candidate path and continue priority scan
      }
    }
    return null;
  }

  getStatus(): VirtualMidiStatusPayload {
    return {
      virtualDriverStatus: this.status,
      available: this.status === 'active' && this.ports.size > 0,
      driverLoaded: this.driverLoaded,
      driverVersion: this.driverVersion,
      dllPath: this.dllPath,
      fallbackMode: this.status === 'active' ? 'none' : 'jzz-loopmidi',
      fallbackNote: this.fallbackNote,
      ports: Array.from(this.ports.values()).map((p) => ({
        id: p.id,
        name: p.name,
        direction: p.direction,
        connected: true,
      })),
    };
  }

  async init(
    onIncomingMidi: (portId: string, portName: string, bytes: number[]) => void
  ): Promise<VirtualMidiStatusPayload> {
    if (process.platform !== 'win32') {
      this.status = 'missing_dll';
      this.driverLoaded = false;
      this.dllPath = null;
      this.fallbackNote =
        'Native Windows WinMM virtual MIDI ports (teVirtualMIDI64.dll) activate automatically on Windows; scanning available MIDI ports via jzz.';
      console.info(`[VirtualMidiDriver] ${this.fallbackNote}`);
      return this.getStatus();
    }

    const resolvedPath = this.resolveDllPath();
    this.dllPath = resolvedPath;

    if (!resolvedPath) {
      this.status = 'missing_dll';
      this.driverLoaded = false;
      this.fallbackNote =
        'teVirtualMIDI64.dll was not found in resources/drivers or C:\\Windows\\System32. Falling back safely to existing loopMIDI / hardware MIDI ports via jzz.';
      console.warn(`[VirtualMidiDriver] ${this.fallbackNote}`);
      desktopMidiBackend.scanPortsSilently();
      return this.getStatus();
    }

    try {
      const koffiModName = 'koffi';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const koffiMod: any = await import(/* @vite-ignore */ koffiModName);
      const koffi = koffiMod?.default || koffiMod;
      if (!koffi || typeof koffi.load !== 'function') {
        throw new Error('koffi FFI runtime is unavailable');
      }

      const lib = koffi.load(resolvedPath);

      // Bind exact teVirtualMIDI64.dll WinMM C signatures via koffi
      const callbackProto = koffi.proto(
        'void __stdcall LPVM_MIDI_DATA_CB(void *midiPort, uint8_t *midiDataBytes, uint32_t length, uintptr_t dwCallbackInstance)'
      );
      const virtualMIDICreatePortEx2 = lib.func(
        'void * __stdcall virtualMIDICreatePortEx2(const char16_t *portName, LPVM_MIDI_DATA_CB *callback, uintptr_t dwCallbackInstance, uint32_t maxSysexLength, uint32_t flags)'
      );
      const virtualMIDISendData = lib.func(
        'bool __stdcall virtualMIDISendData(void *midiPort, const uint8_t *midiDataBytes, uint32_t length)'
      );
      const virtualMIDIClosePort = lib.func('void __stdcall virtualMIDIClosePort(void *midiPort)');

      this.koffi = koffi;
      this.callbackProto = callbackProto;
      this.virtualMIDICreatePortEx2 = virtualMIDICreatePortEx2;
      this.virtualMIDISendData = virtualMIDISendData;
      this.virtualMIDIClosePort = virtualMIDIClosePort;
      this.driverLoaded = true;

      // Optional driver version probe
      try {
        const virtualMIDIGetVersion = lib.func(
          'const char16_t * __stdcall virtualMIDIGetVersion(uint16_t *major, uint16_t *minor, uint16_t *release, uint16_t *build)'
        );
        const maj = new Uint16Array(1);
        const min = new Uint16Array(1);
        const rel = new Uint16Array(1);
        const bld = new Uint16Array(1);
        const verStr = virtualMIDIGetVersion(maj, min, rel, bld);
        this.driverVersion =
          typeof verStr === 'string' && verStr.trim()
            ? verStr.trim()
            : `${maj[0]}.${min[0]}.${rel[0]}.${bld[0]}`;
      } catch {
        this.driverVersion = 'loaded';
      }

      // 1. Spawn "Midi Director Out"
      // Appears as a standard MIDI Input inside QLC+, WorshipTools Presenter, FL Studio, Ableton, etc.
      const outHandle = virtualMIDICreatePortEx2(
        TE_VM_OUT_PORT_NAME,
        null,
        0,
        TE_VM_MAX_SYSEX_LENGTH,
        TE_VM_FLAGS_PARSE_TX | TE_VM_FLAGS_INSTANTIATE_TX_ONLY
      );
      if (outHandle) {
        this.ports.set(TE_VM_OUT_PORT_ID, {
          id: TE_VM_OUT_PORT_ID,
          name: TE_VM_OUT_PORT_NAME,
          direction: 'output',
          handle: outHandle,
          callbackPtr: null,
        });
        desktopMidiBackend.registerNativeVirtualEndpoint(
          {
            id: TE_VM_OUT_PORT_ID,
            name: TE_VM_OUT_PORT_NAME,
            shortName: TE_VM_OUT_PORT_NAME,
            direction: 'output',
          },
          (bytes) => this.sendData(TE_VM_OUT_PORT_ID, bytes).sent
        );
      }

      // 2. Spawn "Midi Director In"
      // Appears as a standard MIDI Output in all Windows MIDI software so external apps route into Midi Director.
      const rxCallbackPtr = koffi.register(
        (_midiPort: unknown, midiDataPtr: unknown, length: number) => {
          if (!midiDataPtr || !length || length <= 0 || length > TE_VM_MAX_SYSEX_LENGTH) return;
          try {
            const decoded = koffi.decode(midiDataPtr, 'uint8', length) as Uint8Array | number[];
            const bytes = Array.from(decoded, (b) => Number(b) & 0xff);
            if (bytes.length > 0) {
              onIncomingMidi(TE_VM_IN_PORT_ID, TE_VM_IN_PORT_NAME, bytes);
            }
          } catch {
            // Keep FFI callback resilient against malformed frames
          }
        },
        koffi.pointer(callbackProto)
      );

      const inHandle = virtualMIDICreatePortEx2(
        TE_VM_IN_PORT_NAME,
        rxCallbackPtr,
        0,
        TE_VM_MAX_SYSEX_LENGTH,
        TE_VM_FLAGS_PARSE_RX | TE_VM_FLAGS_INSTANTIATE_RX_ONLY
      );
      if (inHandle) {
        this.ports.set(TE_VM_IN_PORT_ID, {
          id: TE_VM_IN_PORT_ID,
          name: TE_VM_IN_PORT_NAME,
          direction: 'input',
          handle: inHandle,
          callbackPtr: rxCallbackPtr,
        });
        desktopMidiBackend.registerNativeVirtualEndpoint({
          id: TE_VM_IN_PORT_ID,
          name: TE_VM_IN_PORT_NAME,
          shortName: TE_VM_IN_PORT_NAME,
          direction: 'input',
        });
      } else {
        try {
          koffi.unregister(rxCallbackPtr);
        } catch {
          // ignore
        }
      }

      if (this.ports.size > 0) {
        this.status = 'active';
        this.fallbackNote = '';
        console.info(
          `[VirtualMidiDriver] Active (${this.driverVersion}) via ${resolvedPath} — spawned "${TE_VM_OUT_PORT_NAME}" & "${TE_VM_IN_PORT_NAME}".`
        );
      } else {
        this.status = 'driver_not_installed';
        this.fallbackNote =
          'teVirtualMIDI64.dll was found, but the Windows teVirtualMIDI kernel driver is not initialized. Re-run Midi Director Setup.exe (or teVirtualMIDISetup.exe) or use existing loopMIDI ports via jzz.';
        console.warn(`[VirtualMidiDriver] ${this.fallbackNote}`);
        desktopMidiBackend.scanPortsSilently();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = 'driver_not_installed';
      this.driverLoaded = false;
      this.fallbackNote = `teVirtualMIDI kernel driver could not be initialized (${msg}). Falling back safely to existing loopMIDI / hardware MIDI ports via jzz.`;
      console.warn(`[VirtualMidiDriver] ${this.fallbackNote}`);
      desktopMidiBackend.scanPortsSilently();
    }

    return this.getStatus();
  }

  sendData(portIdOrName: string, bytes: number[]): { sent: boolean; measuredLatencyMs: number } {
    const start = performance.now();
    if (this.status !== 'active' || !this.virtualMIDISendData || !bytes.length) {
      return { sent: false, measuredLatencyMs: 0 };
    }

    const lower = (portIdOrName || '').toLowerCase();
    let target =
      this.ports.get(portIdOrName) ||
      this.ports.get(portIdOrName.replace(/^native-/, '')) ||
      null;

    if (!target) {
      for (const entry of this.ports.values()) {
        if (entry.name.toLowerCase() === lower) {
          target = entry;
          break;
        }
      }
    }
    if (!target && (lower.includes('midi director out') || lower.includes('midi director -> booth'))) {
      target = this.ports.get(TE_VM_OUT_PORT_ID) || null;
    }
    if (!target) {
      target = this.ports.get(TE_VM_OUT_PORT_ID) || null;
    }
    if (!target || !target.handle || target.direction === 'input') {
      return { sent: false, measuredLatencyMs: 0 };
    }

    try {
      const payload = Uint8Array.from(bytes.map((b) => b & 0xff));
      const ok = Boolean(this.virtualMIDISendData(target.handle, payload, payload.length));
      return {
        sent: ok,
        measuredLatencyMs: Number(Math.max(0.05, performance.now() - start).toFixed(2)),
      };
    } catch {
      return { sent: false, measuredLatencyMs: 0 };
    }
  }

  closeAll() {
    for (const entry of this.ports.values()) {
      try {
        if (entry.handle && this.virtualMIDIClosePort) {
          this.virtualMIDIClosePort(entry.handle);
        }
      } catch {
        // ignore close errors on shutdown
      }
      try {
        if (entry.callbackPtr && this.koffi) {
          this.koffi.unregister(entry.callbackPtr);
        }
      } catch {
        // ignore callback cleanup errors
      }
    }
    this.ports.clear();
  }
}

async function bootElectronDesktop() {
  const electronModName = 'electron';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const electron: any = await import(/* @vite-ignore */ electronModName);
  const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, session } = electron;

  // ===========================================================================
  // Windows Multi-Instance Auto-Detection & Prevention
  // Acquired at the very top BEFORE any windows, MIDI ports, or sockets initialize.
  // ===========================================================================
  const gotTheLock = app.requestSingleInstanceLock();
  if (!gotTheLock) {
    app.quit();
    return;
  }

  const isMinimizedArg = process.argv.includes('--minimized');
  // Module 6: Save Client Presets & Patchbay routes to %APPDATA%/MidiDirector/presets.json
  const appDataDir = app.getPath('appData');
  const midiDirectorDataDir = path.join(appDataDir, 'MidiDirector');
  const presetsFilePath = path.join(midiDirectorDataDir, 'presets.json');
  const settingsFile = path.join(midiDirectorDataDir, 'booth-startup-settings.json');

  const loadTraySettings = (): ElectronTraySettings => {
    try {
      const raw = fs.readFileSync(settingsFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ElectronTraySettings>;
      return {
        launchMinimizedOnStartup: Boolean(parsed.launchMinimizedOnStartup),
        autoLoadLastProfile: parsed.autoLoadLastProfile !== false,
      };
    } catch {
      return { launchMinimizedOnStartup: false, autoLoadLastProfile: true };
    }
  };

  const saveTraySettings = (next: ElectronTraySettings) => {
    fs.mkdirSync(midiDirectorDataDir, { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(next, null, 2), 'utf8');
    try {
      app.setLoginItemSettings({
        openAtLogin: next.launchMinimizedOnStartup,
        args: next.launchMinimizedOnStartup ? ['--minimized'] : [],
      });
    } catch {
      // Non-Windows fallback
    }
  };

  let mainWindow: {
    show: () => void;
    hide: () => void;
    focus: () => void;
    restore: () => void;
    isMinimized: () => boolean;
    isVisible: () => boolean;
    isDestroyed: () => boolean;
    loadURL: (url: string) => void;
    on: (ev: string, cb: (e?: { preventDefault: () => void }) => void) => void;
    webContents: {
      send: (ch: string, payload: unknown) => void;
      on: (ev: string, cb: () => void) => void;
    };
  } | null = null;
  let tray: {
    setToolTip: (tip: string) => void;
    setContextMenu: (menu: unknown) => void;
    destroy: () => void;
    on: (ev: string, cb: () => void) => void;
  } | null = null;
  let isQuitting = false;
  let cleanupCompleted = false;
  let activeServerPort = Number(process.env.MIDI_DIRECTOR_PORT) || 3000;
  let activeRemoteWsPort = Number(process.env.MIDI_DIRECTOR_WS_PORT) || 8080;
  let embeddedHttpServer: http.Server | null = null;
  let stageWsServer: http.Server | null = null;
  let stageWssInstance: WebSocketServer | null = null;

  const sendToRenderer = (channel: string, payload: unknown) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  };

  // Focus & restore primary instance when a user double-clicks the shortcut while already running
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      if (!mainWindow.isVisible()) {
        mainWindow.show();
      }
      mainWindow.focus();
      sendToRenderer('midi-director:second-instance', {
        message: 'Midi Director is already running — switched to your active window',
        at: Date.now(),
      });
    }
  });

  const virtualMidiDriver = new VirtualMidiDriver();

  // Clean shutdown: release virtualMIDIClosePort handles + jzz + rtpMIDI + OSC + ws sockets
  const cleanupBeforeQuit = () => {
    isQuitting = true;
    if (cleanupCompleted) return;
    cleanupCompleted = true;

    unifiedRoutingEngine.setVirtualMidiSender(null);
    virtualMidiDriver.closeAll();

    try {
      unifiedRoutingEngine.stop();
    } catch {
      // ignore teardown errors
    }

    try {
      if (stageWssInstance) {
        for (const client of stageWssInstance.clients) {
          try {
            client.terminate();
          } catch {
            // ignore
          }
        }
        stageWssInstance.close();
        stageWssInstance = null;
      }
    } catch {
      // ignore
    }

    try {
      if (stageWsServer) {
        (stageWsServer as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
        stageWsServer.close();
        stageWsServer = null;
      }
    } catch {
      // ignore
    }

    try {
      if (embeddedHttpServer) {
        (embeddedHttpServer as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
        embeddedHttpServer.close();
        embeddedHttpServer = null;
      }
    } catch {
      // ignore
    }

    try {
      tray?.destroy();
      tray = null;
    } catch {
      // ignore
    }
  };

  app.on('before-quit', () => {
    cleanupBeforeQuit();
  });

  app.on('will-quit', () => {
    cleanupBeforeQuit();
  });

  await app.whenReady();

  // Automatically grant Web MIDI, SysEx, and Bluetooth permissions inside Electron so Windows/macOS
  // hardware USB/DIN/virtual MIDI works natively with ZERO permission popups and ZERO node-gyp addons
  if (session?.defaultSession) {
    session.defaultSession.setPermissionCheckHandler((_webContents: unknown, permission: string) => {
      return permission === 'midi' || permission === 'midiSysex' || permission === 'bluetooth';
    });
    session.defaultSession.setPermissionRequestHandler(
      (_webContents: unknown, permission: string, callback: (allow: boolean) => void) => {
        if (permission === 'midi' || permission === 'midiSysex' || permission === 'bluetooth') {
          callback(true);
          return;
        }
        callback(false);
      }
    );
  }

  // Start dedicated port 8080 stage remote WebSocket server bound to 0.0.0.0 (LAN IP)
  const stageStarted = await startStageRemoteWebSocketServer({
    preferredPort: activeRemoteWsPort,
    onRemoteCue: (deviceName, command) => {
      sendToRenderer('midi-director:remote-cue', { deviceName, command });
    },
  });
  activeRemoteWsPort = stageStarted.port;
  stageWsServer = stageStarted.server;
  stageWssInstance = stageStarted.wss;

  // Boot the Unified Main Process Routing Engine (pure jzz + RFC 6295 UDP rtpMIDI + osc UDP)
  await unifiedRoutingEngine.init({
    wsRemotePort: activeRemoteWsPort,
    presetsFilePath,
  });

  // Spawn native Windows WinMM virtual MIDI ports ("Midi Director Out" & "Midi Director In")
  const virtualDriverResult = await virtualMidiDriver.init((portId, portName, bytes) => {
    unifiedRoutingEngine.processIncomingMidi(portId, portName, bytes, portId);
  });
  if (virtualDriverResult.virtualDriverStatus === 'active') {
    unifiedRoutingEngine.setVirtualMidiSender((portIdOrName, bytes) =>
      virtualMidiDriver.sendData(portIdOrName, bytes)
    );
  }

  // Stream native hardware port updates, millisecond Live Monitor events, and translator hits over IPC
  unifiedRoutingEngine.on('ports', (status) => {
    sendToRenderer('midi-director:midi-ports', status);
  });
  unifiedRoutingEngine.on('monitor', (logEvent) => {
    sendToRenderer('midi-director:monitor-event', logEvent);
  });
  unifiedRoutingEngine.on('transform-hit', (hit) => {
    sendToRenderer('midi-director:transform-hit', hit);
  });
  unifiedRoutingEngine.on('status', (engineStatus) => {
    sendToRenderer('midi-director:engine-status', engineStatus);
  });
  rtpMidiBridge.on('state', (rtpState) => {
    sendToRenderer('midi-director:rtpmidi-state', rtpState);
  });
  rtpMidiBridge.on('discovered-peer', (peer) => {
    sendToRenderer('midi-director:bonjour-discovered', peer);
  });

  // Start the built-in Node http.createServer + WebSocket server bound to 0.0.0.0
  const devServerAlreadyRunning =
    !app.isPackaged &&
    process.env.MIDI_DIRECTOR_EMBEDDED_SERVER !== '1' &&
    (await probeLocalServerPort(activeServerPort));

  if (!devServerAlreadyRunning) {
    const started = await startBuiltInDesktopServer({
      preferredPort: activeServerPort,
      remoteWsPort: activeRemoteWsPort,
      presetsFilePath,
      getVirtualMidiStatus: () => virtualMidiDriver.getStatus(),
    });
    activeServerPort = started.port;
    embeddedHttpServer = started.server;
  }

  const initialSettings = loadTraySettings();

  const createMainWindow = () => {
    const preloadCjs = path.join(__dirname, 'preload.cjs');
    const preloadPath = fs.existsSync(preloadCjs) ? preloadCjs : path.join(__dirname, 'preload.js');
    mainWindow = new BrowserWindow({
      width: 1380,
      height: 880,
      minWidth: 1024,
      minHeight: 680,
      show: !(isMinimizedArg || initialSettings.launchMinimizedOnStartup),
      backgroundColor: '#090E17',
      title: 'MIDI Director',
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    // Always load http://localhost:<port> inside the desktop BrowserWindow so Firebase Auth
    // treats the origin as authorized localhost, while stage devices pair over LAN IP / port 8080
    const appUrl = process.env.MIDI_DIRECTOR_URL || `http://localhost:${activeServerPort}`;
    mainWindow?.loadURL(appUrl);

    mainWindow?.webContents.on('did-finish-load', () => {
      sendToRenderer('midi-director:lan-info', getLocalLanInfo(activeServerPort, activeRemoteWsPort));
      sendToRenderer('midi-director:midi-ports', desktopMidiBackend.getStatus());
      sendToRenderer('midi-director:engine-status', unifiedRoutingEngine.getStatus());
      sendToRenderer('midi-director:virtual-midi-status', virtualMidiDriver.getStatus());
    });

    // Keep MIDI routing alive in Windows System Tray when user closes the window
    mainWindow?.on('close', (event) => {
      if (!isQuitting) {
        event?.preventDefault();
        mainWindow?.hide();
      }
    });
  };

  const createSystemTray = () => {
    const iconPath = path.resolve(__dirname, '../public/pwa-192x192.png');
    const trayIcon = fs.existsSync(iconPath)
      ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
      : nativeImage.createEmpty();

    const activeTray = new Tray(trayIcon);
    tray = activeTray;
    activeTray.setToolTip('MIDI Director — Native Routing Engine Active');

    const rebuildMenu = () => {
      const current = loadTraySettings();
      const menu = Menu.buildFromTemplate([
        {
          label: 'Open MIDI Director Console',
          click: () => {
            mainWindow?.show();
            mainWindow?.focus();
          },
        },
        {
          label: 'Hide to System Tray',
          click: () => mainWindow?.hide(),
        },
        { type: 'separator' },
        {
          label: 'Launch Minimized on Startup & Auto-Load Last Profile',
          type: 'checkbox',
          checked: current.launchMinimizedOnStartup,
          click: (menuItem: { checked: boolean }) => {
            saveTraySettings({
              launchMinimizedOnStartup: menuItem.checked,
              autoLoadLastProfile: true,
            });
            rebuildMenu();
          },
        },
        {
          label: 'Send MIDI Panic (All Notes Off)',
          click: () => {
            unifiedRoutingEngine.triggerMidiPanic('Windows System Tray');
            sendToRenderer('midi-director:tray-panic', { triggeredAt: Date.now() });
          },
        },
        { type: 'separator' },
        {
          label: 'Quit MIDI Director',
          click: () => {
            cleanupBeforeQuit();
            app.quit();
          },
        },
      ]);
      activeTray.setContextMenu(menu);
    };

    rebuildMenu();
    activeTray.on('double-click', () => {
      mainWindow?.show();
      mainWindow?.focus();
    });
  };

  // --- Secure IPC Handlers for all 6 Native Electron Modules ---
  ipcMain.handle('midi-director:get-startup-settings', () => loadTraySettings());
  ipcMain.handle('midi-director:set-startup-settings', (_evt: unknown, next: ElectronTraySettings) => {
    saveTraySettings({
      launchMinimizedOnStartup: Boolean(next?.launchMinimizedOnStartup),
      autoLoadLastProfile: next?.autoLoadLastProfile !== false,
    });
    return loadTraySettings();
  });
  ipcMain.handle('midi-director:minimize-to-tray', () => {
    mainWindow?.hide();
    return true;
  });
  ipcMain.handle('midi-director:get-virtual-midi-status', () => virtualMidiDriver.getStatus());

  // Module 1: jzz Local, DIN & USB MIDI Ports
  ipcMain.handle('midi-director:get-midi-ports', () => desktopMidiBackend.getStatus());
  ipcMain.handle('midi-director:rescan-midi-ports', () => {
    desktopMidiBackend.scanPortsSilently();
    return desktopMidiBackend.getStatus();
  });
  ipcMain.handle('midi-director:send-midi', (_evt: unknown, payload: { portId?: string; bytes?: unknown }) => {
    if (
      typeof payload?.portId !== 'string' ||
      !Array.isArray(payload.bytes) ||
      payload.bytes.length === 0 ||
      payload.bytes.length > 64 ||
      !payload.bytes.every((b) => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255)
    ) {
      return { sent: false, measuredLatencyMs: 0 };
    }
    return desktopMidiBackend.sendBytes(payload.portId, payload.bytes as number[]);
  });
  ipcMain.handle('midi-director:create-virtual-port', (_evt: unknown, name: string) => {
    const clean = sanitizeLabel(name, 'MIDI Director Bus', 48);
    return desktopMidiBackend.createVirtualLoopbackPort(clean);
  });
  ipcMain.handle('midi-director:suppress-ports', (_evt: unknown, portIds: string[]) => {
    const ids = Array.isArray(portIds) ? portIds.filter((id): id is string => typeof id === 'string') : [];
    desktopMidiBackend.suppressPorts(ids);
    return desktopMidiBackend.getStatus();
  });
  ipcMain.handle(
    'midi-director:unsuppress-ports',
    (_evt: unknown, payload: { portIds?: string[]; clearAll?: boolean }) => {
      const ids = Array.isArray(payload?.portIds)
        ? payload.portIds.filter((id): id is string => typeof id === 'string')
        : undefined;
      desktopMidiBackend.unsuppressPorts(ids, Boolean(payload?.clearAll));
      return desktopMidiBackend.getStatus();
    }
  );

  // Module 2: Wi-Fi rtpMIDI, @abandonware/noble BLE, & OSC UDP
  ipcMain.handle('midi-director:get-engine-status', () => unifiedRoutingEngine.getStatus());
  ipcMain.handle('midi-director:ble-start-scan', () => unifiedRoutingEngine.startBleScan());
  ipcMain.handle('midi-director:ble-stop-scan', () => unifiedRoutingEngine.stopBleScan());
  ipcMain.handle('midi-director:ble-connect', (_evt: unknown, deviceId: string) =>
    typeof deviceId === 'string'
      ? unifiedRoutingEngine.connectBleDevice(deviceId)
      : { ok: false, error: 'Invalid device ID.' }
  );
  ipcMain.handle(
    'midi-director:send-osc',
    (
      _evt: unknown,
      payload: { host?: string; port?: number; address?: string; args?: (number | string)[]; sourceLabel?: string }
    ) =>
      unifiedRoutingEngine.sendOscUdp({
        host: typeof payload?.host === 'string' ? payload.host : '127.0.0.1',
        port: typeof payload?.port === 'number' ? payload.port : 8000,
        address: typeof payload?.address === 'string' ? payload.address : '/midi/cue',
        args: Array.isArray(payload?.args) ? payload.args : [],
        sourceLabel: typeof payload?.sourceLabel === 'string' ? payload.sourceLabel : 'MIDI Director UI',
      })
  );
  ipcMain.handle('midi-director:get-running-apps', (_evt: unknown, force = false) =>
    detectRunningBoothApps(Boolean(force))
  );
  ipcMain.handle('midi-director:rtpmidi-get-state', () => rtpMidiBridge.getState());
  ipcMain.handle('midi-director:rtpmidi-trigger-bonjour-scan', () =>
    rtpMidiBridge.triggerBonjourScan()
  );
  ipcMain.handle('midi-director:rtpmidi-set-auto-accept', (_evt: unknown, enabled: boolean) => {
    rtpMidiBridge.setAutoAcceptIncoming(Boolean(enabled));
    return rtpMidiBridge.getState();
  });
  ipcMain.handle('midi-director:rtpmidi-set-bonjour-name', (_evt: unknown, name: string) => {
    rtpMidiBridge.setBonjourBroadcastName(sanitizeLabel(name, 'Midi Director', 48));
    return rtpMidiBridge.getState();
  });
  ipcMain.handle('midi-director:rtpmidi-create-session', (_evt: unknown, name: string, port = 5004) =>
    rtpMidiBridge.createSession(sanitizeLabel(name, 'Booth Session', 48), Number(port) || 5004)
  );
  ipcMain.handle('midi-director:rtpmidi-add-peer', (_evt: unknown, name: string, host: string, port = 5004) =>
    rtpMidiBridge.addDirectoryPeer(sanitizeLabel(name, host, 48), String(host || ''), Number(port) || 5004)
  );
  ipcMain.handle('midi-director:rtpmidi-connect-peer', (_evt: unknown, sessionId: string, peerId: string) => {
    rtpMidiBridge.connectPeer(String(sessionId || ''), String(peerId || ''));
    return rtpMidiBridge.getState();
  });
  ipcMain.handle('midi-director:rtpmidi-disconnect-peer', (_evt: unknown, sessionId: string, peerId: string) => {
    rtpMidiBridge.disconnectPeer(String(sessionId || ''), String(peerId || ''));
    return rtpMidiBridge.getState();
  });

  // Module 3: Unified Routing Engine & Cues/Translators Sync
  ipcMain.handle(
    'midi-director:sync-workspace',
    (
      _evt: unknown,
      payload: {
        ports?: EnginePortConfig[];
        routes?: EnginePatchRoute[];
        transforms?: EngineTransformRule[];
        macros?: EngineMacroCue[];
      }
    ) => {
      if (payload && typeof payload === 'object') {
        unifiedRoutingEngine.syncWorkspace(payload);
      }
      return unifiedRoutingEngine.getStatus();
    }
  );
  ipcMain.handle('midi-director:fire-macro', (_evt: unknown, macro: EngineMacroCue) => {
    if (macro && Array.isArray(macro.steps)) {
      unifiedRoutingEngine.fireMacro(macro);
      return true;
    }
    return false;
  });
  ipcMain.handle('midi-director:trigger-panic', () => {
    unifiedRoutingEngine.triggerMidiPanic('Desktop Console');
    return true;
  });
  ipcMain.handle(
    'midi-director:sever-route-cc123',
    (_evt: unknown, payload: { route: EnginePatchRoute; reason: string }) => {
      if (payload?.route) {
        unifiedRoutingEngine.sendAllNotesOffForRoute(
          payload.route,
          sanitizeLabel(payload.reason, 'Route severed', 64)
        );
        return true;
      }
      return false;
    }
  );
  ipcMain.handle(
    'midi-director:check-feedback-loop',
    (_evt: unknown, payload: { sourceId: string; destinationId: string }) => {
      if (typeof payload?.sourceId === 'string' && typeof payload?.destinationId === 'string') {
        return unifiedRoutingEngine.checkFeedbackLoop(payload.sourceId, payload.destinationId);
      }
      return { blocked: false, reason: '' };
    }
  );

  // Module 5: LAN Info (includes dedicated Port 8080 WS endpoint)
  ipcMain.handle('midi-director:get-lan-info', () =>
    getLocalLanInfo(activeServerPort, activeRemoteWsPort)
  );

  // Module 6: %APPDATA%/MidiDirector/presets.json Disk Persistence
  ipcMain.handle('midi-director:load-presets', () => readPresetsFile(presetsFilePath));
  ipcMain.handle('midi-director:save-presets', (_evt: unknown, payload: Record<string, unknown>) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, cachedAt: '', filePath: presetsFilePath };
    }
    return writePresetsFile(presetsFilePath, payload);
  });

  // --- Built-In Desktop Auto-Updater (electron-updater) ---
  // Persists optional custom GitHub repo (owner/repo) or generic update server URL
  // in %APPDATA%/MidiDirector/settings.json so update sources can change without rebuilding.
  const appSettingsFile = path.join(midiDirectorDataDir, 'settings.json');
  const legacyUpdaterSettingsFile = path.join(midiDirectorDataDir, 'updater-settings.json');

  interface ParsedUpdateSource {
    mode: 'default' | 'github' | 'generic';
    raw: string;
    owner?: string;
    repo?: string;
    url?: string;
    label: string;
  }

  const readDefaultPublishTarget = (): { owner: string; repo: string } => {
    try {
      const pkgCandidates = [
        path.resolve(__dirname, '../package.json'),
        path.resolve(__dirname, 'package.json'),
      ];
      for (const candidate of pkgCandidates) {
        if (fs.existsSync(candidate)) {
          const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
            build?: { publish?: { owner?: string; repo?: string }[] };
          };
          const pub = pkg?.build?.publish?.[0];
          if (pub?.owner && pub?.repo) {
            return { owner: String(pub.owner), repo: String(pub.repo) };
          }
        }
      }
    } catch {
      // Fallback below
    }
    return { owner: 'YOUR-GITHUB-USERNAME', repo: 'midi-director-desktop' };
  };

  const defaultPublishTarget = readDefaultPublishTarget();

  const parseUpdateSource = (
    input: string
  ): { ok: true; parsed: ParsedUpdateSource } | { ok: false; error: string } => {
    const trimmed = typeof input === 'string' ? input.trim() : '';
    if (!trimmed) {
      return {
        ok: true,
        parsed: {
          mode: 'default',
          raw: '',
          owner: defaultPublishTarget.owner,
          repo: defaultPublishTarget.repo,
          label: `GitHub: ${defaultPublishTarget.owner}/${defaultPublishTarget.repo} (Default)`,
        },
      };
    }

    // 1. GitHub URL: https://github.com/owner/repo(.git)?(/releases)?
    const ghUrlMatch = trimmed.match(
      /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i
    );
    if (ghUrlMatch) {
      const owner = ghUrlMatch[1];
      const repo = ghUrlMatch[2];
      return {
        ok: true,
        parsed: {
          mode: 'github',
          raw: `${owner}/${repo}`,
          owner,
          repo,
          label: `GitHub: ${owner}/${repo}`,
        },
      };
    }

    // 2. Shorthand GitHub repo: owner/repo
    const ghShortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
    if (ghShortMatch) {
      const owner = ghShortMatch[1];
      const repo = ghShortMatch[2];
      return {
        ok: true,
        parsed: {
          mode: 'github',
          raw: `${owner}/${repo}`,
          owner,
          repo,
          label: `GitHub: ${owner}/${repo}`,
        },
      };
    }

    // 3. Generic HTTP(S) update server URL (hosts latest.yml + Setup.exe)
    if (/^https?:\/\/\S+$/i.test(trimmed)) {
      try {
        const parsedUrl = new URL(trimmed);
        return {
          ok: true,
          parsed: {
            mode: 'generic',
            raw: parsedUrl.toString(),
            url: parsedUrl.toString(),
            label: `Server: ${parsedUrl.origin}${parsedUrl.pathname}`,
          },
        };
      } catch {
        return { ok: false, error: 'Enter a valid GitHub repo (owner/repo) or https:// update URL.' };
      }
    }

    return {
      ok: false,
      error:
        'Enter a GitHub repository (e.g. username/midi-director-desktop) or a full https:// update server URL.',
    };
  };

  const readAppSettingsJson = (): Record<string, unknown> => {
    try {
      if (fs.existsSync(appSettingsFile)) {
        const parsed = JSON.parse(fs.readFileSync(appSettingsFile, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      }
    } catch {
      // ignore corrupted settings file
    }
    return {};
  };

  const loadUpdaterSettings = (): {
    updateSource: string;
    customFeedUrl: string;
    parsed: ParsedUpdateSource;
  } => {
    const settingsObj = readAppSettingsJson();
    let rawSource = '';

    if (typeof settingsObj.updateSource === 'string' && settingsObj.updateSource.trim()) {
      rawSource = settingsObj.updateSource.trim();
    } else if (typeof settingsObj.updateRepo === 'string' && settingsObj.updateRepo.trim()) {
      rawSource = settingsObj.updateRepo.trim();
    } else if (typeof settingsObj.updateUrl === 'string' && settingsObj.updateUrl.trim()) {
      rawSource = settingsObj.updateUrl.trim();
    } else if (typeof settingsObj.customFeedUrl === 'string' && settingsObj.customFeedUrl.trim()) {
      rawSource = settingsObj.customFeedUrl.trim();
    } else {
      // One-time migration fallback from legacy updater-settings.json
      try {
        if (fs.existsSync(legacyUpdaterSettingsFile)) {
          const legacy = JSON.parse(fs.readFileSync(legacyUpdaterSettingsFile, 'utf8')) as {
            customFeedUrl?: unknown;
          };
          if (typeof legacy.customFeedUrl === 'string' && legacy.customFeedUrl.trim()) {
            rawSource = legacy.customFeedUrl.trim();
          }
        }
      } catch {
        // ignore
      }
    }

    const result = parseUpdateSource(rawSource);
    const parsed = result.ok
      ? result.parsed
      : {
          mode: 'default' as const,
          raw: '',
          owner: defaultPublishTarget.owner,
          repo: defaultPublishTarget.repo,
          label: `GitHub: ${defaultPublishTarget.owner}/${defaultPublishTarget.repo} (Default)`,
        };

    return {
      updateSource: parsed.raw,
      customFeedUrl: parsed.raw,
      parsed,
    };
  };

  const saveUpdaterSettings = (parsed: ParsedUpdateSource) => {
    fs.mkdirSync(midiDirectorDataDir, { recursive: true });
    const existing = readAppSettingsJson();
    const next: Record<string, unknown> = {
      ...existing,
      updateSource: parsed.raw,
      updateSourceMode: parsed.mode,
      updateOwner: parsed.mode === 'github' ? parsed.owner : '',
      updateRepo: parsed.mode === 'github' ? parsed.repo : '',
      updateUrl: parsed.mode === 'generic' ? parsed.url : '',
      customFeedUrl: parsed.raw,
      updatedAt: new Date().toISOString(),
    };
    const tmp = `${appSettingsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, appSettingsFile);
  };

  /**
   * Translates raw electron-updater / GitHub HTTP 404 / ERR_UPDATER stack traces
   * into calm, plain-English booth messages (never exposes raw headers or releases.atom dumps).
   */
  const formatFriendlyUpdateError = (err: unknown): { message: string; isNotFound: boolean } => {
    const raw =
      err instanceof Error
        ? `${err.name || ''} ${err.message || ''}`
        : typeof err === 'string'
        ? err
        : '';
    const lower = raw.toLowerCase();

    const is404OrMissingRelease =
      lower.includes('404') ||
      lower.includes('not found') ||
      lower.includes('releases.atom') ||
      lower.includes('latest.yml') ||
      lower.includes('err_updater') ||
      lower.includes('no published versions') ||
      lower.includes('cannot find latest') ||
      lower.includes('your-github-username');

    if (is404OrMissingRelease) {
      return {
        message: 'No published updates found yet — you are on the latest local build.',
        isNotFound: true,
      };
    }

    const isNetworkError =
      lower.includes('enotfound') ||
      lower.includes('econnrefused') ||
      lower.includes('etimedout') ||
      lower.includes('eai_again') ||
      lower.includes('err_internet_disconnected') ||
      lower.includes('err_name_not_resolved') ||
      lower.includes('net::err_');

    if (isNetworkError) {
      return {
        message: 'Could not reach the update server — check your internet connection and try again.',
        isNotFound: false,
      };
    }

    if (lower.includes('401') || lower.includes('403') || lower.includes('rate limit')) {
      return {
        message:
          'Update source is private or temporarily rate-limited — verify your Update Source repository or server URL.',
        isNotFound: false,
      };
    }

    return {
      message: 'Unable to check for updates right now — you can keep using your current build.',
      isNotFound: false,
    };
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const applyUpdateFeedToUpdater = (updater: any, parsed: ParsedUpdateSource) => {
    if (!updater || typeof updater.setFeedURL !== 'function') return;
    if (parsed.mode === 'github' && parsed.owner && parsed.repo) {
      updater.setFeedURL({
        provider: 'github',
        owner: parsed.owner,
        repo: parsed.repo,
        releaseType: 'release',
      });
    } else if (parsed.mode === 'generic' && parsed.url) {
      updater.setFeedURL({
        provider: 'generic',
        url: parsed.url,
      });
    } else {
      // Fallback cleanly to the default package.json publish target
      updater.setFeedURL({
        provider: 'github',
        owner: defaultPublishTarget.owner,
        repo: defaultPublishTarget.repo,
        releaseType: 'release',
      });
    }
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let autoUpdater: any = null;
  let updaterInitialized = false;

  const initAutoUpdater = async () => {
    if (updaterInitialized) return autoUpdater;
    updaterInitialized = true;
    try {
      const updaterModName = 'electron-updater';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod: any = await import(/* @vite-ignore */ updaterModName);
      autoUpdater = mod.autoUpdater || mod.default?.autoUpdater || null;
      if (!autoUpdater) return null;

      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = true;

      // Apply saved %APPDATA%/MidiDirector/settings.json override (or default package.json publish target)
      const savedSettings = loadUpdaterSettings();
      if (savedSettings.parsed.mode !== 'default') {
        applyUpdateFeedToUpdater(autoUpdater, savedSettings.parsed);
      }

      autoUpdater.on('update-available', (info: { version?: string; releaseDate?: string; releaseNotes?: unknown }) => {
        sendToRenderer('update-available', {
          version: info?.version || 'New Version',
          releaseDate: info?.releaseDate || '',
          releaseNotes: typeof info?.releaseNotes === 'string' ? info.releaseNotes : '',
        });
      });

      autoUpdater.on('update-not-available', (info: { version?: string }) => {
        sendToRenderer('update-not-available', {
          version: info?.version || app.getVersion(),
        });
      });

      autoUpdater.on(
        'download-progress',
        (progress: { percent?: number; bytesPerSecond?: number; transferred?: number; total?: number }) => {
          sendToRenderer('download-progress', {
            percent: Math.round((progress?.percent || 0) * 10) / 10,
            bytesPerSecond: progress?.bytesPerSecond || 0,
            transferred: progress?.transferred || 0,
            total: progress?.total || 0,
          });
        }
      );

      autoUpdater.on('update-downloaded', (info: { version?: string; releaseDate?: string }) => {
        sendToRenderer('update-downloaded', {
          version: info?.version || 'Latest',
          releaseDate: info?.releaseDate || '',
        });
      });

      autoUpdater.on('error', (err: Error) => {
        const friendly = formatFriendlyUpdateError(err);
        console.warn('[AutoUpdater]', friendly.message);
        sendToRenderer('update-error', {
          message: friendly.message,
          isNotFound: friendly.isNotFound,
        });
      });
    } catch {
      autoUpdater = null;
    }
    return autoUpdater;
  };

  ipcMain.handle('get-app-version', () => app.getVersion());
  ipcMain.handle('get-update-settings', () => {
    const saved = loadUpdaterSettings();
    return {
      currentVersion: app.getVersion(),
      isPackaged: Boolean(app.isPackaged),
      updateSource: saved.updateSource,
      customFeedUrl: saved.customFeedUrl,
      resolvedLabel: saved.parsed.label,
      defaultRepo: `${defaultPublishTarget.owner}/${defaultPublishTarget.repo}`,
    };
  });

  const handleSetUpdateSource = async (_evt: unknown, rawSource: string) => {
    const result = parseUpdateSource(rawSource);
    if (!result.ok) {
      return { ok: false, error: result.error };
    }
    saveUpdaterSettings(result.parsed);
    const updater = await initAutoUpdater();
    if (updater) {
      try {
        applyUpdateFeedToUpdater(updater, result.parsed);
      } catch (err: unknown) {
        const friendly = formatFriendlyUpdateError(err);
        return { ok: false, error: friendly.message };
      }
    }
    return {
      ok: true,
      updateSource: result.parsed.raw,
      customFeedUrl: result.parsed.raw,
      resolvedLabel: result.parsed.label,
    };
  };

  ipcMain.handle('set-update-source', handleSetUpdateSource);
  ipcMain.handle('set-update-feed-url', handleSetUpdateSource);

  ipcMain.handle('check-for-updates', async () => {
    const currentVersion = app.getVersion();
    if (!app.isPackaged) {
      sendToRenderer('update-not-available', { version: currentVersion });
      return {
        ok: true,
        isDevMode: true,
        currentVersion,
        message: 'Running in developer mode — you are on the latest local build.',
      };
    }

    const saved = loadUpdaterSettings();
    // If default placeholder owner is still untouched with no custom override, return a clean message immediately
    if (
      saved.parsed.mode === 'default' &&
      defaultPublishTarget.owner.toUpperCase() === 'YOUR-GITHUB-USERNAME'
    ) {
      const msg =
        'No published updates found yet — you are on the latest local build. Set your GitHub repository in Update Source to enable online updates.';
      sendToRenderer('update-error', { message: msg, isNotFound: true });
      return { ok: true, currentVersion, isNotFound: true, message: msg };
    }

    const updater = await initAutoUpdater();
    if (!updater) {
      const msg = 'Auto-updater is not available in this build.';
      sendToRenderer('update-error', { message: msg, isNotFound: false });
      return { ok: false, currentVersion, error: msg };
    }
    try {
      applyUpdateFeedToUpdater(updater, saved.parsed);
      const result = await updater.checkForUpdates();
      return {
        ok: true,
        currentVersion,
        updateInfo: result?.updateInfo
          ? { version: result.updateInfo.version, releaseDate: result.updateInfo.releaseDate }
          : null,
      };
    } catch (err: unknown) {
      const friendly = formatFriendlyUpdateError(err);
      sendToRenderer('update-error', {
        message: friendly.message,
        isNotFound: friendly.isNotFound,
      });
      return {
        ok: friendly.isNotFound,
        isNotFound: friendly.isNotFound,
        currentVersion,
        message: friendly.isNotFound ? friendly.message : undefined,
        error: friendly.isNotFound ? undefined : friendly.message,
      };
    }
  });

  ipcMain.handle('download-update', async () => {
    if (!app.isPackaged) {
      return { ok: false, error: 'Update downloads are only available in the installed desktop app.' };
    }
    const updater = await initAutoUpdater();
    if (!updater) {
      return { ok: false, error: 'Auto-updater is not initialized.' };
    }
    try {
      await updater.downloadUpdate();
      return { ok: true };
    } catch (err: unknown) {
      const friendly = formatFriendlyUpdateError(err);
      sendToRenderer('update-error', {
        message: friendly.message,
        isNotFound: friendly.isNotFound,
      });
      return { ok: false, error: friendly.message };
    }
  });

  ipcMain.handle('quit-and-install', async () => {
    const updater = await initAutoUpdater();
    if (!updater || !app.isPackaged) {
      return { ok: false, error: 'No downloaded update is ready to install.' };
    }
    // Immediately close all MIDI (jzz + teVirtualMIDI), network (rtpMIDI, OSC, ws), and file handles
    // so the incoming NSIS wizard never encounters a locked Midi Director.exe
    cleanupBeforeQuit();
    // isSilent = false -> displays the exact same familiar interactive NSIS install wizard pop-ups
    // isForceRunAfter = true -> automatically relaunches Midi Director after replacing the old version
    setImmediate(() => {
      updater.quitAndInstall(false, true);
    });
    return { ok: true };
  });

  createMainWindow();
  createSystemTray();
  // Silently initialize updater in background without blocking booth launch
  void initAutoUpdater();
}

bootElectronDesktop().catch((err) => {
  console.error('Electron desktop boot failed:', err);
  process.exit(1);
});
