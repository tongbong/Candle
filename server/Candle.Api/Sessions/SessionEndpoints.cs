using Candle.Api.MarketData;
using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Replay;
using Candle.Core.Trading;

namespace Candle.Api.Sessions;

public sealed record AccountDto(
    decimal InitialBalance,
    decimal FeeRate,
    decimal Balance,
    decimal Equity,
    decimal UnrealizedPnl,
    Position? Position,
    PendingOrder? PendingOrder,
    IReadOnlyList<Trade> Trades);

public sealed record SessionDto(
    Guid Id,
    string Provider,
    string Symbol,
    string Interval,
    IEnumerable<Bar> Bars,
    IReadOnlyList<IndicatorValues> Indicators,
    AccountDto Account,
    bool Finished,
    int RemainingBars);

public sealed record StepDto(
    IReadOnlyList<Bar> Bars,
    IReadOnlyList<IndicatorValues> Indicators,
    IReadOnlyList<TradingEvent> Events,
    AccountDto Account,
    bool Finished,
    int RemainingBars);

public sealed record OrderRequest(Side Side, decimal Quantity, decimal? StopLoss, decimal? TakeProfit);

public sealed record StopsRequest(decimal? StopLoss, decimal? TakeProfit);

public static class SessionEndpoints
{
    public static void MapCandleApi(this IEndpointRouteBuilder app)
    {
        var api = app.MapGroup("/api");

        api.MapGet("/providers", (MarketDataService marketData) =>
            marketData.Providers.Select(p => new { p.Name, p.Intervals }));

        api.MapGet("/providers/{name}/symbols", (string name, string? q, MarketDataService marketData, CancellationToken ct) =>
            string.IsNullOrWhiteSpace(q)
                ? Task.FromResult<IReadOnlyList<SymbolInfo>>([])
                : marketData.GetProvider(name).SearchAsync(q, ct));

        api.MapPost("/sessions", async (CreateSessionRequest request, SessionService sessions, CancellationToken ct) =>
        {
            var session = await sessions.CreateAsync(request, ct);
            lock (session.Gate)
                return ToDto(session);
        });

        api.MapGet("/sessions/{id:guid}", (Guid id, SessionService sessions) =>
            WithSession(sessions, id, ToDto));

        api.MapDelete("/sessions/{id:guid}", (Guid id, SessionService sessions) =>
            sessions.Delete(id) ? Results.NoContent() : Results.NotFound());

        api.MapPost("/sessions/{id:guid}/step", (Guid id, int? count, SessionService sessions) =>
            WithSession(sessions, id, session =>
            {
                var result = session.Step(count ?? 1);
                return new StepDto(result.Bars, session.ComputeIndicators(result.Bars.Count), result.Events, ToDto(session.Account, session.Current),
                    result.Finished, session.RemainingBars);
            }));

        api.MapPut("/sessions/{id:guid}/indicators", (Guid id, IndicatorDefinition[] indicators, SessionService sessions, CancellationToken ct) =>
            sessions.SetIndicatorsAsync(sessions.Get(id), indicators, ct));

        api.MapPost("/sessions/{id:guid}/orders", (Guid id, OrderRequest order, SessionService sessions) =>
            WithAccount(sessions, id, s => s.PlaceMarketOrder(order.Side, order.Quantity, order.StopLoss, order.TakeProfit)));

        api.MapDelete("/sessions/{id:guid}/orders/pending", (Guid id, SessionService sessions) =>
            WithAccount(sessions, id, s => s.Account.CancelPendingOrder()));

        api.MapPost("/sessions/{id:guid}/close", (Guid id, SessionService sessions) =>
            WithAccount(sessions, id, s => s.ClosePosition()));

        api.MapPut("/sessions/{id:guid}/stops", (Guid id, StopsRequest stops, SessionService sessions) =>
            WithAccount(sessions, id, s => s.SetStops(stops.StopLoss, stops.TakeProfit)));
    }

    private static T WithSession<T>(SessionService sessions, Guid id, Func<ReplaySession, T> action)
    {
        var session = sessions.Get(id);
        lock (session.Gate)
            return action(session);
    }

    private static AccountDto WithAccount(SessionService sessions, Guid id, Action<ReplaySession> action) =>
        WithSession(sessions, id, session =>
        {
            action(session);
            return ToDto(session.Account, session.Current);
        });

    private static SessionDto ToDto(ReplaySession session) => new(
        session.Id, session.Provider, session.Symbol, session.Interval, session.VisibleBars.ToList(),
        session.ComputeIndicators(), ToDto(session.Account, session.Current), session.IsFinished, session.RemainingBars);

    private static AccountDto ToDto(TradingAccount account, Bar current) => new(
        account.InitialBalance, account.FeeRate, account.Balance, account.Equity(current.Close),
        account.Position?.UnrealizedPnl(current.Close) ?? 0m, account.Position, account.PendingOrder, account.Trades.ToList());
}
