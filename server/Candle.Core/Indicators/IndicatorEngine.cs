using Candle.Core.Market;
using Skender.Stock.Indicators;

namespace Candle.Core.Indicators;

public static class IndicatorEngine
{
    /// <summary>
    /// Computes one indicator over <paramref name="bars"/>. Every line has one value per bar,
    /// null while the indicator is still warming up.
    /// </summary>
    /// <param name="benchmark">Index bars, required for <see cref="IndicatorType.RelativeStrength"/>.</param>
    /// <param name="interval">Unit of the bars ("1d", "1w", "1mo"), used to align the benchmark with them.</param>
    public static IReadOnlyDictionary<string, decimal?[]> Compute(
        IndicatorDefinition definition, IReadOnlyList<Bar> bars, IReadOnlyList<Bar>? benchmark, string interval)
    {
        var quotes = bars.Select(b => new Quote
        {
            Date = b.Time.UtcDateTime, Open = b.Open, High = b.High, Low = b.Low, Close = b.Close, Volume = b.Volume,
        }).ToList();

        return definition.Type switch
        {
            IndicatorType.Sma => Lines(("value", quotes.GetSma(definition.Period("period", 20)).Select(r => D(r.Sma)))),
            IndicatorType.Ema => Lines(("value", quotes.GetEma(definition.Period("period", 20)).Select(r => D(r.Ema)))),
            IndicatorType.Bollinger => Bollinger(quotes, definition),
            IndicatorType.Rsi => Lines(("value", quotes.GetRsi(definition.Period("period", 14)).Select(r => D(r.Rsi)))),
            IndicatorType.Macd => Macd(quotes, definition),
            IndicatorType.Sar => Lines(("value", quotes.GetParabolicSar(
                (double)definition.Decimal("step", 0.02m), (double)definition.Decimal("max", 0.2m)).Select(r => D(r.Sar)))),
            IndicatorType.Supertrend => Supertrend(quotes, definition),
            IndicatorType.RelativeStrength => RelativeStrength(bars, benchmark
                ?? throw new ArgumentException("La force relative nécessite un indice de référence."), interval, definition.Period("period", 52)),
            IndicatorType.Breakouts => Breakouts.Compute(bars),
            _ => throw new ArgumentException($"Indicateur inconnu : {definition.Type}."),
        };
    }

    private static Dictionary<string, decimal?[]> Bollinger(List<Quote> quotes, IndicatorDefinition definition)
    {
        var results = quotes.GetBollingerBands(definition.Period("period", 20), (double)definition.Decimal("stdDev", 2m)).ToList();
        return Lines(
            ("upper", results.Select(r => D(r.UpperBand))),
            ("middle", results.Select(r => D(r.Sma))),
            ("lower", results.Select(r => D(r.LowerBand))));
    }

    private static Dictionary<string, decimal?[]> Macd(List<Quote> quotes, IndicatorDefinition definition)
    {
        var results = quotes.GetMacd(definition.Period("fast", 12), definition.Period("slow", 26), definition.Period("signal", 9)).ToList();
        return Lines(
            ("macd", results.Select(r => D(r.Macd))),
            ("signal", results.Select(r => D(r.Signal))),
            ("histogram", results.Select(r => D(r.Histogram))));
    }

    /// <summary>The band under the price in an uptrend, above it in a downtrend; the other is null.</summary>
    private static Dictionary<string, decimal?[]> Supertrend(List<Quote> quotes, IndicatorDefinition definition)
    {
        var results = quotes.GetSuperTrend(definition.Period("period", 10), (double)definition.Decimal("multiplier", 3m)).ToList();
        return Lines(
            ("up", results.Select(r => D(r.LowerBand))),
            ("down", results.Select(r => D(r.UpperBand))));
    }

    /// <summary>
    /// Mansfield relative strength: how far the price/benchmark ratio stands above its moving
    /// average, in percent. It oscillates around 0, positive while the asset outperforms the index.
    /// </summary>
    public static Dictionary<string, decimal?[]> RelativeStrength(
        IReadOnlyList<Bar> bars, IReadOnlyList<Bar> benchmark, string interval, int period)
    {
        var ratio = new decimal?[bars.Count];
        var j = -1;
        for (var i = 0; i < bars.Count; i++)
        {
            // Latest benchmark bar opened before this bar ends. Markets in other time zones open
            // their bars at other hours, so an exact time match would rarely line up.
            var end = Intervals.BarEnd(interval, bars[i].Time);
            while (j + 1 < benchmark.Count && benchmark[j + 1].Time < end)
                j++;
            if (j >= 0 && benchmark[j].Close != 0)
                ratio[i] = bars[i].Close / benchmark[j].Close;
        }

        var average = SimpleMovingAverage(ratio, period);
        var value = ratio.Select((r, i) => r is { } x && average[i] is { } a && a != 0
            ? Math.Round((x / a - 1m) * 100m, 6)
            : (decimal?)null).ToArray();
        return new Dictionary<string, decimal?[]> { ["value"] = value };
    }

    /// <summary>A moving average applied to another indicator's line rather than to prices.</summary>
    public static Dictionary<string, decimal?[]> ComputeOnSeries(IndicatorDefinition definition, decimal?[] source) =>
        definition.Type switch
        {
            IndicatorType.Sma => new() { ["value"] = SimpleMovingAverage(source, definition.Period("period", 20)) },
            IndicatorType.Ema => new() { ["value"] = ExponentialMovingAverage(source, definition.Period("period", 20)) },
            _ => throw new ArgumentException("Seules les moyennes mobiles peuvent s'appliquer à un autre indicateur."),
        };

    /// <summary>Average of the last <paramref name="period"/> values, null unless all of them are known.</summary>
    public static decimal?[] SimpleMovingAverage(decimal?[] values, int period)
    {
        var result = new decimal?[values.Length];
        decimal sum = 0;
        var known = 0;
        for (var i = 0; i < values.Length; i++)
        {
            if (values[i] is { } v) { sum += v; known++; }
            if (i >= period && values[i - period] is { } old) { sum -= old; known--; }
            if (i >= period - 1 && known == period)
                result[i] = Math.Round(sum / period, 10);
        }
        return result;
    }

    /// <summary>
    /// EMA seeded with the simple average of the first <paramref name="period"/> known values;
    /// a gap in the source restarts it.
    /// </summary>
    public static decimal?[] ExponentialMovingAverage(decimal?[] values, int period)
    {
        var result = new decimal?[values.Length];
        var k = 2m / (period + 1);
        decimal? ema = null;
        var run = 0;
        for (var i = 0; i < values.Length; i++)
        {
            if (values[i] is not { } v)
            {
                ema = null;
                run = 0;
                continue;
            }
            run++;
            if (ema is { } previous)
                ema = previous + k * (v - previous);
            else if (run == period)
                ema = values.Skip(i - period + 1).Take(period).Sum() / period;
            result[i] = ema is { } e ? Math.Round(e, 10) : null;
        }
        return result;
    }

    private static Dictionary<string, decimal?[]> Lines(params (string Name, IEnumerable<decimal?> Values)[] lines) =>
        lines.ToDictionary(l => l.Name, l => l.Values.ToArray());

    private static decimal? D(double? value) =>
        value is { } v && double.IsFinite(v) ? (decimal)v : null;

    private static decimal? D(decimal? value) => value;
}
