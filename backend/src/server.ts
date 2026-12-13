import "dotenv/config";
import cors from "cors";
import express, { Express, NextFunction, Request, Response } from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { GEMINI_MODEL, isGeminiConfigured } from "./config/gemini.js";
import { chatRouter } from "./routes/chat.routes.js";
import { resolveActiveProvider } from "./services/ai.service.js";
import { discoverCapabilities } from "./tools/executor.js";

export function createApp(): Express {
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: "256kb" }));

  app.use("/api", chatRouter);

  const frontendDistDir = path.resolve(import.meta.dirname, "../../frontend/dist");
  const indexHtmlPath = path.join(frontendDistDir, "index.html");
  if (existsSync(indexHtmlPath)) {
    app.use(express.static(frontendDistDir));
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method === "GET" && !req.path.startsWith("/api")) {
        res.sendFile(indexHtmlPath);
        return;
      }
      next();
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const message = err instanceof Error ? err.message : "Internal server error";
    res.status(500).json({ error: message });
  });

  return app;
}

const PORT = Number.parseInt(process.env.PORT ?? "3001", 10);

async function start(): Promise<void> {
  const app = createApp();
  const caps = await discoverCapabilities();
  const geminiConfigured = isGeminiConfigured();
  const activeProvider = resolveActiveProvider(geminiConfigured);

  app.listen(PORT, () => {
    console.log(`[hw-assistant] Backend listening on http://localhost:${PORT}`);
    console.log(
      `[hw-assistant] Platform=${caps.platform} | Mode=${
        caps.demoMode ? "DEMO_FIXTURES" : caps.isLinux ? "LIVE_LINUX" : "LIVE_WINDOWS"
      } | sudoDmidecode=${caps.sudoDmidecodeReady}`
    );
    console.log(
      `[hw-assistant] Provider=${activeProvider} | Gemini=${geminiConfigured ? `configured (${GEMINI_MODEL})` : "no GEMINI_API_KEY (using Offline Demo Router)"}`
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch((err) => {
    console.error("[hw-assistant] Fatal startup error:", err);
    process.exit(1);
  });
}
