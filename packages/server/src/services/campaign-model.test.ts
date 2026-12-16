import { describe, expect, it } from "vitest";
import { CampaignPatchSchema } from "@master-ai/shared";
import { withMainModel } from "../llm/cli-args.js";
import { providerForCampaign } from "../llm/resolve.js";
import { FakeProvider } from "../llm/fake.js";

describe("Основная модель кампании", () => {
  it.each([
    ["claude", ["-p"], ["-p", "--model", "sonnet"]],
    ["codex.exe", ["exec", "-"], ["exec", "--model", "sonnet", "-"]],
    ["custom", ["run"], ["run"]],
  ] as const)("формирует аргументы для %s", (command, args, expected) => {
    const launch = { command, args: [...args] };
    expect(withMainModel(launch, "sonnet").args).toEqual(expected);
    expect(withMainModel(launch, "")).toBe(launch);
  });

  it.each(["--model custom", "--model=custom", "-m custom", "-c model=custom", "--config=model=custom"])(
    "не заменяет аргумент мастера %s", (flags) => {
      const launch = { command: "codex", args: ["exec", ...flags.split(" "), "-"] };
      expect(withMainModel(launch, "luna")).toBe(launch);
    },
  );

  it("передаёт основную модель отдельно от быстрой и отклоняет имена с флагами", () => {
    const main = new FakeProvider([]);
    const fallback = Object.assign(new FakeProvider([]), { withModel: (name: string) => {
      expect(name).toBe("sonnet");
      return main;
    } });
    const settings = { llmProvider: "cli" as const, llmSettings: { cliModel: "sonnet", model: "api" } };
    expect(providerForCampaign(settings, fallback)).toBe(main);
    expect(providerForCampaign(settings, fallback, "fast")).toBe(main);
    expect(providerForCampaign({ ...settings, llmSettings: { model: "api" } }, fallback)).toBe(fallback);
    for (const cliModel of ["--flag", "model --flag", "m".repeat(201)]) {
      expect(CampaignPatchSchema.safeParse({ llmSettings: { cliModel } }).success).toBe(false);
    }
  });
});
