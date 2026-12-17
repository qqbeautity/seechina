import { defineConfig } from "@playwright/test";
const baseURL = "http://localhost:3000";
export default defineConfig({
  testDir: "tests",
  use: { baseURL },
  webServer: [
    { command: "npm run dev", url: baseURL },
    {
      command: "tsx local/test-server.ts",
      url: "http://127.0.0.1:3101/api/videos",
    },
    {
      command:
        "vite --mode integration --host 127.0.0.1 --port 3201 --strictPort",
      url: "http://127.0.0.1:3201",
    },
  ],
});
