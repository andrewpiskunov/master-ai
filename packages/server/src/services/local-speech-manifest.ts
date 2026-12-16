import type { LocalModel } from "@master-ai/shared";

export type Artifact = { name: string; url: string; size: number; sha256: string };
export type Model = {
  name: string; url: string; files: Artifact[]; size: number; languages?: string[];
};

function model(name: string, repo: string, revision: string, parts: [string, number, string][], languages?: string[]): Model {
  const url = "https://huggingface.co/csukuangfj/" + repo;
  const files = parts.map(([name, size, sha256]) => ({ name, size, sha256, url: url + "/resolve/" + revision + "/" + name }));
  return { name, url, files, size: files.reduce((total, file) => total + file.size, 0), languages };
}

export const manifest: Record<LocalModel, Model> = {
  "gigaam-v4": model("GigaAM v4", "sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28",
    "963201ca6ea635f0c37efa8b1d1ab62f9b47cdb1", [
      ["encoder.int8.onnx", 240077125, "fb46dc31e87e4984dae9a2505dceb2cb9bf7b45dc12992dd09425dc0a773ce9d"],
      ["decoder.onnx", 4600143, "af4b2b18119edd8886f7f1707e425fdf6d33b04fecee10694946c097b75073d2"],
      ["joiner.onnx", 2712927, "5dd00da87105cefba92ee239a04d6e1fdb8b22c3e8240223aa435da732828aee"],
      ["tokens.txt", 9982, "4af4f59269ff664ea6a55838b12fa0cb5e07bd5e019202b4d38b3fbc9275e923"],
    ], ["ru", "en"]),
  "parakeet-v3": model("Parakeet TDT v3", "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
    "47ae16ffe8296c615b38407145d645adf5f9e8c0", [
      ["encoder.int8.onnx", 653312901, "269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8"],
      ["decoder.int8.onnx", 11845274, "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5"],
      ["joiner.int8.onnx", 6355277, "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98"],
      ["tokens.txt", 93939, "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d"],
    ], "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro ru sk sl es sv uk".split(" ")),
  "whisper-turbo": model("Whisper Large v3 Turbo", "sherpa-onnx-whisper-turbo",
    "2ca6ff69fc878651b770880507669577ac41c2ff", [
      ["turbo-encoder.int8.onnx", 674716297, "b02dcdf54f348741e93fe732b67d933c8dcb6735655f710640143081db38878b"],
      ["turbo-decoder.int8.onnx", 361080764, "20accd02388482eb3a46bd615631adfdc85e1eb2c7db9ea3f02a40ffe6b81547"],
      ["turbo-tokens.txt", 816730, "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126"],
    ]),
};
