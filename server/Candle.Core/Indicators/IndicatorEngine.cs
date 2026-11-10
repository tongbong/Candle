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
    /// <param name="interval">Bar duration, used to align the benchmark with the bars.</param>
    public static IReadOnlyDictionary<string, decimal?[]> Compute(
        IndicatorDefinition definition, IReadOnlyList<Bar> bars, IReadOnlyList<Bar>? benchmark, TimeSpan interval)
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
    /// Price relative to the benchmark, rebased to 100 on the first bar, and its moving average:
    /// a ratio above its average means the asset is outperforming the index.
    /// </summary>
    public static Dictionary<string, decimal?[]> RelativeStrength(
        IReadOnlyList<Bar> bars, IReadOnlyList<Bar> benchmark, TimeSpan interval, int period)
    {
        var ratio = new decimal?[bars.Count];
        decimal? baseRatio = null;
        var j = -1;
        for (var i = 0; i < bars.Count; i++)
        {
            // Latest benchmark bar opened before this bar ends. Markets in other time zones open
            // their bars at other hours, so an exact time match would rarely line up.
            var end = bars[i].Time + interval;
            while (j + 1 < benchmark.Count && benchmark[j + 1].Time < end)
                j++;
            if (j < 0 || benchmark[j].Close == 0)
                continue;

            var raw = bars[i].Close / benchmark[j].Close;
            baseRatio ??= raw;
            ratio[i] = Math.Round(raw / baseRatio.Value * 100m, 6);
        }

        var average = new decimal?[bars.Count];
        for (var i = period - 1; i < bars.Count; i++)
        {
            var window = ratio.Skip(i - period + 1).Take(period).ToList();
            if (window.All(v => v.HasValue))
                average[i] = Math.Round(window.Sum()!.Value / period, 6);
        }

        return new Dictionary<string, decimal?[]> { ["ratio"] = ratio, ["average"] = average };
    }

    private static Dictionary<string, decimal?[]> Lines(params (string Name, IEnumerable<decimal?> Values)[] lines) =>
        lines.ToDictionary(l => l.Name, l => l.Values.ToArray());

    private static decimal? D(double? value) =>
        value is { } v && double.IsFinite(v) ? (decimal)v : null;

    private static decimal? D(decimal? value) => value;
}
