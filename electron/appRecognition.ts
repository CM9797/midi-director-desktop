/**
 * Smart Windows Booth Application Detector (Electron Main Process)
 * Detects common church, theater, and live-production apps currently running on Windows
 * (QLC+, WorshipTools Presenter, ProPresenter, OBS Studio, FL Studio, Ableton Live, etc.)
 * using safe execFile('tasklist') with zero shell interpolation.
 */
import { execFile } from 'child_process';

export interface MainDetectedApp {
  appId:
    | 'qlc-plus'
    | 'worshiptools-presenter'
    | 'worshiptools-prime'
    | 'propresenter'
    | 'obs-studio'
    | 'fl-studio'
    | 'ableton-live'
    | 'qlab'
    | 'lighting-console'
    | 'audio-mixer'
    | 'video-switcher'
    | 'virtual-cable';
  displayName: string;
  shortBadge: string;
  category: 'lighting' | 'slides' | 'tracks' | 'video' | 'audio' | 'utility';
  processName: string;
  running: boolean;
}

const APP_PROCESS_CATALOG: {
  appId: MainDetectedApp['appId'];
  displayName: string;
  shortBadge: string;
  category: MainDetectedApp['category'];
  matchers: string[];
}[] = [
  {
    appId: 'qlc-plus',
    displayName: 'QLC+ Lighting',
    shortBadge: 'QLC+',
    category: 'lighting',
    matchers: ['qlcplus', 'qlcplus-qml'],
  },
  {
    appId: 'worshiptools-presenter',
    displayName: 'WorshipTools Presenter',
    shortBadge: 'Presenter',
    category: 'slides',
    matchers: ['presenter.exe', 'worshiptools presenter', 'wtpresenter'],
  },
  {
    appId: 'worshiptools-prime',
    displayName: 'Prime by WorshipTools',
    shortBadge: 'Prime',
    category: 'tracks',
    matchers: ['prime.exe', 'loopcommunity'],
  },
  {
    appId: 'propresenter',
    displayName: 'ProPresenter',
    shortBadge: 'ProPresenter',
    category: 'slides',
    matchers: ['propresenter'],
  },
  {
    appId: 'obs-studio',
    displayName: 'OBS Studio',
    shortBadge: 'OBS',
    category: 'video',
    matchers: ['obs64', 'obs32', 'obs.exe'],
  },
  {
    appId: 'fl-studio',
    displayName: 'FL Studio',
    shortBadge: 'FL Studio',
    category: 'tracks',
    matchers: ['fl64', 'flstudio', 'fl.exe'],
  },
  {
    appId: 'ableton-live',
    displayName: 'Ableton Live',
    shortBadge: 'Ableton',
    category: 'tracks',
    matchers: ['ableton live'],
  },
  {
    appId: 'qlab',
    displayName: 'QLab / Show Control',
    shortBadge: 'Show Control',
    category: 'tracks',
    matchers: ['qlab', 'showcockpit', 'scs.exe'],
  },
  {
    appId: 'lighting-console',
    displayName: 'Lighting Console',
    shortBadge: 'Lights',
    category: 'lighting',
    matchers: ['onyx.exe', 'magicq', 'chamsys', 'gma3', 'lightkey'],
  },
  {
    appId: 'audio-mixer',
    displayName: 'Audio Mixer App',
    shortBadge: 'Audio',
    category: 'audio',
    matchers: ['x32-edit', 'm32-edit', 'wing-edit', 'sq-mixpad'],
  },
  {
    appId: 'video-switcher',
    displayName: 'Video Switcher',
    shortBadge: 'Video',
    category: 'video',
    matchers: ['vmix64', 'vmix.exe', 'atem'],
  },
  {
    appId: 'virtual-cable',
    displayName: 'loopMIDI Virtual Cable',
    shortBadge: 'loopMIDI',
    category: 'utility',
    matchers: ['loopmidi', 'rtpmidi'],
  },
];

let cachedApps: MainDetectedApp[] = [];
let lastScanAt = 0;

function listRunningProcessNames(): Promise<string[]> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile(
        'tasklist',
        ['/FO', 'CSV', '/NH'],
        { timeout: 2500, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            resolve([]);
            return;
          }
          const names: string[] = [];
          for (const line of stdout.split(/\r?\n/)) {
            const match = /^"([^"]+)"/.exec(line.trim());
            if (match && match[1]) {
              names.push(match[1].toLowerCase());
            }
          }
          resolve(names);
        }
      );
      return;
    }

    // macOS / Linux non-blocking process inspection
    execFile(
      'ps',
      ['-A', '-o', 'comm='],
      { timeout: 2000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve([]);
          return;
        }
        resolve(
          stdout
            .split(/\r?\n/)
            .map((l) => l.trim().toLowerCase())
            .filter(Boolean)
        );
      }
    );
  });
}

export async function detectRunningBoothApps(force = false): Promise<MainDetectedApp[]> {
  const now = Date.now();
  if (!force && now - lastScanAt < 5000) {
    return cachedApps;
  }
  lastScanAt = now;

  try {
    const runningNames = await listRunningProcessNames();
    const detected: MainDetectedApp[] = [];

    for (const entry of APP_PROCESS_CATALOG) {
      const hit = runningNames.find((proc) =>
        entry.matchers.some((m) => proc.includes(m))
      );
      if (hit) {
        detected.push({
          appId: entry.appId,
          displayName: entry.displayName,
          shortBadge: entry.shortBadge,
          category: entry.category,
          processName: hit,
          running: true,
        });
      }
    }

    cachedApps = detected;
    return detected;
  } catch {
    return cachedApps;
  }
}

export function getCachedRunningBoothApps(): MainDetectedApp[] {
  return cachedApps;
}
