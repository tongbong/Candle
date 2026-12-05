using Candle.Core.Indicators;
using Candle.Core.Market;
using Candle.Core.Patterns;
using Candle.Core.Replay;
using Candle.Core.Trading;
using Candle.Engine.MarketData;

namespace Candle.Engine.Sessions;

public sealed record ProviderInfo(string Name, IReadOnlyCollection<string> Intervals);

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
    IReadOnlyList<Bar> Bars,
    IReadOnlyList<IndicatorValues> Indicators,
    AccountDto Account,
    bool Finished,
    int RemainingBars,
    IReadOnlyList<ChartPattern>? Patterns,
    DateTimeOffset CurrentTime);

/// <param name="Bars">The bars that changed: the current one if it was extended (same time), then the new ones.</param>
/// <param name="Patterns">The figures at the new current bar, all of them; null when they are not shown.</param>
/// <param name="CurrentTime">The last day revealed, inside the last bar when it is a week or a month.</param>
public sealed record StepDto(
    IReadOnlyList<Bar> Bars,
    IReadOnlyList<IndicatorValues> Indicators,
    IReadOnlyList<TradingEvent> Events,
    AccountDto Account,
    bool Finished,
    int RemainingBars,
    IReadOnlyList<ChartPattern>? Patterns,
    DateTimeOffset CurrentTime);

public sealed record OrderRequest(Side Side, decimal Quantity, decimal? StopLoss, decimal? TakeProfit);

public sealed record StopsRequest(decimal? StopLoss, decimal? TakeProfit);

/// <summary>
/// Everything the workbench can ask, whether over HTTP (Candle.Api) or from the page (Candle.Wasm).
/// Each session is locked while it is read or changed.
/// </summary>
public sealed class CandleService(MarketDataService marketData, SessionService sessions)
{
    public IReadOnlyList<ProviderInfo> Providers() =>
        marketData.Providers.Select(p => new ProviderInfo(p.Name, p.Intervals)).ToList();

    public Task<IReadOnlyList<SymbolInfo>> SearchSymbolsAsync(string provider, string? query, CancellationToken ct) =>
        string.IsNullOrWhiteSpace(query)
            ? Task.FromResult<IReadOnlyList<SymbolInfo>>([])
            : marketData.GetProvider(provider).SearchAsync(query, ct);

    public async Task<SessionDto> CreateSessionAsync(CreateSessionRequest request, CancellationToken ct)
    {
        var session = await sessions.CreateAsync(request, ct);
        lock (session.Gate)
            return ToDto(session);
    }

    public SessionDto GetSession(Guid id) => WithSession(id, ToDto);

    public bool DeleteSession(Guid id) => sessions.Delete(id);

    /// <summary>Replaces the session's indicators and returns their values for all visible bars.</summary>
    public Task<IReadOnlyList<IndicatorValues>> SetIndicatorsAsync(Guid id, IReadOnlyList<IndicatorDefinition> indicators,
        CancellationToken ct) =>
        sessions.SetIndicatorsAsync(sessions.Get(id), indicators, ct);

    /// <summary>
    /// Shows the session in another unit at the same day, with that unit's indicators and figures; the account, the
    /// trades and the replay carry on.
    /// </summary>
    public async Task<SessionDto> ChangeIntervalAsync(Guid id, IntervalRequest request, CancellationToken ct)
    {
        var session = sessions.Get(id);
        await sessions.ChangeIntervalAsync(session, request, ct);
        lock (session.Gate)
            return ToDto(session);
    }

    /// <summary>Shows or hides the chart patterns and returns those of the visible bars (none when hidden).</summary>
    public IReadOnlyList<ChartPattern> SetPatterns(Guid id, ChartPatternOptions options) =>
        WithSession(id, session =>
        {
            session.SetPatterns(options.SettingsFor(session.Interval), options.Interval);
            return session.DetectPatterns() ?? [];
        });

    public StepDto Step(Guid id, int count = 1) =>
        WithSession(id, session =>
        {
            var result = session.Step(count);
            return new StepDto(result.Bars, session.ComputeIndicators(result.From), result.Events,
                ToDto(session.Account, session.Current), result.Finished, session.RemainingBars,
                session.DetectPatterns(), session.Current.Time);
        });

    public AccountDto PlaceOrder(Guid id, OrderRequest order) =>
        WithAccount(id, s => s.PlaceMarketOrder(order.Side, order.Quantity, order.StopLoss, order.TakeProfit));

    public AccountDto CancelPendingOrder(Guid id) => WithAccount(id, s => s.Account.CancelPendingOrder());

    public AccountDto ClosePosition(Guid id) => WithAccount(id, s => s.ClosePosition());

    public AccountDto SetStops(Guid id, StopsRequest stops) => WithAccount(id, s => s.SetStops(stops.StopLoss, stops.TakeProfit));

    private T WithSession<T>(Guid id, Func<ReplaySession, T> action)
    {
        var session = sessions.Get(id);
        lock (session.Gate)
            return action(session);
    }

    private AccountDto WithAccount(Guid id, Action<ReplaySession> action) =>
        WithSession(id, session =>
        {
            action(session);
            return ToDto(session.Account, session.Current);
        });

    private static SessionDto ToDto(ReplaySession session) => new(
        session.Id, session.Provider, session.Symbol, session.Interval, session.VisibleBars.ToList(),
        session.ComputeIndicators(), ToDto(session.Account, session.Current), session.IsFinished, session.RemainingBars,
        session.DetectPatterns(), session.Current.Time);

    private static AccountDto ToDto(TradingAccount account, Bar current) => new(
        account.InitialBalance, account.FeeRate, account.Balance, account.Equity(current.Close),
        account.Position?.UnrealizedPnl(current.Close) ?? 0m, account.Position, account.PendingOrder, account.Trades.ToList());
}
