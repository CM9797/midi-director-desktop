import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApprovedRemoteDevice,
  HostStateSnapshot,
  PendingPermissionRequest,
  RemoteAccessScope,
  RemoteCommandPayload,
  RemoteDevicePlatform,
} from '../types/midi';

export function getWsBaseDisplay(): string {
  if (typeof window === 'undefined') return 'ws://localhost:3000';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}`;
}

function getWsRemoteUrl(): string {
  return `${getWsBaseDisplay()}/ws/remote`;
}

export function detectMobilePlatform(): RemoteDevicePlatform {
  if (typeof navigator === 'undefined') return 'Web';
  const ua = navigator.userAgent;
  if (/iPad|Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) return 'iPadOS';
  if (/iPhone|iPod/i.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  return 'Web';
}

export function getDefaultDeviceName(platform: RemoteDevicePlatform): string {
  if (platform === 'iOS') return 'iPhone Booth Remote';
  if (platform === 'iPadOS') return 'iPad Stage Remote';
  if (platform === 'Android') return 'Android Booth Remote';
  return 'Mobile Remote';
}

/**
 * DESKTOP HOST BRIDGE
 * Registers the local MIDI Director machine with /ws/remote, emits a pairing code,
 * surfaces live incoming permission requests, enforces approve/deny/revoke, and
 * forwards validated remote commands to the local routing engine.
 */
export function useRemoteHostBridge(options: {
  enabled: boolean;
  hostName: string;
  ownerEmail: string;
  snapshot: HostStateSnapshot;
  onRemoteCommand: (deviceName: string, command: RemoteCommandPayload) => void;
  onIncomingRequest?: (req: PendingPermissionRequest) => void;
}) {
  const { enabled, hostName, ownerEmail, snapshot, onRemoteCommand, onIncomingRequest } = options;
  const [connected, setConnected] = useState(false);
  const [pairingCode, setPairingCode] = useState<string>('');
  const [pendingRequests, setPendingRequests] = useState<PendingPermissionRequest[]>([]);
  const [approvedDevices, setApprovedDevices] = useState<ApprovedRemoteDevice[]>([]);
  const [verificationError, setVerificationError] = useState<string>('');

  const wsRef = useRef<WebSocket | null>(null);
  const hostTokenRef = useRef<string>('');
  const snapshotRef = useRef<HostStateSnapshot>(snapshot);
  snapshotRef.current = snapshot;
  const onCommandRef = useRef(onRemoteCommand);
  onCommandRef.current = onRemoteCommand;
  const onIncomingRef = useRef(onIncomingRequest);
  onIncomingRef.current = onIncomingRequest;

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (cancelled) return;
      const ws = new WebSocket(getWsRemoteUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        setConnected(true);
        ws.send(
          JSON.stringify({
            type: 'host:register',
            hostName,
            ownerEmail,
            snapshot: snapshotRef.current,
          })
        );
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data));
          if (msg.type === 'host:registered') {
            hostTokenRef.current = msg.hostToken || '';
            setPairingCode(msg.pairingCode || '');
          } else if (msg.type === 'host:directory') {
            if (msg.pairingCode) setPairingCode(msg.pairingCode);
            const nextPending = Array.isArray(msg.pendingRequests) ? msg.pendingRequests : [];
            setPendingRequests(nextPending);
            if (nextPending.length === 0) setVerificationError('');
            setApprovedDevices(Array.isArray(msg.approvedDevices) ? msg.approvedDevices : []);
          } else if (msg.type === 'host:permission_request' && msg.request) {
            setVerificationError('');
            onIncomingRef.current?.(msg.request as PendingPermissionRequest);
          } else if (msg.type === 'host:verification_error') {
            setVerificationError(
              typeof msg.error === 'string' ? msg.error : 'Invalid verification code.'
            );
          } else if (msg.type === 'host:remote_command' && msg.command) {
            onCommandRef.current(
              typeof msg.deviceName === 'string' ? msg.deviceName : 'Mobile Remote',
              msg.command as RemoteCommandPayload
            );
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setConnected(false);
        wsRef.current = null;
        if (!cancelled) {
          reconnectTimer = window.setTimeout(connect, 1000);
        }
      };

      ws.onerror = () => {
        // handled by onclose
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [enabled, hostName, ownerEmail]);

  // Push fresh state snapshot to approved mobile devices whenever state updates
  useEffect(() => {
    if (!connected || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    if (!hostTokenRef.current) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'host:sync_state',
        hostToken: hostTokenRef.current,
        hostName,
        snapshot,
      })
    );
  }, [connected, hostName, snapshot]);

  const approveRequest = useCallback(
    (requestId: string, grantedScope: RemoteAccessScope, verificationCode: string) => {
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
      setVerificationError('');
      wsRef.current.send(
        JSON.stringify({
          type: 'host:permission_decision',
          hostToken: hostTokenRef.current,
          requestId,
          approved: true,
          grantedScope,
          verificationCode,
        })
      );
    },
    []
  );

  const resendVerificationCode = useCallback((requestId: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    setVerificationError('');
    wsRef.current.send(
      JSON.stringify({
        type: 'host:resend_verification_code',
        hostToken: hostTokenRef.current,
        requestId,
      })
    );
  }, []);

  const denyRequest = useCallback((requestId: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    setVerificationError('');
    wsRef.current.send(
      JSON.stringify({
        type: 'host:permission_decision',
        hostToken: hostTokenRef.current,
        requestId,
        approved: false,
      })
    );
  }, []);

  const revokeDevice = useCallback((sessionId: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'host:revoke_device',
        hostToken: hostTokenRef.current,
        sessionId,
      })
    );
  }, []);

  const rotatePairingCode = useCallback(() => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'host:rotate_code',
        hostToken: hostTokenRef.current,
      })
    );
  }, []);

  return {
    connected,
    pairingCode,
    pendingRequests,
    approvedDevices,
    verificationError,
    clearVerificationError: () => setVerificationError(''),
    approveRequest,
    resendVerificationCode,
    denyRequest,
    revokeDevice,
    rotatePairingCode,
  };
}

export type RemoteClientStatus =
  | 'idle'
  | 'connecting'
  | 'reconnecting'
  | 'awaiting_approval'
  | 'approved'
  | 'denied'
  | 'revoked'
  | 'host_offline';

interface RemoteRequestParams {
  pairingCode: string;
  deviceName: string;
  platform: RemoteDevicePlatform;
  requestedScope: RemoteAccessScope;
}

/**
 * MOBILE REMOTE CLIENT BRIDGE
 * - 2-second WebSocket heartbeat ping/pong with silent stale-socket detection
 * - 1-second silent background auto-reconnect on phone sleep/wake or Wi-Fi AP roaming
 * - Resumes approved sessions transparently via remote:resume_session with zero popups
 */
export function useRemoteClientBridge() {
  const [status, setStatus] = useState<RemoteClientStatus>('idle');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [hostName, setHostName] = useState<string>('');
  const [grantedScope, setGrantedScope] = useState<RemoteAccessScope>('cue-only');
  const [remoteSnapshot, setRemoteSnapshot] = useState<HostStateSnapshot | null>(null);
  const [wsRttMs, setWsRttMs] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  // Held strictly in JS memory (never localStorage) for session security
  const sessionTokenRef = useRef<string>('');
  const lastParamsRef = useRef<RemoteRequestParams | null>(null);
  const manualDisconnectRef = useRef<boolean>(false);
  const lastPongAtRef = useRef<number>(0);
  const statusRef = useRef<RemoteClientStatus>('idle');
  statusRef.current = status;

  const stopPingLoop = useCallback(() => {
    if (pingTimerRef.current !== null) {
      window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
  }, []);

  const stopReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const openSocket = useCallback(
    (params: RemoteRequestParams, isReconnect: boolean) => {
      stopPingLoop();
      stopReconnectTimer();

      if (wsRef.current) {
        try {
          wsRef.current.onopen = null;
          wsRef.current.onmessage = null;
          wsRef.current.onerror = null;
          wsRef.current.onclose = null;
          wsRef.current.close();
        } catch {
          // ignore close errors
        }
        wsRef.current = null;
      }

      manualDisconnectRef.current = false;
      lastParamsRef.current = params;

      if (isReconnect) {
        setStatus('reconnecting');
        setStatusMessage('');
      } else {
        setWsRttMs(null);
        setStatus('connecting');
        setStatusMessage('Contacting local MIDI Director booth PC...');
      }

      let ws: WebSocket;
      try {
        ws = new WebSocket(getWsRemoteUrl());
      } catch {
        // Silent 1-second retry if network interface is transitioning
        if (!manualDisconnectRef.current && lastParamsRef.current) {
          setStatus('reconnecting');
          reconnectTimerRef.current = window.setTimeout(() => {
            if (!manualDisconnectRef.current && lastParamsRef.current) {
              openSocket(lastParamsRef.current, true);
            }
          }, 1000);
        }
        return;
      }
      wsRef.current = ws;

      const scheduleSilentReconnect = () => {
        stopPingLoop();
        if (manualDisconnectRef.current || !lastParamsRef.current) return;
        const currentStatus = statusRef.current;
        if (currentStatus === 'denied' || currentStatus === 'revoked') return;
        setStatus('reconnecting');
        setStatusMessage('');
        stopReconnectTimer();
        reconnectTimerRef.current = window.setTimeout(() => {
          if (!manualDisconnectRef.current && lastParamsRef.current) {
            openSocket(lastParamsRef.current, true);
          }
        }, 1000);
      };

      const sendPing = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const now = Date.now();
        // If no pong received for > 4.5s, silently force reconnect (phone slept or switched AP)
        if (lastPongAtRef.current > 0 && now - lastPongAtRef.current > 4500) {
          try {
            ws.close();
          } catch {
            // handled by onclose
          }
          return;
        }
        try {
          ws.send(JSON.stringify({ type: 'remote:ping', ts: performance.now() }));
        } catch {
          scheduleSilentReconnect();
        }
      };

      ws.onopen = () => {
        lastPongAtRef.current = Date.now();
        if (sessionTokenRef.current) {
          ws.send(
            JSON.stringify({
              type: 'remote:resume_session',
              pairingCode: params.pairingCode,
              sessionToken: sessionTokenRef.current,
            })
          );
        } else {
          ws.send(
            JSON.stringify({
              type: 'remote:request_access',
              pairingCode: params.pairingCode,
              deviceName: params.deviceName,
              platform: params.platform,
              requestedScope: params.requestedScope,
            })
          );
        }
        sendPing();
        // Aggressive 2-second WebSocket heartbeat
        pingTimerRef.current = window.setInterval(sendPing, 2000);
      };

      ws.onmessage = (evt) => {
        lastPongAtRef.current = Date.now();
        try {
          const msg = JSON.parse(String(evt.data));
          if (msg.type === 'remote:pong' && typeof msg.ts === 'number') {
            const rtt = Math.max(0.1, Number((performance.now() - msg.ts).toFixed(1)));
            setWsRttMs(rtt);
            return;
          }
          if (msg.type === 'remote:resume_failed') {
            // Host restarted or rotated session; silently re-request with saved params
            sessionTokenRef.current = '';
            if (ws.readyState === WebSocket.OPEN && lastParamsRef.current) {
              ws.send(
                JSON.stringify({
                  type: 'remote:request_access',
                  pairingCode: lastParamsRef.current.pairingCode,
                  deviceName: lastParamsRef.current.deviceName,
                  platform: lastParamsRef.current.platform,
                  requestedScope: lastParamsRef.current.requestedScope,
                })
              );
            }
            return;
          }
          if (msg.type === 'remote:awaiting_approval') {
            setHostName(msg.hostName || 'Local Booth PC');
            setStatus('awaiting_approval');
            setStatusMessage(
              `Permission request sent to "${msg.hostName || 'Local Booth PC'}". Approve on the desktop app to connect.`
            );
          } else if (msg.type === 'remote:approved') {
            sessionTokenRef.current = msg.sessionToken || sessionTokenRef.current;
            setHostName(msg.hostName || 'Local Booth PC');
            setGrantedScope(msg.scope === 'full-control' ? 'full-control' : 'cue-only');
            if (msg.snapshot) {
              setRemoteSnapshot(msg.snapshot as HostStateSnapshot);
            }
            setStatus('approved');
            setStatusMessage('');
            sendPing();
          } else if (msg.type === 'remote:state_update') {
            if (msg.snapshot) {
              setRemoteSnapshot(msg.snapshot as HostStateSnapshot);
            }
          } else if (msg.type === 'remote:denied') {
            manualDisconnectRef.current = true;
            lastParamsRef.current = null;
            stopPingLoop();
            stopReconnectTimer();
            sessionTokenRef.current = '';
            setStatus('denied');
            setStatusMessage(msg.reason || 'Permission was declined on the local machine.');
            ws.close();
          } else if (msg.type === 'remote:revoked') {
            manualDisconnectRef.current = true;
            lastParamsRef.current = null;
            stopPingLoop();
            stopReconnectTimer();
            sessionTokenRef.current = '';
            setStatus('revoked');
            setStatusMessage(msg.reason || 'Access was revoked by the local machine.');
            setRemoteSnapshot(null);
            ws.close();
          } else if (msg.type === 'remote:host_offline') {
            // Silently keep polling in background every 1s until booth PC comes back online
            scheduleSilentReconnect();
          } else if (msg.type === 'remote:error') {
            if (!sessionTokenRef.current && statusRef.current !== 'reconnecting') {
              setStatusMessage(msg.error || 'Remote connection error.');
              setStatus('idle');
            }
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        // Silent recovery handled by onclose -> 1-second auto-reconnect
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        stopPingLoop();
        if (manualDisconnectRef.current) return;
        const curr = statusRef.current;
        if (curr === 'denied' || curr === 'revoked' || curr === 'idle') return;
        scheduleSilentReconnect();
      };
    },
    [stopPingLoop, stopReconnectTimer]
  );

  const disconnect = useCallback(() => {
    manualDisconnectRef.current = true;
    stopPingLoop();
    stopReconnectTimer();
    sessionTokenRef.current = '';
    lastParamsRef.current = null;
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    setStatus('idle');
    setStatusMessage('');
    setRemoteSnapshot(null);
    setWsRttMs(null);
  }, [stopPingLoop, stopReconnectTimer]);

  // Wake-from-sleep & Wi-Fi handoff listeners: immediately verify or reconnect silently
  useEffect(() => {
    const handleWakeOrOnline = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (manualDisconnectRef.current || !lastParamsRef.current) return;
      const curr = statusRef.current;
      if (curr === 'idle' || curr === 'denied' || curr === 'revoked') return;

      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        openSocket(lastParamsRef.current, true);
      } else if (ws.readyState === WebSocket.OPEN) {
        // Send immediate ping to confirm Wi-Fi link survived sleep/roaming
        try {
          ws.send(JSON.stringify({ type: 'remote:ping', ts: performance.now() }));
        } catch {
          openSocket(lastParamsRef.current, true);
        }
      }
    };

    document.addEventListener('visibilitychange', handleWakeOrOnline);
    window.addEventListener('online', handleWakeOrOnline);
    window.addEventListener('focus', handleWakeOrOnline);

    return () => {
      document.removeEventListener('visibilitychange', handleWakeOrOnline);
      window.removeEventListener('online', handleWakeOrOnline);
      window.removeEventListener('focus', handleWakeOrOnline);
      manualDisconnectRef.current = true;
      stopPingLoop();
      stopReconnectTimer();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [openSocket, stopPingLoop, stopReconnectTimer]);

  const requestAccess = useCallback(
    (params: RemoteRequestParams) => {
      sessionTokenRef.current = '';
      openSocket(params, false);
    },
    [openSocket]
  );

  const sendCommand = useCallback((command: RemoteCommandPayload) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN || !sessionTokenRef.current) {
      return false;
    }
    wsRef.current.send(
      JSON.stringify({
        type: 'remote:command',
        sessionToken: sessionTokenRef.current,
        command,
      })
    );
    return true;
  }, []);

  return {
    status,
    statusMessage,
    hostName,
    grantedScope,
    remoteSnapshot,
    wsRttMs,
    wsEndpointUrl: getWsBaseDisplay(),
    requestAccess,
    sendCommand,
    disconnect,
  };
}
