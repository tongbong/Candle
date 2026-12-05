import { injectable } from '@theia/core/shared/inversify';
import { CANDLE_SERVER_URL } from '../common/candle-server';
import {
    Account, CandleApi, CandleApiError, ChartPattern, ChartPatternOptions, CreateSessionRequest, IntervalRequest, IndicatorDefinition, IndicatorValues, OrderRequest,
    ProviderInfo, Session, StepResult, SymbolInfo
} from './candle-api';

/** Candle.Api reached over HTTP, as the Electron app starts it. */
@injectable()
export class HttpCandleApi implements CandleApi {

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

    changeInterval(id: string, request: IntervalRequest): Promise<Session> {
        return this.request('PUT', `/api/sessions/${id}/interval`, request);
    }

    setPatterns(id: string, options: ChartPatternOptions): Promise<ChartPattern[]> {
        return this.request('PUT', `/api/sessions/${id}/patterns`, options);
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
