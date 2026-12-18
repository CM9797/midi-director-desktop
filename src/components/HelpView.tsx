import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Loader2,
  MessageSquare,
  Search,
  Send,
} from 'lucide-react';
import { ShowProfile } from '../types/midi';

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
      'Open Patchbay & Setup in Simple Setup mode. First pick "Prime by WorshipTools (iPad)" on the left and check "Local Lighting Software" (plus any Wi-Fi lighting desk) on the right. Next click "Presenter by WorshipTools" on the left and check "Local Lighting Software" too. MIDI Director merges both automatically with zero packet collisions—click "Test All Senders Simultaneously" to verify.',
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
      'Open Local, DIN & USB and click "Auto-Detect Plugged-In USB & DIN MIDI" to enumerate OS Web MIDI devices, or add custom 5-Pin DIN ports manually with low-latency soft MIDI Thru and Active Sensing filtering enabled. Physical ports appear right alongside virtual loopback and network peers in the Pro Matrix.',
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
  'How do I route Prime on iPad and Presenter on my PC to my lighting software?',
  'How do I send a locked preset to my church AV client?',
  'Why should I strip MIDI Clock before sending to my FOH audio console?',
  'How do I connect a 5-Pin DIN keyboard and Bluetooth pedal at the same time?',
];

interface ChatMsg {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  isError?: boolean;
}

export const HelpView: React.FC<HelpViewProps> = ({ activeProfile }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState<'All' | 'Beginner' | 'Pro Engineer'>('All');
  const [openFaqId, setOpenFaqId] = useState<string>(FAQ_ITEMS[0].id);

  // AI Assistant state (100% cloud-processed via /api/assistant — zero local PC CPU load)
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: `Hi! I'm the MIDI Director Assistant. I can see your active "${activeProfile.name}" setup (${activeProfile.ports.length} ports, ${activeProfile.routes.filter((r) => r.enabled).length} routes). Ask me anything—from simple volunteer hookups to Dante VLAN, 5-Pin DIN, MSC hex cues, or client handoffs.`,
    },
  ]);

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

    try {
      const boothContext = {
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
              activeProfile.ports.find((p) => p.id === r.destinationId)?.shortName ||
              r.destinationId;
            return `${s} -> ${d}`;
          }),
      };

      const response = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: trimmed,
          history: nextHistory
            .filter((m) => !m.isError)
            .slice(-6)
            .map((m) => ({ role: m.role, text: m.text })),
          boothContext,
        }),
      });

      const data = (await response.json()) as { answer?: string; error?: string };

      if (!response.ok || !data.answer) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'assistant',
            text:
              data.error ||
              'Unable to reach the AI assistant right now. Check Settings > Secrets if the API key needs attention.',
            isError: true,
          },
        ]);
      } else {
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: data.answer!,
          },
        ]);
      }
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          text: 'Network error reaching the AI assistant endpoint. Your local MIDI routing continues unaffected.',
          isError: true,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    askAssistant(question);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-50">
          Help, Engineering Guides &amp; AI Assistant
        </h1>
        <p className="mt-1 text-sm text-slate-400 max-w-2xl">
          Step-by-step answers for both first-time booth volunteers and veteran AV integration
          engineers. The AI assistant runs completely off-machine so it adds zero CPU load to your
          booth PC.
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

        {/* Right: Context-Aware Cloud AI Assistant */}
        <section className="lg:col-span-6 rounded-xl border border-slate-800 bg-surface flex flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-cyan-400" />
              <div>
                <h2 className="font-display text-base font-semibold text-slate-100">
                  MIDI Director AI Assistant
                </h2>
                <p className="text-xs text-slate-400">
                  Reads your active booth setup · Runs remotely with 0% local CPU usage
                </p>
              </div>
            </div>
          </div>

          {/* Conversation Window */}
          <div className="p-5 space-y-3.5 max-h-[400px] overflow-y-auto">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-lg border px-4 py-3 text-xs leading-relaxed whitespace-pre-wrap ${
                  msg.role === 'user'
                    ? 'ml-8 border-cyan-500/40 bg-cyan-500/10 text-slate-100'
                    : msg.isError
                    ? 'mr-6 border-rose-500/40 bg-rose-500/10 text-rose-200'
                    : 'mr-6 border-slate-800 bg-well text-slate-200'
                }`}
              >
                <p className="text-[11px] font-medium text-slate-500 mb-1">
                  {msg.role === 'user' ? 'You' : 'MIDI Director Assistant'}
                </p>
                {msg.text}
              </div>
            ))}

            {loading && (
              <div className="mr-6 flex items-center gap-2 rounded-lg border border-slate-800 bg-well px-4 py-3 text-xs text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                <span>Analyzing your routing setup...</span>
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
                onClick={() => askAssistant(sp)}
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
              placeholder="Ask how to route an iPad, Dante mixer, lighting cue, or client preset..."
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
