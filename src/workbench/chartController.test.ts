import { describe, expect, it } from "vitest";

import {
  PRICE_SERIES_FORMAT,
  buildStrategyMarkers,
  resolveTradeMarkerTime,
} from "./chartController";
import { STRATEGIES } from "./strategies";
import type { BacktestResult, CandleRow } from "./types";

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

describe("chartController strategy markers and series formatting", () => {
  it("anchors BUY and EXIT markers to the execution candle open_time rather than shifting onto the next bar", () => {
    const candles = buildWeeklyCandles([10, 11, 12, 13, 14]);
    const result: BacktestResult = {
      strategyLabel: "EMA 20/50 Cross",
      tradeCount: 1,
      winRate: 100,
      totalReturnPct: 18.1818,
      maxDrawdownPct: 0,
      trades: [
        {
          entryTime: candles[1].close_time_utc,
          exitTime: candles[3].close_time_utc,
          entryPrice: candles[1].close,
          exitPrice: candles[3].close,
          returnPct: ((candles[3].close - candles[1].close) / candles[1].close) * 100,
        },
      ],
    };

    const markers = buildStrategyMarkers(candles, result);

    expect(markers).toHaveLength(2);
    expect(markers[0]).toMatchObject({
      time: Math.floor(candles[1].open_time / 1000),
      text: "BUY",
      position: "belowBar",
    });
    expect(markers[1]).toMatchObject({
      time: Math.floor(candles[3].open_time / 1000),
      text: "EXIT +",
      position: "aboveBar",
    });
  });

  it("keeps penultimate-bar entries separate from final-bar forced exits", () => {
    const candles = buildWeeklyCandles([20, 21, 19]);
    const result: BacktestResult = {
      strategyLabel: "EMA 20/50 Cross",
      tradeCount: 1,
      winRate: 0,
      totalReturnPct: -9.5238,
      maxDrawdownPct: -9.5238,
      trades: [
        {
          entryTime: candles[1].close_time_utc,
          exitTime: candles[2].close_time_utc,
          entryPrice: candles[1].close,
          exitPrice: candles[2].close,
          returnPct: -9.5238,
        },
      ],
    };

    const markers = buildStrategyMarkers(candles, result);

    expect(markers.map((marker) => ({ time: marker.time, text: marker.text }))).toEqual([
      { time: Math.floor(candles[1].open_time / 1000), text: "BUY" },
      { time: Math.floor(candles[2].open_time / 1000), text: "EXIT -" },
    ]);
  });

  it("aligns EMA 20/50 Cross trade markers to the exact execution bars across closed and open trades", () => {
    const candles = buildWeeklyCandles([
      ...Array<number>(55).fill(100),
      ...Array<number>(8).fill(112),
      ...Array<number>(15).fill(92),
      ...Array<number>(10).fill(118),
    ]);
    // Simulate a partial trailing week (like Dukascopy weekly reference edge bars)
    const last = candles[candles.length - 1];
    last.close_time = last.open_time + THREE_DAYS_MS - 1;
    last.close_time_utc = new Date(last.close_time).toISOString();

    const emaCross = STRATEGIES.find((strategy) => strategy.id === "ema-cross");
    if (!emaCross) {
      throw new Error("Missing ema-cross strategy");
    }

    const result = emaCross.run(candles);
    expect(result).not.toBeNull();
    expect(result?.trades.length).toBeGreaterThanOrEqual(2);

    const candleByOpenSec = new Map(
      candles.map((row) => [Math.floor(row.open_time / 1000), row] as const),
    );
    const markers = buildStrategyMarkers(candles, result);
    expect(markers).toHaveLength((result?.trades.length ?? 0) * 2);

    for (let index = 0; index < (result?.trades.length ?? 0); index += 1) {
      const trade = result!.trades[index];
      const buyMarker = markers[index * 2];
      const exitMarker = markers[index * 2 + 1];

      const buyCandle = candleByOpenSec.get(buyMarker.time as number);
      const exitCandle = candleByOpenSec.get(exitMarker.time as number);

      expect(buyCandle?.close_time_utc).toBe(trade.entryTime);
      expect(buyCandle?.close).toBe(trade.entryPrice);
      expect(exitCandle?.close_time_utc).toBe(trade.exitTime);
      expect(exitCandle?.close).toBe(trade.exitPrice);
    }
  });

  it("returns null for unparseable marker timestamps and configures 3-decimal per-series price formatting", () => {
    const candles = buildWeeklyCandles([10, 11]);
    expect(resolveTradeMarkerTime(candles, "not-a-date")).toBeNull();
    expect(PRICE_SERIES_FORMAT).toEqual({
      type: "price",
      precision: 3,
      minMove: 0.001,
    });
  });
});

function buildWeeklyCandles(closes: number[]): CandleRow[] {
  const mondayStart = Date.UTC(2026, 2, 2, 0, 0, 0, 0);

  return closes.map((close, index) => {
    const openTime = mondayStart + index * ONE_WEEK_MS;
    const closeTime = openTime + ONE_WEEK_MS - 1;

    return {
      open_time: openTime,
      close_time: closeTime,
      open_time_utc: new Date(openTime).toISOString(),
      close_time_utc: new Date(closeTime).toISOString(),
      symbol: "XAGUSD",
      interval: "1w",
      open: close,
      high: close + 0.5,
      low: close - 0.5,
      close,
      volume: 1000 + index * 100,
      trade_count: 0,
    };
  });
}
