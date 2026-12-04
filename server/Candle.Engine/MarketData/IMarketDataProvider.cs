using Candle.Core.Market;

namespace Candle.Engine.MarketData;

public interface IMarketDataProvider
{
    string Name { get; }

    IReadOnlyCollection<string> Intervals { get; }

    /// <summary>
    /// Ratio of calendar time to trading time. Used to widen the requested window so that markets
    /// closed at night or on weekends still yield the expected number of bars.
    /// </summary>
    double CalendarFactor(string interval);

    /// <summary>Returns bars whose opening time is in [from, to), sorted by time.</summary>
    Task<IReadOnlyList<Bar>> GetBarsAsync(string symbol, string interval, DateTimeOffset from, DateTimeOffset to, CancellationToken ct);

    /// <summary>Finds symbols matching a ticker or a company / asset name, best matches first.</summary>
    Task<IReadOnlyList<SymbolInfo>> SearchAsync(string query, CancellationToken ct);
}

public sealed record SymbolInfo(string Symbol, string Name, string? Exchange, string? Type);

public sealed class MarketDataException(string message) : Exception(message);
