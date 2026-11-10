namespace Candle.Core.Market;

/// <summary>One OHLCV candle. <see cref="Time"/> is the opening time of the period.</summary>
public sealed record Bar(DateTimeOffset Time, decimal Open, decimal High, decimal Low, decimal Close, decimal Volume);
