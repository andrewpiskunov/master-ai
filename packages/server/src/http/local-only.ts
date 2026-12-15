import type { FastifyInstance } from "fastify";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Порт не проверяем: если 5173 занят, Vite сам берёт следующий свободный.
function isLoopback(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === "http:" || protocol === "https:") && LOOPBACK_HOSTS.has(hostname);
  } catch {
    return false; // в том числе Origin: null у изолированных страниц и file://
  }
}

// В приложении нет входа в учётную запись, поэтому API отвечает только страницам,
// открытым с этого же компьютера. Иначе любой сайт в браузере мастера мог бы
// читать и менять кампании.
export function registerLocalOnly(app: FastifyInstance): void {
  app.addHook("onRequest", async (req, reply) => {
    const { host, origin } = req.headers;
    const allowed =
      // Чужое имя, указывающее на 127.0.0.1 (DNS rebinding), выдаёт заголовок Host.
      isLoopback(`http://${host ?? ""}`) &&
      (origin === undefined || isLoopback(origin)) &&
      // Запросы без Origin: картинки, формы, переходы с чужой страницы.
      req.headers["sec-fetch-site"] !== "cross-site";
    if (!allowed) return reply.code(403).send({ error: "Запросы принимаются только со страниц, открытых на этом компьютере через localhost" });
  });
}
