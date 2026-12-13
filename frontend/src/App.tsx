import { FormEvent, useEffect, useRef, useState } from "react";
import { Bot, RefreshCw, Send, Sparkles, User } from "lucide-react";
import { clearChatSession, fetchCapabilities, sendChatMessage } from "./api/client";
import { CapabilitySidebar } from "./components/CapabilitySidebar";
import { ToolCallCard } from "./components/ToolCallCard";
import { CapabilitiesResponse, ChatMessage } from "./types";

const SUGGESTED_QUESTIONS = [
  "Can I add more RAM, and how much?",
  "Is my SSD NVMe?",
  "What CPU model and core count do I have?",
  "And what about the GPU?",
];

export function App() {
  const [capabilitiesInfo, setCapabilitiesInfo] = useState<CapabilitiesResponse | null>(null);
  const [capsLoading, setCapsLoading] = useState(true);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [refreshNext, setRefreshNext] = useState(false);
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const endRef = useRef<HTMLDivElement | null>(null);

  const loadCapabilities = async () => {
    setCapsLoading(true);
    try {
      const data = await fetchCapabilities();
      setCapabilitiesInfo(data);
    } catch {
      // Backend might still be starting up
    } finally {
      setCapsLoading(false);
    }
  };

  useEffect(() => {
    void loadCapabilities();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  const submitQuestion = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed || sending) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: trimmed,
      timestamp: new Date().toLocaleTimeString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setSending(true);

    try {
      const response = await sendChatMessage({
        sessionId,
        message: trimmed,
        refreshCache: refreshNext,
      });
      setRefreshNext(false);
      setSessionId(response.sessionId);

      const assistantMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "assistant",
        content: response.reply,
        toolCalls: response.toolCalls,
        timestamp: new Date().toLocaleTimeString(),
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      const errorMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "error",
        content: err instanceof Error ? err.message : "Failed to reach backend API.",
        timestamp: new Date().toLocaleTimeString(),
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(input);
  };

  const handleResetSession = async () => {
    if (sessionId) {
      await clearChatSession(sessionId).catch(() => undefined);
    }
    setSessionId(undefined);
    setMessages([]);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col lg:flex-row">
      <CapabilitySidebar
        info={capabilitiesInfo}
        loading={capsLoading}
        onRefreshCapabilities={() => void loadCapabilities()}
        onClearSession={() => void handleResetSession()}
        sessionId={sessionId}
      />

      <main className="flex-1 flex flex-col min-w-0 h-screen">
        <header className="border-b border-slate-800 bg-slate-900/40 px-6 py-3.5 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Hardware Inspection Assistant
            </h2>
            <p className="text-xs text-slate-400">
              Ask natural-language questions about RAM upgrades, NVMe storage, CPU topology, or GPUs.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={refreshNext}
              onChange={(e) => setRefreshNext(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 text-sky-500 focus:ring-sky-500"
            />
            <RefreshCw className="h-3.5 w-3.5 text-slate-400" />
            Bypass session cache on next turn
          </label>
        </header>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6 space-y-6">
          {messages.length === 0 ? (
            <div className="max-w-2xl mx-auto mt-10 rounded-xl border border-slate-800 bg-slate-900/50 p-6 space-y-5">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
                  <Sparkles className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-slate-100">
                    Inspect Your Machine Safely
                  </h3>
                  <p className="text-xs text-slate-400">
                    Gemini Function Calling selects read-only allow-listed Linux tools, parses JSON outputs, and answers strictly from verified system data.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {SUGGESTED_QUESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void submitQuestion(q)}
                    className="rounded-lg border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-left text-xs text-slate-200 hover:border-sky-500/50 hover:bg-slate-900 transition-colors"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto space-y-5">
              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex gap-3 ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  {msg.role !== "user" && (
                    <div className="h-8 w-8 shrink-0 rounded-lg border border-slate-700 bg-slate-900 flex items-center justify-center text-sky-400 mt-0.5">
                      <Bot className="h-4 w-4" />
                    </div>
                  )}

                  <div
                    className={`max-w-[85%] space-y-2.5 ${
                      msg.role === "user" ? "items-end flex flex-col" : "w-full"
                    }`}
                  >
                    <div
                      className={`rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                        msg.role === "user"
                          ? "bg-sky-600 text-white"
                          : msg.role === "error"
                          ? "border border-rose-500/40 bg-rose-500/10 text-rose-200"
                          : "border border-slate-800 bg-slate-900/90 text-slate-100"
                      }`}
                    >
                      {msg.content}
                    </div>

                    {msg.toolCalls && msg.toolCalls.length > 0 && (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-medium text-slate-400 px-1">
                          Executed Hardware Tools ({msg.toolCalls.length})
                        </p>
                        {msg.toolCalls.map((trace, idx) => (
                          <ToolCallCard key={`${msg.id}-tool-${idx}`} trace={trace} />
                        ))}
                      </div>
                    )}
                  </div>

                  {msg.role === "user" && (
                    <div className="h-8 w-8 shrink-0 rounded-lg border border-sky-500/30 bg-sky-500/15 flex items-center justify-center text-sky-300 mt-0.5">
                      <User className="h-4 w-4" />
                    </div>
                  )}
                </div>
              ))}

              {sending && (
                <div className="flex gap-3 items-center text-xs text-slate-400">
                  <div className="h-8 w-8 rounded-lg border border-slate-700 bg-slate-900 flex items-center justify-center text-sky-400">
                    <Bot className="h-4 w-4 animate-pulse" />
                  </div>
                  <span>Running tool calls & inspecting system hardware...</span>
                </div>
              )}
              <div ref={endRef} />
            </div>
          )}
        </div>

        <footer className="border-t border-slate-800 bg-slate-900/40 px-4 sm:px-6 py-4">
          <form onSubmit={handleSubmit} className="max-w-3xl mx-auto flex gap-2.5">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder='Ask about your hardware (e.g., "Can I upgrade my RAM?" or "and what about the GPU?")'
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <Send className="h-4 w-4" />
              Ask
            </button>
          </form>
        </footer>
      </main>
    </div>
  );
}

export default App;
