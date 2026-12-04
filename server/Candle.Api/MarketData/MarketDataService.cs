using System.Text.Json;
using Candle.Core.Market;

namespace Candle.Api.MarketData;

/// <summary>Routes requests to the right provider and caches complete (past) windows on disk.</summary>
public sealed class MarketDataService(IEnumerable<IMarketDataProvider> providers, ILogger<MarketDataService> logger)
{
    private static readonly string CacheDirectory = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "candle", "cache");

    /// <summary>Changes whenever the bars of a provider change, so that older cached files are ignored.</summary>
    private const int CacheVersion = 2;

    private readonly Dictionary<string, IMarketDataProvider> _providers = providers.ToDictionary(p => p.Name);

    public IEnumerable<IMarketDataProvider> Providers => _providers.Values;

    public IMarketDataProvider GetProvider(string name) =>
        _providers.TryGetValue(name, out var provider)
            ? provider
            : throw new ArgumentException($"Fournisseur inconnu : {name}.");

    public async Task<IReadOnlyList<Bar>> GetBarsAsync(string providerName, string symbol, string interval,
        DateTimeOffset from, DateTimeOffset to, CancellationToken ct)
    {
        var provider = GetProvider(providerName);
        if (!provider.Intervals.Contains(interval))
            throw new ArgumentException($"{provider.Name} ne fournit pas l'intervalle {interval}.");

        var file = Path.Combine(CacheDirectory,
            $"v{CacheVersion}_{provider.Name}_{Sanitize(symbol)}_{interval}_{from.ToUnixTimeSeconds()}_{to.ToUnixTimeSeconds()}.json");
        if (File.Exists(file))
        {
            await using var cached = File.OpenRead(file);
            return (await JsonSerializer.DeserializeAsync<List<Bar>>(cached, cancellationToken: ct))!;
        }

        var bars = await provider.GetBarsAsync(symbol, interval, from, to, ct);
        logger.LogInformation("Fetched {Count} {Interval} bars of {Symbol} from {Provider}", bars.Count, interval, symbol, provider.Name);

        // A window reaching into the present is still growing, so only past windows are cached.
        if (to < DateTimeOffset.UtcNow && bars.Count > 0)
        {
            Directory.CreateDirectory(CacheDirectory);
            await using var output = File.Create(file);
            await JsonSerializer.SerializeAsync(output, bars, cancellationToken: ct);
        }

        return bars;
    }

    private static string Sanitize(string symbol) =>
        string.Concat(symbol.Select(c => char.IsLetterOrDigit(c) ? c : '-')).ToUpperInvariant();
}
