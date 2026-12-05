using System.Globalization;
using System.Text.Json;
using Candle.Core.Market;

namespace Candle.Engine.MarketData;

/// <summary>Spot klines from Binance's public market-data endpoint (no API key needed).</summary>
public sealed class BinanceProvider(HttpClient http) : IMarketDataProvider
{
    private const int PageSize = 1000;

    public string Name => "binance";

    public IReadOnlyCollection<string> Intervals => ["1d", "1w", "1mo"];

    public double CalendarFactor(string interval) => 1.05;

    public async Task<IReadOnlyList<Bar>> GetBarsAsync(string symbol, string interval, DateTimeOffset from, DateTimeOffset to, CancellationToken ct)
    {
        var bars = new List<Bar>();
        // Binance rejects times before 1970; its history starts in 2017 anyway.
        var start = Math.Max(0, from.ToUnixTimeMilliseconds());
        var end = to.ToUnixTimeMilliseconds() - 1;

        while (start <= end)
        {
            var url = $"api/v3/klines?symbol={Uri.EscapeDataString(symbol.ToUpperInvariant())}&interval={(interval == "1mo" ? "1M" : interval)}"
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

    public async Task<IReadOnlyList<SymbolInfo>> SearchAsync(string query, CancellationToken ct)
    {
        var text = query.Trim().ToUpperInvariant();
        if (text.Length == 0)
            return [];

        // Binance publishes no asset names, so names are matched against a short list of well-known coins.
        var nameRanks = AssetNames
            .Where(a => a.Value.Contains(text, StringComparison.OrdinalIgnoreCase))
            .ToDictionary(a => a.Key, a => a.Value.Equals(text, StringComparison.OrdinalIgnoreCase) ? 1 : 4);

        return (await GetSymbolsAsync(ct))
            .Select(s => (Pair: s, Rank: Rank(s, text, nameRanks)))
            .Where(m => m.Rank < int.MaxValue)
            .OrderBy(m => m.Rank)
            .ThenBy(m => Array.IndexOf(QuoteAssets, m.Pair.Quote))
            .ThenBy(m => m.Pair.Symbol)
            .Take(15)
            .Select(m => new SymbolInfo(m.Pair.Symbol,
                $"{AssetNames.GetValueOrDefault(m.Pair.Base, m.Pair.Base)} / {m.Pair.Quote}", "Binance", "Crypto"))
            .ToList();
    }

    /// <summary>Lower is better: exact symbol, exact asset or name, symbol prefix, then partial matches.</summary>
    private static int Rank(SpotPair pair, string text, Dictionary<string, int> nameRanks)
    {
        if (pair.Symbol == text) return 0;
        if (pair.Base == text) return 1;
        var rank = nameRanks.GetValueOrDefault(pair.Base, int.MaxValue);
        if (pair.Symbol.StartsWith(text, StringComparison.Ordinal)) rank = Math.Min(rank, 2);
        if (pair.Base.Contains(text, StringComparison.Ordinal)) rank = Math.Min(rank, 3);
        return rank;
    }

    // ---- Symbol list ----------------------------------------------------------------------

    private sealed record SpotPair(string Symbol, string Base, string Quote);

    /// <summary>Quote assets in order of preference; also used to split a symbol into base and quote.</summary>
    private static readonly string[] QuoteAssets =
        ["USDT", "USDC", "FDUSD", "EUR", "BTC", "ETH", "BNB", "TRY", "BRL", "JPY", "GBP", "AUD", "DAI", "TUSD", "PLN", "RON", "UAH", "ARS", "ZAR", "MXN", "COP", "CZK", "IDR", "USD1"];

    private static readonly Dictionary<string, string> AssetNames = new()
    {
        ["BTC"] = "Bitcoin", ["ETH"] = "Ethereum", ["BNB"] = "BNB", ["SOL"] = "Solana", ["XRP"] = "Ripple XRP",
        ["ADA"] = "Cardano", ["DOGE"] = "Dogecoin", ["TRX"] = "Tron", ["DOT"] = "Polkadot", ["LTC"] = "Litecoin",
        ["LINK"] = "Chainlink", ["AVAX"] = "Avalanche", ["SHIB"] = "Shiba Inu", ["UNI"] = "Uniswap", ["XLM"] = "Stellar",
        ["TON"] = "Toncoin", ["NEAR"] = "Near Protocol", ["SUI"] = "Sui", ["PEPE"] = "Pepe", ["POL"] = "Polygon",
        ["ATOM"] = "Cosmos", ["ETC"] = "Ethereum Classic", ["BCH"] = "Bitcoin Cash", ["FIL"] = "Filecoin",
        ["APT"] = "Aptos", ["ARB"] = "Arbitrum", ["OP"] = "Optimism", ["AAVE"] = "Aave", ["ALGO"] = "Algorand",
        ["HBAR"] = "Hedera", ["ICP"] = "Internet Computer", ["XMR"] = "Monero", ["ZEC"] = "Zcash",
        ["PAXG"] = "PAX Gold", ["USDC"] = "USD Coin", ["USDT"] = "Tether",
    };

    private static readonly SemaphoreSlim SymbolsLock = new(1, 1);
    private static IReadOnlyList<SpotPair>? _symbols;
    private static DateTimeOffset _symbolsLoadedAt;

    /// <summary>
    /// The full spot list, refreshed hourly. Uses ticker/price rather than exchangeInfo, which
    /// is several megabytes and very slow on the public data endpoint.
    /// </summary>
    private async Task<IReadOnlyList<SpotPair>> GetSymbolsAsync(CancellationToken ct)
    {
        await SymbolsLock.WaitAsync(ct);
        try
        {
            if (_symbols is null || DateTimeOffset.UtcNow - _symbolsLoadedAt > TimeSpan.FromHours(1))
            {
                using var response = await http.GetAsync("api/v3/ticker/price", ct);
                if (!response.IsSuccessStatusCode)
                    throw new MarketDataException($"Binance : liste des symboles indisponible (HTTP {(int)response.StatusCode}).");
                await using var stream = await response.Content.ReadAsStreamAsync(ct);
                using var json = await JsonDocument.ParseAsync(stream, cancellationToken: ct);

                _symbols = json.RootElement.EnumerateArray()
                    .Select(t => t.GetProperty("symbol").GetString()!)
                    .Select(symbol => (Symbol: symbol, Quote: QuoteAssets.FirstOrDefault(q => symbol.EndsWith(q, StringComparison.Ordinal) && symbol.Length > q.Length)))
                    .Where(s => s.Quote is not null)
                    .Select(s => new SpotPair(s.Symbol, s.Symbol[..^s.Quote!.Length], s.Quote))
                    .ToList();
                _symbolsLoadedAt = DateTimeOffset.UtcNow;
            }
            return _symbols;
        }
        finally
        {
            SymbolsLock.Release();
        }
    }

    // [openTime, "open", "high", "low", "close", "volume", closeTime, ...]
    private static Bar ParseKline(JsonElement k) => new(
        DateTimeOffset.FromUnixTimeMilliseconds(k[0].GetInt64()),
        ParseDecimal(k[1]), ParseDecimal(k[2]), ParseDecimal(k[3]), ParseDecimal(k[4]), ParseDecimal(k[5]));

    private static decimal ParseDecimal(JsonElement e) => decimal.Parse(e.GetString()!, CultureInfo.InvariantCulture);
}
