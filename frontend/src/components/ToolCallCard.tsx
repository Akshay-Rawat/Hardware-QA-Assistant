import { useState } from "react";
import { ChevronDown, ChevronRight, Database, ShieldCheck, Terminal, AlertTriangle } from "lucide-react";
import { ToolCallTrace } from "../types";

interface ToolCallCardProps {
  trace: ToolCallTrace;
}

const STATUS_STYLES: Record<string, string> = {
  ok: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  partial: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  unavailable: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  rejected: "bg-rose-500/20 text-rose-200 border-rose-500/40",
  error: "bg-rose-500/15 text-rose-300 border-rose-500/30",
};

export function ToolCallCard({ trace }: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(false);
  const badgeStyle = STATUS_STYLES[trace.status] ?? "bg-slate-700/40 text-slate-300 border-slate-600";

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900/80 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-800/60 rounded-lg transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          )}
          <Terminal className="h-3.5 w-3.5 shrink-0 text-sky-400" />
          <span className="font-mono font-medium text-slate-200 truncate">{trace.toolName}</span>
          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium uppercase ${badgeStyle}`}>
            {trace.status}
          </span>
          {trace.cached && (
            <span className="inline-flex items-center gap-1 rounded border border-indigo-500/30 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] text-indigo-300">
              <Database className="h-2.5 w-2.5" />
              cached
            </span>
          )}
        </div>
        <span className="shrink-0 font-mono text-[11px] text-slate-400">{trace.durationMs}ms</span>
      </button>

      {expanded && (
        <div className="border-t border-slate-800 px-3 py-2.5 space-y-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="h-3 w-3 text-emerald-400" />
              Source: <code className="text-slate-200">{trace.source}</code>
            </span>
            {Object.keys(trace.args ?? {}).length > 0 && (
              <span>
                Args: <code className="text-slate-200">{JSON.stringify(trace.args)}</code>
              </span>
            )}
          </div>

          {trace.warnings && trace.warnings.length > 0 && (
            <div className="flex items-start gap-2 rounded border border-amber-500/30 bg-amber-500/10 p-2 text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                {trace.warnings.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </div>
            </div>
          )}

          {trace.error && (
            <div className="rounded border border-rose-500/30 bg-rose-500/10 p-2 text-rose-200">
              {trace.error}
            </div>
          )}

          <pre className="max-h-64 overflow-auto rounded bg-slate-950 p-2.5 text-[11px] leading-relaxed text-emerald-300 border border-slate-800/80">
            {JSON.stringify(trace.data, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
