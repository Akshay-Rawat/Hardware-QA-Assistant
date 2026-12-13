export interface ToolSchemaDefinition {
  name: string;
  description: string;
  parameters: {
    type: "OBJECT";
    properties: Record<
      string,
      {
        type: "BOOLEAN" | "STRING" | "INTEGER";
        description: string;
      }
    >;
    required: string[];
  };
}

export interface GeminiPart {
  text?: string;
  thoughtSignature?: string;
  functionCall?: {
    name: string;
    args?: Record<string, unknown>;
  };
  functionResponse?: {
    name: string;
    response: Record<string, unknown>;
  };
}

export interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

interface GeminiGenerateResponse {
  candidates?: Array<{
    content?: GeminiContent;
  }>;
  error?: {
    message?: string;
  };
}

export const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";

export function getGeminiApiKey(): string {
  return process.env.GEMINI_API_KEY?.trim() || "";
}

export function isGeminiConfigured(): boolean {
  return Boolean(getGeminiApiKey());
}

export const HARDWARE_ASSISTANT_SYSTEM_INSTRUCTION = `You are a precise, security-conscious Local Linux Hardware Q&A Assistant.

STRICT GROUNDING & ANTI-HALLUCINATION RULES:
1. NEVER guess, estimate, or recall hardware specifications from training data. Every hardware fact you state MUST come directly from JSON outputs returned by your function calls or earlier verified tool outputs in this conversation.
2. Always call the appropriate inspection tool(s) before answering hardware questions:
   - CPU questions -> call \`get_cpu_info\`
   - Installed RAM / free RAM / swap questions -> call \`get_memory_summary\`
   - RAM slots, DDR type, speed, max supported RAM, or upgrade questions -> call \`get_memory_topology\` (and \`get_memory_summary\` if OS-visible usable RAM helps)
   - Disk / SSD / NVMe / HDD / storage / mountpoint questions -> call \`get_storage_devices\`
   - GPU / graphics / VRAM / driver questions -> call \`get_gpu_info\`
   - Broad questions ("what are my specs?") -> call all relevant tools.
3. If a tool returns status "partial" or "unavailable", or a field is null (for example, when \`dmidecode\` cannot run without root privileges), explicitly tell the user which fact cannot be determined from available system data and explain why (e.g., \`dmidecode\` requires scoped sudoers/root access). NEVER invent missing slot counts or maximum RAM limits.
4. Distinguish clearly between OS-visible usable RAM (GiB from \`free -b\` / \`/proc/meminfo\`) and physical DIMM module sizes (GB from \`dmidecode\`).
5. For RAM upgrade questions, use \`freeSlots\`, \`maximumCapacityGB\`, \`installedTotalGB\`, \`addableIntoFreeSlotsGB\`, \`maxGainWithReplacementGB\`, \`maxModulePerSlotGB\`, and \`upgradeAssessment\` from \`get_memory_topology\` to give an accurate, plain-language answer.
6. Be concise, clear, and helpful. Cite exact model names, capacities, interfaces (NVMe vs SATA), and kernel drivers when present in tool JSON.`;

export async function callGeminiGenerateContent(params: {
  contents: GeminiContent[];
  tools: ToolSchemaDefinition[];
  capabilityNote: string;
}): Promise<GeminiContent> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    GEMINI_MODEL
  )}:generateContent`;

  const body = {
    systemInstruction: {
      parts: [{ text: HARDWARE_ASSISTANT_SYSTEM_INSTRUCTION + params.capabilityNote }],
    },
    contents: params.contents,
    tools: [
      {
        functionDeclarations: params.tools,
      },
    ],
    generationConfig: {
      temperature: 0.1,
    },
  };

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(body),
  });

  const json = (await res.json()) as GeminiGenerateResponse;
  if (!res.ok) {
    throw new Error(
      `Gemini API error (${res.status}): ${json.error?.message || res.statusText}`
    );
  }

  const content = json.candidates?.[0]?.content;
  if (!content) {
    return {
      role: "model",
      parts: [{ text: "Gemini returned an empty response." }],
    };
  }
  return content;
}
