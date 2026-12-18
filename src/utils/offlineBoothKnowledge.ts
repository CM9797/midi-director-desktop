/**
 * Built-In Offline Booth Knowledge Responder for MIDI Director
 *
 * Used automatically whenever:
 *  - No Gemini API key has been entered yet in %APPDATA%/MidiDirector/settings.json
 *  - The church/theater booth PC is offline (no internet during a live service)
 *  - The Gemini API is temporarily unreachable or rate-limited
 *
 * Reads the live active booth setup (`boothContext`) so answers stay relevant
 * to the operator's currently connected devices and routes.
 */

export interface AssistantBoothContext {
  profileName?: string;
  portsCount?: number;
  activeRoutesCount?: number;
  portSummary?: string[];
  routeSummary?: string[];
}

export interface OfflineBoothReply {
  answer: string;
  matchedTopic: string;
}

function summarizeLiveBooth(ctx?: AssistantBoothContext): string {
  if (!ctx) return '';
  const profile = ctx.profileName || 'Current Profile';
  const portsCount = ctx.portsCount ?? ctx.portSummary?.length ?? 0;
  const routesCount = ctx.activeRoutesCount ?? ctx.routeSummary?.length ?? 0;
  const portsPreview =
    ctx.portSummary && ctx.portSummary.length > 0
      ? ctx.portSummary.slice(0, 6).join(', ') + (ctx.portSummary.length > 6 ? ', ...' : '')
      : 'None detected yet';
  const routesPreview =
    ctx.routeSummary && ctx.routeSummary.length > 0
      ? ctx.routeSummary.slice(0, 5).join(' | ')
      : 'No active routes yet';

  return `Active Booth Snapshot ("${profile}"):\n• Ports (${portsCount}): ${portsPreview}\n• Active Routes (${routesCount}): ${routesPreview}`;
}

export function buildOfflineBoothAnswer(
  question: string,
  boothContext?: AssistantBoothContext
): OfflineBoothReply {
  const q = (question || '').toLowerCase();
  const snapshot = summarizeLiveBooth(boothContext);
  const snapshotBlock = snapshot ? `\n\n${snapshot}` : '';

  // 1. Prime + Presenter -> QLC+ / Lighting merge
  if (
    (q.includes('prime') || q.includes('presenter') || q.includes('propresenter') || q.includes('merge')) &&
    (q.includes('qlc') || q.includes('light') || q.includes('same time') || q.includes('both') || q.includes('merge'))
  ) {
    return {
      matchedTopic: 'Multi-Sender Lighting Merge',
      answer:
        `Merging Prime (iPad) + Presenter/ProPresenter into QLC+ or Lighting:\n` +
        `1. Open Patchbay & Setup in Simple Setup mode.\n` +
        `2. Select "Prime by WorshipTools (iPad)" (via Wi-Fi rtpMIDI) on the left and check "Midi Director Out" (or your Local Lighting Software port) on the right.\n` +
        `3. Select "Presenter by WorshipTools" (or "Midi Director In" / ProPresenter) on the left and check the exact same lighting output on the right.\n` +
        `4. Inside QLC+, open Inputs/Outputs and enable "Midi Director Out" as your MIDI Input Universe.\n` +
        `MIDI Director merges both streams with zero packet collisions. Use "Test All Senders Simultaneously" to verify.${snapshotBlock}`,
    };
  }

  // 2. Connect iPad / Mac / Wi-Fi rtpMIDI / Bonjour
  if (
    q.includes('ipad') ||
    q.includes('iphone') ||
    q.includes('rtpmidi') ||
    q.includes('rtp midi') ||
    q.includes('bonjour') ||
    q.includes('wi-fi') ||
    q.includes('wifi') ||
    q.includes('network midi')
  ) {
    return {
      matchedTopic: 'Wi-Fi rtpMIDI & iPad Setup',
      answer:
        `Connecting an iPad (Prime, MultiTracks, TouchOSC) over Wi-Fi rtpMIDI:\n` +
        `1. Make sure the iPad and Windows booth PC are on the same local Wi-Fi / VLAN (no AP client isolation).\n` +
        `2. Open the "Wi-Fi, BLE, Dante & NDI" tab in MIDI Director and confirm the rtpMIDI session is Active on UDP port 5004 with Bonjour Discovery and Auto-Accept Incoming enabled.\n` +
        `3. On the iPad, open your app's MIDI settings (or Network MIDI) and connect to "MIDI Director Booth" (shown automatically via Bonjour).\n` +
        `4. Back in Patchbay & Setup, route the iPad source to "Midi Director Out" (for QLC+/local apps) or any USB/DIN hardware port.${snapshotBlock}`,
    };
  }

  // 3. MIDI Clock / Active Sensing / FOH Audio Console
  if (
    q.includes('clock') ||
    q.includes('tempo') ||
    q.includes('foh') ||
    q.includes('strip') ||
    q.includes('active sensing') ||
    q.includes('yamaha') ||
    q.includes('x32') ||
    q.includes('wing') ||
    q.includes('digico') ||
    q.includes('allen')
  ) {
    return {
      matchedTopic: 'MIDI Clock Filtering & FOH Consoles',
      answer:
        `Stripping MIDI Clock before your FOH Audio Console:\n` +
        `• MIDI Clock sends 24 pulses per quarter note (F8 hex). Sending raw clock to an FOH mixer (Yamaha, X32/Wing, SQ/Avantis, DiGiCo) can flood its MIDI buffer or cause unwanted FX tap-tempo jitter.\n` +
        `• Fix: Open Patchbay & Setup -> switch to Pro Matrix -> click the active route crosspoint going to your FOH mixer -> uncheck "Allow Clock" (and keep Notes/CC/PC enabled as needed).\n` +
        `• Tip: To convert a Presenter/Prime Note On into a mixer scene recall, open Cues & Translators and add a "Convert to Program Change" rule.${snapshotBlock}`,
    };
  }

  // 4. Client Presets / Volunteer Lock / Show Lock / Handoff
  if (
    q.includes('lock') ||
    q.includes('preset') ||
    q.includes('client') ||
    q.includes('volunteer') ||
    q.includes('pin') ||
    q.includes('handoff') ||
    q.includes('export') ||
    q.includes('import')
  ) {
    return {
      matchedTopic: 'Client Presets & Show Lock',
      answer:
        `Locking Presets & Sending a Client Configuration:\n` +
        `1. Open the "Client Presets" tab to package your current ports, routes, transforms, and macros.\n` +
        `2. Enable "Lock on Client Load" (Volunteer Show Lock) and "Default to Simple View" before exporting a .mididirector.json file or generating a share link.\n` +
        `3. Toggle Show Lock anytime in the top header bar (default PIN is configurable under Windows & Booth) to prevent accidental route changes during a service.\n` +
        `4. All presets are safely stored in %APPDATA%\\MidiDirector\\presets.json and survive app updates and reinstalls.${snapshotBlock}`,
    };
  }

  // 5. Virtual MIDI ports / teVirtualMIDI / loopMIDI / QLC+ / local Windows apps
  if (
    q.includes('virtual') ||
    q.includes('loopmidi') ||
    q.includes('tevirtualmidi') ||
    q.includes('qlc') ||
    q.includes('driver') ||
    q.includes('ableton') ||
    q.includes('fl studio') ||
    q.includes('propresenter') ||
    q.includes('booth app')
  ) {
    return {
      matchedTopic: 'Native Virtual MIDI Ports (teVirtualMIDI)',
      answer:
        `Using MIDI Director's Built-In Virtual MIDI Ports on Windows:\n` +
        `• "Midi Director Out" — Appears as a MIDI Input inside QLC+, ProPresenter, Ableton, and FL Studio so MIDI Director can send cues straight into your local Windows apps.\n` +
        `• "Midi Director In" — Appears as a MIDI Output inside Presenter/ProPresenter/DAWs so local booth apps can send MIDI into MIDI Director.\n` +
        `• Check the "Windows & Booth" tab to verify both handles show NON-NULL (Active). If the system teVirtualMIDI driver isn't installed yet, MIDI Director automatically falls back to existing loopMIDI ports via JZZ.${snapshotBlock}`,
    };
  }

  // 6. Stuck Note / MIDI Panic / Loopback Storm
  if (
    q.includes('stuck') ||
    q.includes('panic') ||
    q.includes('strobe') ||
    q.includes('loop') ||
    q.includes('freeze') ||
    q.includes('storm') ||
    q.includes('feedback') ||
    q.includes('cc 123') ||
    q.includes('all notes off')
  ) {
    return {
      matchedTopic: 'MIDI Panic & Loopback Storm Protection',
      answer:
        `Stopping Stuck Notes & Preventing MIDI Feedback Loops:\n` +
        `• Stuck Note / Lighting Strobe: Click the red "MIDI Panic (All Notes Off)" button in the left sidebar (or right-click the Windows System Tray icon -> MIDI Panic). It broadcasts CC 123 (All Notes Off) and CC 120 (All Sound Off) on Channels 1–16 across every output.\n` +
        `• Feedback Loops: MIDI Director runs automatic cycle detection on every patch. Keep "Auto-Mute Loopback Storm" enabled in Windows & Booth so any circular route is severed cleanly with CC 123 before freezing Windows.${snapshotBlock}`,
    };
  }

  // 7. 5-Pin DIN, USB MIDI, Bluetooth LE MIDI
  if (
    q.includes('din') ||
    q.includes('usb') ||
    q.includes('bluetooth') ||
    q.includes('ble') ||
    q.includes('pedal') ||
    q.includes('keyboard') ||
    q.includes('controller') ||
    q.includes('hardware')
  ) {
    return {
      matchedTopic: '5-Pin DIN, USB & Bluetooth LE MIDI',
      answer:
        `Using 5-Pin DIN, USB-MIDI & Bluetooth Pedals Together:\n` +
        `1. Plug in your USB-MIDI / 5-Pin DIN interface — MIDI Director detects hardware ports automatically (or click Rescan under "Local, DIN & USB").\n` +
        `2. For Bluetooth LE pedals/controllers, open "Wi-Fi, BLE, Dante & NDI" and scan/connect your BLE MIDI device.\n` +
        `3. Every physical DIN, USB, BLE, rtpMIDI, and virtual port appears together in Patchbay & Setup so you can route a stage pedal + keyboard to multiple destinations simultaneously.${snapshotBlock}`,
    };
  }

  // 8. Dante / NDI / OSC / Translators / MSC
  if (
    q.includes('dante') ||
    q.includes('ndi') ||
    q.includes('osc') ||
    q.includes('vlan') ||
    q.includes('msc') ||
    q.includes('translate') ||
    q.includes('transform') ||
    q.includes('program change') ||
    q.includes('sysex')
  ) {
    return {
      matchedTopic: 'Dante, NDI, OSC & MIDI Translators',
      answer:
        `Dante / NDI Bridging & MIDI-to-OSC / Program Change Translation:\n` +
        `• Dante & NDI Networks: In "Wi-Fi, BLE, Dante & NDI", confirm Dante/NDI bridges are visible and enter the peer's VLAN IP and port (UDP 5006 for Dante bridges, 5961 for NDI).\n` +
        `• Translators & OSC: Open "Cues & Translators" to remap MIDI channels, convert Note On triggers to Program Change (PC) or Control Change (CC), or fire UDP OSC messages (e.g. /cue/1/start) to lighting/video switchers.\n` +
        `• Verify exact raw hex bytes and millisecond latency in the "Live Monitor" tab.${snapshotBlock}`,
    };
  }

  // 9. Mobile Remote / Android APK / QR Code
  if (
    q.includes('mobile') ||
    q.includes('android') ||
    q.includes('apk') ||
    q.includes('phone') ||
    q.includes('qr') ||
    q.includes('remote') ||
    q.includes('stage')
  ) {
    return {
      matchedTopic: 'Mobile Stage Remote & Android APK',
      answer:
        `Connecting Stage Phones & Downloading the Android App:\n` +
        `1. Open the "Mobile App & Remote" tab on the booth PC.\n` +
        `2. Connect your phone/tablet to the same booth Wi-Fi network.\n` +
        `3. Scan the QR code to open the Stage Remote over local WebSocket (port 8080) or download MidiDirector.apk directly over local Wi-Fi — zero internet required.\n` +
        `4. Approve the pairing request in MIDI Director (choose Cue-Only for stage volunteers or Full Control for FOH engineers).${snapshotBlock}`,
    };
  }

  // 10. Startup, System Tray, Legacy PC, Updates
  if (
    q.includes('startup') ||
    q.includes('tray') ||
    q.includes('slow') ||
    q.includes('cpu') ||
    q.includes('old pc') ||
    q.includes('update') ||
    q.includes('github') ||
    q.includes('windows')
  ) {
    return {
      matchedTopic: 'Windows Booth & Auto-Updates',
      answer:
        `Windows Booth Optimization & Automatic Updates:\n` +
        `• Open "Windows & Booth" to enable "Start silently minimized in the Windows System Tray" and "Ultra-Light Legacy PC Mode" for older booth computers.\n` +
        `• Under "Built-In Automatic Software Updates & Schedule", choose how often to check GitHub Releases and set Auto-Update Behavior to "Auto-Download & Install on Exit" so updates never interrupt a live service.${snapshotBlock}`,
    };
  }

  // Default general offline booth response with live context
  return {
    matchedTopic: 'Built-In Offline Booth Guide',
    answer:
      `Offline Booth Knowledge Mode is active — here is your live booth status and quick guidance:\n` +
      `${snapshot || '• Your local MIDI routing engine is running normally.'}\n\n` +
      `I can immediately help offline with:\n` +
      `• Connecting an iPad (Prime/MultiTracks) via Wi-Fi rtpMIDI (UDP 5004)\n` +
      `• Merging Presenter + Prime into QLC+ using "Midi Director Out"\n` +
      `• Stripping MIDI Clock before FOH audio consoles (Yamaha, X32, SQ, DiGiCo)\n` +
      `• Locking presets for church volunteers & Show Lock PIN setup\n` +
      `• Stopping stuck notes (MIDI Panic / CC 123) & Loopback Storm Protection\n` +
      `• 5-Pin DIN / USB / BLE MIDI, Dante/NDI OSC translators, & Mobile Stage Remote\n\n` +
      `For full open-ended Gemini AI answers on any custom booth hardware, click "API Key" in the header above to paste your free Google AI Studio key (saved locally on this PC).`,
  };
}
