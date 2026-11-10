using System.Text.Json;
using Candle.Core.Market;

namespace Candle.Api.MarketData;

/// <summary>
/// Stocks, indices and forex from Yahoo Finance's unofficial chart API. Yahoo caps intraday
/// history (1m: ~30 days, 5m-30m: 60 days, 1h: 730 days).
/// </summary>
public sealed class YahooProvider(HttpClient http) : IMarketDataProvider
{
    private static readonly Dictionary<string, string> YahooIntervals = new()
    {
        ["1m"] = "1m", ["5m"] = "5m", ["15m"] = "15m", ["30m"] = "30m",
        ["1h"] = "60m", ["1d"] = "1d", ["1w"] = "1wk",
    };

    public string Name => "yahoo";

    public IReadOnlyCollection<string> Intervals => YahooIntervals.Keys;

    // Stock sessions cover roughly 6.5h a day, 5 days a week.
    public double CalendarFactor(string interval) => interval switch
    {
        "1d" => 1.6,
        "1w" => 1.1,
        _ => 6,
    };

    public async Task<IReadOnlyList<Bar>> GetBarsAsync(string symbol, string interval, DateTimeOffset from, DateTimeOffset to, CancellationToken ct)
    {
        if (!YahooIntervals.TryGetValue(interval, out var yahooInterval))
            throw new MarketDataException($"Yahoo ne fournit pas l'intervalle {interval}.");

        var url = $"v8/finance/chart/{Uri.EscapeDataString(symbol)}?interval={yahooInterval}"
                  + $"&period1={from.ToUnixTimeSeconds()}&period2={to.ToUnixTimeSeconds()}&includePrePost=false";
        using var response = await http.GetAsync(url, ct);
        await using var stream = await response.Content.ReadAsStreamAsync(ct);
        using var json = await JsonDocument.ParseAsync(stream, cancellationToken: ct);

        var chart = json.RootElement.GetProperty("chart");
        if (chart.TryGetProperty("error", out var error) && error.ValueKind == JsonValueKind.Object)
            throw new MarketDataException($"Yahoo : {error.GetProperty("description").GetString()}");
        if (!response.IsSuccessStatusCode)
            throw new MarketDataException($"Yahoo : HTTP {(int)response.StatusCode}");

        var result = chart.GetProperty("result")[0];
        if (!result.TryGetProperty("timestamp", out var timestamps))
            return [];

        var quote = result.GetProperty("indicators").GetProperty("quote")[0];
        var open = quote.GetProperty("open");
        var high = quote.GetProperty("high");
        var low = quote.GetProperty("low");
        var close = quote.GetProperty("close");
        var volume = quote.GetProperty("volume");

        var bars = new List<Bar>(timestamps.GetArrayLength());
        for (var i = 0; i < timestamps.GetArrayLength(); i++)
        {
            // Yahoo leaves holes (null) for periods without trades.
            if (open[i].ValueKind == JsonValueKind.Null || close[i].ValueKind == JsonValueKind.Null)
                continue;

            var time = DateTimeOffset.FromUnixTimeSeconds(timestamps[i].GetInt64());
            if (time < from || time >= to)
                continue;

            bars.Add(new Bar(time,
                Round(open[i].GetDouble()), Round(high[i].GetDouble()), Round(low[i].GetDouble()), Round(close[i].GetDouble()),
                volume[i].ValueKind == JsonValueKind.Null ? 0m : volume[i].GetDecimal()));
        }

        return bars;
    }

    public async Task<IReadOnlyList<SymbolInfo>> SearchAsync(string query, CancellationToken ct)
    {
        var url = $"v1/finance/search?q={Uri.EscapeDataString(query)}&quotesCount=15&newsCount=0&listsCount=0";
        using var response = await http.GetAsync(url, ct);
        if (!response.IsSuccessStatusCode)
            throw new MarketDataException($"Yahoo : recherche impossible (HTTP {(int)response.StatusCode}).");

        await using var stream = await response.Content.ReadAsStreamAsync(ct);
        using var json = await JsonDocument.ParseAsync(stream, cancellationToken: ct);
        if (!json.RootElement.TryGetProperty("quotes", out var quotes))
            return [];

        return quotes.EnumerateArray()
            // Results also include news-only entities without price history.
            .Where(q => q.TryGetProperty("symbol", out _) && ChartableTypes.Contains(Text(q, "quoteType") ?? ""))
            .Select(q => new SymbolInfo(
                Text(q, "symbol")!,
                Text(q, "longname") ?? Text(q, "shortname") ?? Text(q, "symbol")!,
                Text(q, "exchDisp"),
                Text(q, "typeDisp")))
            .ToList();
    }

    private static readonly HashSet<string> ChartableTypes =
        ["EQUITY", "ETF", "INDEX", "CURRENCY", "CRYPTOCURRENCY", "MUTUALFUND", "FUTURE"];

    private static string? Text(JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()!.Trim()
            : null;

    // Yahoo returns doubles such as 187.44000244140625; trim the float noise.
    private static decimal Round(double value) => Math.Round((decimal)value, 6);
}
