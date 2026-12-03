import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "dev.raffia.agent",
  appName: "Raffia Agent",
  webDir: "dist",
  backgroundColor: "#0c0e13",
  server: {
    // Allow HTTP LAN / Tailscale connections (e.g. http://192.168.x.x:3000) without mixed-content block
    androidScheme: "http",
    cleartext: true,
  },
};

export default config;
