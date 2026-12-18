/**
 * Pure-Node (Express-free) Real-Time Permission-Gated Remote Pairing & MIDI WebSocket Engine
 * Shared cleanly by both Electron's built-in http.createServer and the web dev server.
 */
import crypto from 'crypto';
import type http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { desktopMidiBackend } from './midiBackend.js';
import { rtpMidiBridge } from './rtpMidiBridge.js';

type AccessScope = 'cue-only' | 'full-control';
type DevicePlatform = 'iOS' | 'iPadOS' | 'Android' | 'Web';

interface PendingRequestRecord {
  requestId: string;
  deviceName: string;
  platform: DevicePlatform;
  requestedScope: AccessScope;
  requestedAt: number;
  targetEmail: string;
  verificationCodeHash: string;
  verificationExpiresAt: number;
  verificationAttempts: number;
  inAppCode: string;
  clientWs: WebSocket;
}

interface ApprovedDeviceRecord {
  sessionId: string;
  sessionToken: string;
  deviceName: string;
  platform: DevicePlatform;
  scope: AccessScope;
  approvedAt: number;
  lastCommandAt?: number;
  disconnectedAt?: number;
  clientWs: WebSocket | null;
}

interface HostRecord {
  pairingCode: string;
  hostToken: string;
  hostName: string;
  ownerEmail: string;
  ws: WebSocket;
  lastSnapshot: unknown;
  pendingRequests: Map<string, PendingRequestRecord>;
  approvedDevices: Map<string, ApprovedDeviceRecord>;
  revokedTokens: Set<string>;
}

const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CUE_ONLY_ACTIONS = new Set([
  'fire_macro',
  'fire_test_cue',
  'diagnostic_ping',
  'toggle_mute',
  'midi_panic',
]);
const ALL_REMOTE_ACTIONS = new Set([
  'fire_macro',
  'fire_test_cue',
  'diagnostic_ping',
  'toggle_mute',
  'midi_panic',
  'toggle_route',
  'toggle_show_lock',
  'switch_profile',
]);

function generatePairingCode(existing: Set<string>): string {
  for (let attempt = 0; attempt < 25; attempt++) {
    let raw = '';
    for (let i = 0; i < 6; i++) {
      raw += PAIRING_ALPHABET[crypto.randomInt(0, PAIRING_ALPHABET.length)];
    }
    const formatted = `${raw.slice(0, 3)}-${raw.slice(3)}`;
    if (!existing.has(formatted)) return formatted;
  }
  return `MD-${crypto.randomInt(100, 999)}`;
}

function normalizePairingCode(input: string): string {
  const clean = input.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (clean.length === 6) return `${clean.slice(0, 3)}-${clean.slice(3)}`;
  return clean;
}

export function sanitizeLabel(input: unknown, fallback: string, maxLen = 40): string {
  if (typeof input !== 'string') return fallback;
  const cleaned = input.replace(/[\r\n\t<>]/g, '').trim().slice(0, maxLen);
  return cleaned || fallback;
}

function safeTokenEqual(a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashVerificationCode(code: string): string {
  return crypto.createHash('sha256').update(code.trim()).digest('hex');
}

function generateSixDigitCode(): string {
  return String(crypto.randomInt(100000, 1000000));
}

function sanitizeEmail(input: unknown): string {
  if (typeof input !== 'string') return '';
  const cleaned = input.replace(/[\r\n\t<>]/g, '').trim().slice(0, 254);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned) ? cleaned : '';
}

function sendJson(ws: WebSocket, payload: unknown) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function attachRemoteWebSocketServer(server: http.Server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  const hostsByCode = new Map<string, HostRecord>();
  const hostByWs = new Map<WebSocket, HostRecord>();
  const remoteSessionByWs = new Map<
    WebSocket,
    { host: HostRecord; sessionId?: string; pendingRequestId?: string; failedAttempts: number }
  >();

  const serializePendingForHost = (r: PendingRequestRecord) => ({
    requestId: r.requestId,
    deviceName: r.deviceName,
    platform: r.platform,
    requestedScope: r.requestedScope,
    requestedAt: r.requestedAt,
    targetEmail: r.targetEmail,
    deliveryMode: 'in-app' as const,
    inAppCode: r.inAppCode,
    expiresAt: r.verificationExpiresAt,
  });

  const SESSION_RESUME_WINDOW_MS = 2 * 60 * 60 * 1000;

  const pruneExpiredDevices = (host: HostRecord) => {
    const now = Date.now();
    for (const [id, d] of host.approvedDevices.entries()) {
      if (d.disconnectedAt && now - d.disconnectedAt > SESSION_RESUME_WINDOW_MS) {
        host.approvedDevices.delete(id);
      }
    }
  };

  const broadcastHostDirectory = (host: HostRecord) => {
    pruneExpiredDevices(host);
    sendJson(host.ws, {
      type: 'host:directory',
      pairingCode: host.pairingCode,
      pendingRequests: Array.from(host.pendingRequests.values()).map(serializePendingForHost),
      approvedDevices: Array.from(host.approvedDevices.values()).map((d) => ({
        sessionId: d.sessionId,
        deviceName: d.deviceName,
        platform: d.platform,
        scope: d.scope,
        approvedAt: d.approvedAt,
        lastCommandAt: d.lastCommandAt,
        online: Boolean(d.clientWs && d.clientWs.readyState === WebSocket.OPEN),
      })),
    });
  };

  const midiWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const midiClients = new Set<WebSocket>();

  desktopMidiBackend.on('ports', (status) => {
    for (const client of midiClients) {
      sendJson(client, { type: 'midi:ports', status });
    }
  });

  desktopMidiBackend.on('message', (packet) => {
    for (const client of midiClients) {
      sendJson(client, { type: 'midi:message', packet });
    }
  });

  midiWss.on('connection', (ws) => {
    midiClients.add(ws);
    sendJson(ws, { type: 'midi:ports', status: desktopMidiBackend.getStatus() });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        if (msg.type === 'midi:suppress' && Array.isArray(msg.portIds)) {
          const ids = msg.portIds.filter((id): id is string => typeof id === 'string');
          desktopMidiBackend.suppressPorts(ids);
        } else if (msg.type === 'midi:unsuppress') {
          const ids = Array.isArray(msg.portIds)
            ? msg.portIds.filter((id): id is string => typeof id === 'string')
            : undefined;
          desktopMidiBackend.unsuppressPorts(ids, Boolean(msg.clearAll));
        }
      } catch {
        // ignore malformed messages
      }
    });
    ws.on('close', () => {
      midiClients.delete(ws);
    });
  });

  // Real-time RFC 6295 rtpMIDI Session Manager WebSocket (/ws/rtpmidi)
  rtpMidiBridge.init();
  const rtpMidiWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const rtpMidiClients = new Set<WebSocket>();

  rtpMidiBridge.on('state', (state) => {
    for (const client of rtpMidiClients) {
      sendJson(client, { type: 'rtpmidi:state', state });
    }
  });

  rtpMidiBridge.on('packet', (packet) => {
    for (const client of rtpMidiClients) {
      sendJson(client, { type: 'rtpmidi:packet', packet });
    }
  });

  rtpMidiWss.on('connection', (ws) => {
    rtpMidiClients.add(ws);
    sendJson(ws, { type: 'rtpmidi:state', state: rtpMidiBridge.getState() });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        const type = msg.type;
        if (type === 'rtpmidi:ping') {
          sendJson(ws, {
            type: 'rtpmidi:pong',
            ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
          });
        } else if (type === 'rtpmidi:get_state') {
          sendJson(ws, { type: 'rtpmidi:state', state: rtpMidiBridge.getState() });
        } else if (type === 'rtpmidi:create_session') {
          rtpMidiBridge.createSession(
            sanitizeLabel(msg.name, 'Mobile Session', 48),
            typeof msg.port === 'number' ? msg.port : 5004
          );
        } else if (type === 'rtpmidi:update_session' && typeof msg.id === 'string') {
          rtpMidiBridge.updateSession(msg.id, {
            name: typeof msg.name === 'string' ? sanitizeLabel(msg.name, 'Mobile Session', 48) : undefined,
            port: typeof msg.port === 'number' ? msg.port : undefined,
            enabled: typeof msg.enabled === 'boolean' ? msg.enabled : undefined,
          });
        } else if (type === 'rtpmidi:delete_session' && typeof msg.id === 'string') {
          rtpMidiBridge.deleteSession(msg.id);
        } else if (type === 'rtpmidi:add_peer' && typeof msg.host === 'string') {
          rtpMidiBridge.addDirectoryPeer(
            sanitizeLabel(msg.name, `rtpMIDI ${msg.host}`, 48),
            msg.host,
            typeof msg.port === 'number' ? msg.port : 5004
          );
        } else if (type === 'rtpmidi:remove_peer' && typeof msg.peerId === 'string') {
          rtpMidiBridge.removeDirectoryPeer(
            msg.peerId,
            typeof msg.host === 'string' ? msg.host : undefined,
            typeof msg.port === 'number' ? msg.port : undefined
          );
        } else if (
          type === 'rtpmidi:connect_peer' &&
          typeof msg.sessionId === 'string' &&
          typeof msg.peerId === 'string'
        ) {
          rtpMidiBridge.connectPeer(msg.sessionId, msg.peerId);
        } else if (
          type === 'rtpmidi:disconnect_peer' &&
          typeof msg.sessionId === 'string' &&
          typeof msg.peerId === 'string'
        ) {
          rtpMidiBridge.disconnectPeer(msg.sessionId, msg.peerId);
        } else if (
          type === 'rtpmidi:send_midi' &&
          typeof msg.sessionId === 'string' &&
          Array.isArray(msg.bytes)
        ) {
          const validBytes = msg.bytes.filter(
            (b): b is number => typeof b === 'number' && Number.isInteger(b) && b >= 0 && b <= 255
          );
          if (validBytes.length > 0) {
            rtpMidiBridge.sendMidi(
              msg.sessionId,
              validBytes,
              typeof msg.summary === 'string' ? msg.summary : undefined
            );
          }
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', () => {
      rtpMidiClients.delete(ws);
    });
  });

  server.on('upgrade', (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const wsProto = String(req.headers['sec-websocket-protocol'] || '');
      if (wsProto.includes('vite-hmr')) {
        return;
      }
      if (reqUrl.pathname === '/ws/remote' || reqUrl.pathname === '/' || reqUrl.pathname === '/ws') {
        wss.handleUpgrade(req, socket, head, (ws) => {
          wss.emit('connection', ws, req);
        });
      } else if (reqUrl.pathname === '/ws/midi') {
        midiWss.handleUpgrade(req, socket, head, (ws) => {
          midiWss.emit('connection', ws, req);
        });
      } else if (reqUrl.pathname === '/ws/rtpmidi') {
        rtpMidiWss.handleUpgrade(req, socket, head, (ws) => {
          rtpMidiWss.emit('connection', ws, req);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        sendJson(ws, { type: 'remote:error', error: 'Invalid message payload.' });
        return;
      }

      const type = msg.type;
      if (typeof type !== 'string') return;

      // 0. LOW-LATENCY RTT HEARTBEAT PING/PONG
      if (type === 'remote:ping') {
        sendJson(ws, {
          type: 'remote:pong',
          ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
        });
        return;
      }

      // 1. DESKTOP HOST REGISTRATION
      if (type === 'host:register') {
        const existingHost = hostByWs.get(ws);
        const ownerEmail = sanitizeEmail(msg.ownerEmail);
        if (existingHost) {
          existingHost.hostName = sanitizeLabel(msg.hostName, existingHost.hostName, 48);
          if (ownerEmail) existingHost.ownerEmail = ownerEmail;
          if (msg.snapshot) existingHost.lastSnapshot = msg.snapshot;
          sendJson(ws, {
            type: 'host:registered',
            pairingCode: existingHost.pairingCode,
            hostToken: existingHost.hostToken,
          });
          broadcastHostDirectory(existingHost);
          return;
        }

        const pairingCode = generatePairingCode(new Set(hostsByCode.keys()));
        const hostToken = crypto.randomBytes(24).toString('hex');
        const host: HostRecord = {
          pairingCode,
          hostToken,
          hostName: sanitizeLabel(msg.hostName, 'MIDI Director Booth PC', 48),
          ownerEmail,
          ws,
          lastSnapshot: msg.snapshot || null,
          pendingRequests: new Map(),
          approvedDevices: new Map(),
          revokedTokens: new Set(),
        };

        hostsByCode.set(pairingCode, host);
        hostByWs.set(ws, host);

        sendJson(ws, {
          type: 'host:registered',
          pairingCode,
          hostToken,
        });
        broadcastHostDirectory(host);
        return;
      }

      // 2. DESKTOP HOST STATE SYNC (pushed to approved mobile remotes)
      if (type === 'host:sync_state') {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        host.lastSnapshot = msg.snapshot || null;
        if (typeof msg.hostName === 'string') {
          host.hostName = sanitizeLabel(msg.hostName, host.hostName, 48);
        }
        for (const device of host.approvedDevices.values()) {
          if (device.clientWs) {
            sendJson(device.clientWs, {
              type: 'remote:state_update',
              snapshot: host.lastSnapshot,
            });
          }
        }
        return;
      }

      // 3. DESKTOP HOST ROTATE PAIRING CODE
      if (type === 'host:rotate_code') {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        hostsByCode.delete(host.pairingCode);
        host.pairingCode = generatePairingCode(new Set(hostsByCode.keys()));
        hostsByCode.set(host.pairingCode, host);
        sendJson(ws, {
          type: 'host:registered',
          pairingCode: host.pairingCode,
          hostToken: host.hostToken,
        });
        broadcastHostDirectory(host);
        return;
      }

      // 4. DESKTOP HOST APPROVE OR DENY PERMISSION REQUEST
      if (type === 'host:permission_decision') {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
        const pending = host.pendingRequests.get(requestId);
        if (!pending) return;

        const approved = Boolean(msg.approved);

        if (!approved) {
          host.pendingRequests.delete(requestId);
          remoteSessionByWs.delete(pending.clientWs);
          sendJson(pending.clientWs, {
            type: 'remote:denied',
            reason: 'Permission request was declined on the local booth machine.',
          });
          broadcastHostDirectory(host);
          return;
        }

        if (Date.now() > pending.verificationExpiresAt) {
          sendJson(host.ws, {
            type: 'host:verification_error',
            requestId,
            error: 'Verification code expired. Click "New Code" to generate a fresh 6-digit code.',
          });
          return;
        }

        const submittedCode =
          typeof msg.verificationCode === 'string'
            ? msg.verificationCode.replace(/\D/g, '').slice(0, 6)
            : '';

        if (
          submittedCode.length !== 6 ||
          !safeTokenEqual(hashVerificationCode(submittedCode), pending.verificationCodeHash)
        ) {
          pending.verificationAttempts += 1;
          if (pending.verificationAttempts >= 5) {
            host.pendingRequests.delete(requestId);
            remoteSessionByWs.delete(pending.clientWs);
            sendJson(pending.clientWs, {
              type: 'remote:denied',
              reason: 'Verification failed after too many incorrect codes.',
            });
            sendJson(host.ws, {
              type: 'host:verification_error',
              requestId,
              error: 'Request canceled after 5 incorrect verification code attempts.',
            });
            broadcastHostDirectory(host);
            return;
          }
          sendJson(host.ws, {
            type: 'host:verification_error',
            requestId,
            error: `Incorrect 6-digit verification code (${5 - pending.verificationAttempts} attempt(s) remaining).`,
          });
          return;
        }

        host.pendingRequests.delete(requestId);
        const grantedScope: AccessScope =
          msg.grantedScope === 'full-control' ? 'full-control' : 'cue-only';
        const sessionId = `dev-${crypto.randomBytes(8).toString('hex')}`;
        const sessionToken = crypto.randomBytes(24).toString('hex');

        const deviceRecord: ApprovedDeviceRecord = {
          sessionId,
          sessionToken,
          deviceName: pending.deviceName,
          platform: pending.platform,
          scope: grantedScope,
          approvedAt: Date.now(),
          clientWs: pending.clientWs,
        };
        host.approvedDevices.set(sessionId, deviceRecord);
        remoteSessionByWs.set(pending.clientWs, {
          host,
          sessionId,
          failedAttempts: 0,
        });

        sendJson(pending.clientWs, {
          type: 'remote:approved',
          sessionId,
          sessionToken,
          scope: grantedScope,
          hostName: host.hostName,
          snapshot: host.lastSnapshot,
        });
        broadcastHostDirectory(host);
        return;
      }

      // 4B. DESKTOP HOST GENERATE FRESH 6-DIGIT IN-APP VERIFICATION CODE
      if (type === 'host:resend_verification_code') {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        const requestId = typeof msg.requestId === 'string' ? msg.requestId : '';
        const pending = host.pendingRequests.get(requestId);
        if (!pending) return;

        const freshCode = generateSixDigitCode();
        pending.verificationCodeHash = hashVerificationCode(freshCode);
        pending.verificationExpiresAt = Date.now() + 5 * 60_000;
        pending.verificationAttempts = 0;
        pending.inAppCode = freshCode;
        broadcastHostDirectory(host);
        return;
      }

      // 5. DESKTOP HOST REVOKE AN APPROVED MOBILE DEVICE
      if (type === 'host:revoke_device') {
        const host = hostByWs.get(ws);
        if (!host || !safeTokenEqual(msg.hostToken, host.hostToken)) return;
        const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
        const device = host.approvedDevices.get(sessionId);
        if (!device) return;

        host.approvedDevices.delete(sessionId);
        host.revokedTokens.add(device.sessionToken);
        if (device.clientWs) {
          remoteSessionByWs.delete(device.clientWs);
          sendJson(device.clientWs, {
            type: 'remote:revoked',
            reason: 'Remote access was revoked from the local MIDI Director machine.',
          });
        }
        broadcastHostDirectory(host);
        return;
      }

      // 6. MOBILE CLIENT REQUEST PERMISSION TO CONTROL LOCAL MACHINE
      if (type === 'remote:request_access') {
        const existingTracker = remoteSessionByWs.get(ws);
        const failedAttempts = existingTracker?.failedAttempts ?? 0;
        if (failedAttempts >= 8) {
          sendJson(ws, {
            type: 'remote:error',
            error: 'Too many invalid pairing attempts. Reopen the app to try again.',
          });
          return;
        }

        const code = normalizePairingCode(
          typeof msg.pairingCode === 'string' ? msg.pairingCode : ''
        );
        const host = hostsByCode.get(code);
        if (!host) {
          remoteSessionByWs.set(ws, {
            host: existingTracker?.host as HostRecord,
            failedAttempts: failedAttempts + 1,
          });
          sendJson(ws, {
            type: 'remote:error',
            error: 'No active local MIDI Director console found for that pairing code.',
          });
          return;
        }

        const platform: DevicePlatform =
          msg.platform === 'iOS' ||
          msg.platform === 'iPadOS' ||
          msg.platform === 'Android'
            ? msg.platform
            : 'Web';
        const requestedScope: AccessScope =
          msg.requestedScope === 'full-control' ? 'full-control' : 'cue-only';
        const deviceName = sanitizeLabel(msg.deviceName, `${platform} Mobile Remote`, 40);

        if (existingTracker?.pendingRequestId && existingTracker.host) {
          existingTracker.host.pendingRequests.delete(existingTracker.pendingRequestId);
        }

        const requestId = `req-${crypto.randomBytes(10).toString('hex')}`;
        const verificationCode = generateSixDigitCode();
        const targetEmail = host.ownerEmail || '';
        const pendingRecord: PendingRequestRecord = {
          requestId,
          deviceName,
          platform,
          requestedScope,
          requestedAt: Date.now(),
          targetEmail,
          verificationCodeHash: hashVerificationCode(verificationCode),
          verificationExpiresAt: Date.now() + 5 * 60_000,
          verificationAttempts: 0,
          inAppCode: verificationCode,
          clientWs: ws,
        };
        host.pendingRequests.set(requestId, pendingRecord);
        remoteSessionByWs.set(ws, {
          host,
          pendingRequestId: requestId,
          failedAttempts: 0,
        });

        sendJson(ws, {
          type: 'remote:awaiting_approval',
          requestId,
          hostName: host.hostName,
          pairingCode: host.pairingCode,
        });

        sendJson(host.ws, {
          type: 'host:permission_request',
          request: serializePendingForHost(pendingRecord),
        });
        broadcastHostDirectory(host);
        return;
      }

      // 6B. SILENT AUTO-RECONNECT SESSION RESUME (phone wake from sleep / Wi-Fi AP handoff)
      if (type === 'remote:resume_session') {
        const token = typeof msg.sessionToken === 'string' ? msg.sessionToken : '';
        if (!token) {
          sendJson(ws, { type: 'remote:resume_failed' });
          return;
        }
        const rawCode = typeof msg.pairingCode === 'string' ? normalizePairingCode(msg.pairingCode) : '';
        const candidateHosts: HostRecord[] = [];
        if (rawCode && hostsByCode.has(rawCode)) {
          candidateHosts.push(hostsByCode.get(rawCode)!);
        } else {
          candidateHosts.push(...hostsByCode.values());
        }

        for (const host of candidateHosts) {
          pruneExpiredDevices(host);
          if (host.revokedTokens.has(token)) {
            sendJson(ws, {
              type: 'remote:revoked',
              reason: 'Remote access was revoked from the local MIDI Director machine.',
            });
            return;
          }
          for (const device of host.approvedDevices.values()) {
            if (safeTokenEqual(token, device.sessionToken)) {
              if (device.clientWs && device.clientWs !== ws) {
                remoteSessionByWs.delete(device.clientWs);
              }
              device.clientWs = ws;
              device.disconnectedAt = undefined;
              remoteSessionByWs.set(ws, {
                host,
                sessionId: device.sessionId,
                failedAttempts: 0,
              });
              sendJson(ws, {
                type: 'remote:approved',
                sessionId: device.sessionId,
                sessionToken: device.sessionToken,
                scope: device.scope,
                hostName: host.hostName,
                snapshot: host.lastSnapshot,
                resumed: true,
              });
              broadcastHostDirectory(host);
              return;
            }
          }
        }

        sendJson(ws, { type: 'remote:resume_failed' });
        return;
      }

      // 7. APPROVED MOBILE CLIENT SENDS REMOTE COMMAND TO LOCAL MACHINE
      if (type === 'remote:command') {
        const tracker = remoteSessionByWs.get(ws);
        if (!tracker?.host || !tracker.sessionId) {
          sendJson(ws, {
            type: 'remote:error',
            error: 'Not paired. Request permission from the local booth PC first.',
          });
          return;
        }
        const device = tracker.host.approvedDevices.get(tracker.sessionId);
        if (!device || !safeTokenEqual(msg.sessionToken, device.sessionToken)) {
          sendJson(ws, {
            type: 'remote:revoked',
            reason: 'Session expired or not authorized.',
          });
          return;
        }

        const command = msg.command as Record<string, unknown> | undefined;
        const action = typeof command?.action === 'string' ? command.action : '';
        if (!ALL_REMOTE_ACTIONS.has(action)) {
          sendJson(ws, { type: 'remote:error', error: 'Unsupported remote action.' });
          return;
        }
        if (device.scope === 'cue-only' && !CUE_ONLY_ACTIONS.has(action)) {
          sendJson(ws, {
            type: 'remote:error',
            error: 'This action requires Full Control permission from the local PC.',
          });
          return;
        }

        device.lastCommandAt = Date.now();
        sendJson(tracker.host.ws, {
          type: 'host:remote_command',
          sessionId: device.sessionId,
          deviceName: device.deviceName,
          command,
        });
        broadcastHostDirectory(tracker.host);
      }
    });

    ws.on('close', () => {
      const host = hostByWs.get(ws);
      if (host) {
        hostsByCode.delete(host.pairingCode);
        hostByWs.delete(ws);
        for (const pending of host.pendingRequests.values()) {
          remoteSessionByWs.delete(pending.clientWs);
          sendJson(pending.clientWs, {
            type: 'remote:host_offline',
            reason: 'Local booth PC went offline.',
          });
        }
        for (const device of host.approvedDevices.values()) {
          if (device.clientWs) {
            remoteSessionByWs.delete(device.clientWs);
            sendJson(device.clientWs, {
              type: 'remote:host_offline',
              reason: 'Local booth PC closed MIDI Director.',
            });
          }
        }
        return;
      }

      const tracker = remoteSessionByWs.get(ws);
      if (tracker) {
        remoteSessionByWs.delete(ws);
        if (tracker.host) {
          let changed = false;
          if (tracker.pendingRequestId && tracker.host.pendingRequests.delete(tracker.pendingRequestId)) {
            changed = true;
          }
          if (tracker.sessionId) {
            const dev = tracker.host.approvedDevices.get(tracker.sessionId);
            // Keep approved device record resumable when phone sleeps or switches Wi-Fi APs
            if (dev && dev.clientWs === ws) {
              dev.clientWs = null;
              dev.disconnectedAt = Date.now();
              changed = true;
            }
          }
          if (changed) broadcastHostDirectory(tracker.host);
        }
      }
    });
  });
}
