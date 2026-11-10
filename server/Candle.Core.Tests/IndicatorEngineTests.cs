using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Replay;
using Candle.Core.Trading;

namespace Candle.Core.Tests;

public class IndicatorEngineTests
{
    private static readonly DateTimeOffset T0 = new(2024, 1, 1, 0, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Day = TimeSpan.FromDays(1);

    /// <summary>A deterministic zig-zag trend, enough to exercise every indicator.</summary>
    private static List<Bar> Series(int count, decimal start = 100m, decimal drift = 0.3m) =>
        Enumerable.Range(0, count).Select(i =>
        {
            var close = start + i * drift + (decimal)Math.Sin(i / 3.0) * 4m;
            return new Bar(T0 + i * Day, close - 0.5m, close + 1.5m, close - 1.5m, close, 1000m + i);
        }).ToList();

    public static TheoryData<IndicatorType> AllTypes => new()
    {
        IndicatorType.Sma, IndicatorType.Ema, IndicatorType.Bollinger, IndicatorType.Rsi,
        IndicatorType.Macd, IndicatorType.Sar, IndicatorType.Supertrend, IndicatorType.RelativeStrength,
    };

    [Theory]
    [MemberData(nameof(AllTypes))]
    public void Values_on_a_prefix_match_the_full_series(IndicatorType type)
    {
        var bars = Series(200);
        var benchmark = Series(200, start: 50m, drift: 0.1m);
        var definition = new IndicatorDefinition("x", type, Benchmark: "IDX");

        var full = IndicatorEngine.Compute(definition, bars, benchmark, Day);
        var prefix = IndicatorEngine.Compute(definition, bars.Take(120).ToList(), benchmark, Day);

        foreach (var (line, values) in prefix)
        {
            Assert.Equal(120, values.Length);
            Assert.Equal(full[line].Take(120), values);
        }
        // Some lines may legitimately stay empty, e.g. the downtrend band of a supertrend in a rising market.
        Assert.Contains(prefix.Values.SelectMany(v => v), v => v.HasValue);
    }

    [Fact]
    public void Sma_warms_up_then_averages_closes()
    {
        var bars = Series(10);
        var values = IndicatorEngine.Compute(new IndicatorDefinition("sma", IndicatorType.Sma,
            new Dictionary<string, decimal> { ["period"] = 3 }), bars, null, Day)["value"];

        Assert.Null(values[1]);
        Assert.Equal((bars[0].Close + bars[1].Close + bars[2].Close) / 3, values[2]!.Value, 6);
    }

    [Fact]
    public void Relative_strength_oscillates_around_zero_and_aligns_across_time_zones()
    {
        var bars = Series(5);
        // Benchmark bars open 6 hours later each day, like a market in another time zone.
        var benchmark = Series(5, start: 50m).Select(b => b with { Time = b.Time.AddHours(6) }).ToList();

        var values = IndicatorEngine.RelativeStrength(bars, benchmark, Day, period: 2)["value"];

        Assert.Null(values[0]);
        var ratio = (int i) => bars[i].Close / benchmark[i].Close;
        var expected = (ratio(3) / ((ratio(2) + ratio(3)) / 2) - 1) * 100;
        Assert.Equal(expected, values[3]!.Value, 4);
    }

    [Fact]
    public void Relative_strength_is_zero_when_the_asset_follows_its_index()
    {
        var bars = Series(30);
        var values = IndicatorEngine.RelativeStrength(bars, bars, Day, period: 10)["value"];

        Assert.All(values.Skip(9), v => Assert.Equal(0m, v));
    }

    [Fact]
    public void Moving_averages_on_a_series_skip_the_warm_up_gap()
    {
        decimal?[] values = [null, null, 1m, 2m, 3m, 4m, 5m];

        var sma = IndicatorEngine.SimpleMovingAverage(values, 3);
        var ema = IndicatorEngine.ExponentialMovingAverage(values, 3);

        Assert.Equal([null, null, null, null, 2m, 3m, 4m], sma);
        Assert.Null(ema[3]);
        Assert.Equal(2m, ema[4]);
        Assert.Equal(2m + 0.5m * (4m - 2m), ema[5]);
    }

    [Fact]
    public void Moving_average_of_an_indicator_uses_its_line_and_never_looks_ahead()
    {
        var bars = Series(120);
        var session = new ReplaySession("test", "TEST", "1d", bars, startIndex: 59, new TradingAccount(1_000m));
        session.SetIndicators(
        [
            new IndicatorDefinition("rsi", IndicatorType.Rsi),
            new IndicatorDefinition("rsi-ma", IndicatorType.Sma, new Dictionary<string, decimal> { ["period"] = 9 }, SourceId: "rsi"),
        ], new Dictionary<string, IReadOnlyList<Bar>>());

        var before = session.ComputeIndicators();
        var rsi = before[0].Lines["value"];
        Assert.Equal(IndicatorEngine.SimpleMovingAverage(rsi, 9), before[1].Lines["value"]);

        session.Step(30);
        var after = session.ComputeIndicators();
        Assert.Equal(before[1].Lines["value"], after[1].Lines["value"].Take(60));
    }

    [Fact]
    public void Moving_average_of_volume_averages_the_bar_volumes()
    {
        var bars = Series(40);
        var session = new ReplaySession("test", "TEST", "1d", bars, startIndex: 29, new TradingAccount(1_000m));
        session.SetIndicators([new IndicatorDefinition("vol", IndicatorType.Sma, new Dictionary<string, decimal> { ["period"] = 5 },
            SourceLine: IndicatorDefinition.VolumeSource)], new Dictionary<string, IReadOnlyList<Bar>>());

        var values = session.ComputeIndicators().Single().Lines["value"];

        Assert.Equal(bars.Skip(25).Take(5).Average(b => b.Volume), values[29]);
    }

    [Fact]
    public void Moving_average_source_must_come_first_and_exist()
    {
        var session = new ReplaySession("test", "TEST", "1d", Series(50), startIndex: 29, new TradingAccount(1_000m));
        var none = new Dictionary<string, IReadOnlyList<Bar>>();

        Assert.Throws<ArgumentException>(() => session.SetIndicators(
            [new IndicatorDefinition("ma", IndicatorType.Sma, SourceId: "rsi"), new IndicatorDefinition("rsi", IndicatorType.Rsi)], none));
        Assert.Throws<ArgumentException>(() => session.SetIndicators(
            [new IndicatorDefinition("macd", IndicatorType.Macd), new IndicatorDefinition("ma", IndicatorType.Ema, SourceId: "macd", SourceLine: "nope")], none));
        Assert.Throws<ArgumentException>(() => session.SetIndicators(
            [new IndicatorDefinition("rsi", IndicatorType.Rsi), new IndicatorDefinition("bb", IndicatorType.Bollinger, SourceId: "rsi")], none));
    }

    [Fact]
    public void Rejects_invalid_period()
    {
        var definition = new IndicatorDefinition("bad", IndicatorType.Rsi, new Dictionary<string, decimal> { ["period"] = 0 });

        Assert.Throws<ArgumentException>(() => IndicatorEngine.Compute(definition, Series(30), null, Day));
    }

    [Fact]
    public void Session_returns_indicator_values_for_revealed_bars_only()
    {
        var bars = Series(50);
        var session = new ReplaySession("test", "TEST", "1d", bars, startIndex: 29, new TradingAccount(1_000m));
        session.SetIndicators([new IndicatorDefinition("ema", IndicatorType.Ema)], new Dictionary<string, IReadOnlyList<Bar>>());

        Assert.Equal(30, session.ComputeIndicators().Single().Lines["value"].Length);

        session.Step(3);

        Assert.Equal(3, session.ComputeIndicators(3).Single().Lines["value"].Length);
        Assert.Equal(33, session.ComputeIndicators().Single().Lines["value"].Length);
    }

    [Fact]
    public void Invalid_indicator_leaves_session_unchanged()
    {
        var session = new ReplaySession("test", "TEST", "1d", Series(50), startIndex: 29, new TradingAccount(1_000m));
        session.SetIndicators([new IndicatorDefinition("ema", IndicatorType.Ema)], new Dictionary<string, IReadOnlyList<Bar>>());

        Assert.Throws<ArgumentException>(() => session.SetIndicators(
            [new IndicatorDefinition("rs", IndicatorType.RelativeStrength, Benchmark: "MISSING")],
            new Dictionary<string, IReadOnlyList<Bar>>()));

        Assert.Equal("ema", session.Indicators.Single().Id);
    }
}
