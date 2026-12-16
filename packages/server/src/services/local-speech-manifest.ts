import { z } from "zod";

export const modelSchema = z.enum(["base", "small", "turbo", "large"]);
export const choiceSchema = z.object({
  server: z.enum(["cpu", "cuda"]),
  model: modelSchema,
}).strict();
export type Choice = z.infer<typeof choiceSchema>;
export type Artifact = { url: string; size: number; sha256: string };
export type Manifest = Record<Choice["server"] | Choice["model"], Artifact>;

export const modelNames: Record<Choice["model"], string> = {
  base: "base", small: "small", turbo: "large-v3-turbo", large: "large-v3",
};

const release = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/";
const models = "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/";

// Размеры издателей округлены. Для проверки файла используем только SHA-256.
export const manifest: Manifest = {
  cpu: {
    url: release + "whisper-bin-x64.zip", size: 9_200_000,
    sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
  },
  cuda: {
    url: release + "whisper-bin-win-cuda-12.4.0-x64.zip", size: 735_600_000,
    sha256: "34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039",
  },
  base: {
    url: models + "ggml-base-q5_1.bin", size: 59_700_000,
    sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
  },
  turbo: {
    url: models + "ggml-large-v3-turbo-q5_0.bin", size: 574_000_000,
    sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
  },
  small: {
    url: models + "ggml-small-q5_1.bin", size: 190_000_000,
    sha256: "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb",
  },
  large: {
    url: models + "ggml-large-v3-q5_0.bin", size: 1_081_100_000,
    sha256: "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1",
  },
};
