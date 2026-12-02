import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { config } from "./config";
import { fetchFuelPrices, parseFuelType, parseLimit, parseTimeframe } from "./eia";
import { HttpError } from "./errors";

const app = express();

if (config.isVercel) {
  app.set("trust proxy", 1);
}

app.use((req, _res, next) => {
  const url = req.url ?? "";
  if (url === "/api") {
    req.url = "/";
  } else if (url.startsWith("/api/")) {
    req.url = url.slice(4);
  } else if (url.startsWith("/api?")) {
    req.url = `/${url.slice(4)}`;
  }
  next();
});

const limiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  limit: config.rateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === "/health",
  handler: (_req, res) => {
    res.status(429).json({ error: "Too many requests. Try again later." });
  },
});

app.use(cors());
app.use(express.json());
app.use(limiter);

app.get("/health", (_req, res) => {
  const eiaConfigured = Boolean(config.eiaApiKey);
  res.status(eiaConfigured ? 200 : 503).json({
    status: eiaConfigured ? "ok" : "degraded",
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    eia: eiaConfigured ? "configured" : "missing",
  });
});

app.get("/fuel", async (req, res) => {
  const type = parseFuelType(requireSingleString(req.query.type, "type"));
  const timeframe = parseTimeframe(requireSingleString(req.query.timeframe, "timeframe"));
  const limit = parseLimit(queryValue(req.query.limit));
  const prices = await fetchFuelPrices(type, limit, timeframe);
  res.json(prices);
});

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }

  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

export default app;

if (!config.isVercel) {
  app.listen(config.port, () => {
    console.log(`Fuel price API listening on port ${config.port}`);
  });
}

function requireSingleString(value: unknown, name: string): string | undefined {
  if (Array.isArray(value)) {
    throw new HttpError(400, `${name} must be a single value`);
  }
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new HttpError(400, `${name} must be a string`);
  }
  return value;
}

function queryValue(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && typeof value[0] === "string") {
    return value[0];
  }
  return undefined;
}

