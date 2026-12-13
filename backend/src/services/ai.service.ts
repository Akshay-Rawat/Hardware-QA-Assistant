import { randomUUID } from "node:crypto";
import {
  planDemoRouterTools,
  synthesizeDemoRouterReply,
} from "../config/demo-router.js";
import {
  GEMINI_MODEL,
  GeminiContent,
  GeminiPart,
  callGeminiGenerateContent,
  isGeminiConfigured,
} from "../config/gemini.js";
import {
  SystemCapabilities,
  ToolResult,
  ToolValidationError,
  discoverCapabilities,
} from "../tools/executor.js";
import {
  dispatchSafeToolCall,
  getAvailableToolDeclarations,
  getAvailableToolNames,
} from "../tools/index.js";

export type ActiveProvider = "gemini" | "demo-router";

export interface ToolCallTrace {
  toolName: string;
  args: Record<string, unknown>;
  status: string;
  source: string;
  cached: boolean;
  durationMs: number;
  data: unknown;
  warnings?: string[];
  error?: string;
}

export interface ChatReply {
  sessionId: string;
  reply: string;
  toolCalls: ToolCallTrace[];
  capabilities: SystemCapabilities;
  geminiConfigured: boolean;
  activeProvider: ActiveProvider;
  model: string;
}

export interface SessionState {
  id: string;
  geminiHistory: GeminiContent[];
  hardwareCache: Map<string, ToolResult<unknown>>;
  updatedAt: number;
}

export type GeminiCallFn = typeof callGeminiGenerateContent;

const MAX_TOOL_ROUNDS = 6;
const MAX_HISTORY_ITEMS = 40;

export function resolveActiveProvider(geminiConfigured: boolean): ActiveProvider {
  const configured = process.env.AI_PROVIDER?.trim().toLowerCase() || "auto";
  if (configured === "gemini") return "gemini";
  if (configured === "demo") return "demo-router";
  return geminiConfigured ? "gemini" : "demo-router";
}

export class HardwareAiService {
  private sessions = new Map<string, SessionState>();
  private geminiCallFn: GeminiCallFn;
  private forceGeminiInTests = false;

  constructor(geminiCallFn: GeminiCallFn = callGeminiGenerateContent, forceGeminiInTests = false) {
    this.geminiCallFn = geminiCallFn;
    this.forceGeminiInTests = forceGeminiInTests;
  }

  getOrCreateSession(sessionId?: string): SessionState {
    if (sessionId && this.sessions.has(sessionId)) {
      const existing = this.sessions.get(sessionId)!;
      existing.updatedAt = Date.now();
      return existing;
    }
    const id = sessionId?.trim() || randomUUID();
    const created: SessionState = {
      id,
      geminiHistory: [],
      hardwareCache: new Map(),
      updatedAt: Date.now(),
    };
    this.sessions.set(id, created);
    return created;
  }

  clearSession(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  getSessionCacheSnapshot(sessionId: string): Record<string, ToolResult<unknown>> {
    const session = this.sessions.get(sessionId);
    if (!session) return {};
    return Object.fromEntries(session.hardwareCache.entries());
  }

  private async runToolWithTrace(
    toolName: string,
    rawArgs: unknown,
    session: SessionState,
    refreshCache: boolean,
    traces: ToolCallTrace[]
  ): Promise<Record<string, unknown>> {
    const traceArgs =
      rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {};

    try {
      const result = await dispatchSafeToolCall(
        toolName,
        rawArgs,
        session.hardwareCache,
        refreshCache
      );
      traces.push({
        toolName,
        args: traceArgs,
        status: result.status,
        source: result.source,
        cached: Boolean(result.cached),
        durationMs: result.durationMs ?? 0,
        data: result.data,
        warnings: result.warnings,
        error: result.error,
      });
      return result as unknown as Record<string, unknown>;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      const status = err instanceof ToolValidationError ? "rejected" : "error";
      traces.push({
        toolName,
        args: traceArgs,
        status,
        source: "validator",
        cached: false,
        durationMs: 0,
        data: null,
        error: errorMessage,
      });
      return { status, error: errorMessage };
    }
  }

  async chat(params: {
    sessionId?: string;
    message: string;
    refreshCache?: boolean;
  }): Promise<ChatReply> {
    const message = params.message.trim();
    if (!message) {
      throw new Error("Message must not be empty.");
    }

    const session = this.getOrCreateSession(params.sessionId);
    if (params.refreshCache) {
      session.hardwareCache.clear();
    }

    const capabilities = await discoverCapabilities();
    const geminiConfigured = this.forceGeminiInTests || isGeminiConfigured();
    const activeProvider = resolveActiveProvider(geminiConfigured);

    const availableTools = getAvailableToolDeclarations(capabilities);
    const availableToolNames = getAvailableToolNames(capabilities);

    const capabilityNote =
      `\n\nCURRENT HOST CAPABILITY SNAPSHOT:\n` +
      `- Mode: ${
        capabilities.demoMode
          ? "Demo Fixture Mode (simulated Linux laptop output)"
          : capabilities.isLinux
          ? "Live Linux Host"
          : "Live Windows Host"
      }\n` +
      `- Root / scoped sudo dmidecode ready: ${capabilities.sudoDmidecodeReady}\n` +
      `- Registered available tools: ${availableToolNames.join(", ") || "none"}\n` +
      `- Available binaries: ${
        Object.entries(capabilities.binaries)
          .filter(([, p]) => p !== null)
          .map(([k]) => k)
          .join(", ") || "none"
      }`;

    const toolCalls: ToolCallTrace[] = [];

    if (activeProvider === "gemini") {
      if (!geminiConfigured) {
        return {
          sessionId: session.id,
          reply:
            "AI_PROVIDER=gemini, but GEMINI_API_KEY is empty. Add your key in `backend/.env` and restart or save to reload.",
          toolCalls: [],
          capabilities,
          geminiConfigured: false,
          activeProvider,
          model: GEMINI_MODEL,
        };
      }

      const workingContents: GeminiContent[] = [
        ...session.geminiHistory,
        { role: "user", parts: [{ text: message }] },
      ];
      let finalReply = "";

      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const modelContent = await this.geminiCallFn({
          contents: workingContents,
          tools: availableTools,
          capabilityNote,
        });
        workingContents.push(modelContent);

        const fnCalls = modelContent.parts
          .map((p) => p.functionCall)
          .filter((fc): fc is NonNullable<GeminiPart["functionCall"]> => Boolean(fc));

        if (fnCalls.length === 0) {
          finalReply = modelContent.parts
            .map((p) => p.text ?? "")
            .join("")
            .trim();
          break;
        }

        const responseParts: GeminiPart[] = [];
        for (const call of fnCalls) {
          const payload = await this.runToolWithTrace(
            call.name,
            call.args ?? {},
            session,
            Boolean(params.refreshCache),
            toolCalls
          );
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: payload,
            },
          });
        }
        workingContents.push({ role: "user", parts: responseParts });
      }

      session.geminiHistory = workingContents.slice(-MAX_HISTORY_ITEMS);
      session.updatedAt = Date.now();
      return {
        sessionId: session.id,
        reply:
          finalReply ||
          "Stopped after reaching the maximum tool-calling rounds without a final summary.",
        toolCalls,
        capabilities,
        geminiConfigured: true,
        activeProvider,
        model: GEMINI_MODEL,
      };
    }

    // Offline Demo Router (runs allow-listed tools + parsers when GEMINI_API_KEY is not set)
    const planned = planDemoRouterTools(message);
    const results: ToolResult<unknown>[] = [];
    for (const step of planned) {
      const payload = await this.runToolWithTrace(
        step.toolName,
        step.args,
        session,
        Boolean(params.refreshCache),
        toolCalls
      );
      results.push(payload as unknown as ToolResult<unknown>);
    }

    session.updatedAt = Date.now();
    return {
      sessionId: session.id,
      reply: synthesizeDemoRouterReply(results),
      toolCalls,
      capabilities,
      geminiConfigured,
      activeProvider: "demo-router",
      model: "offline-demo-router",
    };
  }
}

export function createTestHardwareAiService(
  geminiCallFn: GeminiCallFn,
  forceGeminiInTests = true
): HardwareAiService {
  return new HardwareAiService(geminiCallFn, forceGeminiInTests);
}

export const hardwareAiService = new HardwareAiService();
