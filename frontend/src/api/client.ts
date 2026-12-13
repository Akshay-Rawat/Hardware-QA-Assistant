import { CapabilitiesResponse, ChatResponse } from "../types";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "/api";

export async function fetchCapabilities(): Promise<CapabilitiesResponse> {
  const res = await fetch(`${API_BASE}/capabilities`);
  if (!res.ok) {
    throw new Error(`Failed to fetch capabilities (${res.status})`);
  }
  return res.json() as Promise<CapabilitiesResponse>;
}

export async function sendChatMessage(payload: {
  sessionId?: string;
  message: string;
  refreshCache?: boolean;
}): Promise<ChatResponse> {
  const res = await fetch(`${API_BASE}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as ChatResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return data;
}

export async function clearChatSession(sessionId: string): Promise<void> {
  await fetch(`${API_BASE}/chat/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
}
