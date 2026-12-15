import type { FastifyInstance } from "fastify";
import type { RouteDependencies } from "./dependencies.js";

export function registerAudioRoutes(app: FastifyInstance, { audioSvc }: Pick<RouteDependencies, "audioSvc">): void {
  app.get("/api/audio/tracks", () => audioSvc.list());
}
