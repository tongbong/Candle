namespace Candle.Core.Trading;

public enum Side { Long, Short }

public enum ExitReason { Manual, StopLoss, TakeProfit, EndOfData }

public enum PendingOrderKind { Open, Close }

public enum TradingEventKind { Opened, Closed }

public sealed record Position(
    Side Side,
    decimal Quantity,
    decimal EntryPrice,
    DateTimeOffset EntryTime,
    decimal EntryFee,
    decimal? StopLoss,
    decimal? TakeProfit)
{
    public decimal Direction => Side == Side.Long ? 1m : -1m;

    public decimal UnrealizedPnl(decimal markPrice) => (markPrice - EntryPrice) * Quantity * Direction;
}

/// <summary>A market order waiting for the next bar's open to be filled.</summary>
public sealed record PendingOrder(
    PendingOrderKind Kind,
    Side Side,
    decimal Quantity,
    decimal? StopLoss,
    decimal? TakeProfit);

public sealed record Trade(
    int Id,
    Side Side,
    decimal Quantity,
    decimal EntryPrice,
    DateTimeOffset EntryTime,
    decimal ExitPrice,
    DateTimeOffset ExitTime,
    ExitReason ExitReason,
    decimal Fees,
    decimal Pnl);

public sealed record TradingEvent(
    TradingEventKind Kind,
    DateTimeOffset Time,
    Side Side,
    decimal Quantity,
    decimal Price,
    ExitReason? ExitReason = null,
    decimal? Pnl = null);

public sealed class TradingException(string message) : Exception(message);
