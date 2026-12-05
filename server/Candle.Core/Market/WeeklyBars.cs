namespace Candle.Core.Market;

/// <summary>Builds weekly bars, Monday to Friday, from daily ones.</summary>
public static class WeeklyBars
{
    /// <summary>
    /// Each week opens with its first day and closes with its last; it is dated by its first day, usually
    /// the Monday. Daily bars are stamped at midnight on the exchange's clock, possibly the evening
    /// before in UTC, so their day is taken 12 hours later.
    /// </summary>
    public static List<Bar> FromDaily(IEnumerable<Bar> daily) => Aggregate(daily, WeekStart);

    private static DateOnly WeekStart(DateTimeOffset time)
    {
        var day = Intervals.Day(time);
        return day.AddDays(-(((int)day.DayOfWeek + 6) % 7));
    }

    /// <summary>One bar per period: the open of its first day, the close of its last, dated by its first day.</summary>
    internal static List<Bar> Aggregate<TKey>(IEnumerable<Bar> daily, Func<DateTimeOffset, TKey> period) =>
        daily
            .GroupBy(b => period(b.Time))
            .Select(group =>
            {
                var days = group.ToList();
                return new Bar(days[0].Time, days[0].Open, days.Max(d => d.High), days.Min(d => d.Low), days[^1].Close,
                    days.Sum(d => d.Volume));
            })
            .ToList();
}

/// <summary>Builds monthly bars from daily ones.</summary>
public static class MonthlyBars
{
    /// <summary>Each calendar month, dated by its first trading day, as the weeks are (see <see cref="WeeklyBars"/>).</summary>
    public static List<Bar> FromDaily(IEnumerable<Bar> daily) =>
        WeeklyBars.Aggregate(daily, MonthStart);

    private static DateOnly MonthStart(DateTimeOffset time)
    {
        var day = Intervals.Day(time);
        return new DateOnly(day.Year, day.Month, 1);
    }
}
