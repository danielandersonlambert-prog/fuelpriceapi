import { config } from "./config";
import { HttpError } from "./errors";

const EIA_DATA_URL = "https://api.eia.gov/v2/petroleum/pri/gnd/data/";
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 5000;

const FUELS = {
  regular: {
    series: "EMM_EPMR_PTE_NUS_DPG",
    name: "U.S. Regular Gasoline",
  },
  midgrade: {
    series: "EMM_EPMM_PTE_NUS_DPG",
    name: "U.S. Midgrade Gasoline",
  },
  premium: {
    series: "EMM_EPMP_PTE_NUS_DPG",
    name: "U.S. Premium Gasoline",
  },
  diesel: {
    series: "EMD_EPD2D_PTE_NUS_DPG",
    name: "U.S. On-Highway Diesel",
  },
} as const;

type FuelType = keyof typeof FUELS;

const TIMEFRAMES = ["daily", "weekly", "monthly"] as const;

export type Timeframe = (typeof TIMEFRAMES)[number];

export interface FuelRecord {
  period: string;
  description: string;
  fuelType: string;
  price: number;
  amount: string;
  location: string;
}

export interface FuelPriceResult {
  found: boolean;
  type: FuelType;
  timeframe: Timeframe;
  name: string;
  series: string;
  frequency: string;
  count: number;
  message?: string;
  records: FuelRecord[];
}

interface EiaRow {
  period?: string;
  value?: string | number | null;
  units?: string;
  "series-description"?: string;
  "product-name"?: string;
  "area-name"?: string;
}

interface EiaPayload {
  response?: {
    frequency?: string;
    data?: EiaRow[];
  };
}

export function supportedFuelTypes(): FuelType[] {
  return Object.keys(FUELS) as FuelType[];
}

export function supportedTimeframes(): Timeframe[] {
  return [...TIMEFRAMES];
}

export function parseTimeframe(raw: string | undefined): Timeframe {
  const supported = supportedTimeframes().join(", ");

  if (raw === undefined || raw.trim() === "") {
    return "weekly";
  }

  if (raw.length > 16) {
    throw new HttpError(400, "timeframe must be 16 characters or fewer");
  }

  const key = raw.trim().toLowerCase();
  if (!/^[a-z]+$/.test(key)) {
    throw new HttpError(
      400,
      `timeframe must contain only letters. Supported timeframes: ${supported}`,
    );
  }

  if (!isTimeframe(key)) {
    throw new HttpError(400, `Unknown timeframe "${key}". Supported timeframes: ${supported}`);
  }

  return key;
}

export function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_LIMIT;
  }

  if (!/^\d+$/.test(raw.trim())) {
    throw new HttpError(400, "limit must be a positive whole number");
  }

  const limit = Number(raw);
  if (limit < 1 || limit > MAX_LIMIT) {
    throw new HttpError(400, `limit must be between 1 and ${MAX_LIMIT}`);
  }

  return limit;
}

const MAX_TYPE_LENGTH = 32;

export function parseFuelType(raw: string | undefined): FuelType {
  const supported = supportedFuelTypes().join(", ");

  if (raw === undefined || raw.trim() === "") {
    throw new HttpError(400, `type is required. Supported types: ${supported}`);
  }

  if (raw.length > MAX_TYPE_LENGTH) {
    throw new HttpError(400, "type must be 32 characters or fewer");
  }

  const key = raw.trim().toLowerCase();
  if (!/^[a-z]+$/.test(key)) {
    throw new HttpError(400, `type must contain only letters. Supported types: ${supported}`);
  }

  if (!Object.hasOwn(FUELS, key)) {
    throw new HttpError(400, `Unknown fuel type "${key}". Supported types: ${supported}`);
  }

  return key as FuelType;
}

export async function fetchFuelPrices(
  type: FuelType,
  limit: number,
  timeframe: Timeframe,
): Promise<FuelPriceResult> {
  const apiKey = config.eiaApiKey;
  if (!apiKey) {
    throw new HttpError(500, "EIA_API_KEY is not configured");
  }

  const fuel = FUELS[type];
  const params = new URLSearchParams();
  params.set("api_key", apiKey);
  params.set("frequency", timeframe);
  params.set("data[0]", "value");
  params.set("facets[series][]", fuel.series);
  params.set("sort[0][column]", "period");
  params.set("sort[0][direction]", "desc");
  params.set("offset", "0");
  params.set("length", String(limit));

  let response: Response;
  try {
    response = await fetch(`${EIA_DATA_URL}?${params.toString()}`, {
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new HttpError(502, "Unable to reach the EIA API");
  }

  let payload: EiaPayload;
  try {
    payload = (await response.json()) as EiaPayload;
  } catch {
    throw new HttpError(502, "EIA API returned an unreadable response");
  }

  if (!response.ok) {
    if (response.status === 400) {
      throw new HttpError(400, `EIA does not publish ${type} prices on a ${timeframe} timeframe`);
    }
    const message =
      response.status === 401 || response.status === 403
        ? "EIA rejected the API key"
        : "EIA request failed";
    throw new HttpError(502, message);
  }

  return fuelResultFromRows(
    type,
    timeframe,
    payload.response?.frequency,
    payload.response?.data ?? [],
  );
}

export function extractFuelRecord(row: EiaRow): FuelRecord | null {
  const period = text(row.period);
  const description = text(row["series-description"]);
  const fuelType = text(row["product-name"]);
  const price = toPrice(row.value);
  const amount = text(row.units);
  const location = text(row["area-name"]);

  if (!period || !description || !fuelType || price === null || !amount || !location) {
    return null;
  }

  return { period, description, fuelType, price, amount, location };
}

export function fuelResultFromRows(
  type: FuelType,
  timeframe: Timeframe,
  frequency: string | undefined,
  rows: EiaRow[],
): FuelPriceResult {
  const fuel = FUELS[type];
  const records = rows.flatMap((row) => {
    const record = extractFuelRecord(row);
    return record ? [record] : [];
  });
  const resolvedFrequency = frequency ?? timeframe;

  if (records.length === 0) {
    return {
      found: false,
      type,
      timeframe,
      name: fuel.name,
      series: fuel.series,
      frequency: resolvedFrequency,
      count: 0,
      message: `No ${timeframe} fuel price information found`,
      records: [],
    };
  }

  return {
    found: true,
    type,
    timeframe,
    name: fuel.name,
    series: fuel.series,
    frequency: resolvedFrequency,
    count: records.length,
    records,
  };
}

function isTimeframe(value: string): value is Timeframe {
  return (TIMEFRAMES as readonly string[]).includes(value);
}

function text(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function toPrice(value: EiaRow["value"]): number | null {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const price = typeof value === "number" ? value : Number(value);
  return Number.isFinite(price) ? price : null;
}
