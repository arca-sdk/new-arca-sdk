import { transformAsync } from "@babel/core";
import { describe, expect, it } from "vitest";
import { appReactCompilerPreset } from "./react-compiler.ts";

/** Runs the preset through Babel the way `@rolldown/plugin-babel` does. */
async function compile(code: string): Promise<string> {
  const result = await transformAsync(code, {
    filename: "component.tsx",
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    presets: [appReactCompilerPreset().preset],
  });
  return result?.code ?? "";
}

const MEMOIZED = "react/compiler-runtime";

describe("appReactCompilerPreset", () => {
  it("memoizes a component that defaults a destructured prop", async () => {
    // Most of @arca-sdk/ui looks like this; the compiler skips it when it
    // runs on an @babel/core it does not support.
    const code = await compile(`
      export function Badge({ tone = "neutral", label }: { tone?: string; label: string }) {
        return <span className={tone}>{label}</span>;
      }
    `);
    expect(code).toContain(MEMOIZED);
  });

  it("leaves a component that reads the clock during render unmemoized", async () => {
    const code = await compile(`
      export function Today({ label }: { label: string }) {
        const today = new Date(Date.now()).toISOString().slice(0, 10);
        return <p>{label} {today}</p>;
      }
    `);
    expect(code).not.toContain(MEMOIZED);
  });
});
