import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  // Built output, release scripts and one-off verification tools are not linted source.
  { ignores: ["dist/**", "dist-electron/**", "build/**", "out/**", "coverage/**", "node_modules/**", "release/**", "scripts/**", "tools/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // The compiler-grade rules (refs / immutability / purity / set-state-in-effect /
      // preserve-manual-memoization) are written for React-Compiler-transpiled code and
      // reject this codebase's deliberate imperative architecture on sight: JellySlider's
      // springs are advanced in render by design, and VideoPlayer mirrors stream-lifecycle
      // callbacks through refs so a fresh identity can never re-tear hls.js mid-playback
      // (the comments in those files spell the reasoning out). The battle-tested pair -
      // rules-of-hooks and exhaustive-deps - stays on.
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/purity": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/preserve-manual-memoization": "off",
      // Its companion diagnostic flags any library the compiler cannot memoize (TanStack Virtual
      // here); we do not run the compiler, so the note does not apply to shipped code.
      "react-hooks/incompatible-library": "off",
      // The codebase leans on non-null assertions after its own guards; leaving the rule on
      // would bury the findings that matter.
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    // Scripts that run inside the page before any bundle (theme, splash): browser globals only.
    files: ["src/renderer/public/*.js"],
    languageOptions: { globals: { document: "readonly", window: "readonly", localStorage: "readonly", MutationObserver: "readonly", setTimeout: "readonly" } },
    rules: {},
  },
);
