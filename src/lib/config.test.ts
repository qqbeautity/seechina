import { expect, test } from "vitest";
import { clientConfig } from "./config.js";

test("local modes need no cloud config", () => {
  for (const mode of ["demo", "test", "integration"])
    expect(clientConfig(mode, {})).toEqual({
      apiBase: "",
      mediaBase: "/api/videos/media/",
      privacyVersion: "demo",
    });
});

test("cloud modes require HTTPS public config and name missing keys", () => {
  expect(() => clientConfig("preview", {})).toThrow(
    "VITE_API_BASE, VITE_MEDIA_BASE, VITE_PRIVACY_VERSION",
  );
  expect(() =>
    clientConfig("production", {
      VITE_API_BASE: "http://api.example.org",
      VITE_MEDIA_BASE: "https://cdn.example.org/media/",
      VITE_PRIVACY_VERSION: "2026-12",
    }),
  ).toThrow("VITE_API_BASE");
  expect(
    clientConfig("production", {
      VITE_API_BASE: "https://api.example.org",
      VITE_MEDIA_BASE: "https://cdn.example.org/media/",
      VITE_PRIVACY_VERSION: "2026-12",
    }),
  ).toEqual({
    apiBase: "https://api.example.org",
    mediaBase: "https://cdn.example.org/media/",
    privacyVersion: "2026-12",
  });
});
