using Candle.Core.Market;

namespace Candle.Core.Tests;

public class WeeklyBarsTests
{
    // Paris midnight in winter: 23:00 UTC the day before.
    private static Bar Day(int month, int day, decimal open, decimal high, decimal low, decimal close) =>
        new(new DateTimeOffset(2016, month, day, 0, 0, 0, TimeSpan.Zero).AddHours(-1), open, high, low, close, 10m);

    [Fact]
    public void Groups_days_Monday_to_Friday()
    {
        // Week of Monday 4 January 2016 (MTU.PA), then Monday 11 alone.
        var daily = new[]
        {
            Day(1, 4, 14.00m, 14.06m, 13.61m, 13.65m),
            Day(1, 5, 13.70m, 13.89m, 13.65m, 13.89m),
            Day(1, 6, 13.90m, 14.00m, 13.76m, 13.91m),
            Day(1, 7, 13.50m, 13.50m, 13.16m, 13.41m),
            Day(1, 8, 13.30m, 13.48m, 13.25m, 13.35m),
            Day(1, 11, 13.40m, 15.00m, 13.30m, 14.45m)
        };

        var weeks = WeeklyBars.FromDaily(daily);

        Assert.Equal(2, weeks.Count);
        Assert.Equal(new Bar(daily[0].Time, 14.00m, 14.06m, 13.16m, 13.35m, 50m), weeks[0]);
        Assert.Equal(daily[5].Time, weeks[1].Time);
    }

    [Fact]
    public void A_week_starting_on_a_holiday_is_dated_by_its_first_day()
    {
        var daily = new[] { Day(3, 29, 10m, 11m, 9m, 10.5m), Day(3, 30, 10.5m, 12m, 10m, 11m) };

        var week = Assert.Single(WeeklyBars.FromDaily(daily));

        Assert.Equal(daily[0].Time, week.Time);
        Assert.Equal(12m, week.High);
    }
}

public class MonthlyBarsTests
{
    // Paris midnight: 23:00 UTC the day before in winter, 22:00 in summer.
    private static Bar Day(int month, int day, decimal close, int offset = 1) =>
        new(new DateTimeOffset(2016, month, day, 0, 0, 0, TimeSpan.Zero).AddHours(-offset), close, close + 1m, close - 1m, close, 10m);

    [Fact]
    public void Groups_days_by_calendar_month()
    {
        // Friday 1 April 2016 is stamped on 31 March in UTC, but belongs to April.
        var daily = new[] { Day(3, 30, 10m), Day(3, 31, 11m), Day(4, 1, 12m, offset: 2), Day(4, 29, 14m, offset: 2), Day(5, 2, 15m, offset: 2) };

        var months = MonthlyBars.FromDaily(daily);

        Assert.Equal(3, months.Count);
        Assert.Equal(new Bar(daily[2].Time, 12m, 15m, 11m, 14m, 20m), months[1]);
        Assert.Equal(daily[4].Time, months[2].Time);
    }

    [Theory]
    [InlineData(2, 1, 3, 1)]   // February, shorter than the average month
    [InlineData(1, 4, 2, 1)]   // a month starting on the 4th
    [InlineData(12, 1, 1, 1)]  // the next month is in the next year
    public void A_month_ends_before_the_next_month_of_any_market(int month, int day, int nextMonth, int nextDay)
    {
        var start = new DateTimeOffset(2016, month, day, 0, 0, 0, TimeSpan.Zero).AddHours(-1);
        var next = new DateTimeOffset(month == 12 ? 2017 : 2016, nextMonth, nextDay, 0, 0, 0, TimeSpan.Zero);

        var end = Intervals.BarEnd("1mo", start);

        // Paris (23:00 the day before), New York (05:00) and Tokyo (15:00 the day before) open next month after it.
        Assert.All(new[] { next.AddHours(-1), next.AddHours(5), next.AddHours(-9) }, t => Assert.True(end <= t));
        Assert.True(end > start.AddDays(27));
    }
}
