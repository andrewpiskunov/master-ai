import { z } from "zod";
import { YouTubeIdSchema } from "@master-ai/shared";

export function youtubeId(input: string) {
  const match = /^https?:\/\/((?:(?:www|m|music)\.)?youtube\.com|(?:www\.)?youtu\.be)\/([^\s\\?#]*)(?:[?#][^\s\\]*)?$/i.exec(input);
  if (!match) return;
  const path = match[2].replace(/\/$/, "");
  const params = new URL(input).searchParams;
  let id;
  if (match[1].toLowerCase().endsWith("youtu.be")) id = path;
  else if (path === "watch" && params.getAll("v").length === 1) id = params.get("v");
  else id = /^(?:shorts|embed|live)\/([^/]+)$/.exec(path)?.[1];
  const result = YouTubeIdSchema.safeParse(id);
  return result.success ? result.data : undefined;
}

const metadata = z.object({
  title: z.string().trim().min(1).max(300),
  author_name: z.string().trim().max(300).optional(),
});

export async function youtubeMetadata(id: string) {
  const url = new URL("https://www.youtube.com/oembed");
  url.searchParams.set("url", "https://www.youtube.com/watch?v=" + YouTubeIdSchema.parse(id));
  url.searchParams.set("format", "json");
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3500), redirect: "error" });
    if (response.ok) return metadata.parse(await response.json());
  } catch {
    // Без сети или при запрете встраивания мастер сможет вписать название сам.
  }
}
