import type { FastifyInstance } from "fastify";
import type { RouteDependencies } from "./dependencies.js";

export function registerSystemRoutes(app: FastifyInstance, { systemsSvc }: Pick<RouteDependencies, "systemsSvc">): void {
  app.get("/api/systems", () => systemsSvc.list());
}
