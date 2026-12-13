import { Router } from "express";
import {
  deleteSession,
  getCapabilities,
  getHealth,
  getSessionCache,
  postChat,
} from "../controllers/chat.controller.js";

export const chatRouter = Router();

chatRouter.get("/health", getHealth);
chatRouter.get("/capabilities", getCapabilities);
chatRouter.post("/chat", postChat);
chatRouter.get("/chat/:sessionId/cache", getSessionCache);
chatRouter.delete("/chat/:sessionId", deleteSession);
