import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    entry: ["src/panther/awsRelay.ts"],
    target: "node26",
    shims: true,
    deps: {
      alwaysBundle: (id) => !id.startsWith("node:"),
      neverBundle: [
        "cloudflare:workers",
        "cloudflare:sockets",
        "pg-native",
        "bufferutil",
        "utf-8-validate",
      ],
    },
  },
});
