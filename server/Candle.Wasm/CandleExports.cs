using System.Runtime.InteropServices.JavaScript;
using System.Runtime.Versioning;
using System.Text.Json;
using Candle.Engine.Json;
using Candle.Engine.MarketData;
using Candle.Engine.Sessions;
using Microsoft.Extensions.Logging.Abstractions;

namespace Candle.Wasm;

/// <summary>
/// The Candle engine as the page calls it. Arguments and results are JSON in the same shape as Candle.Api's,
/// so the workbench can switch between the two. Failures reject the promise (or throw) with the message
/// the server would have sent.
/// </summary>
[SupportedOSPlatform("browser")]
public static partial class CandleExports
{
    private static CandleService? _service;

    private static CandleService Service =>
        _service ?? throw new InvalidOperationException("Appelez d'abord Configure.");

    /// <summary>
    /// Sets where market data comes from. Binance answers pages directly; Yahoo does not, so its address
    /// is a relay that adds the CORS headers (see the Cloudflare worker).
    /// </summary>
    [JSExport]
    public static void Configure(string binanceUrl, string yahooUrl)
    {
        var binance = new BinanceProvider(new HttpClient { BaseAddress = new Uri(binanceUrl) });
        var yahoo = new YahooProvider(new HttpClient { BaseAddress = new Uri(yahooUrl) });
        var marketData = new MarketDataService([binance, yahoo], new MarketDataOptions(CacheDirectory: null),
            NullLogger<MarketDataService>.Instance);
        _service = new CandleService(marketData, new SessionService(marketData));
    }

    [JSExport]
    public static string Providers() => Serialize(Service.Providers(), Json.IReadOnlyListProviderInfo);

    [JSExport]
    public static async Task<string> SearchSymbols(string provider, string query) =>
        Serialize(await Service.SearchSymbolsAsync(provider, query, CancellationToken.None), Json.IReadOnlyListSymbolInfo);

    [JSExport]
    public static async Task<string> CreateSession(string request) =>
        Serialize(await Service.CreateSessionAsync(Deserialize(request, Json.CreateSessionRequest), CancellationToken.None),
            Json.SessionDto);

    [JSExport]
    public static void DeleteSession(string id) => Service.DeleteSession(Guid.Parse(id));

    [JSExport]
    public static async Task<string> SetIndicators(string id, string indicators) =>
        Serialize(await Service.SetIndicatorsAsync(Guid.Parse(id), Deserialize(indicators, Json.IndicatorDefinitionArray),
            CancellationToken.None), Json.IReadOnlyListIndicatorValues);

    [JSExport]
    public static async Task<string> ChangeInterval(string id, string request) =>
        Serialize(await Service.ChangeIntervalAsync(Guid.Parse(id), Deserialize(request, Json.IntervalRequest),
            CancellationToken.None), Json.SessionDto);

    [JSExport]
    public static string SetPatterns(string id, string options) =>
        Serialize(Service.SetPatterns(Guid.Parse(id), Deserialize(options, Json.ChartPatternOptions)),
            Json.IReadOnlyListChartPattern);

    [JSExport]
    public static string Step(string id, int count) => Serialize(Service.Step(Guid.Parse(id), count), Json.StepDto);

    [JSExport]
    public static string PlaceOrder(string id, string order) =>
        Serialize(Service.PlaceOrder(Guid.Parse(id), Deserialize(order, Json.OrderRequest)), Json.AccountDto);

    [JSExport]
    public static string CancelPendingOrder(string id) => Serialize(Service.CancelPendingOrder(Guid.Parse(id)), Json.AccountDto);

    [JSExport]
    public static string ClosePosition(string id) => Serialize(Service.ClosePosition(Guid.Parse(id)), Json.AccountDto);

    [JSExport]
    public static string SetStops(string id, string stops) =>
        Serialize(Service.SetStops(Guid.Parse(id), Deserialize(stops, Json.StopsRequest)), Json.AccountDto);

    private static CandleJsonContext Json => CandleJsonContext.Default;

    private static string Serialize<T>(T value, System.Text.Json.Serialization.Metadata.JsonTypeInfo<T> type) =>
        JsonSerializer.Serialize(value, type);

    private static T Deserialize<T>(string json, System.Text.Json.Serialization.Metadata.JsonTypeInfo<T> type) =>
        JsonSerializer.Deserialize(json, type) ?? throw new ArgumentException("Requête vide.");
}
