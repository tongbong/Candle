namespace Candle.Core.Market;

/// <summary>Builds weekly bars, Monday to Friday, from daily ones.</summary>
public static class WeeklyBars
{
    /// <summary>
    /// Each week opens with its first day and closes with its last; it is dated by its first day, usually
    /// the Monday. Daily bars are stamped at midnight on the exchange's clock, possibly the evening
    /// before in UTC, so their day is taken 12 hours later.
    /// </summary>
    public static List<Bar> FromDaily(IEnumerable<Bar> daily) => Intervals.Aggregate(daily, "1w");
}

/// <summary>Builds monthly bars from daily ones.</summary>
public static class MonthlyBars
{
    /// <summary>Each calendar month, dated by its first trading day, as the weeks are (see <see cref="WeeklyBars"/>).</summary>
    public static List<Bar> FromDaily(IEnumerable<Bar> daily) => Intervals.Aggregate(daily, "1mo");
}
