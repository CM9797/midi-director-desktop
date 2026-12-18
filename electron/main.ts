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
import { GoogleGenAI } from '@google/genai';
import { desktopMidiBackend } from './midiBackend.js';
import { getLocalLanInfo } from './lanUtils.js';
import { attachRemoteWebSocketServer, sanitizeLabel } from './remoteWsServer.js';
import { rtpMidiBridge } from './rtpMidiBridge.js';
import { detectRunningBoothApps } from './appRecognition.js';
import {
  AssistantBoothContext,
  buildOfflineBoothAnswer,
} from '../src/utils/offlineBoothKnowledge.js';
import {
  EngineMacroCue,
  EnginePatchRoute,
  EnginePortConfig,
  EngineTransformRule,
  unifiedRoutingEngine,
} from './routingEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BOOTH_ASSISTANT_MODEL = 'gemini-2.5-flash';

const BOOTH_ASSISTANT_SYSTEM_INSTRUCTION = `You are the built-in MIDI Director AI Assistant for live church, theater, concert, and broadcast AV booths running on Windows.

You help both first-time church volunteers (Simple Setup) and veteran AV integration engineers (Pro Matrix) configure and troubleshoot:
- MIDI Director's native Windows virtual MIDI ports ("Midi Director Out" -> MIDI Input in QLC+/ProPresenter/DAWs; "Midi Director In" <- MIDI Output from Presenter/DAWs) powered by teVirtualMIDI64.dll (and loopMIDI fallback)
- Wi-Fi rtpMIDI & Bonjour auto-discovery (UDP 5004) for connecting iPads running WorshipTools Prime, MultiTracks Playback, TouchOSC, or Macs
- Merging multiple senders (e.g., Prime on iPad + WorshipTools Presenter / ProPresenter on local PC) into QLC+ or hardware lighting consoles with zero packet collisions
- Stripping MIDI Clock (F8) and Active Sensing before FOH audio consoles (Yamaha, Behringer X32/Wing, Allen & Heath SQ/Avantis, DiGiCo)
- 5-Pin DIN, USB-MIDI, Bluetooth LE MIDI pedals, Dante (VLAN 20, UDP 5006), NDI (VLAN 30, UDP 5961), OSC UDP rules, MSC hex cues, and MIDI-OX style translation rules
- Loopback Storm Protection, MIDI Panic (CC 123 / CC 120), Show Lock PINs, Client Preset handoffs (.mididirector.json), and local Wi-Fi Stage Remotes (port 8080)

Guidelines:
- Always read and reference the user's live active booth configuration (connected ports and active routes) when provided.
- Give clear, concise, step-by-step instructions tailored to MIDI Director's exact tabs and controls.
- Keep responses practical, calm, and structured with short bullet points or numbered steps suitable for a live production booth.`;

interface DesktopAssistantRequest {
  message?: string;
  question?: string;
  history?: { role: 'user' | 'assistant'; text: string }[];
  boothContext?: AssistantBoothContext;
}

interface DesktopAssistantResponse {
  ok: boolean;
  answer: string;
  mode: 'gemini' | 'offline';
  model?: string;
  reason?: 'no-api-key' | 'invalid-api-key' | 'rate-limited' | 'offline-network';
  notice?: string;
  matchedTopic?: string;
}

function maskGeminiApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••••${trimmed.slice(-4)}`;
}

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
  onAskAssistant?: (payload: DesktopAssistantRequest) => Promise<DesktopAssistantResponse>;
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

      // 1A-2. Native Windows teVirtualMIDI Virtual Driver Status (real, un-mocked)
      if (method === 'GET' && pathname === '/api/virtual-midi-status') {
        sendJsonResponse(
          res,
          200,
          options.getVirtualMidiStatus
            ? options.getVirtualMidiStatus()
            : {
                virtualDriverStatus: 'missing_dll',
                statusLabel: 'Virtual MIDI Driver Unavailable',
                available: false,
                driverLoaded: false,
                driverVersion: '',
                dllPath: null,
                testedPaths: [],
                lastError: 'Virtual MIDI driver status callback not registered.',
                fallbackMode: 'jzz-loopmidi',
                fallbackNote: 'Virtual MIDI driver status unavailable.',
                ports: [],
                portDiagnostics: [],
                winmmVerification: {
                  checked: false,
                  jzzEngine: 'unavailable',
                  allVerified: false,
                  foundInputs: [],
                  foundOutputs: [],
                  outPortInWinmm: false,
                  inPortInWinmm: false,
                },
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

      // 3B. AI Assistant fallback route (prevents HTTP 405 if accessed via built-in HTTP server)
      if (method === 'POST' && pathname === '/api/assistant') {
        const body = (await readJsonBody(req)) as DesktopAssistantRequest;
        if (options.onAskAssistant) {
          const reply = await options.onAskAssistant(body);
          sendJsonResponse(res, 200, reply);
          return;
        }
        const prompt = (body?.message || body?.question || '').trim();
        const offline = buildOfflineBoothAnswer(prompt, body?.boothContext);
        sendJsonResponse(res, 200, {
          ok: true,
          answer: offline.answer,
          mode: 'offline',
          reason: 'no-api-key',
          matchedTopic: offline.matchedTopic,
        });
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
// Zero mocking: NEVER pushes hardcoded "Midi Director Out" / "Midi Director In"
// unless BOTH `virtualMIDICreatePortEx2(...)` calls return real non-null native
// pointers AND `JZZ().info()` verifies both ports in Windows' real WinMM list.
// =============================================================================
const TE_VM_MAX_SYSEX_LENGTH = 65535;
const TE_VM_DEFAULT_FLAGS = 1; // TE_VM_FLAGS_PARSE_RX

const TE_VM_OUT_PORT_ID = 'tevm-midi-director-out';
const TE_VM_IN_PORT_ID = 'tevm-midi-director-in';
const TE_VM_OUT_PORT_NAME = 'Midi Director Out';
const TE_VM_IN_PORT_NAME = 'Midi Director In';

type VirtualDriverStatus =
  | 'active'
  | 'handle_null'
  | 'unverified_winmm'
  | 'missing_dll'
  | 'driver_not_installed';

interface VirtualPortDiagnostic {
  id: string;
  name: string;
  direction: 'input' | 'output' | 'duplex';
  created: boolean;
  handleStatus: 'NON-NULL' | 'NULL';
  handleHex?: string;
  winmmVerified?: boolean;
  detail: string;
}

interface VirtualMidiWinMmVerification {
  checked: boolean;
  jzzEngine: string;
  allVerified: boolean;
  foundInputs: string[];
  foundOutputs: string[];
  outPortInWinmm: boolean;
  inPortInWinmm: boolean;
  error?: string;
}

interface VirtualMidiStatusPayload {
  virtualDriverStatus: VirtualDriverStatus;
  statusLabel: string;
  available: boolean;
  driverLoaded: boolean;
  driverVersion: string;
  dllPath: string | null;
  testedPaths: { path: string; exists: boolean }[];
  lastError: string | null;
  fallbackMode: 'none' | 'jzz-loopmidi';
  fallbackNote: string;
  ports: {
    id: string;
    name: string;
    direction: 'input' | 'output' | 'duplex';
    connected: boolean;
  }[];
  portDiagnostics: VirtualPortDiagnostic[];
  winmmVerification: VirtualMidiWinMmVerification;
}

interface TeVirtualMidiPortHandle {
  id: string;
  name: string;
  direction: 'input' | 'output' | 'duplex';
  handle: unknown;
  handleHex: string;
}

const WIN32_ERROR_HINTS: Record<number, string> = {
  2: 'ERROR_FILE_NOT_FOUND — teVirtualMIDI kernel driver service is not installed or not started',
  3: 'ERROR_PATH_NOT_FOUND — teVirtualMIDI kernel device path not found (install teVirtualMIDISetup.exe)',
  5: 'ERROR_ACCESS_DENIED — permission denied opening teVirtualMIDI kernel device',
  87: 'ERROR_INVALID_PARAMETER — invalid port name or flags passed to virtualMIDICreatePortEx2',
  183: 'ERROR_ALREADY_EXISTS — a virtual MIDI port with this exact name is already open',
  1306: 'ERROR_REVISION_MISMATCH — teVirtualMIDI64.dll version does not match the installed kernel driver version',
  1150: 'ERROR_OLD_WIN_VERSION — driver requires a newer Windows version',
};

function formatWin32Error(code: number): string {
  if (!code) return 'Win32 GetLastError=0 (no Win32 error code set)';
  const hint = WIN32_ERROR_HINTS[code];
  return hint ? `Win32 Error ${code} (${hint})` : `Win32 Error ${code}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function inspectNativeHandle(koffi: any, handle: unknown): { valid: boolean; hex: string } {
  if (handle === null || handle === undefined || handle === 0 || handle === 0n) {
    return { valid: false, hex: '0x0 (NULL)' };
  }
  try {
    if (koffi && typeof koffi.address === 'function') {
      const addr = koffi.address(handle);
      if (!addr || addr === 0 || addr === 0n) {
        return { valid: false, hex: '0x0 (NULL)' };
      }
      return { valid: true, hex: `0x${BigInt(addr).toString(16)}` };
    }
  } catch {
    // Fall back to string/truthy check if koffi.address is not supported on this pointer type
  }
  const str = String(handle);
  if (str === '0' || str === '0x0' || str.toLowerCase() === 'null') {
    return { valid: false, hex: '0x0 (NULL)' };
  }
  return { valid: true, hex: 'NON-NULL' };
}

class VirtualMidiDriver {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private virtualMIDICreatePortEx2: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private virtualMIDISendData: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private virtualMIDIGetData: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private virtualMIDIClosePort: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private virtualMIDIGetVersion: any = null;

  /** Only populated once BOTH handles are non-null AND verified in Windows WinMM via JZZ().info() */
  private ports = new Map<string, TeVirtualMidiPortHandle>();
  /** Raw handles kept strictly for cleanup/re-verification if WinMM verification has not yet passed */
  private pendingHandles: { out?: TeVirtualMidiPortHandle; in?: TeVirtualMidiPortHandle } = {};
  private onIncomingMidiCb: ((portId: string, portName: string, bytes: number[]) => void) | null = null;
  private rxLoopStarted = false;

  private portDiagnostics: VirtualPortDiagnostic[] = [];
  private status: VirtualDriverStatus = 'missing_dll';
  private statusLabel = 'Not Initialized';
  private driverLoaded = false;
  private driverVersion = '';
  private dllPath: string | null = null;
  private testedPaths: { path: string; exists: boolean }[] = [];
  private lastError: string | null = null;
  private fallbackNote = '';
  private winmmVerification: VirtualMidiWinMmVerification = {
    checked: false,
    jzzEngine: 'not-checked',
    allVerified: false,
    foundInputs: [],
    foundOutputs: [],
    outPortInWinmm: false,
    inPortInWinmm: false,
  };
  private closing = false;

  /**
   * Resolves teVirtualMIDI64.dll in exact priority order and records every path tested:
   *   1. C:\Windows\System32\teVirtualMIDI64.dll (FIRST)
   *   2. path.join(process.resourcesPath, 'drivers', 'teVirtualMIDI64.dll') (SECOND)
   *   3. Local development resources/drivers/teVirtualMIDI64.dll fallback
   */
  resolveDllPath(): { resolved: string | null; tested: { path: string; exists: boolean }[] } {
    const winRoot = process.env.SystemRoot || 'C:\\Windows';
    const resourcesRoot = typeof process.resourcesPath === 'string' ? process.resourcesPath : '';

    const candidates = [
      // Priority 1: System-installed driver in C:\Windows\System32
      path.join(winRoot, 'System32', 'teVirtualMIDI64.dll'),
      // Priority 2: Packaged production app fallback (process.resourcesPath/drivers/)
      ...(resourcesRoot ? [path.join(resourcesRoot, 'drivers', 'teVirtualMIDI64.dll')] : []),
      // Priority 3: Local development mode fallback
      path.join(__dirname, 'resources', 'drivers', 'teVirtualMIDI64.dll'),
      path.resolve(__dirname, '../resources/drivers/teVirtualMIDI64.dll'),
    ];

    const seen = new Set<string>();
    const tested: { path: string; exists: boolean }[] = [];
    let resolved: string | null = null;

    for (const candidate of candidates) {
      const normalizedKey = candidate.toLowerCase();
      if (seen.has(normalizedKey)) continue;
      seen.add(normalizedKey);

      let exists = false;
      try {
        exists = fs.existsSync(candidate) && fs.statSync(candidate).isFile();
      } catch {
        exists = false;
      }
      tested.push({ path: candidate, exists });
      if (exists && !resolved) {
        resolved = candidate;
      }
    }

    return { resolved, tested };
  }

  getStatus(): VirtualMidiStatusPayload {
    return {
      virtualDriverStatus: this.status,
      statusLabel: this.statusLabel,
      available: this.status === 'active' && this.ports.size === 2 && this.winmmVerification.allVerified,
      driverLoaded: this.driverLoaded,
      driverVersion: this.driverVersion,
      dllPath: this.dllPath,
      testedPaths: this.testedPaths,
      lastError: this.lastError,
      fallbackMode: this.status === 'active' ? 'none' : 'jzz-loopmidi',
      fallbackNote: this.fallbackNote,
      ports: Array.from(this.ports.values()).map((p) => ({
        id: p.id,
        name: p.name,
        direction: p.direction,
        connected: true,
      })),
      portDiagnostics: this.portDiagnostics,
      winmmVerification: this.winmmVerification,
    };
  }

  /**
   * Non-blocking async background reader loop using koffi's worker-thread `.async(...)`
   * on `virtualMIDIGetData` so incoming MIDI frames from local Windows apps on
   * "Midi Director In" enter the unified routing/merge engine without blocking Electron's main thread.
   */
  private startAsyncRxLoop(
    portHandle: unknown,
    onIncomingMidi: (portId: string, portName: string, bytes: number[]) => void
  ) {
    if (this.rxLoopStarted || !this.virtualMIDIGetData || typeof this.virtualMIDIGetData.async !== 'function') {
      return;
    }
    this.rxLoopStarted = true;

    const readNext = () => {
      if (this.closing || this.status !== 'active') {
        this.rxLoopStarted = false;
        return;
      }
      const rxBuffer = new Uint8Array(TE_VM_MAX_SYSEX_LENGTH);
      const rxLength = new Uint32Array([TE_VM_MAX_SYSEX_LENGTH]);

      try {
        this.virtualMIDIGetData.async(
          portHandle,
          rxBuffer,
          rxLength,
          (err: unknown, ok: boolean) => {
            if (this.closing) {
              this.rxLoopStarted = false;
              return;
            }
            if (!err && ok) {
              const count = Number(rxLength[0]) || 0;
              if (count > 0 && count <= TE_VM_MAX_SYSEX_LENGTH) {
                const bytes = Array.from(rxBuffer.subarray(0, count), (b) => b & 0xff);
                try {
                  onIncomingMidi(TE_VM_IN_PORT_ID, TE_VM_IN_PORT_NAME, bytes);
                } catch {
                  // Keep RX loop alive on handler errors
                }
              }
              setImmediate(readNext);
            } else {
              this.rxLoopStarted = false;
            }
          }
        );
      } catch {
        this.rxLoopStarted = false;
      }
    };

    setImmediate(readNext);
  }

  private async verifyPendingOrActiveWithJzz(
    outEntry: TeVirtualMidiPortHandle,
    inEntry: TeVirtualMidiPortHandle
  ): Promise<boolean> {
    const verify = await desktopMidiBackend.verifyWinMmPortsViaJzz(
      [TE_VM_OUT_PORT_NAME, TE_VM_IN_PORT_NAME],
      { attempts: 3, delayMs: 250 }
    );

    const outInWinmm = Boolean(verify.matchedPorts[TE_VM_OUT_PORT_NAME]);
    const inInWinmm = Boolean(verify.matchedPorts[TE_VM_IN_PORT_NAME]);

    this.winmmVerification = {
      checked: verify.checked,
      jzzEngine: verify.jzzEngine,
      allVerified: verify.allVerified,
      foundInputs: verify.foundInputs,
      foundOutputs: verify.foundOutputs,
      outPortInWinmm: outInWinmm,
      inPortInWinmm: inInWinmm,
      error: verify.error,
    };

    if (verify.allVerified) {
      this.ports.set(TE_VM_OUT_PORT_ID, outEntry);
      this.ports.set(TE_VM_IN_PORT_ID, inEntry);
      this.pendingHandles = {};

      desktopMidiBackend.registerNativeVirtualEndpoint(
        {
          id: TE_VM_OUT_PORT_ID,
          name: TE_VM_OUT_PORT_NAME,
          shortName: TE_VM_OUT_PORT_NAME,
          direction: 'output',
        },
        (bytes) => this.sendData(TE_VM_OUT_PORT_ID, bytes).sent
      );
      desktopMidiBackend.registerNativeVirtualEndpoint({
        id: TE_VM_IN_PORT_ID,
        name: TE_VM_IN_PORT_NAME,
        shortName: TE_VM_IN_PORT_NAME,
        direction: 'input',
      });

      this.status = 'active';
      this.statusLabel = 'Active (Verified in Windows WinMM)';
      this.lastError = null;
      this.fallbackNote = '';
      this.portDiagnostics = [
        {
          id: TE_VM_OUT_PORT_ID,
          name: TE_VM_OUT_PORT_NAME,
          direction: 'output',
          created: true,
          handleStatus: 'NON-NULL',
          handleHex: outEntry.handleHex,
          winmmVerified: true,
          detail: `Verified in Windows WinMM via JZZ().info() (handle ${outEntry.handleHex}) — visible in QLC+, Presenter, FL Studio & Ableton.`,
        },
        {
          id: TE_VM_IN_PORT_ID,
          name: TE_VM_IN_PORT_NAME,
          direction: 'input',
          created: true,
          handleStatus: 'NON-NULL',
          handleHex: inEntry.handleHex,
          winmmVerified: true,
          detail: `Verified in Windows WinMM via JZZ().info() (handle ${inEntry.handleHex}) — visible as MIDI Output in local Windows apps.`,
        },
      ];

      if (this.onIncomingMidiCb) {
        this.startAsyncRxLoop(inEntry.handle, this.onIncomingMidiCb);
      }

      console.info(
        `[VirtualMidiDriver] Active (Verified in Windows WinMM) via ${this.dllPath} (v${this.driverVersion}) — JZZ engine: ${verify.jzzEngine}`
      );
      return true;
    }

    // Handles exist, but JZZ().info() did NOT find both ports in Windows WinMM — DO NOT mark Active!
    this.ports.clear();
    this.pendingHandles = { out: outEntry, in: inEntry };
    desktopMidiBackend.unregisterNativeVirtualEndpoint(TE_VM_OUT_PORT_ID, TE_VM_OUT_PORT_NAME);
    desktopMidiBackend.unregisterNativeVirtualEndpoint(TE_VM_IN_PORT_ID, TE_VM_IN_PORT_NAME);

    this.status = 'unverified_winmm';
    this.statusLabel = 'Handle Created, Not Visible in Windows WinMM (JZZ Verification Failed)';
    this.lastError =
      verify.error ||
      `JZZ().info() (engine: ${verify.jzzEngine}) did not find both "${TE_VM_OUT_PORT_NAME}" and "${TE_VM_IN_PORT_NAME}" in Windows WinMM.`;
    this.fallbackNote =
      'virtualMIDICreatePortEx2 returned handles, but JZZ().info() did not observe both ports in Windows WinMM yet. Ensure the teVirtualMIDI Windows kernel driver is installed and matches teVirtualMIDI64.dll.';
    this.portDiagnostics = [
      {
        id: TE_VM_OUT_PORT_ID,
        name: TE_VM_OUT_PORT_NAME,
        direction: 'output',
        created: outInWinmm,
        handleStatus: 'NON-NULL',
        handleHex: outEntry.handleHex,
        winmmVerified: outInWinmm,
        detail: outInWinmm
          ? `Found in Windows WinMM via JZZ().info() (handle ${outEntry.handleHex}).`
          : `Handle ${outEntry.handleHex} returned, but NOT found in JZZ().info() WinMM port list.`,
      },
      {
        id: TE_VM_IN_PORT_ID,
        name: TE_VM_IN_PORT_NAME,
        direction: 'input',
        created: inInWinmm,
        handleStatus: 'NON-NULL',
        handleHex: inEntry.handleHex,
        winmmVerified: inInWinmm,
        detail: inInWinmm
          ? `Found in Windows WinMM via JZZ().info() (handle ${inEntry.handleHex}).`
          : `Handle ${inEntry.handleHex} returned, but NOT found in JZZ().info() WinMM port list.`,
      },
    ];
    console.warn(`[VirtualMidiDriver] ${this.statusLabel}: ${this.lastError}`);
    return false;
  }

  /**
   * Re-runs real JZZ().info() WinMM verification when user clicks "Refresh Driver Status".
   * If handles were never created, re-attempts native initialization cleanly.
   */
  async reverifyStatus(): Promise<VirtualMidiStatusPayload> {
    if (process.platform !== 'win32') {
      return this.getStatus();
    }

    const activeOut = this.ports.get(TE_VM_OUT_PORT_ID) || this.pendingHandles.out;
    const activeIn = this.ports.get(TE_VM_IN_PORT_ID) || this.pendingHandles.in;

    if (activeOut && activeIn) {
      await this.verifyPendingOrActiveWithJzz(activeOut, activeIn);
      return this.getStatus();
    }

    if (this.onIncomingMidiCb) {
      return this.init(this.onIncomingMidiCb);
    }

    return this.getStatus();
  }

  async init(
    onIncomingMidi: (portId: string, portName: string, bytes: number[]) => void
  ): Promise<VirtualMidiStatusPayload> {
    this.closing = false;
    this.onIncomingMidiCb = onIncomingMidi;
    this.ports.clear();
    this.portDiagnostics = [];
    this.lastError = null;
    this.winmmVerification = {
      checked: false,
      jzzEngine: 'not-checked',
      allVerified: false,
      foundInputs: [],
      foundOutputs: [],
      outPortInWinmm: false,
      inPortInWinmm: false,
    };

    if (process.platform !== 'win32') {
      this.status = 'missing_dll';
      this.statusLabel = 'Windows Only (teVirtualMIDI64.dll)';
      this.driverLoaded = false;
      this.dllPath = null;
      this.testedPaths = [];
      this.lastError = `Current OS is ${process.platform} — Windows WinMM teVirtualMIDI64.dll only loads on win32.`;
      this.fallbackNote =
        'Native Windows WinMM virtual MIDI ports (teVirtualMIDI64.dll) activate automatically on Windows; scanning available MIDI ports via jzz.';
      console.info(`[VirtualMidiDriver] ${this.fallbackNote}`);
      return this.getStatus();
    }

    const { resolved: resolvedPath, tested } = this.resolveDllPath();
    this.dllPath = resolvedPath;
    this.testedPaths = tested;

    if (!resolvedPath) {
      this.status = 'missing_dll';
      this.statusLabel = 'Missing teVirtualMIDI64.dll';
      this.driverLoaded = false;
      this.lastError = `teVirtualMIDI64.dll not found in any tested path: ${tested.map((t) => t.path).join(' | ')}`;
      this.fallbackNote =
        'teVirtualMIDI64.dll was not found in C:\\Windows\\System32 or resources/drivers/. Falling back safely to existing loopMIDI / hardware MIDI ports via jzz.';
      this.portDiagnostics = [
        {
          id: TE_VM_OUT_PORT_ID,
          name: TE_VM_OUT_PORT_NAME,
          direction: 'output',
          created: false,
          handleStatus: 'NULL',
          handleHex: '0x0 (NULL)',
          winmmVerified: false,
          detail: 'DLL not found on disk — virtualMIDICreatePortEx2 was not called.',
        },
        {
          id: TE_VM_IN_PORT_ID,
          name: TE_VM_IN_PORT_NAME,
          direction: 'input',
          created: false,
          handleStatus: 'NULL',
          handleHex: '0x0 (NULL)',
          winmmVerified: false,
          detail: 'DLL not found on disk — virtualMIDICreatePortEx2 was not called.',
        },
      ];
      console.warn(`[VirtualMidiDriver] ${this.lastError}`);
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

      // Optional kernel32 GetLastError() binding for exact Win32 failure codes when handles are NULL
      let getWin32LastError = (): number => 0;
      try {
        const kernel32 = koffi.load('kernel32.dll');
        const getLastErrorFn = kernel32.func('uint32_t __stdcall GetLastError()');
        getWin32LastError = () => Number(getLastErrorFn()) || 0;
      } catch {
        // Ignore if kernel32 binding unavailable
      }

      const lib = koffi.load(resolvedPath);

      // Exact __stdcall and UTF-16 wide-string (str16) WinMM C signatures for teVirtualMIDI64.dll
      const virtualMIDICreatePortEx2 = lib.func(
        'void* __stdcall virtualMIDICreatePortEx2(str16 portName, void* callback, uintptr_t dwCallbackInstance, uint32_t maxSysexLength, uint32_t flags)'
      );
      const virtualMIDISendData = lib.func(
        'bool __stdcall virtualMIDISendData(void* midiPort, uint8_t* midiDataBytes, uint32_t length)'
      );
      const virtualMIDIGetData = lib.func(
        'bool __stdcall virtualMIDIGetData(void* midiPort, uint8_t* midiDataBytes, uint32_t* length)'
      );
      const virtualMIDIClosePort = lib.func('void __stdcall virtualMIDIClosePort(void* midiPort)');
      const virtualMIDIGetVersion = lib.func(
        'str16 __stdcall virtualMIDIGetVersion(uint16_t* major, uint16_t* minor, uint16_t* release, uint16_t* build)'
      );

      this.virtualMIDICreatePortEx2 = virtualMIDICreatePortEx2;
      this.virtualMIDISendData = virtualMIDISendData;
      this.virtualMIDIGetData = virtualMIDIGetData;
      this.virtualMIDIClosePort = virtualMIDIClosePort;
      this.virtualMIDIGetVersion = virtualMIDIGetVersion;
      this.driverLoaded = true;

      // Read exact native DLL version via virtualMIDIGetVersion
      try {
        const maj = new Uint16Array(1);
        const min = new Uint16Array(1);
        const rel = new Uint16Array(1);
        const bld = new Uint16Array(1);
        const verStr = virtualMIDIGetVersion(maj, min, rel, bld);
        this.driverVersion =
          typeof verStr === 'string' && verStr.trim()
            ? verStr.trim()
            : `${maj[0]}.${min[0]}.${rel[0]}.${bld[0]}`;
      } catch (verErr: unknown) {
        const verMsg = verErr instanceof Error ? verErr.message : String(verErr);
        this.driverVersion = `version-probe-failed (${verMsg})`;
      }

      // 1. Spawn "Midi Director Out" with exact arguments: ('Midi Director Out', null, 0, 65535, 1)
      const outHandle = virtualMIDICreatePortEx2(
        TE_VM_OUT_PORT_NAME,
        null,
        0,
        TE_VM_MAX_SYSEX_LENGTH,
        TE_VM_DEFAULT_FLAGS
      );
      const outPtr = inspectNativeHandle(koffi, outHandle);
      const outWin32Err = outPtr.valid ? 0 : getWin32LastError();

      // 2. Spawn "Midi Director In" with exact arguments: ('Midi Director In', null, 0, 65535, 1)
      const inHandle = virtualMIDICreatePortEx2(
        TE_VM_IN_PORT_NAME,
        null,
        0,
        TE_VM_MAX_SYSEX_LENGTH,
        TE_VM_DEFAULT_FLAGS
      );
      const inPtr = inspectNativeHandle(koffi, inHandle);
      const inWin32Err = inPtr.valid ? 0 : getWin32LastError();

      // Strict un-mocked check: if EITHER handle is null or 0, fail clearly and NEVER push fake ports!
      if (!outPtr.valid || !inPtr.valid) {
        if (outPtr.valid && outHandle) {
          try {
            virtualMIDIClosePort(outHandle);
          } catch {
            // ignore partial close error
          }
        }
        if (inPtr.valid && inHandle) {
          try {
            virtualMIDIClosePort(inHandle);
          } catch {
            // ignore partial close error
          }
        }

        const errParts: string[] = [];
        if (!outPtr.valid) errParts.push(`"${TE_VM_OUT_PORT_NAME}" -> NULL (${formatWin32Error(outWin32Err)})`);
        if (!inPtr.valid) errParts.push(`"${TE_VM_IN_PORT_NAME}" -> NULL (${formatWin32Error(inWin32Err)})`);

        this.status = 'handle_null';
        this.statusLabel = 'Failed to Spawn Native Port (Handle Null)';
        this.lastError = `Loaded ${resolvedPath} (v${this.driverVersion}), but virtualMIDICreatePortEx2 returned NULL: ${errParts.join('; ')}`;
        this.fallbackNote =
          'teVirtualMIDI64.dll loaded, but Windows could not spawn one or both native WinMM virtual ports. Ensure the teVirtualMIDI kernel driver (teVirtualMIDISetup.exe) is installed and matches this DLL, or use existing loopMIDI ports via jzz.';
        this.portDiagnostics = [
          {
            id: TE_VM_OUT_PORT_ID,
            name: TE_VM_OUT_PORT_NAME,
            direction: 'output',
            created: false,
            handleStatus: outPtr.valid ? 'NON-NULL' : 'NULL',
            handleHex: outPtr.hex,
            winmmVerified: false,
            detail: outPtr.valid
              ? `Returned ${outPtr.hex}, but closed because "${TE_VM_IN_PORT_NAME}" returned NULL.`
              : `virtualMIDICreatePortEx2 returned NULL — ${formatWin32Error(outWin32Err)}.`,
          },
          {
            id: TE_VM_IN_PORT_ID,
            name: TE_VM_IN_PORT_NAME,
            direction: 'input',
            created: false,
            handleStatus: inPtr.valid ? 'NON-NULL' : 'NULL',
            handleHex: inPtr.hex,
            winmmVerified: false,
            detail: inPtr.valid
              ? `Returned ${inPtr.hex}, but closed because "${TE_VM_OUT_PORT_NAME}" returned NULL.`
              : `virtualMIDICreatePortEx2 returned NULL — ${formatWin32Error(inWin32Err)}.`,
          },
        ];

        // Also capture current real JZZ().info() snapshot for debugging visibility
        const jzzSnap = await desktopMidiBackend.verifyWinMmPortsViaJzz(
          [TE_VM_OUT_PORT_NAME, TE_VM_IN_PORT_NAME],
          { attempts: 1 }
        );
        this.winmmVerification = {
          checked: jzzSnap.checked,
          jzzEngine: jzzSnap.jzzEngine,
          allVerified: false,
          foundInputs: jzzSnap.foundInputs,
          foundOutputs: jzzSnap.foundOutputs,
          outPortInWinmm: Boolean(jzzSnap.matchedPorts[TE_VM_OUT_PORT_NAME]),
          inPortInWinmm: Boolean(jzzSnap.matchedPorts[TE_VM_IN_PORT_NAME]),
          error: jzzSnap.error,
        };

        console.warn(`[VirtualMidiDriver] ${this.statusLabel}: ${this.lastError}`);
        desktopMidiBackend.scanPortsSilently();
        return this.getStatus();
      }

      // Both native handles are real non-null pointers — now verify via JZZ().info() in real Windows WinMM!
      const outEntry: TeVirtualMidiPortHandle = {
        id: TE_VM_OUT_PORT_ID,
        name: TE_VM_OUT_PORT_NAME,
        direction: 'output',
        handle: outHandle,
        handleHex: outPtr.hex,
      };
      const inEntry: TeVirtualMidiPortHandle = {
        id: TE_VM_IN_PORT_ID,
        name: TE_VM_IN_PORT_NAME,
        direction: 'input',
        handle: inHandle,
        handleHex: inPtr.hex,
      };

      await this.verifyPendingOrActiveWithJzz(outEntry, inEntry);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.status = 'driver_not_installed';
      this.statusLabel = 'Failed to Spawn Native Port (DLL Load / FFI Error)';
      this.driverLoaded = false;
      this.lastError = `Failed loading/calling ${resolvedPath}: ${msg}`;
      this.fallbackNote = `teVirtualMIDI64.dll threw an exception (${msg}). Falling back safely to existing loopMIDI / hardware MIDI ports via jzz.`;
      this.portDiagnostics = [
        {
          id: TE_VM_OUT_PORT_ID,
          name: TE_VM_OUT_PORT_NAME,
          direction: 'output',
          created: false,
          handleStatus: 'NULL',
          handleHex: '0x0 (NULL)',
          winmmVerified: false,
          detail: `Exception: ${msg}`,
        },
        {
          id: TE_VM_IN_PORT_ID,
          name: TE_VM_IN_PORT_NAME,
          direction: 'input',
          created: false,
          handleStatus: 'NULL',
          handleHex: '0x0 (NULL)',
          winmmVerified: false,
          detail: `Exception: ${msg}`,
        },
      ];
      console.warn(`[VirtualMidiDriver] ${this.lastError}`);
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
    this.closing = true;
    const toClose: unknown[] = [
      ...Array.from(this.ports.values()).map((e) => e.handle),
      this.pendingHandles.out?.handle,
      this.pendingHandles.in?.handle,
    ];
    const closedSet = new Set<unknown>();
    for (const handle of toClose) {
      if (!handle || closedSet.has(handle)) continue;
      closedSet.add(handle);
      try {
        if (this.virtualMIDIClosePort) {
          this.virtualMIDIClosePort(handle);
        }
      } catch {
        // ignore close errors on shutdown
      }
    }
    this.ports.clear();
    this.pendingHandles = {};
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
  let updateStartupTimer: ReturnType<typeof setTimeout> | null = null;
  let updateIntervalTimer: ReturnType<typeof setInterval> | null = null;
  let immediateInstallTimer: ReturnType<typeof setTimeout> | null = null;

  // Clean shutdown: release virtualMIDIClosePort handles + jzz + rtpMIDI + OSC + ws sockets + timers
  const cleanupBeforeQuit = () => {
    isQuitting = true;
    if (cleanupCompleted) return;
    cleanupCompleted = true;

    if (updateStartupTimer) {
      clearTimeout(updateStartupTimer);
      updateStartupTimer = null;
    }
    if (updateIntervalTimer) {
      clearInterval(updateIntervalTimer);
      updateIntervalTimer = null;
    }
    if (immediateInstallTimer) {
      clearTimeout(immediateInstallTimer);
      immediateInstallTimer = null;
    }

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

  const appSettingsFile = path.join(midiDirectorDataDir, 'settings.json');

  const readSettingsFileSafe = (): Record<string, unknown> => {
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

  const writeSettingsFileSafe = (patch: Record<string, unknown>) => {
    fs.mkdirSync(midiDirectorDataDir, { recursive: true });
    const existing = readSettingsFileSafe();
    const next: Record<string, unknown> = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    const tmp = `${appSettingsFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, appSettingsFile);
  };

  const resolveSavedGeminiApiKey = (): { key: string; source: 'settings' | 'env' | 'none' } => {
    const settingsObj = readSettingsFileSafe();
    const savedKey = typeof settingsObj.geminiApiKey === 'string' ? settingsObj.geminiApiKey.trim() : '';
    if (savedKey) return { key: savedKey, source: 'settings' };
    const envKey = typeof process.env.GEMINI_API_KEY === 'string' ? process.env.GEMINI_API_KEY.trim() : '';
    if (envKey) return { key: envKey, source: 'env' };
    return { key: '', source: 'none' };
  };

  const getAiSettingsPayload = () => {
    const resolved = resolveSavedGeminiApiKey();
    return {
      hasApiKey: Boolean(resolved.key),
      maskedKey: maskGeminiApiKey(resolved.key),
      source: resolved.source,
      model: BOOTH_ASSISTANT_MODEL,
      settingsFilePath: appSettingsFile,
    };
  };

  const askDesktopAiAssistant = async (
    payload: DesktopAssistantRequest
  ): Promise<DesktopAssistantResponse> => {
    const userMessage = String(payload?.message || payload?.question || '').trim();
    if (!userMessage) {
      return {
        ok: true,
        answer: 'Enter a question about your MIDI devices, QLC+, rtpMIDI, or presets and I will help right away.',
        mode: 'offline',
      };
    }

    const { key: apiKey } = resolveSavedGeminiApiKey();
    if (!apiKey) {
      const offline = buildOfflineBoothAnswer(userMessage, payload?.boothContext);
      return {
        ok: true,
        answer: offline.answer,
        mode: 'offline',
        reason: 'no-api-key',
        matchedTopic: offline.matchedTopic,
        notice:
          'Offline Booth Knowledge Mode — paste a free Google AI Studio API key anytime for live Gemini 2.5 Flash answers.',
      };
    }

    try {
      const ctx = payload?.boothContext;
      const contextLines = ctx
        ? [
            `Active Show Profile: ${ctx.profileName || 'Unknown'}`,
            `Connected Ports (${ctx.portsCount ?? ctx.portSummary?.length ?? 0}): ${(ctx.portSummary || []).join(', ') || 'None'}`,
            `Active Routes (${ctx.activeRoutesCount ?? ctx.routeSummary?.length ?? 0}): ${(ctx.routeSummary || []).join('; ') || 'None'}`,
          ].join('\n')
        : '';

      const priorTurns = Array.isArray(payload?.history) ? payload.history.slice(-6) : [];
      const transcript = priorTurns
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
        .join('\n');

      const promptText = [
        contextLines ? `Current Live Booth Setup:\n${contextLines}\n` : '',
        transcript ? `Recent Conversation:\n${transcript}\n` : '',
        `User Question: ${userMessage}`,
      ]
        .filter(Boolean)
        .join('\n');

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const response = await ai.models.generateContent({
        model: BOOTH_ASSISTANT_MODEL,
        contents: promptText,
        config: {
          systemInstruction: BOOTH_ASSISTANT_SYSTEM_INSTRUCTION,
        },
      });

      const answer = response.text?.trim();
      if (!answer) {
        const offline = buildOfflineBoothAnswer(userMessage, payload?.boothContext);
        return {
          ok: true,
          answer: offline.answer,
          mode: 'offline',
          reason: 'offline-network',
          matchedTopic: offline.matchedTopic,
          notice: 'Gemini returned an empty response — answered using built-in Offline Booth Knowledge Mode.',
        };
      }

      return {
        ok: true,
        answer,
        mode: 'gemini',
        model: BOOTH_ASSISTANT_MODEL,
      };
    } catch (err: unknown) {
      const raw = err instanceof Error ? err.message : String(err || '');
      const lower = raw.toLowerCase();
      const isAuthErr =
        lower.includes('api_key') ||
        lower.includes('api key') ||
        lower.includes('401') ||
        lower.includes('403') ||
        lower.includes('permission_denied') ||
        lower.includes('unauthenticated');
      const isRateLimit = lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota');

      const offline = buildOfflineBoothAnswer(userMessage, payload?.boothContext);
      return {
        ok: true,
        answer: offline.answer,
        mode: 'offline',
        reason: isAuthErr ? 'invalid-api-key' : isRateLimit ? 'rate-limited' : 'offline-network',
        matchedTopic: offline.matchedTopic,
        notice: isAuthErr
          ? 'Your saved Gemini API key was rejected — answered with built-in Offline Booth Knowledge Mode. Click "API Key" to update your key.'
          : isRateLimit
          ? 'Gemini API rate limit reached — answered with built-in Offline Booth Knowledge Mode.'
          : 'No internet connection detected — answered with built-in Offline Booth Knowledge Mode.',
      };
    }
  };

  if (!devServerAlreadyRunning) {
    const started = await startBuiltInDesktopServer({
      preferredPort: activeServerPort,
      remoteWsPort: activeRemoteWsPort,
      presetsFilePath,
      getVirtualMidiStatus: () => virtualMidiDriver.getStatus(),
      onAskAssistant: (payload) => askDesktopAiAssistant(payload),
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
  ipcMain.handle('midi-director:get-virtual-midi-status', async () => {
    const status = await virtualMidiDriver.reverifyStatus();
    if (status.virtualDriverStatus === 'active') {
      unifiedRoutingEngine.setVirtualMidiSender((portIdOrName, bytes) =>
        virtualMidiDriver.sendData(portIdOrName, bytes)
      );
    }
    sendToRenderer('midi-director:virtual-midi-status', status);
    return status;
  });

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

  // Module 6B: Built-In MIDI Director AI Assistant (@google/genai + Offline Booth Knowledge)
  ipcMain.handle('ask-ai-assistant', async (_evt: unknown, payload: DesktopAssistantRequest) =>
    askDesktopAiAssistant(payload)
  );
  ipcMain.handle('get-ai-settings', () => getAiSettingsPayload());
  ipcMain.handle('set-ai-api-key', (_evt: unknown, rawKey: unknown) => {
    const trimmed = typeof rawKey === 'string' ? rawKey.trim() : '';
    writeSettingsFileSafe({ geminiApiKey: trimmed });
    return {
      ok: true,
      ...getAiSettingsPayload(),
    };
  });

  // --- Built-In Desktop Auto-Updater (electron-updater + Background Scheduler) ---
  // Persists Update Source (GitHub owner/repo or generic URL), Check Frequency,
  // Auto-Update Behavior, and Last Checked timestamp in %APPDATA%/MidiDirector/settings.json.
  const legacyUpdaterSettingsFile = path.join(midiDirectorDataDir, 'updater-settings.json');

  type UpdateCheckFrequency = 'startup' | 'hourly' | '6hours' | 'daily' | 'weekly' | 'manual';
  type AutoUpdateBehavior = 'notify' | 'exit' | 'immediate';

  const VALID_FREQUENCIES: UpdateCheckFrequency[] = [
    'startup',
    'hourly',
    '6hours',
    'daily',
    'weekly',
    'manual',
  ];
  const VALID_BEHAVIORS: AutoUpdateBehavior[] = ['notify', 'exit', 'immediate'];

  const FREQUENCY_INTERVAL_MS: Record<UpdateCheckFrequency, number | null> = {
    startup: null,
    hourly: 60 * 60 * 1000,
    '6hours': 6 * 60 * 60 * 1000,
    daily: 24 * 60 * 60 * 1000,
    weekly: 7 * 24 * 60 * 60 * 1000,
    manual: null,
  };

  interface ParsedUpdateSource {
    mode: 'default' | 'github' | 'generic';
    raw: string;
    owner?: string;
    repo?: string;
    url?: string;
    label: string;
  }

  interface LoadedUpdaterSettings {
    updateSource: string;
    customFeedUrl: string;
    checkFrequency: UpdateCheckFrequency;
    updateBehavior: AutoUpdateBehavior;
    lastCheckedAt: string | null;
    latestKnownVersion: string | null;
    parsed: ParsedUpdateSource;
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

  const readAppSettingsJson = readSettingsFileSafe;
  const writeAppSettingsJson = writeSettingsFileSafe;

  const loadUpdaterSettings = (): LoadedUpdaterSettings => {
    const settingsObj = readAppSettingsJson();
    let rawSource = '';

    if (typeof settingsObj.updateSource === 'string' && settingsObj.updateSource.trim()) {
      rawSource = settingsObj.updateSource.trim();
    } else if (
      typeof settingsObj.updateOwner === 'string' &&
      settingsObj.updateOwner.trim() &&
      typeof settingsObj.updateRepo === 'string' &&
      settingsObj.updateRepo.trim()
    ) {
      rawSource = `${settingsObj.updateOwner.trim()}/${settingsObj.updateRepo.trim()}`;
    } else if (typeof settingsObj.updateUrl === 'string' && settingsObj.updateUrl.trim()) {
      rawSource = settingsObj.updateUrl.trim();
    } else if (typeof settingsObj.customFeedUrl === 'string' && settingsObj.customFeedUrl.trim()) {
      rawSource = settingsObj.customFeedUrl.trim();
    } else {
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

    const rawFreq = settingsObj.checkFrequency as UpdateCheckFrequency;
    const checkFrequency: UpdateCheckFrequency = VALID_FREQUENCIES.includes(rawFreq)
      ? rawFreq
      : 'daily';

    const rawBehavior = settingsObj.updateBehavior as AutoUpdateBehavior;
    const updateBehavior: AutoUpdateBehavior = VALID_BEHAVIORS.includes(rawBehavior)
      ? rawBehavior
      : 'exit';

    const lastCheckedAt =
      typeof settingsObj.lastCheckedAt === 'string' && settingsObj.lastCheckedAt.trim()
        ? settingsObj.lastCheckedAt
        : null;

    const latestKnownVersion =
      typeof settingsObj.latestKnownVersion === 'string' && settingsObj.latestKnownVersion.trim()
        ? settingsObj.latestKnownVersion
        : null;

    return {
      updateSource: parsed.raw,
      customFeedUrl: parsed.raw,
      checkFrequency,
      updateBehavior,
      lastCheckedAt,
      latestKnownVersion,
      parsed,
    };
  };

  const getUpdateSettingsPayload = () => {
    const saved = loadUpdaterSettings();
    return {
      currentVersion: app.getVersion(),
      isPackaged: Boolean(app.isPackaged),
      updateSource: saved.updateSource,
      customFeedUrl: saved.customFeedUrl,
      resolvedLabel: saved.parsed.label,
      defaultRepo: `${defaultPublishTarget.owner}/${defaultPublishTarget.repo}`,
      checkFrequency: saved.checkFrequency,
      updateBehavior: saved.updateBehavior,
      lastCheckedAt: saved.lastCheckedAt,
      latestKnownVersion: saved.latestKnownVersion,
    };
  };

  const broadcastUpdateSettings = () => {
    sendToRenderer('update-settings-changed', getUpdateSettingsPayload());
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
        message: 'Could not reach GitHub Releases — check your internet connection and try again.',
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
  const configureUpdaterFromSettings = (updater: any, saved: LoadedUpdaterSettings) => {
    if (!updater) return;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.requestHeaders = { 'Cache-Control': 'no-cache' };

    if (saved.updateBehavior === 'notify') {
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
    } else {
      // Both 'exit' and 'immediate' download silently in the background
      updater.autoDownload = true;
      updater.autoInstallOnAppQuit = true;
    }

    if (typeof updater.setFeedURL === 'function') {
      if (saved.parsed.mode === 'github' && saved.parsed.owner && saved.parsed.repo) {
        updater.setFeedURL({
          provider: 'github',
          owner: saved.parsed.owner,
          repo: saved.parsed.repo,
          releaseType: 'release',
        });
      } else if (saved.parsed.mode === 'generic' && saved.parsed.url) {
        updater.setFeedURL({
          provider: 'generic',
          url: saved.parsed.url,
        });
      } else {
        // Explicit default GitHub target from package.json so it never uses a stale cache
        updater.setFeedURL({
          provider: 'github',
          owner: defaultPublishTarget.owner,
          repo: defaultPublishTarget.repo,
          releaseType: 'release',
        });
      }
    }
  };

  const normalizeReleaseNotes = (notes: unknown): string => {
    if (typeof notes === 'string') {
      return notes.replace(/<[^>]+>/g, '').trim().slice(0, 600);
    }
    if (Array.isArray(notes)) {
      return notes
        .map((entry) =>
          typeof entry === 'string'
            ? entry
            : entry && typeof entry === 'object' && typeof (entry as { note?: unknown }).note === 'string'
            ? (entry as { note: string }).note
            : ''
        )
        .filter(Boolean)
        .join('\n')
        .replace(/<[^>]+>/g, '')
        .trim()
        .slice(0, 600);
    }
    return '';
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let autoUpdater: any = null;
  let updaterInitialized = false;
  let updateCheckInFlight = false;

  const initAutoUpdater = async () => {
    if (updaterInitialized) return autoUpdater;
    updaterInitialized = true;
    try {
      const updaterModName = 'electron-updater';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod: any = await import(/* @vite-ignore */ updaterModName);
      autoUpdater = mod.autoUpdater || mod.default?.autoUpdater || null;
      if (!autoUpdater) return null;

      const saved = loadUpdaterSettings();
      configureUpdaterFromSettings(autoUpdater, saved);

      autoUpdater.on('checking-for-update', () => {
        const current = loadUpdaterSettings();
        sendToRenderer('checking-for-update', {
          currentVersion: app.getVersion(),
          sourceLabel: current.parsed.label,
          checkedAt: new Date().toISOString(),
        });
      });

      autoUpdater.on(
        'update-available',
        (info: { version?: string; releaseDate?: string; releaseNotes?: unknown }) => {
          const checkedAt = new Date().toISOString();
          const detectedVersion = info?.version || 'New Version';
          writeAppSettingsJson({
            lastCheckedAt: checkedAt,
            latestKnownVersion: detectedVersion,
          });
          const current = loadUpdaterSettings();
          sendToRenderer('update-available', {
            version: detectedVersion,
            currentVersion: app.getVersion(),
            releaseDate: info?.releaseDate || '',
            releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
            behavior: current.updateBehavior,
            checkedAt,
          });
          broadcastUpdateSettings();
        }
      );

      autoUpdater.on('update-not-available', (info: { version?: string }) => {
        const checkedAt = new Date().toISOString();
        const latestVersion = info?.version || app.getVersion();
        writeAppSettingsJson({
          lastCheckedAt: checkedAt,
          latestKnownVersion: latestVersion,
        });
        sendToRenderer('update-not-available', {
          version: latestVersion,
          currentVersion: app.getVersion(),
          checkedAt,
        });
        broadcastUpdateSettings();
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
        const current = loadUpdaterSettings();
        const downloadedVersion = info?.version || 'Latest';
        sendToRenderer('update-downloaded', {
          version: downloadedVersion,
          currentVersion: app.getVersion(),
          releaseDate: info?.releaseDate || '',
          behavior: current.updateBehavior,
        });

        // If operator enabled "Auto-Download & Install Immediately", trigger quitAndInstall after brief idle grace
        if (current.updateBehavior === 'immediate' && app.isPackaged && !isQuitting) {
          if (immediateInstallTimer) clearTimeout(immediateInstallTimer);
          immediateInstallTimer = setTimeout(() => {
            if (!isQuitting && autoUpdater) {
              cleanupBeforeQuit();
              autoUpdater.quitAndInstall(false, true);
            }
          }, 5000);
        }
      });

      autoUpdater.on('error', (err: Error) => {
        const checkedAt = new Date().toISOString();
        writeAppSettingsJson({ lastCheckedAt: checkedAt });
        const friendly = formatFriendlyUpdateError(err);
        console.warn('[AutoUpdater]', friendly.message);
        sendToRenderer('update-error', {
          message: friendly.message,
          isNotFound: friendly.isNotFound,
          checkedAt,
        });
        broadcastUpdateSettings();
      });
    } catch {
      autoUpdater = null;
    }
    return autoUpdater;
  };

  const runUpdateCheck = async (options?: { silentBackground?: boolean }) => {
    const currentVersion = app.getVersion();
    const checkedAt = new Date().toISOString();

    if (updateCheckInFlight) {
      return { ok: true, currentVersion, message: 'An update check is already in progress.' };
    }

    if (!app.isPackaged) {
      writeAppSettingsJson({ lastCheckedAt: checkedAt, latestKnownVersion: currentVersion });
      if (!options?.silentBackground) {
        sendToRenderer('update-not-available', {
          version: currentVersion,
          currentVersion,
          checkedAt,
        });
      }
      broadcastUpdateSettings();
      return {
        ok: true,
        isDevMode: true,
        currentVersion,
        checkedAt,
        message: `Running local dev build (v${currentVersion}) — live GitHub Releases checks activate in the installed Setup.exe.`,
      };
    }

    const saved = loadUpdaterSettings();
    if (
      saved.parsed.mode === 'default' &&
      defaultPublishTarget.owner.toUpperCase() === 'YOUR-GITHUB-USERNAME'
    ) {
      writeAppSettingsJson({ lastCheckedAt: checkedAt });
      const msg =
        'No published updates found yet — you are on the latest local build. Set your GitHub repository in Update Source to enable automatic updates.';
      if (!options?.silentBackground) {
        sendToRenderer('update-error', { message: msg, isNotFound: true, checkedAt });
      }
      broadcastUpdateSettings();
      return { ok: true, currentVersion, isNotFound: true, checkedAt, message: msg };
    }

    const updater = await initAutoUpdater();
    if (!updater) {
      const msg = 'Auto-updater is not available in this build.';
      if (!options?.silentBackground) {
        sendToRenderer('update-error', { message: msg, isNotFound: false, checkedAt });
      }
      return { ok: false, currentVersion, error: msg };
    }

    updateCheckInFlight = true;
    try {
      configureUpdaterFromSettings(updater, saved);
      const result = await updater.checkForUpdates();
      const detectedVersion = result?.updateInfo?.version || currentVersion;
      writeAppSettingsJson({
        lastCheckedAt: checkedAt,
        latestKnownVersion: detectedVersion,
      });
      broadcastUpdateSettings();
      return {
        ok: true,
        currentVersion,
        checkedAt,
        updateInfo: result?.updateInfo
          ? {
              version: result.updateInfo.version,
              releaseDate: result.updateInfo.releaseDate,
              releaseNotes: normalizeReleaseNotes(result.updateInfo.releaseNotes),
            }
          : null,
      };
    } catch (err: unknown) {
      const friendly = formatFriendlyUpdateError(err);
      writeAppSettingsJson({ lastCheckedAt: checkedAt });
      if (!options?.silentBackground) {
        sendToRenderer('update-error', {
          message: friendly.message,
          isNotFound: friendly.isNotFound,
          checkedAt,
        });
      }
      broadcastUpdateSettings();
      return {
        ok: friendly.isNotFound,
        isNotFound: friendly.isNotFound,
        currentVersion,
        checkedAt,
        message: friendly.isNotFound ? friendly.message : undefined,
        error: friendly.isNotFound ? undefined : friendly.message,
      };
    } finally {
      updateCheckInFlight = false;
    }
  };

  const scheduleAutoUpdateChecks = (triggerStartupCheck = false) => {
    if (updateStartupTimer) {
      clearTimeout(updateStartupTimer);
      updateStartupTimer = null;
    }
    if (updateIntervalTimer) {
      clearInterval(updateIntervalTimer);
      updateIntervalTimer = null;
    }

    const saved = loadUpdaterSettings();
    if (saved.checkFrequency === 'manual') {
      return;
    }

    // Run an automatic background check 10 seconds after launch unless Manual Only
    if (triggerStartupCheck) {
      updateStartupTimer = setTimeout(() => {
        if (!isQuitting) {
          void runUpdateCheck({ silentBackground: true });
        }
      }, 10_000);
    }

    const intervalMs = FREQUENCY_INTERVAL_MS[saved.checkFrequency];
    if (intervalMs && intervalMs > 0) {
      updateIntervalTimer = setInterval(() => {
        if (!isQuitting) {
          void runUpdateCheck({ silentBackground: true });
        }
      }, intervalMs);
    }
  };

  ipcMain.handle('get-app-version', () => app.getVersion());
  ipcMain.handle('get-update-settings', () => getUpdateSettingsPayload());

  const handleSetUpdatePreferences = async (
    _evt: unknown,
    prefs: {
      updateSource?: string;
      checkFrequency?: UpdateCheckFrequency;
      updateBehavior?: AutoUpdateBehavior;
    }
  ) => {
    const patch: Record<string, unknown> = {};

    if (typeof prefs?.updateSource === 'string') {
      const parsedRes = parseUpdateSource(prefs.updateSource);
      if (!parsedRes.ok) {
        return { ok: false, error: parsedRes.error };
      }
      patch.updateSource = parsedRes.parsed.raw;
      patch.updateSourceMode = parsedRes.parsed.mode;
      patch.updateOwner = parsedRes.parsed.mode === 'github' ? parsedRes.parsed.owner : '';
      patch.updateRepo = parsedRes.parsed.mode === 'github' ? parsedRes.parsed.repo : '';
      patch.updateUrl = parsedRes.parsed.mode === 'generic' ? parsedRes.parsed.url : '';
      patch.customFeedUrl = parsedRes.parsed.raw;
    }

    if (prefs?.checkFrequency && VALID_FREQUENCIES.includes(prefs.checkFrequency)) {
      patch.checkFrequency = prefs.checkFrequency;
    }

    if (prefs?.updateBehavior && VALID_BEHAVIORS.includes(prefs.updateBehavior)) {
      patch.updateBehavior = prefs.updateBehavior;
    }

    writeAppSettingsJson(patch);
    const updated = loadUpdaterSettings();
    const updater = await initAutoUpdater();
    if (updater) {
      try {
        configureUpdaterFromSettings(updater, updated);
      } catch (err: unknown) {
        const friendly = formatFriendlyUpdateError(err);
        return { ok: false, error: friendly.message };
      }
    }

    // Reschedule background interval immediately without requiring a restart
    scheduleAutoUpdateChecks(false);
    const payload = getUpdateSettingsPayload();
    broadcastUpdateSettings();
    return { ok: true, ...payload };
  };

  ipcMain.handle('set-update-preferences', handleSetUpdatePreferences);
  ipcMain.handle('set-update-source', (_evt: unknown, rawSource: string) =>
    handleSetUpdatePreferences(_evt, { updateSource: rawSource })
  );
  ipcMain.handle('set-update-feed-url', (_evt: unknown, rawSource: string) =>
    handleSetUpdatePreferences(_evt, { updateSource: rawSource })
  );

  ipcMain.handle('check-for-updates', () => runUpdateCheck({ silentBackground: false }));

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
        checkedAt: new Date().toISOString(),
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
  // Silently initialize updater & start scheduled background checks (10s post-launch + interval)
  void initAutoUpdater().then(() => {
    scheduleAutoUpdateChecks(true);
  });
}

bootElectronDesktop().catch((err) => {
  console.error('Electron desktop boot failed:', err);
  process.exit(1);
});
