export type Side = 'long' | 'short';
export type ExitReason = 'manual' | 'stopLoss' | 'takeProfit' | 'endOfData';

/** Times are Unix seconds, as served by the API. */
export interface Bar {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
}

export interface Position {
    side: Side;
    quantity: number;
    entryPrice: number;
    entryTime: number;
    entryFee: number;
    stopLoss: number | null;
    takeProfit: number | null;
}

export interface PendingOrder {
    kind: 'open' | 'close';
    side: Side;
    quantity: number;
    stopLoss: number | null;
    takeProfit: number | null;
}

export interface Trade {
    id: number;
    side: Side;
    quantity: number;
    entryPrice: number;
    entryTime: number;
    exitPrice: number;
    exitTime: number;
    exitReason: ExitReason;
    fees: number;
    pnl: number;
}

export interface TradingEvent {
    kind: 'opened' | 'closed';
    time: number;
    side: Side;
    quantity: number;
    price: number;
    exitReason: ExitReason | null;
    pnl: number | null;
}

export interface Account {
    initialBalance: number;
    feeRate: number;
    balance: number;
    equity: number;
    unrealizedPnl: number;
    position: Position | null;
    pendingOrder: PendingOrder | null;
    trades: Trade[];
}

export type IndicatorType = 'sma' | 'ema' | 'bollinger' | 'rsi' | 'macd' | 'sar' | 'supertrend' | 'relativeStrength' | 'breakouts';

export interface IndicatorDefinition {
    id: string;
    type: IndicatorType;
    parameters?: Record<string, number>;
    benchmark?: string;
    benchmarkProvider?: string;
    /** Earlier indicator averaged by a moving average, instead of the closing price. */
    sourceId?: string;
    sourceLine?: string;
    /** Unit the indicator is computed in, when not the chart's: a monthly average on weekly bars. */
    interval?: string;
}

/** One array per line (e.g. upper / middle / lower), from the bar `start` shown. */
export interface IndicatorValues {
    id: string;
    lines: Record<string, (number | null)[]>;
    /**
     * Index, among the bars shown, of the bar the first values belong to. An indicator of a higher unit starts at the
     * first bar of its period under way, whose value changes until the period ends.
     */
    start: number;
}

export type ChartPatternKind = 'descendingLine' | 'rectangle' | 'ascendingTriangle' | 'descendingTriangle'
    | 'symmetricalTriangle' | 'descendingChannel' | 'fallingWedge' | 'broadening';

/** A point of a figure: the bar it falls on (index among the visible bars) and a price. */
export interface PatternPoint {
    index: number;
    time: number;
    price: number;
}

export interface PatternSegment {
    start: PatternPoint;
    end: PatternPoint;
}

/** A falling line of highs, its support if it has one, and what followed its breakout. */
export interface ChartPattern {
    kind: ChartPatternKind;
    /** From the first high to the breakout, or to the last bar while the figure is forming. */
    resistance: PatternSegment;
    resistanceContacts: PatternPoint[];
    support: PatternSegment | null;
    supportContacts: PatternPoint[];
    /** First close above the line; null while the figure is forming. */
    breakout: PatternPoint | null;
    /** The line carried on after the breakout, where pullbacks are watched for. */
    extension: PatternSegment | null;
    pullbacks: PatternPoint[];
    /** Close back under the line, which ends the figure. */
    failure: PatternPoint | null;
    isForming: boolean;
}

/** Whether the chart patterns are shown; their settings are those calibrated for the session's unit. */
export interface ChartPatternOptions {
    enabled: boolean;
    /** Every figure of the history, or only the best one forming or broken recently. */
    allPatterns: boolean;
    /** Unit the figures are looked for in, when not the chart's. */
    interval?: string;
}

export interface Session {
    id: string;
    provider: string;
    symbol: string;
    interval: string;
    bars: Bar[];
    indicators: IndicatorValues[];
    account: Account;
    finished: boolean;
    remainingBars: number;
    /** Null when the figures are not shown. */
    patterns: ChartPattern[] | null;
    /** The last day revealed, inside the last bar when it is a week or a month. */
    currentTime: number;
}

export interface StepResult {
    /** The bars that changed: the last one shown if it was extended (same time), then the new ones. */
    bars: Bar[];
    /** Values for the newly revealed bars only. */
    indicators: IndicatorValues[];
    events: TradingEvent[];
    account: Account;
    finished: boolean;
    remainingBars: number;
    /** All the figures at the new current bar, which may differ from the previous ones; null when not shown. */
    patterns: ChartPattern[] | null;
    currentTime: number;
}

export interface ProviderInfo {
    name: string;
    intervals: string[];
}

export interface SymbolInfo {
    symbol: string;
    name: string;
    exchange: string | null;
    type: string | null;
}

export interface CreateSessionRequest {
    provider: string;
    symbol: string;
    interval: string;
    /** ISO 8601 date. */
    start: string;
    /** Bars of history before the start; all the available history when omitted. */
    warmup?: number;
    count: number;
    initialBalance: number;
    feeRate: number;
    indicators?: IndicatorDefinition[];
    patterns?: ChartPatternOptions;
}

/** Unit to show a session in, with that unit's indicators and figures. */
export interface IntervalRequest {
    interval: string;
    indicators: IndicatorDefinition[];
    patterns: ChartPatternOptions;
}

export interface OrderRequest {
    side: Side;
    quantity: number;
    stopLoss?: number;
    takeProfit?: number;
}

export class CandleApiError extends Error { }

/**
 * The replay and trading service the workbench talks to. The Electron app reaches Candle.Api over HTTP;
 * a browser-only build can run the same engine in the page.
 */
export const CandleApi = Symbol('CandleApi');
export interface CandleApi {
    providers(): Promise<ProviderInfo[]>;
    searchSymbols(provider: string, query: string): Promise<SymbolInfo[]>;
    createSession(request: CreateSessionRequest): Promise<Session>;
    deleteSession(id: string): Promise<void>;
    /** Replaces the session's indicators and returns their values for all visible bars. */
    setIndicators(id: string, indicators: IndicatorDefinition[]): Promise<IndicatorValues[]>;
    /**
     * Shows the session in another unit at the same day, with the indicators and figures given; the account, the trades
     * and the replay carry on.
     */
    changeInterval(id: string, request: IntervalRequest): Promise<Session>;
    /** Shows or hides the chart patterns and returns those of the visible bars (none when hidden). */
    setPatterns(id: string, options: ChartPatternOptions): Promise<ChartPattern[]>;
    step(id: string, count?: number): Promise<StepResult>;
    placeOrder(id: string, order: OrderRequest): Promise<Account>;
    cancelPendingOrder(id: string): Promise<Account>;
    closePosition(id: string): Promise<Account>;
    setStops(id: string, stopLoss?: number, takeProfit?: number): Promise<Account>;
}
