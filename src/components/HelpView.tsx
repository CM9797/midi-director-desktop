import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  HelpCircle,
  KeyRound,
  Loader2,
  MessageSquare,
  Search,
  Send,
  Sparkles,
  WifiOff,
  X,
} from 'lucide-react';
import { AiAssistantSettingsSnapshot, ShowProfile } from '../types/midi';
import {
  AssistantBoothContext,
  buildOfflineBoothAnswer,
} from '../utils/offlineBoothKnowledge';

interface HelpViewProps {
  activeProfile: ShowProfile;
}

interface FaqItem {
  id: string;
  level: 'Beginner' | 'Pro Engineer';
  topic: string;
  question: string;
  answer: string;
}

const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'faq-wt-prime-presenter',
    level: 'Beginner',
    topic: 'WorshipTools',
    question:
      'How do I connect Prime (iPad) and Presenter (Local PC) to trigger my local lighting app at the same time?',
    answer:
      'Open Patchbay & Setup in Simple Setup mode. First pick "Prime by WorshipTools (iPad)" on the left and check "Midi Director Out" (or Local Lighting Software) on the right. Next click "Presenter by WorshipTools" on the left and check the same lighting output too. MIDI Director merges both automatically with zero packet collisions—click "Test All Senders Simultaneously" to verify.',
  },
  {
    id: 'faq-simple-vs-pro',
    level: 'Beginner',
    topic: 'Navigation',
    question: 'Should I use Simple Setup or Pro Matrix?',
    answer:
      'Simple Setup is designed for church volunteers and quick setup—pick a sender on the left and check boxes on the right. Pro Matrix shows the full Input × Output crosspoint grid where engineers can add per-route channel remapping, MIDI Clock filtering, and millisecond delay offsets. Both views control the exact same live routing.',
  },
  {
    id: 'faq-client-preset',
    level: 'Beginner',
    topic: 'Client Presets',
    question: 'My AV integrator sent me a preset link or .mididirector.json file—how do I load it?',
    answer:
      'If they sent a link, simply open it in your browser and MIDI Director automatically imports and activates their configuration. If they sent a file, open the Client Presets tab (or Windows & Booth), click "Import Client Preset File", and select the file. If Volunteer Lock was enabled, Show Lock engages automatically to keep your setup safe.',
  },
  {
    id: 'faq-panic',
    level: 'Beginner',
    topic: 'Troubleshooting',
    question: 'A synth note or lighting strobe is stuck ON during a live service—what do I click?',
    answer:
      'Click the red "MIDI Panic (All Notes Off)" button at the bottom of the left sidebar. It immediately broadcasts CC 123 (All Notes Off) and CC 120 (All Sound Off) across all 16 MIDI channels on every connected output port.',
  },
  {
    id: 'faq-old-pc',
    level: 'Beginner',
    topic: 'Performance',
    question: 'Will MIDI Director slow down an older booth computer or steal CPU from ProPresenter?',
    answer:
      'No. MIDI Director uses event-driven routing with zero idle background polling. For 15–20 year old PCs or older Windows laptops, open Windows & Booth and enable "Ultra-Light Legacy PC Mode" to turn off all animations and GPU blur effects, and check "Start silently minimized in the Windows System Tray".',
  },
  {
    id: 'faq-loop-guard',
    level: 'Pro Engineer',
    topic: 'Loopback Safety',
    question: 'How does Loopback Storm Protection prevent freezing Windows when using duplex ports?',
    answer:
      'Every time a crosspoint is patched, MIDI Director runs a breadth-first graph check across all duplex loopback and network ports. If a direct or transitive cycle is detected, the route is flagged as LOOP in amber and automatically isolated when Loopback Storm Protection is enabled.',
  },
  {
    id: 'faq-dante-ndi',
    level: 'Pro Engineer',
    topic: 'Dante & NDI',
    question: 'How do I bridge MIDI onto isolated Dante (VLAN 20) or NDI (VLAN 30) production networks?',
    answer:
      'Go to Wi-Fi, BLE, Dante & NDI, confirm both Dante Network Bridge and NDI Discovery Bridge are set to VISIBLE under Discoverability, then add your console or switcher specifying the target VLAN adapter name, IPv4 address, and port (UDP 5006 for Dante bridges, 5961 for NDI). You can then patch any local loopback, Bluetooth, or 5-Pin DIN source directly onto those VLANs.',
  },
  {
    id: 'faq-din-usb',
    level: 'Pro Engineer',
    topic: '5-Pin DIN & USB',
    question: 'How do I handle physical 5-Pin DIN interfaces and USB-MIDI controllers together?',
    answer:
      'Open Local, DIN & USB and click "Auto-Detect Plugged-In USB & DIN MIDI" to enumerate OS MIDI devices, or add custom 5-Pin DIN ports manually with low-latency soft MIDI Thru and Active Sensing filtering enabled. Physical ports appear right alongside virtual loopback and network peers in the Pro Matrix.',
  },
  {
    id: 'faq-msc-translators',
    level: 'Pro Engineer',
    topic: 'MSC & Translation',
    question: 'How do I translate a Note On from Presenter or Companion into a Yamaha/DiGiCo Program Change?',
    answer:
      'Open Cues & Translators, scroll to MIDI-OX Data Mapping & Translation Rules, choose your source port, set Match Type to Note On with the trigger Note number (e.g. 60 for C3), and set Translation Action to "Convert to Program Change" with your mixer scene number. You can verify the exact hex bytes in Live Monitor.',
  },
];

const STARTER_PROMPTS = [
  'How do I route Prime on iPad and Presenter on my PC to QLC+?',
  'How do I connect an iPad over Wi-Fi rtpMIDI?',
  'Why should I strip MIDI Clock before sending to my FOH audio console?',
  'How do I send a locked preset to my church AV client?',
];

interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  mode?: 'gemini' | 'offline';
  badge?: string;
  notice?: string;
}

export const HelpView: React.FC<HelpViewProps> = ({ activeProfile }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState<'All' | 'Beginner' | 'Pro Engineer'>('All');
  const [openFaqId, setOpenFaqId] = useState<string>(FAQ_ITEMS[0].id);

  // Desktop AI Assistant settings (Electron IPC -> %APPDATA%/MidiDirector/settings.json)
  const [isElectronDesktop, setIsElectronDesktop] = useState(false);
  const [aiSettings, setAiSettings] = useState<AiAssistantSettingsSnapshot>({
    hasApiKey: false,
    maskedKey: '',
    source: 'none',
    model: 'gemini-2.5-flash',
  });
  const [apiKeyPanelOpen, setApiKeyPanelOpen] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [keyFeedback, setKeyFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // AI Assistant conversation state
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: `Hi! I'm the MIDI Director Assistant. I can see your active "${activeProfile.name}" setup (${activeProfile.ports.length} ports, ${activeProfile.routes.filter((r) => r.enabled).length} routes). Ask me anything—I work with both live Gemini AI (once you add a free API key) and built-in Offline Booth Knowledge Mode when your booth PC has no internet.`,
      mode: 'offline',
      badge: 'Ready',
    },
  ]);

  useEffect(() => {
    const api = window.midiDirectorAPI || window.midiDirectorDesktop;
    if (api?.isElectron) {
      setIsElectronDesktop(true);
      api.getAiSettings?.().then((settings) => {
        if (settings) setAiSettings(settings);
      });
    }
  }, []);

  const filteredFaqs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return FAQ_ITEMS.filter((item) => {
      if (levelFilter !== 'All' && item.level !== levelFilter) return false;
      if (!q) return true;
      return (
        item.question.toLowerCase().includes(q) ||
        item.answer.toLowerCase().includes(q) ||
        item.topic.toLowerCase().includes(q)
      );
    });
  }, [levelFilter, searchQuery]);

  const handleSaveApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setKeyFeedback(null);
    const trimmed = apiKeyInput.trim();
    const api = window.midiDirectorAPI || window.midiDirectorDesktop;

    if (!api?.setAiApiKey) {
      setKeyFeedback({
        ok: true,
        text: 'API key saving to %APPDATA%\\MidiDirector\\settings.json activates inside the installed Windows desktop app. Built-in Offline Booth Mode works right here too.',
      });
      return;
    }

    setSavingKey(true);
    try {
      const updated = await api.setAiApiKey(trimmed);
      setAiSettings({
        hasApiKey: updated.hasApiKey,
        maskedKey: updated.maskedKey,
        source: updated.source,
        model: updated.model || 'gemini-2.5-flash',
        settingsFilePath: updated.settingsFilePath,
      });
      setApiKeyInput('');
      setKeyFeedback({
        ok: true,
        text: trimmed
          ? `Saved Gemini API key (${updated.maskedKey}) locally to %APPDATA%\\MidiDirector\\settings.json.`
          : 'Cleared saved Gemini API key — using built-in Offline Booth Knowledge Mode.',
      });
    } catch {
      setKeyFeedback({
        ok: false,
        text: 'Could not save API key right now. Offline Booth Knowledge Mode remains active.',
      });
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearApiKey = async () => {
    setKeyFeedback(null);
    const api = window.midiDirectorAPI || window.midiDirectorDesktop;
    if (!api?.setAiApiKey) return;
    setSavingKey(true);
    try {
      const updated = await api.setAiApiKey('');
      setAiSettings({
        hasApiKey: updated.hasApiKey,
        maskedKey: updated.maskedKey,
        source: updated.source,
        model: updated.model || 'gemini-2.5-flash',
        settingsFilePath: updated.settingsFilePath,
      });
      setApiKeyInput('');
      setKeyFeedback({
        ok: true,
        text: 'Removed saved API key. Switched to built-in Offline Booth Knowledge Mode.',
      });
    } finally {
      setSavingKey(false);
    }
  };

  const askAssistant = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || loading) return;

    const userMsg: ChatMsg = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: trimmed,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setQuestion('');
    setLoading(true);

    const boothContext: AssistantBoothContext = {
      profileName: activeProfile.name,
      portsCount: activeProfile.ports.length,
      activeRoutesCount: activeProfile.routes.filter((r) => r.enabled).length,
      portSummary: activeProfile.ports.map((p) => `${p.shortName} (${p.transport})`),
      routeSummary: activeProfile.routes
        .filter((r) => r.enabled)
        .slice(0, 14)
        .map((r) => {
          const s = activeProfile.ports.find((p) => p.id === r.sourceId)?.shortName || r.sourceId;
          const d =
            activeProfile.ports.find((p) => p.id === r.destinationId)?.shortName || r.destinationId;
          return `${s} -> ${d}`;
        }),
    };

    try {
      const api = window.midiDirectorAPI || window.midiDirectorDesktop;

      // Primary Desktop Path: Direct Electron IPC -> main.js (@google/genai + offline fallback)
      // Zero relative /api/... fetch() calls, eliminating HTTP 405 Method Not Allowed errors.
      if (api?.askAssistant) {
        const reply = await api.askAssistant({
          message: trimmed,
          history: nextHistory.slice(-6).map((m) => ({ role: m.role, text: m.text })),
          boothContext,
        });

        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: reply.answer,
            mode: reply.mode,
            badge:
              reply.mode === 'gemini'
                ? `Gemini (${reply.model || 'gemini-2.5-flash'})`
                : `Offline Booth Mode${reply.matchedTopic ? ` · ${reply.matchedTopic}` : ''}`,
            notice: reply.notice,
          },
        ]);
        return;
      }

      // Standalone Browser / Offline Fallback: Built-in local booth knowledge responder
      const offline = buildOfflineBoothAnswer(trimmed, boothContext);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: offline.answer,
          mode: 'offline',
          badge: `Offline Booth Mode · ${offline.matchedTopic}`,
          notice:
            'Running built-in Offline Booth Knowledge Mode (add your free Google AI Studio key in the Windows desktop app for live Gemini 2.5 Flash answers).',
        },
      ]);
    } catch {
      // Never show an angry error during a live church/theater service — fall back cleanly
      const offline = buildOfflineBoothAnswer(trimmed, boothContext);
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: offline.answer,
          mode: 'offline',
          badge: `Offline Booth Mode · ${offline.matchedTopic}`,
          notice: 'Switched seamlessly to built-in Offline Booth Knowledge Mode.',
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void askAssistant(question);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
          Help, Engineering Guides &amp; AI Assistant
        </h1>
        <p className="mt-1 text-sm text-slate-400 max-w-2xl">
          Step-by-step answers for both first-time booth volunteers and veteran AV integration
          engineers. Runs via Google Gemini when online and automatically switches to built-in
          Offline Booth Knowledge Mode whenever no key or internet connection is present.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Searchable Beginner + Pro FAQ & Guides */}
        <section className="lg:col-span-6 rounded-xl border border-slate-800 bg-surface overflow-hidden">
          <div className="border-b border-slate-800 p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-cyan-400" />
                <h2 className="font-display text-base font-semibold text-slate-100">
                  Quick Answers &amp; Field Manual
                </h2>
              </div>
              <span className="text-xs text-slate-500">{filteredFaqs.length} topics</span>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search WorshipTools, Dante, 5-Pin DIN, Panic..."
                  className="w-full rounded-lg border border-slate-800 bg-canvas pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <div className="inline-flex items-center rounded-lg border border-slate-800 bg-canvas p-0.5 shrink-0">
                {(['All', 'Beginner', 'Pro Engineer'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setLevelFilter(lvl)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      levelFilter === lvl
                        ? 'bg-slate-800 text-cyan-300'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="divide-y divide-slate-800/80">
            {filteredFaqs.map((faq) => {
              const isOpen = openFaqId === faq.id;
              return (
                <div key={faq.id} className="px-5 py-3.5">
                  <button
                    type="button"
                    onClick={() => setOpenFaqId(isOpen ? '' : faq.id)}
                    className="w-full flex items-start justify-between gap-3 text-left"
                  >
                    <div>
                      <p className="text-xs text-slate-500 mb-0.5">
                        {faq.level} <span aria-hidden="true">·</span> {faq.topic}
                      </p>
                      <p className="text-sm font-medium text-slate-100">{faq.question}</p>
                    </div>
                    {isOpen ? (
                      <ChevronUp className="h-4 w-4 text-cyan-400 shrink-0 mt-1" />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-slate-500 shrink-0 mt-1" />
                    )}
                  </button>
                  {isOpen && (
                    <p className="mt-2.5 text-xs leading-relaxed text-slate-300">{faq.answer}</p>
                  )}
                </div>
              );
            })}

            {filteredFaqs.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-500">
                <HelpCircle className="mx-auto mb-2 h-4 w-4 text-slate-600" />
                No manual entries matched "{searchQuery}". Ask the AI Assistant on the right for
                direct help!
              </div>
            )}
          </div>
        </section>

        {/* Right: Context-Aware Desktop Gemini + Offline Booth Assistant */}
        <section className="lg:col-span-6 rounded-xl border border-slate-800 bg-surface flex flex-col overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <MessageSquare className="h-4 w-4 text-cyan-400 shrink-0" />
              <div>
                <h2 className="font-display text-base font-semibold text-slate-100">
                  MIDI Director AI Assistant
                </h2>
                <p className="text-xs text-slate-400">
                  {aiSettings.hasApiKey
                    ? `Gemini 2.5 Flash ready (${aiSettings.maskedKey}) · Live booth aware`
                    : 'Offline Booth Knowledge Mode active · Add optional free Gemini API key'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setApiKeyPanelOpen((v) => !v);
                setKeyFeedback(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                aiSettings.hasApiKey
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                  : 'border-slate-700 bg-well text-slate-200 hover:border-cyan-500/60 hover:text-cyan-300'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>{aiSettings.hasApiKey ? 'API Key Saved' : 'API Key'}</span>
            </button>
          </div>

          {/* Collapsible Gemini API Key Settings Drawer */}
          {apiKeyPanelOpen && (
            <form
              onSubmit={handleSaveApiKey}
              className="border-b border-slate-800 bg-canvas px-5 py-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-slate-100">
                    Google Gemini API Key (Optional — Free Tier Supported)
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-400 leading-relaxed">
                    Stored locally in{' '}
                    <code className="font-mono text-slate-300">
                      %APPDATA%\MidiDirector\settings.json
                    </code>{' '}
                    on this Windows PC. Leave blank to keep using built-in Offline Booth Knowledge
                    Mode with zero internet required.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setApiKeyPanelOpen(false)}
                  aria-label="Close API key panel"
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder={
                    aiSettings.hasApiKey
                      ? `Current key: ${aiSettings.maskedKey} (paste new key to replace)`
                      : 'Paste your Google AI Studio key (AIza...)'
                  }
                  autoComplete="off"
                  className="flex-1 rounded-lg border border-slate-700 bg-well px-3 py-2 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={savingKey}
                  className="rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
                >
                  {savingKey ? 'Saving...' : 'Save Key'}
                </button>
                {aiSettings.hasApiKey && isElectronDesktop && (
                  <button
                    type="button"
                    onClick={handleClearApiKey}
                    disabled={savingKey}
                    className="rounded-lg border border-slate-700 bg-well px-3 py-2 text-xs font-medium text-slate-300 hover:border-rose-500/50 hover:text-rose-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    Clear
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-cyan-400 hover:text-cyan-300"
                >
                  <span>Get a free Gemini API key at Google AI Studio</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
                {aiSettings.hasApiKey && (
                  <span className="inline-flex items-center gap-1 text-emerald-300">
                    <CheckCircle2 className="h-3 w-3" />
                    <span>
                      Active ({aiSettings.source === 'env' ? 'Environment' : 'settings.json'})
                    </span>
                  </span>
                )}
              </div>

              {keyFeedback && (
                <p
                  className={`text-[11px] ${
                    keyFeedback.ok ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  {keyFeedback.text}
                </p>
              )}
            </form>
          )}

          {/* Conversation Window */}
          <div className="p-5 space-y-3.5 max-h-[420px] overflow-y-auto">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-lg border px-4 py-3 text-xs leading-relaxed whitespace-pre-wrap ${
                  msg.role === 'user'
                    ? 'ml-8 border-cyan-500/40 bg-cyan-500/10 text-slate-100'
                    : 'mr-4 border-slate-800 bg-well text-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <p className="text-[11px] font-medium text-slate-400">
                    {msg.role === 'user' ? 'You' : 'MIDI Director Assistant'}
                  </p>
                  {msg.role === 'assistant' && msg.badge && (
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-mono ${
                        msg.mode === 'gemini' ? 'text-emerald-300' : 'text-cyan-300/90'
                      }`}
                    >
                      {msg.mode === 'gemini' ? (
                        <Sparkles className="h-3 w-3" />
                      ) : (
                        <WifiOff className="h-3 w-3" />
                      )}
                      <span>{msg.badge}</span>
                    </span>
                  )}
                </div>
                {msg.text}
                {msg.notice && (
                  <p className="mt-2 border-t border-slate-800/90 pt-2 text-[11px] text-slate-400">
                    {msg.notice}
                  </p>
                )}
              </div>
            ))}

            {loading && (
              <div className="mr-4 flex items-center gap-2 rounded-lg border border-slate-800 bg-well px-4 py-3 text-xs text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                <span>Analyzing your active booth setup...</span>
              </div>
            )}
          </div>

          {/* Starter Prompts */}
          <div className="border-t border-slate-800/80 px-5 py-3 flex flex-wrap gap-1.5">
            {STARTER_PROMPTS.map((sp) => (
              <button
                key={sp}
                type="button"
                disabled={loading}
                onClick={() => void askAssistant(sp)}
                className="rounded-md border border-slate-800 bg-well px-2.5 py-1 text-[11px] text-slate-300 hover:border-cyan-500/50 hover:text-cyan-300 transition-colors text-left disabled:opacity-50"
              >
                {sp}
              </button>
            ))}
          </div>

          {/* Question Input */}
          <form
            onSubmit={handleSubmit}
            className="flex items-center gap-2 border-t border-slate-800 p-4 bg-chrome"
          >
            <input
              type="text"
              value={question}
              disabled={loading}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask how to route an iPad, merge into QLC+, strip MIDI Clock, or lock presets..."
              className="flex-1 rounded-lg border border-slate-700/80 bg-canvas px-3.5 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={loading || !question.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
              <span>Ask</span>
            </button>
          </form>
        </section>
      </div>
    </div>
  );
};
