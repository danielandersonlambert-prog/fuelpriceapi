function readTrimmed(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function readPositiveInteger(name: string, fallback: number): number {
  const raw = readTrimmed(name);
  if (raw === undefined || !/^\d+$/.test(raw)) {
    return fallback;
  }

  const value = Number(raw);
  return value > 0 ? value : fallback;
}

export const config = {
  eiaApiKey: readTrimmed("EIA_API_KEY"),
  port: readPositiveInteger("PORT", 3000),
  rateLimitMax: readPositiveInteger("RATE_LIMIT_MAX", 100),
  rateLimitWindowMs: readPositiveInteger("RATE_LIMIT_WINDOW_MS", 60_000),
  isVercel: process.env.VERCEL === "1",
};
