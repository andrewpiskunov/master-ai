import type { FastifyInstance } from "fastify";
import type { RouteDependencies } from "./dependencies.js";

// Распознавание речи: настройки сервера и приём фрагментов.
export function registerSpeechRoutes(_app: FastifyInstance, _deps: Pick<RouteDependencies, "liveSvc" | "documentsSvc">): void {}
