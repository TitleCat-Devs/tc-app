import { build, type Plugin } from "vite-plus";
import { FORK_APP_NAME, TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { isChromeVersion } from "@t3tools/shared/panther/chromeExtension";
import {
  chromeConnectionOrigins,
  chromeMicrophoneHtml,
  chromeThreadPreviewHtml,
} from "../../src/panther/chrome-extension/runtime";

const source = "src/panther/chrome-extension";
export const chromeSidePanelHtml = `${source}/sidepanel.html`;
export const chromeExtensionOutDir = "dist-chrome-extension";
const minimumChromeVersion = "126";
export const chromeExtensionBuildTarget = `chrome${minimumChromeVersion}`;

export function pantherChromeExtension(version: string, pantherRelayUrl: string): Plugin {
  if (!isChromeVersion(version)) throw new Error("Invalid Panther Chrome extension version.");
  return {
    name: "panther:chrome-extension",
    apply: "build",
    config: () => ({
      build: { rolldownOptions: { input: [chromeMicrophoneHtml, chromeThreadPreviewHtml] } },
    }),
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: JSON.stringify(
          {
            manifest_version: 3,
            name: `${FORK_APP_NAME} for Chrome`,
            version,
            description: "Open Panther threads, add context, and let them control Chrome.",
            minimum_chrome_version: minimumChromeVersion,
            icons: { 16: "favicon-16x16.png", 32: "favicon-32x32.png", 192: "icon-192x192.png" },
            action: { default_title: `Open ${FORK_APP_NAME}` },
            side_panel: { default_path: chromeSidePanelHtml },
            background: { service_worker: "worker.js", type: "module" },
            permissions: [
              "activeTab",
              "alarms",
              "contextMenus",
              "debugger",
              "scripting",
              ...(pantherRelayUrl ? ["identity"] : []),
              "sidePanel",
              "storage",
            ],
            host_permissions: chromeConnectionOrigins(pantherRelayUrl),
            optional_host_permissions: ["http://*/*", "https://*/*"],
            content_scripts: [
              {
                matches: [`https://${TITLECAT_ADMIN_HOSTNAME}/*`],
                js: ["titlecat-content.js"],
                run_at: "document_idle",
              },
            ],
            sandbox: { pages: [chromeThreadPreviewHtml] },
            content_security_policy: {
              extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none';",
              sandbox:
                "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data: blob:; base-uri 'none'; form-action 'none';",
            },
          },
          null,
          2,
        ),
      });
    },
    async writeBundle({ dir }) {
      await Promise.all(
        (
          [
            ["worker", "es"],
            ["titlecat-content", "iife"],
            ["workspace-content", "iife"],
          ] as const
        ).map(([name, format]) =>
          build({
            configFile: false,
            publicDir: false,
            logLevel: "warn",
            define: {
              "import.meta.env.VITE_PANTHER_CONNECT_BUNDLE_VALUE": JSON.stringify(
                `panther-connect-runtime=${pantherRelayUrl}`,
              ),
            },
            build: {
              outDir: dir ?? chromeExtensionOutDir,
              emptyOutDir: false,
              target: chromeExtensionBuildTarget,
              lib: {
                entry: `${source}/${name}.js`,
                name: "PantherChrome",
                formats: [format],
                fileName: () => `${name}.js`,
              },
            },
          }),
        ),
      );
    },
  };
}
