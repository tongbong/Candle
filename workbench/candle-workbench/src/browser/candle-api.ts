import { injectable } from '@theia/core/shared/inversify';
import { CANDLE_SERVER_URL } from '../common/candle-server';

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

export type IndicatorType = 'sma' | 'ema' | 'bollinger' | 'rsi' | 'macd' | 'sar' | 'supertrend' | 'relativeStrength';

export interface IndicatorDefinition {
    id: string;
    type: IndicatorType;
    parameters?: Record<string, number>;
    benchmark?: string;
    benchmarkProvider?: string;
    /** Earlier indicator averaged by a moving average, instead of the closing price. */
    sourceId?: string;
    sourceLine?: string;
}

/** One array per line (e.g. upper / middle / lower), aligned with the bars it was sent with. */
export interface IndicatorValues {
    id: string;
    lines: Record<string, (number | null)[]>;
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
}

export interface StepResult {
    bars: Bar[];
    /** Values for the newly revealed bars only. */
    indicators: IndicatorValues[];
    events: TradingEvent[];
    account: Account;
    finished: boolean;
    remainingBars: number;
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
}

export interface OrderRequest {
    side: Side;
    quantity: number;
    stopLoss?: number;
    takeProfit?: number;
}

export class CandleApiError extends Error { }

@injectable()
export class CandleApi {

    providers(): Promise<ProviderInfo[]> {
        return this.request('GET', '/api/providers');
    }

    searchSymbols(provider: string, query: string): Promise<SymbolInfo[]> {
        return this.request('GET', `/api/providers/${provider}/symbols?q=${encodeURIComponent(query)}`);
    }

    createSession(request: CreateSessionRequest): Promise<Session> {
        return this.request('POST', '/api/sessions', request);
    }

    deleteSession(id: string): Promise<void> {
        return this.request('DELETE', `/api/sessions/${id}`);
    }

    /** Replaces the session's indicators and returns their values for all visible bars. */
    setIndicators(id: string, indicators: IndicatorDefinition[]): Promise<IndicatorValues[]> {
        return this.request('PUT', `/api/sessions/${id}/indicators`, indicators);
    }

    step(id: string, count = 1): Promise<StepResult> {
        return this.request('POST', `/api/sessions/${id}/step?count=${count}`);
    }

    placeOrder(id: string, order: OrderRequest): Promise<Account> {
        return this.request('POST', `/api/sessions/${id}/orders`, order);
    }

    cancelPendingOrder(id: string): Promise<Account> {
        return this.request('DELETE', `/api/sessions/${id}/orders/pending`);
    }

    closePosition(id: string): Promise<Account> {
        return this.request('POST', `/api/sessions/${id}/close`);
    }

    setStops(id: string, stopLoss?: number, takeProfit?: number): Promise<Account> {
        return this.request('PUT', `/api/sessions/${id}/stops`, { stopLoss, takeProfit });
    }

    protected async request<T>(method: string, path: string, body?: unknown): Promise<T> {
        let response: Response;
        try {
            response = await fetch(CANDLE_SERVER_URL + path, {
                method,
                headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
        } catch {
            throw new CandleApiError(`Serveur Candle injoignable sur ${CANDLE_SERVER_URL}. Consultez la sortie de l'application pour voir pourquoi il n'a pas démarré.`);
        }
        if (!response.ok) {
            const problem = await response.json().catch(() => undefined);
            throw new CandleApiError(problem?.detail ?? `Erreur HTTP ${response.status}`);
        }
        return response.status === 204 ? undefined as T : response.json();
    }
}
