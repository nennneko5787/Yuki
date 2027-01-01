import type { MasterEmbedConfigInfo } from "@/lib/types";

export type WorkerEmbedMode = MasterEmbedConfigInfo["mode"];

const PROFILE_TIMEOUT_MS: Record<string, number> = {
  fast: 2_500,
  balanced: 8_000,
  quality: 12_000,
};

export function getWorkerEmbedSettings(): {
  mode: WorkerEmbedMode;
  timeoutMs: number;
  timeoutForProfile(profileId: string): number;
} {
  const rawMode = (process.env.YUKI_WORKER_EMBED_MODE || "auto").trim().toLowerCase();
  const mode: WorkerEmbedMode =
    rawMode === "local" || rawMode === "workers" ? rawMode : "auto";
  const rawTimeout = Number(process.env.YUKI_WORKER_EMBED_TIMEOUT_MS || "");
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.trunc(rawTimeout) : 0;
  return {
    mode,
    timeoutMs,
    timeoutForProfile(profileId: string): number {
      if (timeoutMs > 0) return timeoutMs;
      return PROFILE_TIMEOUT_MS[profileId] ?? 8_000;
    },
  };
}
