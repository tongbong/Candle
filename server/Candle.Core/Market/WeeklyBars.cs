namespace Candle.Core.Market;

/// <summary>Builds weekly bars, Monday to Friday, from daily ones.</summary>
public static class WeeklyBars
{
    /// <summary>
    /// Each week opens with its first day and closes with its last; it is dated by its first day, usually
    /// the Monday. Daily bars are stamped at midnight on the exchange's clock, possibly the evening
    /// before in UTC, so their day is taken 12 hours later.
    /// </summary>
    public static List<Bar> FromDaily(IEnumerable<Bar> daily) =>
        daily
            .GroupBy(b => WeekStart(b.Time))
            .Select(week =>
            {
                var days = week.ToList();
                return new Bar(days[0].Time, days[0].Open, days.Max(d => d.High), days.Min(d => d.Low), days[^1].Close,
                    days.Sum(d => d.Volume));
            })
            .ToList();

    private static DateOnly WeekStart(DateTimeOffset time)
    {
        var day = DateOnly.FromDateTime(time.UtcDateTime.AddHours(12));
        return day.AddDays(-(((int)day.DayOfWeek + 6) % 7));
    }
}
