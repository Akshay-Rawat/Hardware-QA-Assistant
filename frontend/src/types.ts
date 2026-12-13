export interface SystemCapabilities {
  platform: string;
  isLinux: boolean;
  demoMode: boolean;
  isRoot: boolean;
  sudoDmidecodeReady: boolean;
  binaries: Record<string, string | null>;
  procReadable: {
    cpuinfo: boolean;
    meminfo: boolean;
    dmiId: boolean;
  };
}

export type ActiveProvider = "gemini" | "demo-router";

export interface CapabilitiesResponse {
  capabilities: SystemCapabilities;
  geminiConfigured: boolean;
  activeProvider: ActiveProvider;
  model: string;
  registeredTools: string[];
}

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

export interface ChatResponse {
  sessionId: string;
  reply: string;
  toolCalls: ToolCallTrace[];
  capabilities: SystemCapabilities;
  geminiConfigured: boolean;
  activeProvider: ActiveProvider;
  model: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "error";
  content: string;
  toolCalls?: ToolCallTrace[];
  timestamp: string;
}
