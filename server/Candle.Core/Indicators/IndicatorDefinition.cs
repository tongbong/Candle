namespace Candle.Core.Indicators;

public enum IndicatorType { Sma, Ema, Bollinger, Rsi, Macd, Sar, Supertrend, RelativeStrength }

/// <summary>
/// An indicator requested by the trader. <see cref="Id"/> is chosen by the client to match the
/// values back to its chart series; <see cref="Benchmark"/> is the index symbol used by
/// <see cref="IndicatorType.RelativeStrength"/>.
/// </summary>
public sealed record IndicatorDefinition(
    string Id,
    IndicatorType Type,
    IReadOnlyDictionary<string, decimal>? Parameters = null,
    string? Benchmark = null)
{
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
public sealed record IndicatorValues(string Id, IReadOnlyDictionary<string, decimal?[]> Lines);
