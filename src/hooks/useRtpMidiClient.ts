import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getWsBaseDisplay } from './useRemoteBridge';

export interface MobileRtpParticipant {
  peerId: string;
  name: string;
  host: string;
  port: number;
  status: 'inviting' | 'connected' | 'disconnected';
  rttMs: number | null;
  txPackets: number;
  rxPackets: number;
  connectedAt: number;
  isLocalBoothHost?: boolean;
}

export interface MobileRtpSession {
  id: string;
  name: string;
  port: number;
  enabled: boolean;
  bound: boolean;
  txPackets: number;
  rxPackets: number;
  rttMs: number | null;
  participants: MobileRtpParticipant[];
}

export interface MobileRtpPeer {
  id: string;
  name: string;
  host: string;
  port: number;
  discovered: boolean;
  isLocalBoothHost?: boolean;
}

export interface MobileRtpPacketLog {
  id: string;
  sessionId: string;
  sessionName: string;
  peerName: string;
  direction: 'TX' | 'RX';
  bytes: number[];
  summary: string;
  latencyMs: number;
  timestamp: number;
}

const STORAGE_SESSIONS_KEY = 'midi-director-rtpmidi-sessions-v2';
const STORAGE_PEERS_KEY = 'midi-director-rtpmidi-peers-v2';
const STORAGE_ACTIVE_LINKS_KEY = 'midi-director-rtpmidi-links-v2';
const STORAGE_SUPPRESSED_PEERS_KEY = 'midi-director-rtpmidi-suppressed-peers-v1';

interface SavedSessionPref {
  id: string;
  name: string;
  port: number;
  enabled: boolean;
}

interface SavedPeerPref {
  name: string;
  host: string;
  port: number;
}

interface SavedActiveLink {
  sessionId: string;
  peerId: string;
  peerKey?: string;
}

function makePeerKey(host: string, port: number): string {
  return `${host.trim().toLowerCase()}:${port}`;
}

function loadSuppressedPeerKeys(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_SUPPRESSED_PEERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((k): k is string => typeof k === 'string' && k.includes(':'))
      : [];
  } catch {
    return [];
  }
}

function loadSavedPeers(): SavedPeerPref[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_PEERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadSavedActiveLinks(): SavedActiveLink[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_ACTIVE_LINKS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadFallbackSessions(): MobileRtpSession[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SavedSessionPref[];
    if (Array.isArray(parsed)) {
      return parsed.map((s) => ({
        ...s,
        bound: true,
        txPackets: 0,
        rxPackets: 0,
        rttMs: null,
        participants: [],
      }));
    }
  } catch {
    // start empty
  }
  return [];
}

export type RtpBridgeStatus = 'connected' | 'reconnecting' | 'standalone';

/**
 * Mobile RTP-MIDI (AppleMIDI / RFC 6295) Session Manager Client Hook
 * - Starts 100% blank (0 preloaded sessions, 0 sample peers)
 * - 2-second heartbeat + aggressive 1-second silent background auto-reconnect on phone wake / Wi-Fi roaming
 * - Automatically re-invites previously connected user-created RTP-MIDI peers on reconnect
 */
export function useRtpMidiClient() {
  const [bridgeStatus, setBridgeStatus] = useState<RtpBridgeStatus>('reconnecting');
  const [wsRttMs, setWsRttMs] = useState<number | null>(null);
  const [sessions, setSessions] = useState<MobileRtpSession[]>(loadFallbackSessions);
  const [selectedSessionId, setSelectedSessionId] = useState<string>(() => {
    const initial = loadFallbackSessions();
    return initial[0]?.id || '';
  });
  const [directoryPeers, setDirectoryPeers] = useState<MobileRtpPeer[]>(() => {
    const saved = loadSavedPeers();
    return saved.map((p, idx) => ({
      id: `peer-saved-${idx}-${p.host}-${p.port}`,
      name: p.name,
      host: p.host,
      port: p.port,
      discovered: false,
    }));
  });
  const [boothLanHost, setBoothLanHost] = useState<{
    name: string;
    host: string;
    port: number;
  } | null>(null);
  const [packetLogs, setPacketLogs] = useState<MobileRtpPacketLog[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const pingTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const lastPongAtRef = useRef<number>(0);
  const desiredLinksRef = useRef<SavedActiveLink[]>(loadSavedActiveLinks());
  const savedPeersRef = useRef<SavedPeerPref[]>(loadSavedPeers());
  const suppressedPeersRef = useRef<Set<string>>(new Set(loadSuppressedPeerKeys()));

  const persistSuppressedPeers = useCallback((keys: Set<string>) => {
    suppressedPeersRef.current = keys;
    try {
      localStorage.setItem(STORAGE_SUPPRESSED_PEERS_KEY, JSON.stringify(Array.from(keys)));
    } catch {
      // ignore
    }
  }, []);

  const persistDesiredLinks = useCallback((links: SavedActiveLink[]) => {
    desiredLinksRef.current = links;
    try {
      localStorage.setItem(STORAGE_ACTIVE_LINKS_KEY, JSON.stringify(links));
    } catch {
      // ignore storage errors
    }
  }, []);

  const persistSavedPeers = useCallback((peers: SavedPeerPref[]) => {
    savedPeersRef.current = peers;
    try {
      localStorage.setItem(STORAGE_PEERS_KEY, JSON.stringify(peers));
    } catch {
      // ignore
    }
  }, []);

  const sendWs = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }, []);

  useEffect(() => {
    let cancelled = false;

    const clearTimers = () => {
      if (pingTimerRef.current !== null) {
        window.clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };

    const connect = () => {
      if (cancelled) return;
      clearTimers();

      if (wsRef.current) {
        try {
          wsRef.current.onopen = null;
          wsRef.current.onmessage = null;
          wsRef.current.onclose = null;
          wsRef.current.onerror = null;
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }

      let ws: WebSocket;
      try {
        ws = new WebSocket(`${getWsBaseDisplay()}/ws/rtpmidi`);
      } catch {
        setBridgeStatus('reconnecting');
        reconnectTimerRef.current = window.setTimeout(connect, 1000);
        return;
      }

      wsRef.current = ws;

      const sendPing = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const now = Date.now();
        if (lastPongAtRef.current > 0 && now - lastPongAtRef.current > 4500) {
          try {
            ws.close();
          } catch {
            // handled by onclose
          }
          return;
        }
        try {
          ws.send(JSON.stringify({ type: 'rtpmidi:ping', ts: performance.now() }));
        } catch {
          // handled by onclose
        }
      };

      ws.onopen = () => {
        if (cancelled) {
          ws.close();
          return;
        }
        lastPongAtRef.current = Date.now();
        setBridgeStatus('connected');

        // Inform backend about deleted/suppressed peers so they never auto-reconnect
        for (const key of suppressedPeersRef.current) {
          const lastColon = key.lastIndexOf(':');
          if (lastColon > 0) {
            const host = key.slice(0, lastColon);
            const port = Number(key.slice(lastColon + 1)) || 5004;
            ws.send(
              JSON.stringify({
                type: 'rtpmidi:remove_peer',
                peerId: `suppressed-${key}`,
                host,
                port,
              })
            );
          }
        }

        // Re-sync any non-deleted user-saved manual peers & restore active links
        for (const p of savedPeersRef.current) {
          if (suppressedPeersRef.current.has(makePeerKey(p.host, p.port))) continue;
          ws.send(
            JSON.stringify({
              type: 'rtpmidi:add_peer',
              name: p.name,
              host: p.host,
              port: p.port,
            })
          );
        }

        ws.send(JSON.stringify({ type: 'rtpmidi:get_state' }));

        for (const link of desiredLinksRef.current) {
          if (link.peerKey && suppressedPeersRef.current.has(link.peerKey)) continue;
          ws.send(
            JSON.stringify({
              type: 'rtpmidi:connect_peer',
              sessionId: link.sessionId,
              peerId: link.peerId,
            })
          );
        }

        sendPing();
        pingTimerRef.current = window.setInterval(sendPing, 2000);
      };

      ws.onmessage = (evt) => {
        lastPongAtRef.current = Date.now();
        try {
          const msg = JSON.parse(String(evt.data));
          if (msg.type === 'rtpmidi:pong' && typeof msg.ts === 'number') {
            const rtt = Math.max(0.2, Number((performance.now() - msg.ts).toFixed(1)));
            setWsRttMs(rtt);
            return;
          }
          if (msg.type === 'rtpmidi:state' && msg.state) {
            const incomingSessions = Array.isArray(msg.state.sessions)
              ? (msg.state.sessions as MobileRtpSession[])
              : [];
            const incomingPeers = Array.isArray(msg.state.directoryPeers)
              ? (msg.state.directoryPeers as MobileRtpPeer[])
              : [];

            setSessions(incomingSessions);
            setSelectedSessionId((curr) =>
              incomingSessions.length === 0
                ? ''
                : incomingSessions.some((s) => s.id === curr)
                ? curr
                : incomingSessions[0].id
            );
            try {
              localStorage.setItem(
                STORAGE_SESSIONS_KEY,
                JSON.stringify(
                  incomingSessions.map((s) => ({
                    id: s.id,
                    name: s.name,
                    port: s.port,
                    enabled: s.enabled,
                  }))
                )
              );
            } catch {
              // ignore
            }
            setDirectoryPeers(incomingPeers);
            setBoothLanHost(msg.state.boothLanHost || null);
          } else if (msg.type === 'rtpmidi:packet' && msg.packet) {
            const pkt = msg.packet as MobileRtpPacketLog;
            setPacketLogs((prev) => [pkt, ...prev].slice(0, 80));
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        // silent recovery handled by onclose
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        clearTimers();
        if (cancelled) return;
        setBridgeStatus('reconnecting');
        // Aggressive 1-second silent background auto-reconnect
        reconnectTimerRef.current = window.setTimeout(connect, 1000);
      };
    };

    connect();

    // Instant wake-from-sleep / Wi-Fi AP roam recovery
    const handleWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const ws = wsRef.current;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        connect();
      } else if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'rtpmidi:ping', ts: performance.now() }));
        } catch {
          connect();
        }
      }
    };

    document.addEventListener('visibilitychange', handleWake);
    window.addEventListener('online', handleWake);
    window.addEventListener('focus', handleWake);

    return () => {
      cancelled = true;
      clearTimers();
      document.removeEventListener('visibilitychange', handleWake);
      window.removeEventListener('online', handleWake);
      window.removeEventListener('focus', handleWake);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, []);

  const selectedSession = useMemo(
    () => sessions.find((s) => s.id === selectedSessionId) || sessions[0],
    [selectedSessionId, sessions]
  );

  const createSession = useCallback(
    (name: string, port = 5004) => {
      const cleanName = name.trim() || `Mobile Session ${sessions.length + 1}`;
      const safePort = Math.max(1024, Math.min(65530, Number(port) || 5004));
      if (!sendWs({ type: 'rtpmidi:create_session', name: cleanName, port: safePort })) {
        const localId = `rtp-local-${Date.now().toString(36)}`;
        setSessions((prev) => [
          ...prev,
          {
            id: localId,
            name: cleanName,
            port: safePort,
            enabled: true,
            bound: false,
            txPackets: 0,
            rxPackets: 0,
            rttMs: null,
            participants: [],
          },
        ]);
        setSelectedSessionId(localId);
      }
    },
    [sendWs, sessions.length]
  );

  const updateSession = useCallback(
    (id: string, patch: { name?: string; port?: number; enabled?: boolean }) => {
      setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
      sendWs({ type: 'rtpmidi:update_session', id, ...patch });
    },
    [sendWs]
  );

  const deleteSession = useCallback(
    (id: string) => {
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== id);
        try {
          localStorage.setItem(
            STORAGE_SESSIONS_KEY,
            JSON.stringify(
              next.map((s) => ({ id: s.id, name: s.name, port: s.port, enabled: s.enabled }))
            )
          );
        } catch {
          // ignore
        }
        return next;
      });
      persistDesiredLinks(desiredLinksRef.current.filter((l) => l.sessionId !== id));
      sendWs({ type: 'rtpmidi:delete_session', id });
    },
    [persistDesiredLinks, sendWs]
  );

  const addPeer = useCallback(
    (name: string, host: string, port = 5004) => {
      const cleanHost = host.trim();
      if (!cleanHost) return;
      const safePort = Math.max(1024, Math.min(65534, Number(port) || 5004));
      const cleanName = name.trim() || `rtpMIDI ${cleanHost}`;
      const peerKey = makePeerKey(cleanHost, safePort);
      if (suppressedPeersRef.current.has(peerKey)) {
        const nextSuppressed = new Set(suppressedPeersRef.current);
        nextSuppressed.delete(peerKey);
        persistSuppressedPeers(nextSuppressed);
      }
      const nextSaved = [
        ...savedPeersRef.current.filter((p) => !(p.host === cleanHost && p.port === safePort)),
        { name: cleanName, host: cleanHost, port: safePort },
      ];
      persistSavedPeers(nextSaved);

      if (!sendWs({ type: 'rtpmidi:add_peer', name: cleanName, host: cleanHost, port: safePort })) {
        setDirectoryPeers((prev) => [
          ...prev,
          {
            id: `peer-local-${Date.now().toString(36)}`,
            name: cleanName,
            host: cleanHost,
            port: safePort,
            discovered: false,
          },
        ]);
      }
    },
    [persistSavedPeers, persistSuppressedPeers, sendWs]
  );

  const removePeer = useCallback(
    (peer: MobileRtpPeer) => {
      const peerKey = makePeerKey(peer.host, peer.port);
      const nextSuppressed = new Set(suppressedPeersRef.current);
      nextSuppressed.add(peerKey);
      persistSuppressedPeers(nextSuppressed);

      const nextSaved = savedPeersRef.current.filter(
        (p) => !(p.host === peer.host && p.port === peer.port)
      );
      persistSavedPeers(nextSaved);
      persistDesiredLinks(
        desiredLinksRef.current.filter((l) => l.peerId !== peer.id && l.peerKey !== peerKey)
      );
      setDirectoryPeers((prev) => prev.filter((p) => p.id !== peer.id));
      sendWs({
        type: 'rtpmidi:remove_peer',
        peerId: peer.id,
        host: peer.host,
        port: peer.port,
      });
    },
    [persistDesiredLinks, persistSavedPeers, persistSuppressedPeers, sendWs]
  );

  const connectPeer = useCallback(
    (peerId: string, sessionId = selectedSession?.id || '') => {
      if (!sessionId) return;
      const peerObj = directoryPeers.find((p) => p.id === peerId);
      const peerKey = peerObj ? makePeerKey(peerObj.host, peerObj.port) : undefined;
      if (peerKey && suppressedPeersRef.current.has(peerKey)) {
        const nextSuppressed = new Set(suppressedPeersRef.current);
        nextSuppressed.delete(peerKey);
        persistSuppressedPeers(nextSuppressed);
      }
      const nextLinks = [
        ...desiredLinksRef.current.filter(
          (l) => !(l.sessionId === sessionId && l.peerId === peerId)
        ),
        { sessionId, peerId, peerKey },
      ];
      persistDesiredLinks(nextLinks);
      sendWs({ type: 'rtpmidi:connect_peer', sessionId, peerId });
    },
    [directoryPeers, persistDesiredLinks, persistSuppressedPeers, selectedSession?.id, sendWs]
  );

  const disconnectPeer = useCallback(
    (peerId: string, sessionId = selectedSession?.id || '') => {
      if (!sessionId) return;
      persistDesiredLinks(
        desiredLinksRef.current.filter((l) => !(l.sessionId === sessionId && l.peerId === peerId))
      );
      sendWs({ type: 'rtpmidi:disconnect_peer', sessionId, peerId });
    },
    [persistDesiredLinks, selectedSession?.id, sendWs]
  );

  const sendRtpMidi = useCallback(
    (bytes: number[], summary?: string, sessionId = selectedSession?.id || '') => {
      const sentOverWs = sessionId
        ? sendWs({
            type: 'rtpmidi:send_midi',
            sessionId,
            bytes,
            summary,
          })
        : false;
      if (!sentOverWs) {
        // Record locally in Monitor even when operating offline/standalone
        setPacketLogs((prev) =>
          [
            {
              id: `rtp-local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              sessionId: sessionId || 'local',
              sessionName: selectedSession?.name || 'Local Pad',
              peerName: 'Local WebMIDI / BLE',
              direction: 'TX' as const,
              bytes,
              summary: summary || 'MIDI Cue',
              latencyMs: 0.4,
              timestamp: Date.now(),
            },
            ...prev,
          ].slice(0, 80)
        );
      }
      return sentOverWs;
    },
    [selectedSession?.id, selectedSession?.name, sendWs]
  );

  const clearPacketLogs = useCallback(() => setPacketLogs([]), []);

  const totals = useMemo(() => {
    const activeParticipants = sessions.reduce(
      (sum, s) => sum + s.participants.filter((p) => p.status === 'connected').length,
      0
    );
    const txPackets = sessions.reduce((sum, s) => sum + s.txPackets, 0);
    const rxPackets = sessions.reduce((sum, s) => sum + s.rxPackets, 0);
    const measuredRtt =
      selectedSession?.rttMs ??
      sessions.find((s) => s.rttMs !== null)?.rttMs ??
      wsRttMs;
    return { activeParticipants, txPackets, rxPackets, measuredRtt };
  }, [selectedSession?.rttMs, sessions, wsRttMs]);

  return {
    bridgeStatus,
    wsRttMs,
    sessions,
    selectedSession,
    selectedSessionId,
    setSelectedSessionId,
    directoryPeers,
    boothLanHost,
    packetLogs,
    totals,
    createSession,
    updateSession,
    deleteSession,
    addPeer,
    removePeer,
    connectPeer,
    disconnectPeer,
    sendRtpMidi,
    clearPacketLogs,
  };
}
