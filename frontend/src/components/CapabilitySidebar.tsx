import { Cpu, Lock, RefreshCw, Shield, Sparkles, Terminal, Trash2 } from "lucide-react";
import { CapabilitiesResponse } from "../types";

interface CapabilitySidebarProps {
  info: CapabilitiesResponse | null;
  loading: boolean;
  onRefreshCapabilities: () => void;
  onClearSession: () => void;
  sessionId?: string;
}

export function CapabilitySidebar({
  info,
  loading,
  onRefreshCapabilities,
  onClearSession,
  sessionId,
}: CapabilitySidebarProps) {
  const caps = info?.capabilities;
  const isGemini = info?.activeProvider === "gemini";

  return (
    <aside className="w-full lg:w-80 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-800 bg-slate-900/60 p-4 flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 border border-sky-500/30 text-sky-400">
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-sm font-semibold text-slate-100">Linux Hardware AI</h1>
            <p className="text-[11px] text-slate-400">Gemini Function Calling</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onRefreshCapabilities}
          disabled={loading}
          title="Re-scan system capabilities"
          className="rounded-md border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
        </button>
      </div>

      {caps && (
        <div className="space-y-3 text-xs">
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Execution Mode</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                  caps.demoMode
                    ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                    : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                }`}
              >
                {caps.demoMode
                  ? "Demo Fixture Mode"
                  : caps.isLinux
                  ? "Live Linux Host"
                  : "Live Windows Host"}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">AI Engine</span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                  isGemini
                    ? "bg-sky-500/15 text-sky-300 border-sky-500/30"
                    : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                }`}
                title={
                  isGemini
                    ? `Gemini API (${info?.model})`
                    : "Set GEMINI_API_KEY in backend/.env to enable Gemini"
                }
              >
                <Sparkles className="h-2.5 w-2.5" />
                {isGemini ? info?.model : "Demo Router (No Key)"}
              </span>
            </div>

            <div className="flex items-center justify-between">
              <span className="text-slate-400">DMI Root / Sudo</span>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                  caps.sudoDmidecodeReady
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                    : "bg-slate-800 text-slate-300 border-slate-700"
                }`}
              >
                <Lock className="h-2.5 w-2.5" />
                {caps.sudoDmidecodeReady ? "Scoped Ready" : "Fallback (/proc)"}
              </span>
            </div>

            {caps.demoMode && (
              <p className="pt-1 text-[11px] leading-snug text-amber-200/90 border-t border-slate-800/80">
                Simulated Linux laptop data is active (cloud/demo mode). Run locally to inspect your own device.
              </p>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-slate-300 font-medium">
              <Terminal className="h-3.5 w-3.5 text-sky-400" />
              <span>
                {caps.platform === "win32" && !caps.demoMode
                  ? "Windows CIM Providers"
                  : "Discovered Linux Utilities"}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {Object.entries(caps.binaries).map(([name, binPath]) => (
                <div
                  key={name}
                  className="flex items-center justify-between rounded border border-slate-800/90 bg-slate-900/70 px-2 py-1"
                  title={binPath ?? "Not found"}
                >
                  <span className="font-mono text-[11px] text-slate-200">{name}</span>
                  <span
                    className={`h-2 w-2 rounded-full ${
                      binPath ? "bg-emerald-400" : "bg-slate-600"
                    }`}
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-1.5">
            <div className="flex items-center gap-1.5 text-slate-300 font-medium">
              <Shield className="h-3.5 w-3.5 text-emerald-400" />
              <span>Safety Guarantees</span>
            </div>
            <ul className="space-y-1 text-[11px] text-slate-400 list-disc list-inside">
              <li>No subshell spawning (<code className="text-slate-300">shell=false</code>)</li>
              <li>Static read-only command allow-list</li>
              <li>Strict scalar & regex arg validation</li>
              <li>Zero-guess grounding on tool JSON</li>
            </ul>
          </div>
        </div>
      )}

      <div className="mt-auto pt-2 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
        <span className="truncate font-mono">
          {sessionId ? `Session: ${sessionId.slice(0, 8)}...` : "New session"}
        </span>
        <button
          type="button"
          onClick={onClearSession}
          className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700 transition-colors"
        >
          <Trash2 className="h-3 w-3" />
          Reset
        </button>
      </div>
    </aside>
  );
}
