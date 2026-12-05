using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Patterns;
using Candle.Core.Trading;

namespace Candle.Core.Replay;

public sealed record StepResult(IReadOnlyList<Bar> Bars, IReadOnlyList<TradingEvent> Events, bool Finished);

/// <summary>
/// Replays a fixed series of bars one at a time. Only bars up to the cursor are ever exposed,
/// so the future stays hidden from the trader.
/// </summary>
public sealed class ReplaySession
{
    private readonly IReadOnlyList<Bar> _bars;
    private readonly TimeSpan _duration;
    private int _cursor;
    private IReadOnlyList<IndicatorDefinition> _indicators = [];
    private IReadOnlyDictionary<string, IReadOnlyList<Bar>> _benchmarks = new Dictionary<string, IReadOnlyList<Bar>>();

    public ReplaySession(string provider, string symbol, string interval, IReadOnlyList<Bar> bars, int startIndex, TradingAccount account)
    {
        if (startIndex < 0 || startIndex >= bars.Count)
            throw new ArgumentOutOfRangeException(nameof(startIndex), "Start index must point inside the bar series.");

        Provider = provider;
        Symbol = symbol;
        Interval = interval;
        Account = account;
        _bars = bars;
        _duration = Intervals.Duration(interval);
        _cursor = startIndex;
    }

    public Guid Id { get; } = Guid.NewGuid();
    public string Provider { get; }
    public string Symbol { get; }
    public string Interval { get; }
    public TradingAccount Account { get; }

    /// <summary>Guards concurrent requests on the same session.</summary>
    public Lock Gate { get; } = new();

    public Bar Current => _bars[_cursor];
    public bool IsFinished => _cursor >= _bars.Count - 1;
    public int RemainingBars => _bars.Count - 1 - _cursor;
    public IEnumerable<Bar> VisibleBars => _bars.Take(_cursor + 1);

    /// <summary>Period covered by the whole series, used to load benchmark data over the same span.</summary>
    public (DateTimeOffset From, DateTimeOffset To) DataRange => (_bars[0].Time, _bars[^1].Time + _duration);

    public IReadOnlyList<IndicatorDefinition> Indicators => _indicators;

    /// <summary>Settings of the chart pattern detection; null when the figures are not shown.</summary>
    public ChartPatternSettings? PatternSettings { get; private set; }

    /// <summary>Shows the figures with these settings, or stops when null. Invalid settings change nothing.</summary>
    public void SetPatterns(ChartPatternSettings? settings)
    {
        settings?.Validate();
        PatternSettings = settings;
    }

    /// <summary>
    /// Figures found in the visible bars only, as a trader would have seen them at the current bar; null when the
    /// figures are not shown. They are found again at each bar: a line may only appear once a later high confirms it.
    /// </summary>
    public IReadOnlyList<ChartPattern>? DetectPatterns() =>
        PatternSettings is { } settings ? ChartPatternDetector.Detect(VisibleBars.ToList(), settings) : null;

    public StepResult Step(int count = 1)
    {
        if (count < 1)
            throw new ArgumentOutOfRangeException(nameof(count), "Step count must be at least 1.");

        var revealed = new List<Bar>();
        var events = new List<TradingEvent>();
        while (revealed.Count < count && !IsFinished)
        {
            _cursor++;
            revealed.Add(Current);
            events.AddRange(Account.OnBar(Current));
        }

        if (IsFinished && Account.CloseAtEndOfData(Current) is { } closed)
            events.Add(closed);

        return new StepResult(revealed, events, IsFinished);
    }

    /// <summary>
    /// Replaces the indicators. <paramref name="benchmarks"/> holds the bars of every index used by
    /// a relative strength indicator, keyed by symbol. Nothing changes if a definition is invalid.
    /// </summary>
    public void SetIndicators(IReadOnlyList<IndicatorDefinition> indicators, IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks)
    {
        if (indicators.Select(i => i.Id).Distinct().Count() != indicators.Count)
            throw new ArgumentException("Chaque indicateur doit avoir un identifiant unique.");

        // Computing once validates every parameter and source before the session is changed.
        ComputeAll(indicators, benchmarks, VisibleBars.ToList());

        _indicators = indicators;
        _benchmarks = benchmarks;
    }

    /// <summary>
    /// Indicator values for the last <paramref name="count"/> visible bars, computed from visible
    /// bars only so that no indicator can look ahead.
    /// </summary>
    public IReadOnlyList<IndicatorValues> ComputeIndicators(int? count = null)
    {
        var visible = VisibleBars.ToList();
        var skip = count is { } n ? Math.Max(0, visible.Count - n) : 0;
        return ComputeAll(_indicators, _benchmarks, visible)
            .Select(values => values with { Lines = values.Lines.ToDictionary(line => line.Key, line => line.Value[skip..]) })
            .ToList();
    }

    /// <summary>Computes in order, so that a moving average can use an indicator listed before it.</summary>
    private List<IndicatorValues> ComputeAll(IReadOnlyList<IndicatorDefinition> indicators,
        IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks, IReadOnlyList<Bar> visible)
    {
        var computed = new Dictionary<string, IReadOnlyDictionary<string, decimal?[]>>();
        var results = new List<IndicatorValues>();
        foreach (var indicator in indicators)
        {
            var lines = indicator switch
            {
                { SourceId: not null } => IndicatorEngine.ComputeOnSeries(indicator, SourceValues(indicator, computed)),
                { SourceLine: IndicatorDefinition.VolumeSource } =>
                    IndicatorEngine.ComputeOnSeries(indicator, visible.Select(b => (decimal?)b.Volume).ToArray()),
                _ => IndicatorEngine.Compute(indicator, visible, BenchmarkFor(indicator, benchmarks), _duration),
            };
            computed[indicator.Id] = lines;
            results.Add(new IndicatorValues(indicator.Id, lines));
        }
        return results;
    }

    private static decimal?[] SourceValues(IndicatorDefinition indicator, Dictionary<string, IReadOnlyDictionary<string, decimal?[]>> computed)
    {
        if (!computed.TryGetValue(indicator.SourceId!, out var source))
            throw new ArgumentException($"L'indicateur source « {indicator.SourceId} » doit être placé avant « {indicator.Id} ».");
        var line = indicator.SourceLine ?? source.Keys.First();
        return source.TryGetValue(line, out var values)
            ? values
            : throw new ArgumentException($"La ligne « {line} » n'existe pas dans l'indicateur « {indicator.SourceId} ».");
    }

    private static IReadOnlyList<Bar>? BenchmarkFor(IndicatorDefinition indicator, IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks) =>
        indicator.BenchmarkKey is { } key && benchmarks.TryGetValue(key, out var bars) ? bars : null;

    public void PlaceMarketOrder(Side side, decimal quantity, decimal? stopLoss, decimal? takeProfit)
    {
        EnsureNotFinished();
        Account.PlaceMarketOrder(side, quantity, stopLoss, takeProfit, Current.Close);
    }

    public void ClosePosition()
    {
        EnsureNotFinished();
        Account.ClosePosition();
    }

    public void SetStops(decimal? stopLoss, decimal? takeProfit) => Account.SetStops(stopLoss, takeProfit, Current.Close);

    private void EnsureNotFinished()
    {
        if (IsFinished)
            throw new TradingException("Le replay est terminé.");
    }
}
