import { Request, Response } from "express";
import { GEMINI_MODEL, isGeminiConfigured } from "../config/gemini.js";
import { hardwareAiService, resolveActiveProvider } from "../services/ai.service.js";
import { discoverCapabilities } from "../tools/executor.js";
import { getAvailableToolNames } from "../tools/index.js";

export async function getHealth(_req: Request, res: Response): Promise<void> {
  res.json({ ok: true, service: "hardware-ai-assistant-backend" });
}

export async function getCapabilities(_req: Request, res: Response): Promise<void> {
  try {
    const capabilities = await discoverCapabilities();
    const geminiConfigured = isGeminiConfigured();
    const activeProvider = resolveActiveProvider(geminiConfigured);
    const model = activeProvider === "gemini" ? GEMINI_MODEL : "offline-demo-router";

    res.json({
      capabilities,
      geminiConfigured,
      activeProvider,
      model,
      registeredTools: getAvailableToolNames(capabilities),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : "Failed to inspect system capabilities.",
    });
  }
}

export async function postChat(req: Request, res: Response): Promise<void> {
  const body = req.body as {
    sessionId?: unknown;
    message?: unknown;
    refreshCache?: unknown;
  };

  if (!body || typeof body.message !== "string" || !body.message.trim()) {
    res.status(400).json({ error: "Field 'message' must be a non-empty string." });
    return;
  }

  if (body.sessionId !== undefined && typeof body.sessionId !== "string") {
    res.status(400).json({ error: "Field 'sessionId' must be a string if provided." });
    return;
  }

  try {
    const result = await hardwareAiService.chat({
      sessionId: body.sessionId,
      message: body.message,
      refreshCache: body.refreshCache === true,
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to process chat request.";
    res.status(500).json({ error: message });
  }
}

export function deleteSession(req: Request, res: Response): void {
  const sessionIdParam = req.params.sessionId;
  const sessionId = Array.isArray(sessionIdParam) ? sessionIdParam[0] : sessionIdParam;
  if (!sessionId) {
    res.status(400).json({ error: "Missing sessionId parameter." });
    return;
  }
  const deleted = hardwareAiService.clearSession(sessionId);
  res.json({ deleted, sessionId });
}

export function getSessionCache(req: Request, res: Response): void {
  const sessionIdParam = req.params.sessionId;
  const sessionId = Array.isArray(sessionIdParam) ? sessionIdParam[0] : sessionIdParam;
  if (!sessionId) {
    res.status(400).json({ error: "Missing sessionId parameter." });
    return;
  }
  res.json({
    sessionId,
    cachedTools: hardwareAiService.getSessionCacheSnapshot(sessionId),
  });
}
