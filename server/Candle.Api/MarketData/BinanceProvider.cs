using System.Globalization;
using System.Text.Json;
using Candle.Core.Market;

namespace Candle.Api.MarketData;

/// <summary>Spot klines from Binance's public market-data endpoint (no API key needed).</summary>
public sealed class BinanceProvider(HttpClient http) : IMarketDataProvider
{
    private const int PageSize = 1000;

    public string Name => "binance";

    public IReadOnlyCollection<string> Intervals => ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

    public double CalendarFactor(string interval) => 1.05;

    public async Task<IReadOnlyList<Bar>> GetBarsAsync(string symbol, string interval, DateTimeOffset from, DateTimeOffset to, CancellationToken ct)
    {
        var bars = new List<Bar>();
        var start = from.ToUnixTimeMilliseconds();
        var end = to.ToUnixTimeMilliseconds() - 1;

        while (start <= end)
        {
            var url = $"api/v3/klines?symbol={Uri.EscapeDataString(symbol.ToUpperInvariant())}&interval={interval}"
                      + $"&startTime={start}&endTime={end}&limit={PageSize}";
            using var response = await http.GetAsync(url, ct);
            await using var stream = await response.Content.ReadAsStreamAsync(ct);
            using var json = await JsonDocument.ParseAsync(stream, cancellationToken: ct);

            if (!response.IsSuccessStatusCode)
            {
                var message = json.RootElement.TryGetProperty("msg", out var msg) ? msg.GetString() : response.ReasonPhrase;
                throw new MarketDataException($"Binance : {message}");
            }

            var page = json.RootElement.EnumerateArray().Select(ParseKline).ToList();
            bars.AddRange(page);
            if (page.Count < PageSize)
                break;
            start = page[^1].Time.ToUnixTimeMilliseconds() + 1;
        }

        return bars;
    }

    // [openTime, "open", "high", "low", "close", "volume", closeTime, ...]
    private static Bar ParseKline(JsonElement k) => new(
        DateTimeOffset.FromUnixTimeMilliseconds(k[0].GetInt64()),
        ParseDecimal(k[1]), ParseDecimal(k[2]), ParseDecimal(k[3]), ParseDecimal(k[4]), ParseDecimal(k[5]));

    private static decimal ParseDecimal(JsonElement e) => decimal.Parse(e.GetString()!, CultureInfo.InvariantCulture);
}
