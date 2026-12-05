using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Replay;
using Candle.Core.Trading;

namespace Candle.Core.Tests;

/// <summary>A session replays days, shown in days, weeks or months; the unit can change during the replay.</summary>
public class ReplayIntervalTests
{
    /// <summary>Weekdays from Monday 1 January 2024: three weeks, the 8th day being Wednesday 10 January.</summary>
    private static List<Bar> Days(int weeks = 3, decimal step = 1m)
    {
        var days = new List<Bar>();
        for (var week = 0; week < weeks; week++)
            for (var day = 0; day < 5; day++)
            {
                var close = 100m + step * days.Count;
                days.Add(new Bar(new DateTimeOffset(2024, 1, 1, 0, 0, 0, TimeSpan.Zero).AddDays(week * 7 + day),
                    close - 0.5m, close + 2m, close - 2m, close, 10m));
            }
        return days;
    }

    private const int Wednesday = 7;

    private static ReplaySession Session(List<Bar> days, string interval, int start = Wednesday) =>
        new("test", "TEST", interval, days, start, new TradingAccount(10_000m, 0m));

    [Fact]
    public void A_week_under_way_shows_its_days_so_far()
    {
        var days = Days();

        var session = Session(days, "1w");

        Assert.Equal(2, session.VisibleBars.Count);
        Assert.Equal(new Bar(days[5].Time, days[5].Open, days[7].High, days[5].Low, days[7].Close, 30m), session.VisibleBars[1]);
        Assert.Equal(days[Wednesday], session.Current);
        Assert.Equal(2, session.RemainingBars);
    }

    [Fact]
    public void A_step_ends_the_week_under_way_then_reveals_whole_weeks()
    {
        var days = Days();
        var session = Session(days, "1w");

        var end = session.Step();

        Assert.Equal(days[9], session.Current);
        Assert.Equal(new Bar(days[5].Time, days[5].Open, days[9].High, days[5].Low, days[9].Close, 50m), Assert.Single(end.Bars));
        Assert.Equal(1, session.RemainingBars);

        var next = session.Step();

        Assert.Equal(days[10].Time, Assert.Single(next.Bars).Time);
        Assert.Equal(3, session.VisibleBars.Count);
        Assert.True(next.Finished);
    }

    [Fact]
    public void Several_steps_return_the_bar_extended_and_the_new_ones()
    {
        var session = Session(Days(), "1w");

        var result = session.Step(2);

        Assert.Equal([new DateTimeOffset(2024, 1, 8, 0, 0, 0, TimeSpan.Zero), new DateTimeOffset(2024, 1, 15, 0, 0, 0, TimeSpan.Zero)],
            result.Bars.Select(b => b.Time));
    }

    [Fact]
    public void Orders_are_filled_at_the_next_day_whatever_the_unit_shown()
    {
        var days = Days();
        var session = Session(days, "1w");
        session.PlaceMarketOrder(Side.Long, 1m, null, null);

        var result = session.Step();

        var opened = Assert.Single(result.Events);
        Assert.Equal(days[8].Time, opened.Time);
        Assert.Equal(days[8].Open, opened.Price);
    }

    [Fact]
    public void Changing_unit_keeps_the_day_the_account_and_the_position()
    {
        var days = Days();
        var session = Session(days, "1d");
        session.PlaceMarketOrder(Side.Long, 1m, null, null);
        session.Step();

        session.ChangeInterval("1w", [], new Dictionary<string, IReadOnlyList<Bar>>(), null);

        Assert.Equal("1w", session.Interval);
        Assert.Equal(days[8], session.Current);
        Assert.Equal(days[8].Close, session.VisibleBars[^1].Close);
        Assert.Equal(days[8].Open, session.Account.Position!.EntryPrice);
        Assert.Equal(2, session.RemainingBars);

        session.ChangeInterval("1d", [], new Dictionary<string, IReadOnlyList<Bar>>(), null);

        Assert.Equal(9, session.VisibleBars.Count);
        Assert.Equal(6, session.RemainingBars);
    }

    [Fact]
    public void Months_are_calendar_months()
    {
        var days = Days(weeks: 6);

        var session = Session(days, "1mo", start: days.Count - 1);

        Assert.Equal([1, 2], session.VisibleBars.Select(b => b.Time.Month));
        Assert.Equal(days.Count(d => d.Time.Month == 2), (int)(session.VisibleBars[1].Volume / 10m));
    }

    [Fact]
    public void Relative_strength_of_a_week_under_way_compares_the_same_days_of_the_index()
    {
        var days = Days();
        // The index soars on Thursday and Friday, which a Wednesday must not know.
        var index = Days(step: 0.5m).Select((d, i) => i > Wednesday ? d with { Close = d.Close * 3 } : d).ToList();
        var strength = new IndicatorDefinition("rs", IndicatorType.RelativeStrength,
            new Dictionary<string, decimal> { ["period"] = 2 }, "INDEX", "test");
        var benchmarks = new Dictionary<string, IReadOnlyList<Bar>> { [strength.BenchmarkKey!] = index };
        var known = new Dictionary<string, IReadOnlyList<Bar>> { [strength.BenchmarkKey!] = index.Take(Wednesday + 1).ToList() };

        var session = Session(days, "1w");
        session.SetIndicators([strength], benchmarks);
        var past = Session(days.Take(Wednesday + 1).ToList(), "1w");
        past.SetIndicators([strength], known);

        Assert.Equal(past.ComputeIndicators()[0].Lines["value"], session.ComputeIndicators()[0].Lines["value"]);
        Assert.NotNull(session.ComputeIndicators()[0].Lines["value"][^1]);
    }

    [Fact]
    public void An_invalid_change_leaves_the_session_as_it_was()
    {
        var session = Session(Days(), "1w");
        var invalid = new IndicatorDefinition("ma", IndicatorType.Sma, SourceId: "missing");

        Assert.Throws<ArgumentException>(() => session.ChangeInterval("1d", [invalid], new Dictionary<string, IReadOnlyList<Bar>>(), null));
        Assert.Throws<ArgumentException>(() => session.ChangeInterval("1h", [], new Dictionary<string, IReadOnlyList<Bar>>(), null));

        Assert.Equal("1w", session.Interval);
        Assert.Equal(2, session.VisibleBars.Count);
    }
}
