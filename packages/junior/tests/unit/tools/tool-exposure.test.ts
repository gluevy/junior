import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";
import { renderScriptTools } from "@/chat/codemode/script-tools";
import { estimateTextTokens } from "@/chat/services/token-estimate";
import { planToolExposure } from "@/chat/tool-exposure";
import { tool } from "@/chat/tool-support/definition";

describe("planToolExposure", () => {
  it("keeps searchable schemas out of the stable directory and declares script-only tools", () => {
    const definition = (exposure: "deferred" | "codemode", key: string) =>
      tool({
        description: "Look up a record.",
        exposure,
        inputSchema: Type.Object({ [key]: Type.String() }),
      });
    const lookup = definition("deferred", "id");
    const inspect = definition("codemode", "path");
    const directory = renderScriptTools({ lookup, inspect, search: lookup });

    expect(
      renderScriptTools({
        search: lookup,
        inspect,
        lookup: definition("deferred", "key"),
      }),
    ).toBe(directory);
    expect(
      renderScriptTools({ renamed: lookup, inspect, search: lookup }),
    ).not.toBe(directory);
    expect(
      renderScriptTools({
        lookup,
        inspect: definition("codemode", "file"),
        search: lookup,
      }),
    ).not.toBe(directory);

    const many = Object.fromEntries(
      Array.from({ length: 2_000 }, (_, index) => [
        `searchRecords${index}`,
        lookup,
      ]),
    );
    const large = renderScriptTools({ ...many, inspect });
    expect(estimateTextTokens(large)).toBeLessThan(3_500);
    expect(large).not.toBe(renderScriptTools(many));
  });

  it("separates model, catalog, and script tools", () => {
    const directDefault = tool({
      description: "Direct by default",
      inputSchema: Type.Object({}),
    });
    const directExplicit = tool({
      description: "Direct explicitly",
      exposure: "direct",
      inputSchema: Type.Object({}),
    });
    const deferred = tool({
      description: "Deferred",
      exposure: "deferred",
      inputSchema: Type.Object({}),
    });
    const modelOnly = tool({
      description: "Model only",
      exposure: "modelOnly",
      inputSchema: Type.Object({}),
    });
    const codemode = tool({
      description: "Code Mode only",
      exposure: "codemode",
      inputSchema: Type.Object({}),
    });
    const hidden = tool({
      description: "Hidden",
      exposure: "hidden",
      inputSchema: Type.Object({}),
    });

    expect(
      planToolExposure({
        codemode,
        deferred,
        directDefault,
        directExplicit,
        hidden,
        modelOnly,
      }),
    ).toEqual({
      catalogTools: {
        deferred,
        directDefault,
        directExplicit,
      },
      directTools: {
        directDefault,
        directExplicit,
        modelOnly,
      },
      scriptTools: {
        codemode,
        deferred,
        directDefault,
        directExplicit,
      },
    });
  });
});
