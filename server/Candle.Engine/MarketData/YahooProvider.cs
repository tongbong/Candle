using System.Text.Json;
using Candle.Core.Market;

namespace Candle.Engine.MarketData;

/// <summary>
/// Stocks, indices and forex from Yahoo Finance's unofficial chart API, in daily, weekly and monthly bars.
/// Prices are adjusted for splits and dividends, as ProRealTime shows them.
/// </summary>
public sealed class YahooProvider(HttpClient http) : IMarketDataProvider
{
    public string Name => "yahoo";

    public IReadOnlyCollection<string> Intervals => ["1d", "1w", "1mo"];

    // Markets trade 5 days a week, with holidays.
    public double CalendarFactor(string interval) => interval == "1d" ? 1.6 : 1.1;

    public async Task<IReadOnlyList<Bar>> GetBarsAsync(string symbol, string interval, DateTimeOffset from, DateTimeOffset to, CancellationToken ct)
    {
        if (!Intervals.Contains(interval))
            throw new MarketDataException($"Yahoo ne fournit pas l'intervalle {interval}.");

        var daily = await GetDailyBarsAsync(symbol, from, to, ct);
        // Yahoo's own weeks start on the first day requested, not on Mondays; its months are built likewise.
        return interval switch
        {
            "1w" => WeeklyBars.FromDaily(daily),
            "1mo" => MonthlyBars.FromDaily(daily),
            _ => daily,
        };
    }

    private async Task<List<Bar>> GetDailyBarsAsync(string symbol, DateTimeOffset from, DateTimeOffset to, CancellationToken ct)
    {
        var url = $"v8/finance/chart/{Uri.EscapeDataString(symbol)}?interval=1d"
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
        // Close adjusted for splits and dividends; missing for some instruments, which are left as they are.
        var adjustedClose = result.GetProperty("indicators").TryGetProperty("adjclose", out var adjusted)
            ? adjusted[0].GetProperty("adjclose")
            : default;

        var bars = new List<Bar>(timestamps.GetArrayLength());
        for (var i = 0; i < timestamps.GetArrayLength(); i++)
        {
            // Yahoo leaves holes (null) for periods without trades.
            if (open[i].ValueKind == JsonValueKind.Null || close[i].ValueKind == JsonValueKind.Null)
                continue;

            var time = DateTimeOffset.FromUnixTimeSeconds(timestamps[i].GetInt64());
            if (time < from || time >= to)
                continue;

            // The same factor scales the whole bar, as the adjustment does to the close. Volumes are not adjusted.
            var factor = adjustedClose.ValueKind == JsonValueKind.Array && adjustedClose[i].ValueKind == JsonValueKind.Number
                         && close[i].GetDouble() != 0
                ? adjustedClose[i].GetDouble() / close[i].GetDouble()
                : 1;
            bars.Add(new Bar(time,
                Round(open[i].GetDouble() * factor), Round(high[i].GetDouble() * factor),
                Round(low[i].GetDouble() * factor), Round(close[i].GetDouble() * factor),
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
