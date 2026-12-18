import 'dotenv/config';
import fs from 'fs';
import http from 'http';
import express from 'express';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { desktopMidiBackend } from './electron/midiBackend.js';
import { getLocalLanInfo } from './electron/lanUtils.js';
import { attachRemoteWebSocketServer, sanitizeLabel } from './electron/remoteWsServer.js';
import { unifiedRoutingEngine } from './electron/routingEngine.js';
import { detectRunningBoothApps } from './electron/appRecognition.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.MIDI_DIRECTOR_PORT) || 3000;
const OFFLINE_CACHE_DIR = path.resolve(__dirname, '.mididirector-cache');
const OFFLINE_CACHE_FILE = path.join(OFFLINE_CACHE_DIR, 'profiles.json');

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const SYSTEM_INSTRUCTION = `You are the MIDI Director Technical Support & AV Integration Engineer Assistant.
Your job is to help BOTH complete beginners (church/theater volunteers) AND experienced AV integration engineers and Technical Directors navigate and configure MIDI Director.

MIDI Director combines loopMIDI, rtpMIDI, and MIDI-OX into one ultra-lightweight Windows application plus an installable Android & Apple iOS/iPadOS Mobile Companion App:
- Patchbay & Setup tab: Switch between "Simple Setup" (plain-English sender -> checked destinations + Multi-Device Merge Buses) and "Pro Matrix" (full Input x Output LED crosspoint matrix with per-route channel remapping, message filters, velocity scaling, and ms sync delay offset). Supports simultaneous Many-to-Many routing with zero limitations and automatic Feedback Loop Guard.
- Local, DIN & USB tab: Virtual Windows loopback cables for local apps on the same PC (WorshipTools Presenter, ProPresenter, Lightkey, Onyx, Ableton, OBS) plus physical 5-Pin DIN MIDI ports and USB-MIDI interfaces (with Web MIDI auto-detection and soft MIDI Thru).
- Wi-Fi, BLE, Dante & NDI tab: Bidirectional MIDI over Wi-Fi rtpMIDI (Bonjour/mDNS UDP 5004), Bluetooth LE MIDI (GATT 03B80E5A), Dante network VLAN bridges, and NDI video/tally bridges, plus the Broadcast Discoverability Identity panel so external apps and devices detect MIDI Director automatically.
- Cues & Translators tab: 1-click synchronized multi-destination Show Macros and MIDI-OX data translation rules (Note-to-PC, Note-to-CC, channel remap, velocity scaling, block clock).
- Live Monitor tab: Millisecond hex/decoded packet inspector, CSV export, and Bench MIDI Packet Injector.
- Client Presets tab: Designed for AV Integrators to package client-specific routing presets with integrator contact notes, volunteer-safe Show Lock on load, downloadable .mididirector.json files, and 1-click shareable preset links.
- Mobile App & Remote tab: Installable Android & Apple iOS/iPadOS companion app supporting two modes: (1) Permission-Gated Remote Control of the local booth PC (phone scans QR or enters pairing code -> local PC operator must explicitly Approve Cue-Only or Full Control -> instant live remote control & revocation anytime), and (2) Simplified Standalone Mobile Mode with all core MIDI Director routing, cues, Wi-Fi/Bluetooth/Dante/NDI, and monitor features in a streamlined touch interface.
- Windows & Booth tab: Launch on Windows startup (.reg export), start minimized to system tray (0.1% CPU / 12 MB RAM), Legacy 20-Year-Old PC Ultra-Light Mode, Console Themes, and JSON backup/restore.
- Sidebar Safety: Show Lock (prevents accidental edits during live shows) and MIDI Panic (CC 123 All Notes Off + CC 120 All Sound Off across all outputs).

Keep responses concise, practical, well-structured, and easy to follow. Adapt your tone to the user's question (plain English for beginners, exact channels/hex/VLAN/MSC specs for veteran engineers).`;

// Real-time permission-gated WebSocket remote bridge is shared from ./electron/remoteWsServer.ts

// ============================================================================
// ZERO-DEPENDENCY ZIP ARCHIVER FOR DOWNLOADABLE WINDOWS BUILD KIT
// ============================================================================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const ZIP_EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-electron',
  'release',
  'android',
  'ios',
  '.git',
  '.mididirector-cache',
  '.aistudio',
]);

function collectProjectFilesForZip(rootDir: string, currentDir = rootDir, acc: { relPath: string; fullPath: string }[] = []) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (ZIP_EXCLUDED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      collectProjectFilesForZip(rootDir, fullPath, acc);
    } else if (entry.isFile()) {
      // Never export secrets or private keys
      if (
        entry.name === '.env' ||
        entry.name.startsWith('.env.local') ||
        entry.name.endsWith('.pem') ||
        entry.name.endsWith('.key')
      ) {
        continue;
      }
      acc.push({ relPath, fullPath });
    }
  }
  return acc;
}

function buildProjectZipBuffer(rootDir: string): Buffer {
  const files = collectProjectFilesForZip(rootDir);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file.fullPath);
    const compressed = zlib.deflateRawSync(raw, { level: 6 });
    const crc = computeCrc32(raw);
    const nameBuf = Buffer.from(`midi-director-windows/${file.relPath}`, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBuf, compressed);
    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuffer, eocd]);
}

function listenOnAllInterfaces(
  server: http.Server,
  preferredPort: number,
  allowPortFallback: boolean
): Promise<number> {
  const portsToTry = allowPortFallback
    ? [
        preferredPort,
        ...Array.from({ length: 15 }, (_, idx) => preferredPort + idx + 1),
        0,
      ]
    : [preferredPort];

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

export async function startMidiDirectorServer(options?: {
  preferredPort?: number;
  allowPortFallback?: boolean;
}) {
  await desktopMidiBackend.init();

  const preferredPort = options?.preferredPort ?? PORT;
  const allowPortFallback = Boolean(options?.allowPortFallback);
  let activePort = preferredPort;

  const app = express();
  app.use(express.json({ limit: '4mb' }));

  // Local Wi-Fi LAN IP info for QR Code Companion Pairing
  app.get('/api/lan-info', (_req, res) => {
    res.json(getLocalLanInfo(activePort));
  });

  // Smart Windows booth app recognition (QLC+, Presenter, ProPresenter, OBS, DAWs, loopMIDI)
  app.get('/api/running-apps', async (_req, res) => {
    try {
      const apps = await detectRunningBoothApps();
      res.json({ apps });
    } catch {
      res.json({ apps: [] });
    }
  });

  // Native Windows teVirtualMIDI status (browser preview returns honest non-Windows status — never mocked active)
  app.get('/api/virtual-midi-status', (_req, res) => {
    res.json({
      virtualDriverStatus: 'missing_dll',
      statusLabel: 'Windows Desktop Only (Not Running on WinMM)',
      available: false,
      driverLoaded: false,
      driverVersion: '',
      dllPath: null,
      testedPaths: [],
      lastError: 'Web preview runs outside Windows WinMM — launch the standalone Windows .exe to call teVirtualMIDI64.dll.',
      fallbackMode: 'jzz-loopmidi',
      fallbackNote:
        'Browser preview mode — native WinMM teVirtualMIDI virtual ports ("Midi Director Out" & "Midi Director In") activate inside the Windows desktop app.',
      ports: [],
      portDiagnostics: [],
      winmmVerification: {
        checked: false,
        jzzEngine: 'web-preview',
        allVerified: false,
        foundInputs: [],
        foundOutputs: [],
        outPortInWinmm: false,
        inPortInWinmm: false,
      },
    });
  });

  // Direct Android APK availability & download endpoint (assets/mobile/MidiDirector.apk primary)
  const resolveApkPath = (): string | null => {
    const candidates = [
      path.resolve(__dirname, 'assets/mobile/MidiDirector.apk'),
      path.resolve(__dirname, 'public/downloads/MidiDirector.apk'),
      path.resolve(__dirname, 'dist/downloads/MidiDirector.apk'),
      path.resolve(__dirname, 'public/downloads/MIDI-Director-Mobile.apk'),
      path.resolve(__dirname, 'dist/downloads/MIDI-Director-Mobile.apk'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    return null;
  };

  app.get('/api/apk-status', (_req, res) => {
    const apkPath = resolveApkPath();
    const sizeBytes = apkPath ? fs.statSync(apkPath).size : 0;
    res.json({
      available: Boolean(apkPath),
      sizeBytes,
      fileName: 'MidiDirector.apk',
      downloadPath: '/download/MidiDirector.apk',
      wsPort: 8080,
    });
  });

  const handleApkDownload = (_req: express.Request, res: express.Response) => {
    const apkPath = resolveApkPath();
    if (!apkPath) {
      res
        .status(404)
        .type('text/plain')
        .send(
          'MidiDirector.apk has not been compiled yet. Run BUILD-ANDROID-APK.bat to build assets/mobile/MidiDirector.apk.'
        );
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="MidiDirector.apk"');
    res.sendFile(apkPath);
  };

  app.get('/download/MidiDirector.apk', handleApkDownload);
  app.get('/downloads/MidiDirector.apk', handleApkDownload);
  app.get('/downloads/MIDI-Director-Mobile.apk', handleApkDownload);

  // Real Node.js Desktop MIDI Engine Endpoints
  app.get('/api/midi/ports', (_req, res) => {
    res.json(desktopMidiBackend.getStatus());
  });

  app.post('/api/midi/send', (req, res) => {
    const { portId, bytes } = req.body as { portId?: string; bytes?: unknown };
    if (
      typeof portId !== 'string' ||
      !portId.trim() ||
      !Array.isArray(bytes) ||
      bytes.length === 0 ||
      bytes.length > 64 ||
      !bytes.every((b) => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255)
    ) {
      res.status(400).json({ error: 'Invalid MIDI send payload.' });
      return;
    }
    const result = desktopMidiBackend.sendBytes(portId, bytes as number[]);
    res.json({ ok: true, ...result });
  });

  app.post('/api/midi/virtual-port', (req, res) => {
    const name = sanitizeLabel((req.body as { name?: unknown })?.name, '', 48);
    if (!name) {
      res.status(400).json({ error: 'Virtual port name is required.' });
      return;
    }
    const endpoint = desktopMidiBackend.createVirtualLoopbackPort(name);
    res.json({ ok: true, endpoint });
  });

  app.post('/api/midi/suppress', (req, res) => {
    const body = req.body as { portIds?: unknown };
    const ids = Array.isArray(body?.portIds)
      ? body.portIds.filter((id): id is string => typeof id === 'string')
      : [];
    desktopMidiBackend.suppressPorts(ids);
    res.json({ ok: true, status: desktopMidiBackend.getStatus() });
  });

  app.post('/api/midi/unsuppress', (req, res) => {
    const body = req.body as { portIds?: unknown; clearAll?: unknown };
    const ids = Array.isArray(body?.portIds)
      ? body.portIds.filter((id): id is string => typeof id === 'string')
      : undefined;
    desktopMidiBackend.unsuppressPorts(ids, Boolean(body?.clearAll));
    res.json({ ok: true, status: desktopMidiBackend.getStatus() });
  });

  app.post('/api/osc/send', async (req, res) => {
    await unifiedRoutingEngine.init({
      wsRemotePort: 8080,
      presetsFilePath: OFFLINE_CACHE_FILE,
    });
    const body = req.body as {
      host?: string;
      port?: number;
      address?: string;
      args?: (number | string)[];
      sourceLabel?: string;
    };
    const result = unifiedRoutingEngine.sendOscUdp({
      host: typeof body?.host === 'string' ? body.host : '127.0.0.1',
      port: typeof body?.port === 'number' ? body.port : 8000,
      address: typeof body?.address === 'string' ? body.address : '/midi/cue',
      args: Array.isArray(body?.args) ? body.args : [],
      sourceLabel: typeof body?.sourceLabel === 'string' ? body.sourceLabel : 'Web Bridge',
    });
    res.status(result.ok ? 200 : 500).json(result);
  });

  // Offline-First Local JSON Cache (runs 100% offline if church Wi-Fi drops)
  app.get('/api/offline-cache', (_req, res) => {
    try {
      if (!fs.existsSync(OFFLINE_CACHE_FILE)) {
        res.json({ exists: false, data: null, filePath: OFFLINE_CACHE_FILE });
        return;
      }
      const raw = fs.readFileSync(OFFLINE_CACHE_FILE, 'utf8');
      const data = JSON.parse(raw);
      res.json({ exists: true, data, filePath: OFFLINE_CACHE_FILE });
    } catch {
      res.json({ exists: false, data: null, filePath: OFFLINE_CACHE_FILE });
    }
  });

  app.post('/api/offline-cache', (req, res) => {
    try {
      const payload = req.body;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        res.status(400).json({ error: 'Invalid offline cache payload.' });
        return;
      }
      fs.mkdirSync(OFFLINE_CACHE_DIR, { recursive: true });
      const tmpFile = `${OFFLINE_CACHE_FILE}.tmp`;
      const wrapped = {
        ...payload,
        cachedAt: new Date().toISOString(),
      };
      fs.writeFileSync(tmpFile, JSON.stringify(wrapped, null, 2), 'utf8');
      fs.renameSync(tmpFile, OFFLINE_CACHE_FILE);
      res.json({ ok: true, cachedAt: wrapped.cachedAt, filePath: OFFLINE_CACHE_FILE });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to persist local JSON cache.';
      res.status(500).json({ error: msg });
    }
  });

  // Downloadable Windows Electron Project & .EXE Build Kit (.zip)
  app.get('/api/export-windows-project', (_req, res) => {
    try {
      const projectRoot = fs.existsSync(path.join(__dirname, 'package.json'))
        ? __dirname
        : path.resolve(__dirname, '..');
      const zipBuffer = buildProjectZipBuffer(projectRoot);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="MIDI-Director-Windows-Build-Kit.zip"'
      );
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.send(zipBuffer);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to build project ZIP.';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/assistant', async (req, res) => {
    try {
      const { question, history, boothContext } = req.body as {
        question?: string;
        history?: { role: 'user' | 'assistant'; text: string }[];
        boothContext?: {
          profileName?: string;
          portsCount?: number;
          activeRoutesCount?: number;
          portSummary?: string[];
          routeSummary?: string[];
        };
      };

      if (!question || typeof question !== 'string' || !question.trim()) {
        res.status(400).json({ error: 'Please enter a question.' });
        return;
      }

      if (!process.env.GEMINI_API_KEY) {
        res.status(503).json({
          error:
            'AI Assistant API key is not configured. Check Settings > Secrets to attach a Gemini API key.',
        });
        return;
      }

      const contextLines = boothContext
        ? [
            `Active Show Profile: ${boothContext.profileName || 'Unknown'}`,
            `Connected Ports (${boothContext.portsCount ?? 0}): ${(boothContext.portSummary || []).join(', ')}`,
            `Active Routes (${boothContext.activeRoutesCount ?? 0}): ${(boothContext.routeSummary || []).join('; ')}`,
          ].join('\n')
        : '';

      const priorTurns = Array.isArray(history) ? history.slice(-6) : [];
      const transcript = priorTurns
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
        .join('\n');

      const promptText = [
        contextLines ? `Current User Booth Configuration:\n${contextLines}\n` : '',
        transcript ? `Recent Conversation:\n${transcript}\n` : '',
        `User Question: ${question.trim()}`,
      ]
        .filter(Boolean)
        .join('\n');

      const interaction = await ai.interactions.create({
        model: 'gemini-4-hydrogen',
        input: promptText,
        system_instruction: SYSTEM_INSTRUCTION,
        generation_config: { thinking_level: 'low' },
        store: false,
      });

      const answer = interaction.output_text?.trim();
      if (!answer) {
        res.status(502).json({ error: 'No response returned by the AI assistant.' });
        return;
      }

      res.json({ answer });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unable to reach AI assistant right now.';
      const status =
        message.includes('429') || message.includes('RESOURCE_EXHAUSTED')
          ? 429
          : message.includes('403') || message.includes('API_KEY')
          ? 403
          : 500;
      res.status(status).json({ error: message });
    }
  });

  const server = http.createServer(app);

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server },
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = fs.existsSync(path.resolve(__dirname, 'dist'))
      ? path.resolve(__dirname, 'dist')
      : path.resolve(__dirname, '../dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  attachRemoteWebSocketServer(server);

  activePort = await listenOnAllInterfaces(server, preferredPort, allowPortFallback);
  const lanInfo = getLocalLanInfo(activePort);
  console.log(
    `MIDI Director server listening on http://0.0.0.0:${activePort} (LAN: ${lanInfo.mobileUrl})`
  );

  return { server, port: activePort, lanInfo };
}

const isMainEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainEntry) {
  startMidiDirectorServer();
}
