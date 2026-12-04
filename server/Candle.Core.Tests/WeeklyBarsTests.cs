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
