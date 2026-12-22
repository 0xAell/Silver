import type {
  CandleRow,
  CoverageEntry,
  DatasetDefinition,
  DatasetMetaSummary,
  DatasetOverview,
  Interval,
  LoadedDataset,
} from "./types";
import { parseCandleCsv } from "./candleValidation";
import {
  isUtcTimestampTextForMs,
  isValidUtcTimestampText,
  parseUtcTimestampTextToMs,
} from "./timestampValidation";

interface RawMetadataCoverage {
  interval: Interval;
  rows: number;
  first_open_time?: number;
  first_open_time_utc: string;
  last_close_time?: number;
  last_close_time_utc: string;
}

interface RawMetadata {
  source?: string;
  api_url?: string;
  downloaded_at_utc?: string;
  note?: string;
  pair?: {
    pair_id?: string;
    display_name?: string;
  };
  coverage?: RawMetadataCoverage[];
}

interface FetchResponseLike {
  ok: boolean;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

type FetchLike = (path: string, init?: RequestInit) => Promise<FetchResponseLike>;

function buildCoverage(interval: Interval, candles: CandleRow[]): CoverageEntry {
  const first = candles[0];
  const last = candles[candles.length - 1];

  if (!first || !last) {
    throw new Error(`No candles available for ${interval}`);
  }

  return {
    interval,
    rows: candles.length,
    first_open_time_utc: first.open_time_utc,
    last_close_time_utc: last.close_time_utc,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeDownloadedAtUtc(value: unknown): string | undefined {
  const text = normalizeNonEmptyString(value);
  return text && isValidUtcTimestampText(text) ? text : undefined;
}

function mapMetadata(definition: DatasetDefinition, metadata: RawMetadata): DatasetMetaSummary {
  const pair = isPlainObject(metadata.pair) ? metadata.pair : undefined;
  return {
    sourceLabel: normalizeNonEmptyString(metadata.source) ?? definition.source,
    displayName: normalizeNonEmptyString(pair?.display_name) ?? definition.market,
    downloadedAtUtc: normalizeDownloadedAtUtc(metadata.downloaded_at_utc),
    pairId: normalizeNonEmptyString(pair?.pair_id),
    apiUrl: normalizeNonEmptyString(metadata.api_url),
    note: normalizeNonEmptyString(metadata.note),
  };
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function parseCoverageTimestamp(rawValue: unknown, expectedMs: unknown): number | null {
  if (typeof rawValue !== "string" || rawValue.trim().length === 0) {
    return null;
  }

  if (expectedMs === undefined) {
    return parseUtcTimestampTextToMs(rawValue);
  }

  if (
    typeof expectedMs !== "number" ||
    !Number.isSafeInteger(expectedMs) ||
    !isUtcTimestampTextForMs(rawValue, expectedMs)
  ) {
    return null;
  }

  return expectedMs;
}

function isValidCoverageEntry(
  definition: DatasetDefinition,
  entry: unknown,
): entry is RawMetadataCoverage & CoverageEntry {
  if (!isPlainObject(entry)) {
    return false;
  }

  const firstOpenTime = parseCoverageTimestamp(
    entry.first_open_time_utc,
    entry.first_open_time,
  );
  const lastCloseTime = parseCoverageTimestamp(
    entry.last_close_time_utc,
    entry.last_close_time,
  );

  return (
    typeof entry.interval === "string" &&
    definition.intervals.includes(entry.interval as Interval) &&
    isPositiveSafeInteger(entry.rows) &&
    firstOpenTime !== null &&
    lastCloseTime !== null &&
    firstOpenTime <= lastCloseTime
  );
}

function normalizeCoverage(
  definition: DatasetDefinition,
  coverage: unknown,
): CoverageEntry[] {
  if (!Array.isArray(coverage) || !coverage.length) {
    return [];
  }

  const deduped = new Map<Interval, CoverageEntry>();
  for (const entry of coverage) {
    if (!isValidCoverageEntry(definition, entry)) {
      continue;
    }

    deduped.set(entry.interval, {
      interval: entry.interval,
      rows: entry.rows,
      first_open_time_utc: entry.first_open_time_utc.trim(),
      last_close_time_utc: entry.last_close_time_utc.trim(),
    });
  }

  return definition.intervals
    .map((interval) => deduped.get(interval))
    .filter((entry): entry is CoverageEntry => Boolean(entry));
}

export class DataRepository {
  constructor(
    private readonly fetcher: FetchLike = (path, init) => globalThis.fetch(path, init),
  ) {}

  private readonly overviewCache = new Map<string, Promise<DatasetOverview>>();
  private readonly datasetCache = new Map<string, Promise<LoadedDataset>>();

  async loadOverview(definition: DatasetDefinition): Promise<DatasetOverview> {
    return this.loadCached(
      this.overviewCache,
      definition.id,
      () => this.buildOverview(definition),
    );
  }

  async loadDataset(definition: DatasetDefinition, interval: Interval): Promise<LoadedDataset> {
    if (!definition.intervals.includes(interval)) {
      throw new Error(`${definition.label} does not support ${interval}`);
    }

    const cacheKey = `${definition.id}:${interval}`;
    return this.loadCached(
      this.datasetCache,
      cacheKey,
      () => this.buildDataset(definition, interval),
    );
  }

  private async buildOverview(definition: DatasetDefinition): Promise<DatasetOverview> {
    let metadata: RawMetadata | null = null;
    if (definition.metadataPath) {
      try {
        const payload = await this.fetchJson<unknown>(definition.metadataPath);
        metadata = isPlainObject(payload) ? (payload as RawMetadata) : null;
      } catch {
        metadata = null;
      }
    }

    const coverageByInterval = new Map<Interval, CoverageEntry>(
      normalizeCoverage(definition, metadata?.coverage).map((entry) => [entry.interval, entry] as const),
    );
    const missingIntervals = definition.intervals.filter(
      (interval) => !coverageByInterval.has(interval),
    );

    if (missingIntervals.length) {
      const derivedCoverage = await Promise.all(
        missingIntervals.map(async (interval) => {
          const dataset = await this.loadDataset(definition, interval);
          return dataset.coverage;
        }),
      );

      for (const entry of derivedCoverage) {
        coverageByInterval.set(entry.interval, entry);
      }
    }

    const coverage = definition.intervals
      .map((interval) => coverageByInterval.get(interval))
      .filter((entry): entry is CoverageEntry => Boolean(entry));

    if (!coverage.length) {
      throw new Error(`No coverage available for ${definition.label}`);
    }

    return {
      definition,
      coverage,
      meta: metadata
        ? mapMetadata(definition, metadata)
        : {
            sourceLabel: definition.source,
            displayName: definition.market,
          },
    };
  }

  private async buildDataset(
    definition: DatasetDefinition,
    interval: Interval,
  ): Promise<LoadedDataset> {
    const csvText = await this.fetchText(definition.csvPath(interval));
    const candles = parseCandleCsv(csvText, {
      expectedInterval: interval,
      datasetLabel: `${definition.label} ${interval}`,
    });

    return {
      definition,
      interval,
      candles,
      coverage: buildCoverage(interval, candles),
    };
  }

  private loadCached<T>(
    cache: Map<string, Promise<T>>,
    key: string,
    loader: () => Promise<T>,
  ): Promise<T> {
    const cached = cache.get(key);
    if (cached) {
      return cached;
    }

    const promise = loader().catch((error) => {
      cache.delete(key);
      throw error;
    });
    cache.set(key, promise);
    return promise;
  }

  private async fetchText(path: string): Promise<string> {
    const response = await this.fetcher(path, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Failed to load ${path}`);
    }
    return response.text();
  }

  private async fetchJson<T>(path: string): Promise<T> {
    const response = await this.fetcher(path, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Failed to load ${path}`);
    }
    return response.json() as Promise<T>;
  }
}
