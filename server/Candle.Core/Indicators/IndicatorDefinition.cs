namespace Candle.Core.Indicators;

public enum IndicatorType { Sma, Ema, Bollinger, Rsi, Macd, Sar, Supertrend, RelativeStrength, Breakouts }

/// <summary>
/// An indicator requested by the trader. <see cref="Id"/> is chosen by the client to match the
/// values back to its chart series.
/// </summary>
/// <param name="Benchmark">Symbol compared against by <see cref="IndicatorType.RelativeStrength"/>.</param>
/// <param name="BenchmarkProvider">Market data provider of the benchmark, which may differ from the session's.</param>
/// <param name="SourceId">
/// For a moving average, an earlier indicator to average instead of the closing price (e.g. a
/// moving average of the RSI); <paramref name="SourceLine"/> picks its line, the first by default.
/// Without <paramref name="SourceId"/>, a <paramref name="SourceLine"/> of <see cref="VolumeSource"/>
/// averages the volume.
/// </param>
public sealed record IndicatorDefinition(
    string Id,
    IndicatorType Type,
    IReadOnlyDictionary<string, decimal>? Parameters = null,
    string? Benchmark = null,
    string? BenchmarkProvider = null,
    string? SourceId = null,
    string? SourceLine = null,
    string? Interval = null)
{
    public const string VolumeSource = "volume";

    /// <summary>Identifies the benchmark series across providers.</summary>
    public string? BenchmarkKey => Benchmark is null ? null : $"{BenchmarkProvider}:{Benchmark}".ToUpperInvariant();

    public decimal Decimal(string name, decimal fallback) =>
        Parameters is not null && Parameters.TryGetValue(name, out var value) ? value : fallback;

    public int Period(string name, int fallback)
    {
        var value = Decimal(name, fallback);
        if (value < 1 || value > 1000 || value != Math.Floor(value))
            throw new ArgumentException($"Paramètre « {name} » invalide pour {Type} : entier entre 1 et 1000 attendu.");
        return (int)value;
    }
}

/// <summary>Values of each line of an indicator (e.g. upper / middle / lower), aligned with the bars.</summary>
/// <param name="Start">Index, among the bars shown, of the bar the first values belong to.</param>
public sealed record IndicatorValues(string Id, IReadOnlyDictionary<string, decimal?[]> Lines, int Start = 0);
