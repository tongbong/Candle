using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Patterns;
using Candle.Core.Trading;

namespace Candle.Core.Replay;

public sealed record StepResult(IReadOnlyList<Bar> Bars, IReadOnlyList<TradingEvent> Events, bool Finished);

/// <summary>
/// Replays a fixed series of daily bars one day at a time, shown in the unit chosen: days, or weeks and months made of
/// the days revealed so far, the last of which may be incomplete. Only days up to the cursor are ever exposed, so the
/// future stays hidden from the trader; orders are filled day by day whatever the unit shown.
/// </summary>
public sealed class ReplaySession
{
    private readonly IReadOnlyList<Bar> _days;
    private int _cursor;
    /// <summary>For each day, the position of its period among the bars shown.</summary>
    private int[] _periods = [];
    /// <summary>The bars shown, made of the days revealed.</summary>
    private readonly List<Bar> _visible = [];
    private IReadOnlyList<IndicatorDefinition> _indicators = [];
    private IReadOnlyDictionary<string, IReadOnlyList<Bar>> _benchmarks = new Dictionary<string, IReadOnlyList<Bar>>();

    /// <param name="days">Daily bars, sorted by time.</param>
    /// <param name="startIndex">Last day revealed at the start.</param>
    /// <param name="interval">Unit shown: "1d", "1w" or "1mo".</param>
    public ReplaySession(string provider, string symbol, string interval, IReadOnlyList<Bar> days, int startIndex, TradingAccount account)
    {
        if (startIndex < 0 || startIndex >= days.Count)
            throw new ArgumentOutOfRangeException(nameof(startIndex), "Start index must point inside the bar series.");

        Provider = provider;
        Symbol = symbol;
        Account = account;
        _days = days;
        _cursor = startIndex;
        Interval = interval;
        ShowIn(interval);
    }

    public Guid Id { get; } = Guid.NewGuid();
    public string Provider { get; }
    public string Symbol { get; }
    /// <summary>Unit of the bars shown.</summary>
    public string Interval { get; private set; }
    public TradingAccount Account { get; }

    /// <summary>Guards concurrent requests on the same session.</summary>
    public Lock Gate { get; } = new();

    /// <summary>The last day revealed, whose close is the current price.</summary>
    public Bar Current => _days[_cursor];
    public bool IsFinished => _cursor >= _days.Count - 1;
    /// <summary>Bars of the unit shown still to come, the end of the current one included.</summary>
    public int RemainingBars => IsFinished ? 0 : _periods[^1] - _periods[_cursor + 1] + 1;
    public IReadOnlyList<Bar> VisibleBars => _visible;

    /// <summary>Period covered by the whole series, used to load benchmark data over the same span.</summary>
    public (DateTimeOffset From, DateTimeOffset To) DataRange => (_days[0].Time, Intervals.BarEnd("1d", _days[^1].Time));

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

    /// <summary>
    /// Reveals the days up to the end of the <paramref name="count"/>-th bar to come: with 1, the end of the current
    /// week or month if it is incomplete, else the next one whole. Returns the bars that changed, the current one first
    /// if it was extended, then the new ones.
    /// </summary>
    public StepResult Step(int count = 1)
    {
        if (count < 1)
            throw new ArgumentOutOfRangeException(nameof(count), "Step count must be at least 1.");

        var events = new List<TradingEvent>();
        var changed = _visible.Count;
        if (!IsFinished)
        {
            var last = _periods[_cursor + 1] + count - 1;
            changed = _periods[_cursor + 1];
            while (!IsFinished && _periods[_cursor + 1] <= last)
            {
                _cursor++;
                Reveal(_cursor);
                events.AddRange(Account.OnBar(Current));
            }
        }

        if (IsFinished && Account.CloseAtEndOfData(Current) is { } closed)
            events.Add(closed);

        return new StepResult(_visible.Skip(changed).ToList(), events, IsFinished);
    }

    /// <summary>
    /// Shows the bars in another unit, with indicators and figures to match, at the same day. Nothing changes if the
    /// unit or an indicator is invalid.
    /// </summary>
    public void ChangeInterval(string interval, IReadOnlyList<IndicatorDefinition> indicators,
        IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks, ChartPatternSettings? patterns)
    {
        patterns?.Validate();
        var previous = Interval;
        ShowIn(interval);
        try
        {
            SetIndicators(indicators, benchmarks);
        }
        catch
        {
            ShowIn(previous);
            throw;
        }
        PatternSettings = patterns;
    }

    /// <summary>Groups the days into periods of <paramref name="interval"/> and rebuilds the bars shown.</summary>
    private void ShowIn(string interval)
    {
        var periods = new int[_days.Count];
        DateOnly? period = null;
        var index = -1;
        for (var i = 0; i < _days.Count; i++)
        {
            var start = Intervals.PeriodStart(interval, _days[i].Time);
            if (start != period)
                index++;
            periods[i] = index;
            period = start;
        }

        Interval = interval;
        _periods = periods;
        _visible.Clear();
        for (var i = 0; i <= _cursor; i++)
            Reveal(i);
    }

    private void Reveal(int day)
    {
        var period = _periods[day];
        if (period < _visible.Count)
            _visible[period] = Intervals.Merge(_visible[period], _days[day]);
        else
            _visible.Add(_days[day]);
    }

    /// <summary>
    /// Replaces the indicators. <paramref name="benchmarks"/> holds the daily bars of every index used by
    /// a relative strength indicator, keyed by symbol. Nothing changes if a definition is invalid.
    /// </summary>
    public void SetIndicators(IReadOnlyList<IndicatorDefinition> indicators, IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks)
    {
        if (indicators.Select(i => i.Id).Distinct().Count() != indicators.Count)
            throw new ArgumentException("Chaque indicateur doit avoir un identifiant unique.");

        // Computing once validates every parameter and source before the session is changed.
        ComputeAll(indicators, benchmarks, _visible);

        _indicators = indicators;
        _benchmarks = benchmarks;
    }

    /// <summary>
    /// Indicator values for the last <paramref name="count"/> visible bars, computed from visible
    /// bars only so that no indicator can look ahead.
    /// </summary>
    public IReadOnlyList<IndicatorValues> ComputeIndicators(int? count = null)
    {
        var skip = count is { } n ? Math.Max(0, _visible.Count - n) : 0;
        return ComputeAll(_indicators, _benchmarks, _visible)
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
                _ => IndicatorEngine.Compute(indicator, visible, BenchmarkFor(indicator, benchmarks), Interval),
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

    /// <summary>
    /// The benchmark's daily bars up to the current day, in the unit shown: an incomplete week of the asset is compared
    /// with the same days of the index, not with its whole week.
    /// </summary>
    private IReadOnlyList<Bar>? BenchmarkFor(IndicatorDefinition indicator, IReadOnlyDictionary<string, IReadOnlyList<Bar>> benchmarks)
    {
        if (indicator.BenchmarkKey is not { } key || !benchmarks.TryGetValue(key, out var days))
            return null;
        var today = Intervals.Day(Current.Time);
        return Intervals.Aggregate(days.TakeWhile(d => Intervals.Day(d.Time) <= today), Interval);
    }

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
