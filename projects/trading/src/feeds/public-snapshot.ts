import {
  fromPriceMicros,
  toPriceMicros,
  type Exchange,
  type PriceMicros,
} from '../types.ts';

export interface PublicMarketSummary {
  readonly exchange: Exchange;
  readonly symbol: string;
  readonly question: string;
  readonly bestBid: number | null;
  readonly bestAsk: number | null;
  readonly tickSize: number | null;
  readonly fetchedAtIso: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseOptionalPrice(value: unknown): PriceMicros | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) {
    return toPriceMicros(value);
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
      return toPriceMicros(parsed);
    }
  }
  return null;
}

async function fetchJson(url: string, timeoutMs = 10_000): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': 'jasonkeung-trading-research/0.1' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${url}`);
    }
    return (await response.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchPolymarketUsPublicMarkets(limit = 5): Promise<readonly PublicMarketSummary[]> {
  const payload = await fetchJson(
    `https://gateway.polymarket.us/v1/markets?active=true&closed=false&limit=${limit}`,
  );
  if (!isRecord(payload) || !Array.isArray(payload.markets)) {
    return [];
  }
  const fetchedAtIso = new Date().toISOString();
  const results: PublicMarketSummary[] = [];
  for (const item of payload.markets) {
    if (!isRecord(item)) continue;
    const symbol = typeof item.slug === 'string' ? item.slug : String(item.id ?? '');
    const question = typeof item.question === 'string' ? item.question : symbol;
    const tickSize =
      typeof item.orderPriceMinTickSize === 'number' ? item.orderPriceMinTickSize : null;
    const bestBid = parseOptionalPrice(item.bestBid);
    const bestAsk = parseOptionalPrice(item.bestAsk);
    results.push({
      exchange: 'polymarket_us',
      symbol,
      question,
      bestBid: bestBid === null ? null : fromPriceMicros(bestBid),
      bestAsk: bestAsk === null ? null : fromPriceMicros(bestAsk),
      tickSize,
      fetchedAtIso,
    });
  }
  return results;
}

export async function fetchKalshiPublicMarkets(limit = 5): Promise<readonly PublicMarketSummary[]> {
  const payload = await fetchJson(
    `https://api.elections.kalshi.com/trade-api/v2/markets?status=open&mve_filter=exclude&limit=${limit}`,
  );
  if (!isRecord(payload) || !Array.isArray(payload.markets)) {
    return [];
  }
  const fetchedAtIso = new Date().toISOString();
  const results: PublicMarketSummary[] = [];
  for (const item of payload.markets) {
    if (!isRecord(item)) continue;
    const symbol = typeof item.ticker === 'string' ? item.ticker : '';
    const question = typeof item.title === 'string' ? item.title : symbol;
    const bidDollars = parseOptionalPrice(item.yes_bid_dollars);
    const askDollars = parseOptionalPrice(item.yes_ask_dollars);
    results.push({
      exchange: 'kalshi',
      symbol,
      question,
      bestBid: bidDollars === null ? null : fromPriceMicros(bidDollars),
      bestAsk: askDollars === null ? null : fromPriceMicros(askDollars),
      tickSize: 0.01,
      fetchedAtIso,
    });
  }
  return results;
}

export async function fetchPolymarketIntlPublicMarkets(limit = 5): Promise<readonly PublicMarketSummary[]> {
  const payload = await fetchJson(
    `https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=${limit}`,
  );
  if (!Array.isArray(payload)) {
    return [];
  }
  const fetchedAtIso = new Date().toISOString();
  const results: PublicMarketSummary[] = [];
  for (const item of payload) {
    if (!isRecord(item)) continue;
    const symbol = typeof item.slug === 'string' ? item.slug : String(item.id ?? '');
    const question = typeof item.question === 'string' ? item.question : symbol;
    const bestBid = parseOptionalPrice(item.bestBid);
    const bestAsk = parseOptionalPrice(item.bestAsk);
    results.push({
      exchange: 'polymarket_intl',
      symbol,
      question,
      bestBid: bestBid === null ? null : fromPriceMicros(bestBid),
      bestAsk: bestAsk === null ? null : fromPriceMicros(bestAsk),
      tickSize: typeof item.orderPriceMinTickSize === 'number' ? item.orderPriceMinTickSize : 0.01,
      fetchedAtIso,
    });
  }
  return results;
}
