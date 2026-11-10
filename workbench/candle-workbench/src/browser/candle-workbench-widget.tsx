import * as React from '@theia/core/shared/react';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { ThemeService } from '@theia/core/lib/browser/theming';
import { Message } from '@theia/core/shared/@lumino/messaging';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { Account, Bar, CandleApi, IndicatorType, ProviderInfo, Side, Trade, TradingEvent } from './candle-api';
import { CandleChart, DOWN_COLOR, PriceLevel, pricePrecision, UP_COLOR } from './candle-chart.mjs';
import {
    DEFAULT_INDICATORS, defaultBenchmark, INDICATOR_KINDS, IndicatorConfig, indicatorLabel, kindOf, longestPeriod, newIndicator,
    toDefinitions
} from './indicators';
import { SymbolSearch } from './symbol-search';

interface SetupForm {
    provider: string;
    symbol: string;
    /** Display name of the symbol, known when it was picked from the suggestions. */
    symbolName?: string;
    interval: string;
    /** UTC, formatted for a datetime-local input (yyyy-MM-ddTHH:mm). */
    start: string;
    warmup: string;
    count: string;
    initialBalance: string;
    feePercent: string;
}

interface OrderTicket {
    quantity: string;
    stopLoss: string;
    takeProfit: string;
    riskPercent: string;
}

interface ActiveSession {
    id: string;
    provider: string;
    symbol: string;
    name?: string;
    interval: string;
}

const DEFAULT_SYMBOLS: Record<string, { symbol: string, name: string }> = {
    binance: { symbol: 'BTCUSDT', name: 'Bitcoin / USDT' },
    yahoo: { symbol: 'AAPL', name: 'Apple Inc.' }
};

const INDICATORS_STORAGE_KEY = 'candle.indicators';

/** How long to wait for the C# server, which the backend starts with `dotnet run`. */
const SERVER_START_TIMEOUT_S = 120;

const SPEEDS = [
    { label: '0.5 s', ms: 500 },
    { label: '1 s', ms: 1000 },
    { label: '2 s', ms: 2000 },
    { label: '0.2 s', ms: 200 },
    { label: '0.05 s', ms: 50 }
];

const INTERVAL_SECONDS: Record<string, number> = {
    '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800
};

const EXIT_REASONS: Record<string, string> = {
    manual: 'Manuelle', stopLoss: 'Stop', takeProfit: 'Objectif', endOfData: 'Fin des données'
};

@injectable()
export class CandleWorkbenchWidget extends ReactWidget {

    static readonly ID = 'candle-workbench';
    static readonly LABEL = 'Replay';

    @inject(CandleApi) protected readonly api: CandleApi;
    @inject(ThemeService) protected readonly themeService: ThemeService;
    @inject(StorageService) protected readonly storage: StorageService;

    protected chart?: CandleChart;
    protected providers: ProviderInfo[] = [];
    protected setup: SetupForm = {
        provider: 'yahoo', symbol: 'AAPL', symbolName: 'Apple Inc.', interval: '1w', start: '2015-01-05T00:00',
        warmup: '200', count: '1000', initialBalance: '10000', feePercent: '0.1'
    };
    protected ticket: OrderTicket = { quantity: '', stopLoss: '', takeProfit: '', riskPercent: '1' };

    protected session?: ActiveSession;
    protected account?: Account;
    protected lastBar?: Bar;
    protected events: TradingEvent[] = [];
    /** Times of the visible bars, which indicator values are aligned with. */
    protected barTimes: number[] = [];
    protected finished = false;
    protected remainingBars = 0;

    protected busy = false;
    protected serverStarting = false;
    protected playing = false;
    protected speedMs = SPEEDS[0].ms;
    protected error?: string;

    /** Indicators applied to the chart. */
    protected indicators: IndicatorConfig[] = DEFAULT_INDICATORS;
    /** Copy being edited while the indicators panel is open. */
    protected indicatorDraft?: IndicatorConfig[];

    @postConstruct()
    protected init(): void {
        this.id = CandleWorkbenchWidget.ID;
        this.title.label = CandleWorkbenchWidget.LABEL;
        this.title.caption = 'Replay de marché bougie par bougie';
        this.title.iconClass = 'codicon codicon-graph';
        this.title.closable = true;
        this.addClass('candle-workbench');
        this.node.tabIndex = 0;
        this.node.addEventListener('keydown', this.onKeyDown);
        this.toDispose.push(this.themeService.onDidColorThemeChange(() => this.chart?.applyTheme()));
        this.toDispose.push({ dispose: () => this.stopPlaying() });
        this.update();
        this.loadProviders();
        this.storage.getData<IndicatorConfig[]>(INDICATORS_STORAGE_KEY).then(saved => {
            if (saved) {
                this.indicators = saved;
                this.update();
            }
        });
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.node.focus();
    }

    override dispose(): void {
        this.chart?.dispose();
        this.chart = undefined;
        super.dispose();
    }

    // ---- Actions ----------------------------------------------------------------------------

    /** Retries while the backend is still starting the C# server. */
    protected async loadProviders(): Promise<void> {
        for (let attempt = 1; ; attempt++) {
            try {
                this.providers = await this.api.providers();
                this.serverStarting = false;
                this.error = undefined;
                this.update();
                return;
            } catch (e) {
                if (attempt >= SERVER_START_TIMEOUT_S || this.isDisposed) {
                    this.serverStarting = false;
                    this.error = errorMessage(e);
                    this.update();
                    return;
                }
                if (!this.serverStarting) {
                    this.serverStarting = true;
                    this.update();
                }
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
        }
    }

    protected async loadSession(): Promise<void> {
        this.stopPlaying();
        await this.run(async () => {
            const startDate = new Date(this.setup.start + ':00Z');
            if (isNaN(startDate.getTime())) {
                throw new Error('Date de départ invalide.');
            }
            const previous = this.session;
            const session = await this.api.createSession({
                provider: this.setup.provider,
                symbol: this.setup.symbol.trim(),
                interval: this.setup.interval,
                start: startDate.toISOString(),
                warmup: requireNumber(this.setup.warmup, 'Historique'),
                count: requireNumber(this.setup.count, 'Bougies'),
                initialBalance: requireNumber(this.setup.initialBalance, 'Capital'),
                feeRate: requireNumber(this.setup.feePercent, 'Frais') / 100,
                indicators: toDefinitions(this.indicators, this.setup.provider, this.setup.symbol.trim())
            });
            if (previous) {
                this.api.deleteSession(previous.id).catch(() => { /* already gone */ });
            }
            this.session = {
                id: session.id, provider: session.provider, symbol: session.symbol, interval: session.interval,
                name: this.setup.symbolName
            };
            this.events = [];
            this.lastBar = session.bars.at(-1);
            this.finished = session.finished;
            this.remainingBars = session.remainingBars;
            this.barTimes = session.bars.map(b => b.time);
            this.chart?.setBars(session.bars);
            this.chart?.setIndicators(this.indicators, session.indicators, this.barTimes, this.indicatorLabels(this.indicators));
            this.applyAccount(session.account);
            this.node.focus();
        });
    }

    protected async step(count = 1): Promise<void> {
        const session = this.session;
        if (!session || this.finished || this.busy) {
            return;
        }
        await this.run(async () => {
            const result = await this.api.step(session.id, count);
            const times = result.bars.map(b => b.time);
            this.barTimes.push(...times);
            this.chart?.appendBars(result.bars);
            this.chart?.appendIndicators(result.indicators, times);
            this.lastBar = result.bars.at(-1) ?? this.lastBar;
            if (result.events.length) {
                this.events.push(...result.events);
                this.chart?.setEvents(this.events);
            }
            this.finished = result.finished;
            this.remainingBars = result.remainingBars;
            this.applyAccount(result.account);
        });
        if (this.finished || this.error) {
            this.stopPlaying();
        }
    }

    protected toggleIndicatorPanel(): void {
        this.indicatorDraft = this.indicatorDraft ? undefined : structuredClone(this.indicators);
        this.update();
    }

    /** Sends the edited indicators to the server, then redraws and saves them. */
    protected async applyIndicators(): Promise<void> {
        const draft = this.indicatorDraft;
        if (!draft) {
            return;
        }
        this.stopPlaying();
        await this.run(async () => {
            const session = this.session;
            if (session) {
                const values = await this.api.setIndicators(session.id, toDefinitions(draft, session.provider, session.symbol));
                this.chart?.setIndicators(draft, values, this.barTimes, this.indicatorLabels(draft));
            }
            this.indicators = draft;
            this.indicatorDraft = undefined;
            await this.storage.setData(INDICATORS_STORAGE_KEY, draft);
        });
    }

    protected editDraft(id: string, change: (config: IndicatorConfig) => void): void {
        const config = this.indicatorDraft?.find(c => c.id === id);
        if (config) {
            change(config);
            this.update();
        }
    }

    /** Labels resolve an automatic relative strength benchmark for the loaded symbol. */
    protected indicatorLabels(configs: IndicatorConfig[]): Record<string, string> {
        const provider = this.session?.provider ?? this.setup.provider;
        const symbol = this.session?.symbol ?? this.setup.symbol;
        return Object.fromEntries(configs.map(c =>
            [c.id, indicatorLabel(c, c.benchmark?.trim() || defaultBenchmark(provider, symbol))]));
    }

    protected async togglePlay(): Promise<void> {
        if (this.playing) {
            this.stopPlaying();
            return;
        }
        if (!this.session || this.finished) {
            return;
        }
        this.playing = true;
        this.update();
        while (this.playing) {
            await this.step(1);
            await new Promise(resolve => setTimeout(resolve, this.speedMs));
        }
    }

    protected stopPlaying(): void {
        if (this.playing) {
            this.playing = false;
            this.update();
        }
    }

    protected async placeOrder(side: Side): Promise<void> {
        const session = this.session;
        if (!session) {
            return;
        }
        await this.run(async () => {
            this.applyAccount(await this.api.placeOrder(session.id, {
                side,
                quantity: requireNumber(this.ticket.quantity, 'Quantité'),
                stopLoss: optionalNumber(this.ticket.stopLoss, 'Stop'),
                takeProfit: optionalNumber(this.ticket.takeProfit, 'Objectif')
            }));
        });
    }

    protected async updateStops(): Promise<void> {
        const session = this.session;
        if (!session) {
            return;
        }
        await this.run(async () => {
            this.applyAccount(await this.api.setStops(session.id,
                optionalNumber(this.ticket.stopLoss, 'Stop'), optionalNumber(this.ticket.takeProfit, 'Objectif')));
        });
    }

    protected async closePosition(): Promise<void> {
        const session = this.session;
        if (session) {
            await this.run(async () => this.applyAccount(await this.api.closePosition(session.id)));
        }
    }

    protected async cancelPendingOrder(): Promise<void> {
        const session = this.session;
        if (session) {
            await this.run(async () => this.applyAccount(await this.api.cancelPendingOrder(session.id)));
        }
    }

    /** Fills the quantity so that hitting the stop loses the chosen share of equity. */
    protected sizeFromRisk(): void {
        try {
            const stop = requireNumber(this.ticket.stopLoss, 'Stop');
            const percent = requireNumber(this.ticket.riskPercent, 'Risque');
            const price = this.lastBar?.close;
            if (!price || !this.account || stop === price) {
                return;
            }
            const quantity = this.account.equity * percent / 100 / Math.abs(price - stop);
            this.ticket.quantity = String(Number(quantity.toPrecision(4)));
            this.error = undefined;
        } catch (e) {
            this.error = errorMessage(e);
        }
        this.update();
    }

    protected randomStart(): void {
        const now = Date.now() / 1000;
        const interval = INTERVAL_SECONDS[this.setup.interval] ?? 3600;
        const count = Number(this.setup.count) || 1000;
        const warmup = Number(this.setup.warmup) || 200;
        const isYahoo = this.setup.provider === 'yahoo';
        const intraday = interval < 86400;
        const factor = !isYahoo ? 1.1 : intraday ? 6 : 1.6;
        // Yahoo only keeps a limited intraday history.
        const historyDays = !isYahoo ? 365 * 7 : !intraday ? 365 * 25 : interval >= 3600 ? 700 : interval > 60 ? 55 : 25;
        const earliest = now - historyDays * 86400 + warmup * interval * factor;
        const latest = now - count * interval * factor;
        const start = latest > earliest ? earliest + Math.random() * (latest - earliest) : latest;
        this.setup.start = new Date(Math.round(start / interval) * interval * 1000).toISOString().slice(0, 16);
        this.update();
    }

    protected async run(action: () => Promise<void>): Promise<void> {
        this.busy = true;
        this.update();
        try {
            await action();
            this.error = undefined;
        } catch (e) {
            this.error = errorMessage(e);
        } finally {
            this.busy = false;
            this.update();
        }
    }

    protected applyAccount(account: Account): void {
        this.account = account;
        const levels: PriceLevel[] = [];
        const position = account.position;
        const order = account.pendingOrder?.kind === 'open' ? account.pendingOrder : undefined;
        if (position) {
            levels.push({ price: position.entryPrice, title: 'Entrée', color: '#2962ff' });
        }
        const stopLoss = position?.stopLoss ?? order?.stopLoss;
        const takeProfit = position?.takeProfit ?? order?.takeProfit;
        if (stopLoss) {
            levels.push({ price: stopLoss, title: 'Stop', color: DOWN_COLOR, dashed: true });
        }
        if (takeProfit) {
            levels.push({ price: takeProfit, title: 'Objectif', color: UP_COLOR, dashed: true });
        }
        this.chart?.setLevels(levels);
    }

    protected readonly onKeyDown = (event: KeyboardEvent): void => {
        const target = event.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.tagName === 'SELECT') {
            return;
        }
        if (event.key === 'Escape' && this.indicatorDraft) {
            this.toggleIndicatorPanel();
        } else if (event.key === 'ArrowRight') {
            this.step(event.shiftKey ? 10 : 1);
        } else if (event.key === ' ') {
            this.togglePlay();
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    };

    protected readonly attachChart = (element: HTMLDivElement | null): void => {
        if (element && !this.chart) {
            this.chart = new CandleChart(element);
        }
    };

    // ---- Rendering --------------------------------------------------------------------------

    protected render(): React.ReactNode {
        return <>
            {this.renderSetup()}
            <div className='candle-main'>
                <div className='candle-chart-area'>
                    <div className='candle-chart' ref={this.attachChart} />
                    {this.session && this.renderLegend()}
                    {this.indicatorDraft && this.renderIndicatorPanel(this.indicatorDraft)}
                    {!this.session && <div className='candle-chart-placeholder'>
                        {this.serverStarting
                            ? <><i className='codicon codicon-loading codicon-modifier-spin' />&nbsp;Démarrage du serveur Candle…</>
                            : 'Choisissez un marché et une date de départ, puis cliquez sur « Charger ».'}
                    </div>}
                    {this.renderReplayBar()}
                </div>
                <div className='candle-side'>
                    {this.renderAccount()}
                    {this.renderTicket()}
                    {this.error && <div className='candle-error'>{this.error}</div>}
                </div>
            </div>
            {this.renderJournal()}
        </>;
    }

    protected renderSetup(): React.ReactNode {
        const provider = this.providers.find(p => p.name === this.setup.provider);
        const intervals = provider?.intervals ?? Object.keys(INTERVAL_SECONDS);
        const set = (field: keyof SetupForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
            this.setup[field] = e.target.value;
            this.update();
        };
        const changeProvider = (e: React.ChangeEvent<HTMLSelectElement>) => {
            const name = e.target.value;
            this.setup.provider = name;
            this.setup.symbol = DEFAULT_SYMBOLS[name]?.symbol ?? '';
            this.setup.symbolName = DEFAULT_SYMBOLS[name]?.name;
            const available = this.providers.find(p => p.name === name)?.intervals ?? [];
            if (!available.includes(this.setup.interval)) {
                this.setup.interval = available.includes('1d') ? '1d' : available[0];
            }
            this.update();
        };
        return <form className='candle-toolbar' onSubmit={e => { e.preventDefault(); this.loadSession(); }}>
            <Field label='Source'>
                <select className='theia-select' value={this.setup.provider} onChange={changeProvider}>
                    {(this.providers.length ? this.providers.map(p => p.name) : ['binance', 'yahoo']).map(name =>
                        <option key={name} value={name}>{name === 'binance' ? 'Binance (crypto)' : 'Yahoo Finance'}</option>)}
                </select>
            </Field>
            <Field label='Symbole'>
                <SymbolSearch
                    provider={this.setup.provider}
                    symbol={this.setup.symbol}
                    placeholder={this.setup.provider === 'yahoo' ? 'Nom ou symbole : Apple, LVMH, CAC 40…' : 'Bitcoin, ETH, SOLUSDT…'}
                    search={(provider, query) => this.api.searchSymbols(provider, query)}
                    onChange={(symbol, name) => {
                        this.setup.symbol = symbol;
                        this.setup.symbolName = name;
                        this.update();
                    }} />
            </Field>
            <Field label='Unité'>
                <select className='theia-select' value={this.setup.interval} onChange={set('interval')}>
                    {intervals.map(i => <option key={i} value={i}>{i}</option>)}
                </select>
            </Field>
            <Field label='Départ (UTC)'>
                <span className='candle-inline'>
                    <input className='theia-input' type='datetime-local' value={this.setup.start} onChange={set('start')} />
                    <button type='button' className='theia-button secondary candle-icon-button' title='Date aléatoire'
                        onClick={() => this.randomStart()}>
                        <i className='codicon codicon-question' />
                    </button>
                </span>
            </Field>
            <Field label='Historique'>
                <input className='theia-input candle-number' value={this.setup.warmup} onChange={set('warmup')} />
            </Field>
            <Field label='Bougies'>
                <input className='theia-input candle-number' value={this.setup.count} onChange={set('count')} />
            </Field>
            <Field label='Capital'>
                <input className='theia-input candle-number' value={this.setup.initialBalance} onChange={set('initialBalance')} />
            </Field>
            <Field label='Frais %'>
                <input className='theia-input candle-number' value={this.setup.feePercent} onChange={set('feePercent')} />
            </Field>
            <button type='submit' className='theia-button' disabled={this.busy}>Charger</button>
            <button type='button' className={`theia-button ${this.indicatorDraft ? '' : 'secondary'}`}
                onClick={() => this.toggleIndicatorPanel()}>
                <i className='codicon codicon-pulse' /> Indicateurs ({this.indicators.length})
            </button>
        </form>;
    }

    protected renderLegend(): React.ReactNode {
        const labels = this.indicatorLabels(this.indicators);
        return <div className='candle-legend' onClick={() => this.toggleIndicatorPanel()} title='Modifier les indicateurs'>
            {this.indicators.map(c => <span key={c.id}>
                <i style={{ background: c.color }} />{labels[c.id]}
            </span>)}
        </div>;
    }

    protected renderIndicatorPanel(draft: IndicatorConfig[]): React.ReactNode {
        const provider = this.session?.provider ?? this.setup.provider;
        const symbol = this.session?.symbol ?? this.setup.symbol;
        const longest = longestPeriod(draft);
        const warmup = Number(this.setup.warmup) || 0;
        return <div className='candle-indicator-panel'>
            <h3>Indicateurs</h3>
            {draft.length === 0 && <div className='candle-muted'>Aucun indicateur.</div>}
            {draft.map(config => {
                const kind = kindOf(config.type);
                return <div className='candle-indicator-row' key={config.id}>
                    <input type='color' className='candle-color' value={config.color} title='Couleur'
                        onChange={e => this.editDraft(config.id, c => { c.color = e.target.value; })} />
                    <span className='candle-indicator-name'>
                        {kind.label}
                        <span className='candle-muted'>{kind.overlay ? 'sur le cours' : 'panneau'}</span>
                    </span>
                    {kind.params.map(param => <label key={param.name} className='candle-indicator-param'>
                        <span>{param.label}</span>
                        <input className='theia-input candle-number' type='number' step={param.step ?? 1}
                            value={config.params[param.name] ?? param.default}
                            onChange={e => this.editDraft(config.id, c => { c.params[param.name] = Number(e.target.value); })} />
                    </label>)}
                    {config.type === 'relativeStrength' && <label className='candle-indicator-param'>
                        <span>Indice</span>
                        <SymbolSearch
                            provider={provider}
                            symbol={config.benchmark ?? ''}
                            placeholder={`auto : ${defaultBenchmark(provider, symbol)}`}
                            search={(p, query) => this.api.searchSymbols(p, query)}
                            onChange={value => this.editDraft(config.id, c => { c.benchmark = value; })} />
                    </label>}
                    <span className='candle-spacer' />
                    <button className='theia-button secondary candle-icon-button' title='Retirer'
                        onClick={() => { this.indicatorDraft = draft.filter(c => c.id !== config.id); this.update(); }}>
                        <i className='codicon codicon-trash' />
                    </button>
                </div>;
            })}
            {longest > warmup && <div className='candle-hint'>
                La plus longue période ({longest}) dépasse l'historique chargé ({warmup} bougies) : augmentez
                « Historique » pour que les indicateurs soient complets dès le départ.
            </div>}
            <div className='candle-indicator-actions'>
                <select className='theia-select' value=''
                    onChange={e => {
                        if (e.target.value) {
                            this.indicatorDraft = [...draft, newIndicator(e.target.value as IndicatorType)];
                            this.update();
                        }
                    }}>
                    <option value=''>Ajouter un indicateur…</option>
                    {INDICATOR_KINDS.map(k => <option key={k.type} value={k.type}>{k.label}</option>)}
                </select>
                <span className='candle-spacer' />
                <button className='theia-button secondary' onClick={() => this.toggleIndicatorPanel()}>Annuler</button>
                <button className='theia-button' disabled={this.busy} onClick={() => this.applyIndicators()}>Appliquer</button>
            </div>
        </div>;
    }

    protected renderReplayBar(): React.ReactNode {
        const disabled = !this.session || this.finished;
        return <div className='candle-replay-bar'>
            <button className='theia-button candle-icon-button' disabled={disabled} onClick={() => this.togglePlay()}
                title={this.playing ? 'Pause (Espace)' : 'Lecture (Espace)'}>
                <i className={`codicon codicon-${this.playing ? 'debug-pause' : 'play'}`} />
            </button>
            <button className='theia-button secondary' disabled={disabled || this.playing} onClick={() => this.step(1)}
                title='Bougie suivante (→)'>+1</button>
            <button className='theia-button secondary' disabled={disabled || this.playing} onClick={() => this.step(10)}
                title='10 bougies (Maj + →)'>+10</button>
            <select className='theia-select' value={this.speedMs} title='Vitesse de lecture'
                onChange={e => { this.speedMs = Number(e.target.value); this.update(); }}>
                {SPEEDS.map(s => <option key={s.ms} value={s.ms}>{s.label} / bougie</option>)}
            </select>
            <span className='candle-spacer' />
            {this.session && this.lastBar && <span className='candle-muted'>
                {this.session.name ? `${this.session.name} (${this.session.symbol})` : this.session.symbol} · {this.session.interval} · {formatTime(this.lastBar.time)} ·{' '}
                {this.finished ? 'Replay terminé' : `${this.remainingBars} bougies restantes`}
            </span>}
        </div>;
    }

    protected renderAccount(): React.ReactNode {
        const account = this.account;
        if (!account) {
            return undefined;
        }
        const performance = (account.equity / account.initialBalance - 1) * 100;
        const position = account.position;
        return <section className='candle-section'>
            <h3>Compte</h3>
            <Row label='Capital'>{formatMoney(account.balance)}</Row>
            <Row label='Valeur'>{formatMoney(account.equity)}</Row>
            <Row label='Performance'><Signed value={performance} suffix=' %' /></Row>
            {position && <>
                <h3>Position</h3>
                <Row label='Sens'>
                    <span className={position.side === 'long' ? 'candle-up' : 'candle-down'}>
                        {position.side === 'long' ? 'Achat' : 'Vente'} {position.quantity}
                    </span>
                </Row>
                <Row label='Entrée'>{this.formatPrice(position.entryPrice)}</Row>
                <Row label='Latent'><Signed value={account.unrealizedPnl} /></Row>
                <Row label='Stop / Objectif'>
                    {position.stopLoss ? this.formatPrice(position.stopLoss) : '—'} / {position.takeProfit ? this.formatPrice(position.takeProfit) : '—'}
                </Row>
            </>}
            {account.pendingOrder && <div className='candle-pending'>
                <span>
                    {account.pendingOrder.kind === 'open'
                        ? `${account.pendingOrder.side === 'long' ? 'Achat' : 'Vente'} ${account.pendingOrder.quantity} à l'ouverture suivante`
                        : 'Clôture à l\'ouverture suivante'}
                </span>
                <button className='theia-button secondary' disabled={this.busy} onClick={() => this.cancelPendingOrder()}>Annuler</button>
            </div>}
        </section>;
    }

    protected renderTicket(): React.ReactNode {
        const account = this.account;
        if (!account || !this.lastBar || this.finished) {
            return undefined;
        }
        const set = (field: keyof OrderTicket) => (e: React.ChangeEvent<HTMLInputElement>) => {
            this.ticket[field] = e.target.value;
            this.update();
        };
        const hasPosition = !!account.position;
        const canTrade = !this.busy && !account.pendingOrder;
        return <section className='candle-section'>
            <h3>{hasPosition ? 'Gérer la position' : 'Ordre au marché'}</h3>
            <div className='candle-muted'>Dernier cours : {this.formatPrice(this.lastBar.close)}</div>
            {!hasPosition && <TicketInput label='Quantité' value={this.ticket.quantity} onChange={set('quantity')} />}
            <TicketInput label='Stop' value={this.ticket.stopLoss} onChange={set('stopLoss')} />
            <TicketInput label='Objectif' value={this.ticket.takeProfit} onChange={set('takeProfit')} />
            {!hasPosition && <div className='candle-ticket-row'>
                <label>Risque %</label>
                <span className='candle-inline'>
                    <input className='theia-input candle-number' value={this.ticket.riskPercent} onChange={set('riskPercent')} />
                    <button className='theia-button secondary' onClick={() => this.sizeFromRisk()}
                        title='Calcule la quantité pour perdre ce pourcentage du capital si le stop est touché'>Taille</button>
                </span>
            </div>}
            {this.renderRisk(hasPosition)}
            {hasPosition
                ? <div className='candle-buttons'>
                    <button className='theia-button secondary' disabled={!canTrade} onClick={() => this.updateStops()}>Modifier stops</button>
                    <button className='theia-button' disabled={!canTrade} onClick={() => this.closePosition()}>Clôturer</button>
                </div>
                : <div className='candle-buttons'>
                    <button className='theia-button candle-buy' disabled={!canTrade} onClick={() => this.placeOrder('long')}>Acheter</button>
                    <button className='theia-button candle-sell' disabled={!canTrade} onClick={() => this.placeOrder('short')}>Vendre</button>
                </div>}
            <div className='candle-hint'>Les ordres sont exécutés à l'ouverture de la bougie suivante.</div>
        </section>;
    }

    /** Shows what the trade risks and could earn, the habit worth learning first. */
    protected renderRisk(hasPosition: boolean): React.ReactNode {
        const account = this.account!;
        const reference = hasPosition ? account.position!.entryPrice : this.lastBar!.close;
        const quantity = hasPosition ? account.position!.quantity : Number(this.ticket.quantity.replace(',', '.'));
        const stop = Number(this.ticket.stopLoss.replace(',', '.'));
        const target = Number(this.ticket.takeProfit.replace(',', '.'));
        if (!quantity || !this.ticket.stopLoss.trim() || isNaN(stop)) {
            return undefined;
        }
        const risk = Math.abs(reference - stop) * quantity;
        const reward = this.ticket.takeProfit.trim() && !isNaN(target) ? Math.abs(target - reference) * quantity : undefined;
        return <div className='candle-risk'>
            Risque {formatMoney(risk)} ({(risk / account.equity * 100).toFixed(2)} %)
            {reward !== undefined && risk > 0 && <> · Gain {formatMoney(reward)} · R/R {(reward / risk).toFixed(2)}</>}
        </div>;
    }

    protected renderJournal(): React.ReactNode {
        const trades = this.account?.trades ?? [];
        if (!this.account) {
            return undefined;
        }
        return <div className='candle-journal'>
            <div className='candle-journal-header'>
                <h3>Journal</h3>
                <JournalStats trades={trades} />
            </div>
            {trades.length === 0
                ? <div className='candle-muted'>Aucun trade clôturé.</div>
                : <table>
                    <thead>
                        <tr>
                            <th>#</th><th>Sens</th><th>Qté</th><th>Entrée</th><th>Ouverture</th>
                            <th>Sortie</th><th>Clôture</th><th>Motif</th><th>Frais</th><th>P&amp;L</th>
                        </tr>
                    </thead>
                    <tbody>
                        {[...trades].reverse().map(trade => <tr key={trade.id}>
                            <td>{trade.id}</td>
                            <td className={trade.side === 'long' ? 'candle-up' : 'candle-down'}>{trade.side === 'long' ? 'Achat' : 'Vente'}</td>
                            <td>{trade.quantity}</td>
                            <td>{this.formatPrice(trade.entryPrice)}</td>
                            <td>{formatTime(trade.entryTime)}</td>
                            <td>{this.formatPrice(trade.exitPrice)}</td>
                            <td>{formatTime(trade.exitTime)}</td>
                            <td>{EXIT_REASONS[trade.exitReason]}</td>
                            <td>{formatMoney(trade.fees)}</td>
                            <td><Signed value={trade.pnl} /></td>
                        </tr>)}
                    </tbody>
                </table>}
        </div>;
    }

    protected formatPrice(price: number): string {
        const precision = pricePrecision(this.lastBar?.close ?? price);
        return price.toLocaleString('fr-FR', { minimumFractionDigits: precision, maximumFractionDigits: precision });
    }
}

function JournalStats({ trades }: { trades: Trade[] }): React.ReactElement | null {
    if (trades.length === 0) {
        return null;
    }
    const wins = trades.filter(t => t.pnl > 0);
    const losses = trades.filter(t => t.pnl <= 0);
    const total = trades.reduce((sum, t) => sum + t.pnl, 0);
    const grossWin = wins.reduce((sum, t) => sum + t.pnl, 0);
    const grossLoss = -losses.reduce((sum, t) => sum + t.pnl, 0);
    return <span className='candle-muted'>
        {trades.length} trades · {(wins.length / trades.length * 100).toFixed(0)} % gagnants ·
        Gain moyen {formatMoney(wins.length ? grossWin / wins.length : 0)} ·
        Perte moyenne {formatMoney(losses.length ? grossLoss / losses.length : 0)} ·
        Profit factor {grossLoss > 0 ? (grossWin / grossLoss).toFixed(2) : '∞'} ·
        Total <Signed value={total} />
    </span>;
}

function Field({ label, children }: { label: string, children: React.ReactNode }): React.ReactElement {
    return <label className='candle-field'><span>{label}</span>{children}</label>;
}

function Row({ label, children }: { label: string, children: React.ReactNode }): React.ReactElement {
    return <div className='candle-row'><span className='candle-muted'>{label}</span><span>{children}</span></div>;
}

function TicketInput(props: { label: string, value: string, onChange: (e: React.ChangeEvent<HTMLInputElement>) => void }): React.ReactElement {
    return <div className='candle-ticket-row'>
        <label>{props.label}</label>
        <input className='theia-input' value={props.value} onChange={props.onChange} />
    </div>;
}

function Signed({ value, suffix = '' }: { value: number, suffix?: string }): React.ReactElement {
    const text = value.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return <span className={value > 0 ? 'candle-up' : value < 0 ? 'candle-down' : undefined}>{value > 0 ? '+' : ''}{text}{suffix}</span>;
}

function formatMoney(value: number): string {
    return value.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatTime(unixSeconds: number): string {
    return new Date(unixSeconds * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

function optionalNumber(text: string, label: string): number | undefined {
    return text.trim() ? requireNumber(text, label) : undefined;
}

function requireNumber(text: string, label: string): number {
    const value = Number(text.trim().replace(',', '.'));
    if (!text.trim() || isNaN(value)) {
        throw new Error(`${label} : nombre attendu.`);
    }
    return value;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
