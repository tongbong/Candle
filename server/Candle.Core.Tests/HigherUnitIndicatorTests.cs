using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Patterns;
using Candle.Core.Replay;
using Candle.Core.Trading;

namespace Candle.Core.Tests;

/// <summary>Indicators and figures of a higher unit shown on the chart: a monthly moving average on weekly bars.</summary>
public class HigherUnitIndicatorTests
{
    /// <summary>Weekdays from Monday 3 January 2022, with waves so that figures and averages move.</summary>
    private static List<Bar> Days(int count = 700)
    {
        var days = new List<Bar>();
        for (var date = new DateTimeOffset(2022, 1, 3, 0, 0, 0, TimeSpan.Zero); days.Count < count; date = date.AddDays(1))
        {
            if (date.DayOfWeek is DayOfWeek.Saturday or DayOfWeek.Sunday)
                continue;
            var i = days.Count;
            var close = 100m + (decimal)(20 * Math.Sin(i / 15.0) + 8 * Math.Sin(i / 4.0)) + i * 0.05m;
            days.Add(new Bar(date, close - 0.3m, close + 1.5m, close - 1.5m, close, 1000m + i));
        }
        return days;
    }

    private static IndicatorDefinition MonthlyAverage => new("mm", IndicatorType.Sma,
        new Dictionary<string, decimal> { ["period"] = 3 }, Interval: "1mo");

    private static ReplaySession Weekly(List<Bar> days, int cursor) =>
        new("test", "TEST", "1w", days, cursor, new TradingAccount(10_000m));

    /// <summary>Index of the month holding the last day of each week shown, among the months of the days given.</summary>
    private static int[] MonthOfWeeks(List<Bar> revealed)
    {
        var weeks = Intervals.Aggregate(revealed, "1w").Count;
        var map = new int[weeks];
        var (week, month) = (-1, -1);
        DateOnly? weekStart = null, monthStart = null;
        foreach (var day in revealed)
        {
            if (Intervals.PeriodStart("1w", day.Time) != weekStart) (week, weekStart) = (week + 1, Intervals.PeriodStart("1w", day.Time));
            if (Intervals.PeriodStart("1mo", day.Time) != monthStart) (month, monthStart) = (month + 1, Intervals.PeriodStart("1mo", day.Time));
            map[week] = month;
        }
        return map;
    }

    [Fact]
    public void Each_week_shows_the_value_of_its_month_as_far_as_the_days_revealed()
    {
        var days = Days();
        // Wednesday in the middle of a month.
        var cursor = days.FindIndex(d => d.Time == new DateTimeOffset(2023, 6, 14, 0, 0, 0, TimeSpan.Zero));
        var session = Weekly(days, cursor);
        session.SetIndicators([MonthlyAverage], new Dictionary<string, IReadOnlyList<Bar>>());
        var revealed = days.Take(cursor + 1).ToList();
        var months = Intervals.Aggregate(revealed, "1mo");
        var monthly = IndicatorEngine.Compute(MonthlyAverage, months, null, "1mo")["value"];

        var shown = session.ComputeIndicators().Single();

        var map = MonthOfWeeks(revealed);
        Assert.Equal(session.VisibleBars.Count, shown.Lines["value"].Length);
        Assert.Equal(map.Select(m => monthly[m]), shown.Lines["value"]);
        // The month under way is averaged with its days so far, not the whole month.
        var wholeMonths = IndicatorEngine.Compute(MonthlyAverage, Intervals.Aggregate(days, "1mo"), null, "1mo")["value"];
        Assert.NotEqual(wholeMonths[months.Count - 1], shown.Lines["value"][^1]);
    }

    [Fact]
    public void A_step_returns_the_values_of_the_whole_month_under_way()
    {
        var days = Days();
        var cursor = days.FindIndex(d => d.Time == new DateTimeOffset(2023, 6, 14, 0, 0, 0, TimeSpan.Zero));
        var session = Weekly(days, cursor);
        session.SetIndicators([MonthlyAverage], new Dictionary<string, IReadOnlyList<Bar>>());

        var step = session.Step();
        var values = session.ComputeIndicators(step.From).Single();

        // The weeks of June 2023 shown: from the one holding 1 June to the one just ended.
        var firstOfJune = session.VisibleBars.ToList().FindIndex(b => b.Time >= new DateTimeOffset(2023, 5, 29, 0, 0, 0, TimeSpan.Zero));
        Assert.Equal(firstOfJune, values.Start);
        Assert.Equal(session.VisibleBars.Count - values.Start, values.Lines["value"].Length);
        Assert.Equal(session.ComputeIndicators().Single().Lines["value"][values.Start..], values.Lines["value"]);
    }

    [Fact]
    public void An_average_of_a_monthly_indicator_is_monthly_too()
    {
        var days = Days();
        var session = Weekly(days, days.Count - 1);
        var rsi = new IndicatorDefinition("rsi", IndicatorType.Rsi, new Dictionary<string, decimal> { ["period"] = 3 }, Interval: "1mo");
        var average = new IndicatorDefinition("mm", IndicatorType.Sma, new Dictionary<string, decimal> { ["period"] = 2 }, SourceId: "rsi");
        session.SetIndicators([rsi, average], new Dictionary<string, IReadOnlyList<Bar>>());

        var months = Intervals.Aggregate(days, "1mo");
        var monthlyRsi = IndicatorEngine.Compute(rsi, months, null, "1mo")["value"];
        var monthlyAverage = IndicatorEngine.ComputeOnSeries(average, monthlyRsi)["value"];

        var shown = session.ComputeIndicators()[1].Lines["value"];

        Assert.Equal(MonthOfWeeks(days).Select(m => monthlyAverage[m]), shown);
    }

    [Fact]
    public void Monthly_figures_are_found_in_the_months_of_the_days_revealed()
    {
        // The CAC 40 over 12 years of days.
        var days = Patterns.ChartPatternDetectorTests.LoadBars("FCHI_1d");
        var session = Weekly(days, days.Count - 1);
        var settings = ChartPatternSettings.Monthly with { ZigzagThreshold = 0.08, MinContacts = 2 };

        session.SetPatterns(settings, "1mo");

        var expected = ChartPatternDetector.Detect(Intervals.Aggregate(days, "1mo"), settings);
        var found = session.DetectPatterns()!;
        Assert.NotEmpty(found);
        Assert.Equal(expected.Select(p => p.Resistance), found.Select(p => p.Resistance));
    }

    [Fact]
    public void An_unknown_unit_is_refused()
    {
        var session = Weekly(Days(), 100);
        var hourly = MonthlyAverage with { Interval = "1h" };

        Assert.Throws<ArgumentException>(() => session.SetIndicators([hourly], new Dictionary<string, IReadOnlyList<Bar>>()));
        Assert.Throws<ArgumentException>(() => session.SetPatterns(ChartPatternSettings.Monthly, "1h"));
        Assert.Empty(session.ComputeIndicators());
        Assert.Null(session.DetectPatterns());
    }
}
