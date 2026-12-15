import { build, type Plugin } from "vite-plus";
import { FORK_APP_NAME, TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";

const source = "src/panther/chrome-extension";
export const chromeSidePanelHtml = `${source}/sidepanel.html`;
export const chromeExtensionOutDir = "dist-chrome-extension";
const minimumChromeVersion = "126";
export const chromeExtensionBuildTarget = `chrome${minimumChromeVersion}`;

export function pantherChromeExtension(version: string): Plugin {
  return {
    name: "panther:chrome-extension",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: JSON.stringify(
          {
            manifest_version: 3,
            name: FORK_APP_NAME,
            version,
            description: "Open Panther threads, add context, and share a tab for browser control.",
            minimum_chrome_version: minimumChromeVersion,
            icons: { 16: "favicon-16x16.png", 32: "favicon-32x32.png", 192: "icon-192x192.png" },
            action: { default_title: `Open ${FORK_APP_NAME}` },
            side_panel: { default_path: chromeSidePanelHtml },
            background: { service_worker: "worker.js", type: "module" },
            permissions: ["activeTab", "contextMenus", "debugger", "sidePanel", "storage"],
            optional_host_permissions: ["http://*/*", "https://*/*"],
            content_scripts: [
              {
                matches: [`https://${TITLECAT_ADMIN_HOSTNAME}/*`],
                js: ["titlecat-content.js"],
                run_at: "document_idle",
              },
            ],
            content_security_policy: {
              extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none';",
            },
          },
          null,
          2,
        ),
      });
    },
    async writeBundle() {
      await Promise.all(
        (
          [
            ["worker", "es"],
            ["titlecat-content", "iife"],
          ] as const
        ).map(([name, format]) =>
          build({
            configFile: false,
            publicDir: false,
            logLevel: "warn",
            build: {
              outDir: chromeExtensionOutDir,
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
