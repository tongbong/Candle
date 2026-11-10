import { injectable } from '@theia/core/shared/inversify';

/** Address of the Candle.Api service (see server/Candle.Api/Properties/launchSettings.json). */
export const CANDLE_SERVER_URL = 'http://localhost:5120';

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

export interface Session {
    id: string;
    provider: string;
    symbol: string;
    interval: string;
    bars: Bar[];
    account: Account;
    finished: boolean;
    remainingBars: number;
}

export interface StepResult {
    bars: Bar[];
    events: TradingEvent[];
    account: Account;
    finished: boolean;
    remainingBars: number;
}

export interface ProviderInfo {
    name: string;
    intervals: string[];
}

export interface CreateSessionRequest {
    provider: string;
    symbol: string;
    interval: string;
    /** ISO 8601 date. */
    start: string;
    warmup: number;
    count: number;
    initialBalance: number;
    feeRate: number;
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

    createSession(request: CreateSessionRequest): Promise<Session> {
        return this.request('POST', '/api/sessions', request);
    }

    deleteSession(id: string): Promise<void> {
        return this.request('DELETE', `/api/sessions/${id}`);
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
            throw new CandleApiError(`Serveur Candle injoignable sur ${CANDLE_SERVER_URL}. Lancez-le avec : dotnet run --project server/Candle.Api`);
        }
        if (!response.ok) {
            const problem = await response.json().catch(() => undefined);
            throw new CandleApiError(problem?.detail ?? `Erreur HTTP ${response.status}`);
        }
        return response.status === 204 ? undefined as T : response.json();
    }
}
