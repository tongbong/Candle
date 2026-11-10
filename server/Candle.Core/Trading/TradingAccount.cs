using Candle.Core.Market;

namespace Candle.Core.Trading;

/// <summary>
/// Simulated account holding at most one position. Market orders are filled at the open of the
/// next bar; stops and targets are checked against each bar's range. When a bar touches both the
/// stop and the target, the stop wins since the intra-bar path is unknown.
/// </summary>
public sealed class TradingAccount(decimal initialBalance, decimal feeRate = 0m)
{
    private readonly List<Trade> _trades = [];

    public decimal InitialBalance { get; } = initialBalance;
    public decimal FeeRate { get; } = feeRate;
    public decimal Balance { get; private set; } = initialBalance;
    public Position? Position { get; private set; }
    public PendingOrder? PendingOrder { get; private set; }
    public IReadOnlyList<Trade> Trades => _trades;

    public decimal Equity(decimal markPrice) => Balance + (Position?.UnrealizedPnl(markPrice) ?? 0m);

    public void PlaceMarketOrder(Side side, decimal quantity, decimal? stopLoss, decimal? takeProfit, decimal referencePrice)
    {
        if (quantity <= 0)
            throw new TradingException("La quantité doit être positive.");
        if (Position is not null)
            throw new TradingException("Une position est déjà ouverte : clôturez-la d'abord.");
        if (PendingOrder is not null)
            throw new TradingException("Un ordre est déjà en attente d'exécution.");
        ValidateStops(side, stopLoss, takeProfit, referencePrice);

        PendingOrder = new PendingOrder(PendingOrderKind.Open, side, quantity, stopLoss, takeProfit);
    }

    public void ClosePosition()
    {
        if (Position is null)
            throw new TradingException("Aucune position ouverte.");
        if (PendingOrder is not null)
            throw new TradingException("Un ordre est déjà en attente d'exécution.");

        PendingOrder = new PendingOrder(PendingOrderKind.Close, Position.Side, Position.Quantity, null, null);
    }

    public void CancelPendingOrder()
    {
        if (PendingOrder is null)
            throw new TradingException("Aucun ordre en attente.");
        PendingOrder = null;
    }

    public void SetStops(decimal? stopLoss, decimal? takeProfit, decimal referencePrice)
    {
        if (Position is not null)
        {
            ValidateStops(Position.Side, stopLoss, takeProfit, referencePrice);
            Position = Position with { StopLoss = stopLoss, TakeProfit = takeProfit };
        }
        else if (PendingOrder is { Kind: PendingOrderKind.Open } order)
        {
            ValidateStops(order.Side, stopLoss, takeProfit, referencePrice);
            PendingOrder = order with { StopLoss = stopLoss, TakeProfit = takeProfit };
        }
        else
        {
            throw new TradingException("Aucune position ni ordre à modifier.");
        }
    }

    /// <summary>Applies a newly revealed bar: fills the pending order, then checks stop and target.</summary>
    public IReadOnlyList<TradingEvent> OnBar(Bar bar)
    {
        var events = new List<TradingEvent>();

        if (PendingOrder is { } order)
        {
            PendingOrder = null;
            if (order.Kind == PendingOrderKind.Open)
                events.Add(Open(order, bar));
            else if (Position is not null)
                events.Add(Close(bar.Open, bar.Time, ExitReason.Manual));
        }

        if (Position is { } position && CheckExit(position, bar) is var (price, reason))
            events.Add(Close(price, bar.Time, reason));

        return events;
    }

    /// <summary>Force-closes the open position, used when the replay runs out of data.</summary>
    public TradingEvent? CloseAtEndOfData(Bar lastBar)
    {
        PendingOrder = null;
        return Position is null ? null : Close(lastBar.Close, lastBar.Time, ExitReason.EndOfData);
    }

    private TradingEvent Open(PendingOrder order, Bar bar)
    {
        var fee = bar.Open * order.Quantity * FeeRate;
        Balance -= fee;
        Position = new Position(order.Side, order.Quantity, bar.Open, bar.Time, fee, order.StopLoss, order.TakeProfit);
        return new TradingEvent(TradingEventKind.Opened, bar.Time, order.Side, order.Quantity, bar.Open);
    }

    private TradingEvent Close(decimal price, DateTimeOffset time, ExitReason reason)
    {
        var position = Position!;
        var gross = position.UnrealizedPnl(price);
        var exitFee = price * position.Quantity * FeeRate;
        Balance += gross - exitFee;
        Position = null;

        var fees = position.EntryFee + exitFee;
        var pnl = gross - fees;
        _trades.Add(new Trade(_trades.Count + 1, position.Side, position.Quantity, position.EntryPrice, position.EntryTime,
            price, time, reason, fees, pnl));
        return new TradingEvent(TradingEventKind.Closed, time, position.Side, position.Quantity, price, reason, pnl);
    }

    /// <summary>A gap past the level fills at the bar's open rather than at the level itself.</summary>
    private static (decimal Price, ExitReason Reason)? CheckExit(Position position, Bar bar)
    {
        if (position.Side == Side.Long)
        {
            if (position.StopLoss is { } stop && bar.Low <= stop)
                return (Math.Min(bar.Open, stop), ExitReason.StopLoss);
            if (position.TakeProfit is { } target && bar.High >= target)
                return (Math.Max(bar.Open, target), ExitReason.TakeProfit);
        }
        else
        {
            if (position.StopLoss is { } stop && bar.High >= stop)
                return (Math.Max(bar.Open, stop), ExitReason.StopLoss);
            if (position.TakeProfit is { } target && bar.Low <= target)
                return (Math.Min(bar.Open, target), ExitReason.TakeProfit);
        }
        return null;
    }

    private static void ValidateStops(Side side, decimal? stopLoss, decimal? takeProfit, decimal referencePrice)
    {
        if (side == Side.Long)
        {
            if (stopLoss >= referencePrice)
                throw new TradingException($"Le stop d'un achat doit être sous le prix actuel ({referencePrice}).");
            if (takeProfit <= referencePrice)
                throw new TradingException($"L'objectif d'un achat doit être au-dessus du prix actuel ({referencePrice}).");
        }
        else
        {
            if (stopLoss <= referencePrice)
                throw new TradingException($"Le stop d'une vente doit être au-dessus du prix actuel ({referencePrice}).");
            if (takeProfit >= referencePrice)
                throw new TradingException($"L'objectif d'une vente doit être sous le prix actuel ({referencePrice}).");
        }
    }
}
