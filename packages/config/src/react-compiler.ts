import { reactCompilerPreset } from "@vitejs/plugin-react";

/**
 * React Compiler as the apps' client bundles get it, through
 * `@rolldown/plugin-babel` (see `./vite`). It memoizes the components and
 * hooks, including the ones the apps import from the workspace packages, and
 * skips, without a word, any component that breaks the Rules of React; the
 * `react` rules of `pnpm lint` point those out. The SSR render runs
 * uncompiled, which only costs it the memoization it would not use anyway.
 *
 * `@babel/core` stays on 7: babel-plugin-react-compiler 1.0 reads Babel 7's
 * AST, and under Babel 8 it skips every component that gives a destructured
 * prop a default (`{ variant = "default" }`), most of `@arca-sdk/ui` among
 * them, while the build still succeeds. `react-compiler.test.ts` catches that.
 */
export function appReactCompilerPreset() {
  return reactCompilerPreset({
    // Without this check the compiler memoizes a `Date.now()` read during
    // render like any other value, so a list left open past midnight would
    // keep calling yesterday "today"; with it, such a component is skipped
    // and keeps rendering as it did before.
    environment: { validateNoImpureFunctionsInRender: true },
  });
}
