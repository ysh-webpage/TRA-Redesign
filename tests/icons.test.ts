import { describe, expect, it } from "vitest";
import { resolveUseAnimation } from "@/lib/useAnimationsRegistry";

const sourceFiles = import.meta.glob("/src/**/*.{vue,ts}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

describe("UseAnimations icon registry", () => {
  it("resolves every ua:* icon referenced across src/ with valid Lottie data", () => {
    const refs = new Set<string>();

    for (const text of Object.values(sourceFiles)) {
      for (const m of text.matchAll(/ua:[a-zA-Z0-9]+(?:@end)?/g)) {
        refs.add(m[0]);
      }
    }

    expect(refs.size).toBeGreaterThan(25);
    for (const ref of refs) {
      const resolved = resolveUseAnimation(ref);
      expect(resolved.asset, `Missing UseAnimations icon registration for ${ref}`).not.toBeNull();
      expect(resolved.asset?.animationData).toBeTypeOf("object");
    }
  });

  it("keeps only the navbar train-car logo using mdi icons", () => {
    const mdiMatches: string[] = [];

    for (const [filePath, text] of Object.entries(sourceFiles)) {
      for (const m of text.matchAll(/mdi-[a-z0-9-]+/g)) {
        mdiMatches.push(`${filePath}:${m[0]}`);
      }
    }

    expect(mdiMatches).toEqual(["/src/App.vue:mdi-train-car"]);
  });
});
