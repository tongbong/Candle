import * as React from '@theia/core/shared/react';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { ReactWidget } from '@theia/core/lib/browser/widgets/react-widget';
import { StatefulWidget } from '@theia/core/lib/browser/shell/shell-layout-restorer';
import { ThemeService } from '@theia/core/lib/browser/theming';
import { Message } from '@theia/core/shared/@lumino/messaging';
import { StorageService } from '@theia/core/lib/browser/storage-service';
import { Account, Bar, CandleApi, ProviderInfo, Session, Side, Trade, TradingEvent } from './candle-api';
import { CandleChart, DOWN_COLOR, formatBarTime, PriceLevel, pricePrecision, UP_COLOR } from './candle-chart.mjs';
import { ChartTool, Drawing, DRAWING_COLORS } from './drawings.mjs';
import { drawingsKey, DrawingStore } from './drawing-store';
import {
    ChartLayout, DEFAULT_LAYOUT, isChartLayout, ItemType, kindOf, layoutLabels, newPane, PANE_TYPES, PaneLayout, toDefinitions,
    toPatternOptions
} from './indicators';
import { PaneSettings } from './pane-settings';
import { SymbolSearch } from './symbol-search';

interface SetupForm {
    provider: string;
    symbol: string;
    /** Display name of the symbol, known when it was picked from the suggestions. */
    symbolName?: string;
    interval: string;
    /** Formatted for a date input (yyyy-MM-dd). */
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

/** The layout of each unit is saved under this key followed by the unit; alone, the layout of earlier versions. */
const LAYOUT_STORAGE_KEY = 'candle.chart-layout';
/** Color of the next drawings and magnet. */
const DRAWING_OPTIONS_STORAGE_KEY = 'candle.drawing-options';

const TOOL_HINT = 'L\'outil reste actif : clic droit ou Échap pour le quitter. '
    + 'Sans outil, cliquer un tracé le sélectionne, le glisser le déplace, clic droit ou Suppr l\'efface.';

const CHART_TOOLS: { kind: ChartTool, label: string, title: string }[] = [
    { kind: 'horizontal', label: '― Horizontale', title: `Support ou résistance : cliquez au niveau voulu, dans n'importe quel panneau. ${TOOL_HINT}` },
    { kind: 'vertical', label: '│ Verticale', title: `Ligne verticale : cliquez sur la bougie voulue. ${TOOL_HINT}` },
    { kind: 'trend', label: '╱ Oblique', title: `Ligne de tendance : cliquez sur deux points ; elle se prolonge vers la droite. ${TOOL_HINT}` },
    { kind: 'rectangle', label: '▭ Rectangle', title: `Zone : cliquez sur deux coins opposés, ou glissez de l'un à l'autre. ${TOOL_HINT}` },
    {
        kind: 'measure', label: '↕ Règle',
        title: 'Mesure un mouvement en prix, en % et en durée : glissez entre deux points, ou cliquez deux fois. '
            + 'Raccourci : Maj + glisser. Un clic l\'efface ; clic droit ou Échap quitte l\'outil.'
    }
];

const PROVIDER_LABELS: Record<string, string> = { yahoo: 'Yahoo Finance', binance: 'Binance' };

/** Starting level of a horizontal line when the pane has no value yet. */
const DEFAULT_LEVELS: Record<string, number> = { rsi: 50, relativeStrength: 0 };

interface PaneDraft {
    /** Position of the pane in the layout; 0 is the price pane. */
    index: number;
    pane: PaneLayout;
}

/** How long to wait for the C# server, which the backend starts with `dotnet run`. */
const SERVER_START_TIMEOUT_S = 120;

const SPEEDS = [
    { label: '0.5 s', ms: 500 },
    { label: '1 s', ms: 1000 },
    { label: '2 s', ms: 2000 },
    { label: '0.2 s', ms: 200 },
    { label: '0.05 s', ms: 50 }
];

/** Average length of a bar; a month is a twelfth of a year. */
const INTERVAL_SECONDS: Record<string, number> = { '1d': 86400, '1w': 604800, '1mo': 2629800 };

const INTERVAL_LABELS: Record<string, string> = { '1d': 'Jour', '1w': 'Semaine', '1mo': 'Mois' };

/** Bars of history left before a random start, when « Historique » is empty: 5 years of months. */
const RANDOM_WARMUP: Record<string, number> = { '1d': 200, '1w': 200, '1mo': 60 };

const EXIT_REASONS: Record<string, string> = {
    manual: 'Manuelle', stopLoss: 'Stop', takeProfit: 'Objectif', endOfData: 'Fin des données'
};

/** What makes each chart tab distinct. */
export const CandleChartOptions = Symbol('CandleChartOptions');
export interface CandleChartOptions {
    /** Number of the tab, which its widget id is made of. */
    index: number;
}

/** Fields of the setup form kept when the application restarts with its tabs. */
interface ChartState {
    setup: SetupForm;
}

@injectable()
export class CandleWorkbenchWidget extends ReactWidget implements StatefulWidget {

    /** Id of the widget factory; each tab adds its index to it. */
    static readonly ID = 'candle-workbench';

    @inject(CandleChartOptions) protected readonly options: CandleChartOptions;
    @inject(DrawingStore) protected readonly drawingStore: DrawingStore;
    @inject(CandleApi) protected readonly api: CandleApi;
    @inject(ThemeService) protected readonly themeService: ThemeService;
    @inject(StorageService) protected readonly storage: StorageService;

    protected chart?: CandleChart;
    protected providers: ProviderInfo[] = [];
    protected setup: SetupForm = {
        provider: 'yahoo', symbol: 'AAPL', symbolName: 'Apple Inc.', interval: '1w', start: '2015-01-05',
        warmup: '', count: '1000', initialBalance: '10000', feePercent: '0.1'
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

    /** Template of each unit: panes of the chart and their indicators, saved between launches. */
    protected layouts: Record<string, ChartLayout> = {};
    /** Template of a unit not set up yet: the single layout of earlier versions, if any. */
    protected defaultLayout: ChartLayout = DEFAULT_LAYOUT;
    /** Last day revealed, inside the last bar when it is a week or a month. */
    protected currentTime?: number;
    /** Copy of the pane being edited while its settings are open. */
    protected paneDraft?: PaneDraft;
    /** The start date field, which keeps its own value while it is typed. */
    protected readonly startInput = React.createRef<HTMLInputElement>();

    /** Tool used by the next click on the chart. */
    protected drawingTool?: ChartTool;
    /** Color of the next drawings. */
    protected drawingColor = DRAWING_COLORS[0];
    /** Color of the selected drawing, if any. */
    protected selectedDrawingColor?: string;
    protected magnet = false;

    @postConstruct()
    protected init(): void {
        this.id = `${CandleWorkbenchWidget.ID}:${this.options.index}`;
        this.title.label = 'Graphique';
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
        this.storage.getData<unknown>(LAYOUT_STORAGE_KEY).then(saved => {
            if (isChartLayout(saved)) {
                this.defaultLayout = saved;
                this.update();
            }
        });
        for (const interval of Object.keys(INTERVAL_LABELS)) {
            this.storage.getData<unknown>(`${LAYOUT_STORAGE_KEY}.${interval}`).then(saved => {
                if (isChartLayout(saved)) {
                    this.layouts[interval] = saved;
                    this.update();
                }
            });
        }
        this.storage.getData<{ color?: string, magnet?: boolean }>(DRAWING_OPTIONS_STORAGE_KEY).then(saved => {
            this.drawingColor = saved?.color && DRAWING_COLORS.includes(saved.color) ? saved.color : this.drawingColor;
            this.magnet = !!saved?.magnet;
            this.chart?.setDrawingColor(this.drawingColor);
            this.chart?.setMagnet(this.magnet);
            this.update();
        });
        // Another tab on the same symbol changed the drawings.
        this.toDispose.push(this.drawingStore.onDidChange(async ({ key, source }) => {
            const session = this.session;
            if (source !== this && session && key === drawingsKey(session.provider, session.symbol)) {
                this.chart?.setDrawings(await this.drawingStore.get(session.provider, session.symbol));
            }
        }));
    }

    get index(): number {
        return this.options.index;
    }

    storeState(): ChartState {
        return { setup: this.setup };
    }

    restoreState(state: object): void {
        const setup = (state as Partial<ChartState>).setup;
        if (setup && typeof setup.symbol === 'string' && typeof setup.start === 'string') {
            this.setup = { ...this.setup, ...setup };
            if (this.startInput.current) {
                this.startInput.current.value = this.setup.start;
            }
            this.update();
        }
    }

    protected override onActivateRequest(msg: Message): void {
        super.onActivateRequest(msg);
        this.node.focus();
    }

    override dispose(): void {
        if (this.session) {
            this.api.deleteSession(this.session.id).catch(() => { /* already gone */ });
        }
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
            const startDate = new Date(this.setup.start + 'T00:00:00Z');
            if (isNaN(startDate.getTime())) {
                throw new Error('Date de départ invalide.');
            }
            const previous = this.session;
            const session = await this.api.createSession({
                provider: this.setup.provider,
                symbol: this.setup.symbol.trim(),
                interval: this.setup.interval,
                start: startDate.toISOString(),
                warmup: this.setup.warmup.trim() ? requireNumber(this.setup.warmup, 'Historique') : undefined,
                count: requireNumber(this.setup.count, 'Bougies'),
                initialBalance: requireNumber(this.setup.initialBalance, 'Capital'),
                feeRate: requireNumber(this.setup.feePercent, 'Frais') / 100,
                indicators: toDefinitions(this.layoutFor(this.setup.interval), this.setup.provider, this.setup.symbol.trim()),
                patterns: toPatternOptions(this.layoutFor(this.setup.interval))
            });
            if (previous) {
                this.api.deleteSession(previous.id).catch(() => { /* already gone */ });
            }
            this.session = {
                id: session.id, provider: session.provider, symbol: session.symbol, interval: session.interval,
                name: this.setup.symbolName
            };
            this.events = [];
            this.showSession(session);
            this.chart?.setDrawings(await this.drawingStore.get(session.provider, session.symbol));
            this.node.focus();
        });
    }

    /** Draws a session just loaded, or shown in another unit. */
    protected showSession(session: Session): void {
        this.session!.interval = session.interval;
        this.lastBar = session.bars.at(-1);
        this.currentTime = session.currentTime;
        this.finished = session.finished;
        this.remainingBars = session.remainingBars;
        this.barTimes = session.bars.map(b => b.time);
        const name = this.session!.name;
        this.chart?.setBars(session.bars, name ? `${name} (${session.symbol})` : session.symbol, session.interval);
        this.title.label = `${session.symbol} · ${INTERVAL_LABELS[session.interval] ?? session.interval}`;
        this.title.caption = name ? `${name} (${session.symbol})` : session.symbol;
        this.chart?.setLayout(this.chartLayout, session.indicators, this.barTimes, layoutLabels(this.chartLayout, session.provider, session.symbol));
        this.chart?.setPatterns(session.patterns);
        // Once the panes are rebuilt, which would otherwise lose the markers.
        this.chart?.setEvents(this.events);
        this.applyAccount(session.account);
    }

    /**
     * Shows the chart in another unit, with that unit's template, at the same day: the replay, the account and the
     * journal carry on. Without a session, only the unit of the next load changes.
     */
    protected async changeInterval(interval: string): Promise<void> {
        this.setup.interval = interval;
        const session = this.session;
        if (!session || session.interval === interval) {
            this.update();
            return;
        }
        this.stopPlaying();
        await this.run(async () => {
            const layout = this.layoutFor(interval);
            this.showSession(await this.api.changeInterval(session.id, {
                interval,
                indicators: toDefinitions(layout, session.provider, session.symbol),
                patterns: toPatternOptions(layout)
            }));
            this.node.focus();
        });
        // The unit stays as it was if the change failed.
        this.setup.interval = this.session?.interval ?? interval;
        this.update();
    }

    /** Template of a unit. */
    protected layoutFor(interval: string): ChartLayout {
        return this.layouts[interval] ?? this.defaultLayout;
    }

    /** Template of the unit shown: the session's, else the one chosen for the next load. */
    protected get chartLayout(): ChartLayout {
        return this.layoutFor(this.session?.interval ?? this.setup.interval);
    }

    protected async step(count = 1): Promise<void> {
        const session = this.session;
        if (!session || this.finished || this.busy) {
            return;
        }
        await this.run(async () => {
            const result = await this.api.step(session.id, count);
            const times = result.bars.map(b => b.time);
            // The first bar may be the last one shown, extended to the days revealed.
            this.barTimes.push(...times.filter(time => time !== this.barTimes.at(-1)));
            this.currentTime = result.currentTime;
            this.chart?.appendBars(result.bars);
            this.chart?.appendValues(result.indicators, this.barTimes);
            this.chart?.setPatterns(result.patterns);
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

    protected openPaneSettings(index: number): void {
        const pane = this.chartLayout[index];
        if (pane) {
            this.paneDraft = { index, pane: structuredClone(pane) };
            this.update();
        }
    }

    protected closePaneSettings(): void {
        this.paneDraft = undefined;
        this.update();
        this.node.focus();
    }

    /** Sends the layout's indicators to the server, then redraws and saves it. */
    protected async applyLayout(layout: ChartLayout): Promise<void> {
        this.stopPlaying();
        await this.run(async () => {
            const session = this.session;
            if (session) {
                const values = await this.api.setIndicators(session.id, toDefinitions(layout, session.provider, session.symbol));
                const patterns = await this.api.setPatterns(session.id, toPatternOptions(layout));
                this.chart?.setLayout(layout, values, this.barTimes, layoutLabels(layout, session.provider, session.symbol));
                this.chart?.setPatterns(patterns);
            }
            const interval = this.session?.interval ?? this.setup.interval;
            this.layouts[interval] = layout;
            this.paneDraft = undefined;
            await this.storage.setData(`${LAYOUT_STORAGE_KEY}.${interval}`, layout);
        });
    }

    /** Saves in the unit's template an item hidden or shown again from the chart, which has already redrawn it. */
    protected async saveItemHidden(itemId: string, hidden: boolean): Promise<void> {
        const interval = this.session?.interval ?? this.setup.interval;
        const layout = structuredClone(this.layoutFor(interval));
        const item = layout.flatMap(p => p.items).find(i => i.id === itemId);
        if (!item) {
            return;
        }
        item.hidden = hidden || undefined;
        this.layouts[interval] = layout;
        if (this.paneDraft) {
            // Settings open on that pane keep their edits, with the eye's choice.
            const draftItem = this.paneDraft.pane.items.find(i => i.id === itemId);
            if (draftItem) {
                draftItem.hidden = item.hidden;
            }
        }
        await this.storage.setData(`${LAYOUT_STORAGE_KEY}.${interval}`, layout);
    }

    /** Provider and symbol the indicators apply to: the loaded session's, else the form's. */
    protected get activeProvider(): string {
        return this.session?.provider ?? this.setup.provider;
    }

    protected get activeSymbol(): string {
        return this.session?.symbol ?? this.setup.symbol;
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

    /** Colors the selected drawing, and the next ones. */
    protected selectDrawingColor(color: string): void {
        this.drawingColor = color;
        if (this.selectedDrawingColor) {
            this.selectedDrawingColor = color;
        }
        this.chart?.setDrawingColor(color);
        this.saveDrawingOptions();
        this.update();
    }

    protected toggleMagnet(): void {
        this.magnet = !this.magnet;
        this.chart?.setMagnet(this.magnet);
        this.saveDrawingOptions();
        this.update();
    }

    protected saveDrawingOptions(): void {
        this.storage.setData(DRAWING_OPTIONS_STORAGE_KEY, { color: this.drawingColor, magnet: this.magnet });
    }

    protected selectDrawingTool(tool: ChartTool | undefined): void {
        this.drawingTool = tool;
        this.chart?.setDrawingTool(tool);
        this.update();
    }

    protected async saveDrawings(drawings: Drawing[]): Promise<void> {
        if (this.session) {
            await this.drawingStore.set(this.session.provider, this.session.symbol, drawings, this);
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
        const interval = INTERVAL_SECONDS[this.setup.interval] ?? 86400;
        const count = Number(this.setup.count) || 1000;
        // Leaves some history before the start, even when all of it is loaded.
        const warmup = Number(this.setup.warmup) || (RANDOM_WARMUP[this.setup.interval] ?? 200);
        const isYahoo = this.setup.provider === 'yahoo';
        const factor = !isYahoo ? 1.1 : interval < 604800 ? 1.6 : 1.1;
        const historyDays = isYahoo ? 365 * 25 : 365 * 7;
        const earliest = now - historyDays * 86400 + warmup * interval * factor;
        const latest = now - count * interval * factor;
        // More bars asked than the history holds (1000 months is 83 years): any start leaving at least 60 bars
        // to replay, which stops at the last bar.
        const last = latest > earliest ? latest : Math.max(earliest, now - 60 * interval * factor);
        const start = earliest + Math.random() * (last - earliest);
        this.setup.start = new Date(start * 1000).toISOString().slice(0, 10);
        if (this.startInput.current) {
            this.startInput.current.value = this.setup.start;
        }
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
        if (event.key === 'Escape' && this.paneDraft) {
            this.closePaneSettings();
        } else if (event.key === 'Escape' && this.drawingTool) {
            this.selectDrawingTool(undefined);
        } else if (event.key === 'Escape' && this.chart?.clearMeasure()) {
            // Removed the ruler.
        } else if ((event.key === 'Delete' || event.key === 'Backspace') && this.chart?.deleteSelectedDrawing()) {
            // Deleted the selected line.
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
            this.chart = new CandleChart(element, {
                onConfigurePane: index => this.openPaneSettings(index),
                onItemHiddenChange: (itemId, hidden) => this.saveItemHidden(itemId, hidden),
                onDrawingsChange: drawings => this.saveDrawings(drawings),
                onDrawingToolChange: tool => {
                    this.drawingTool = tool;
                    this.update();
                },
                onDrawingSelect: drawing => {
                    this.selectedDrawingColor = drawing?.color;
                    this.update();
                }
            });
            this.chart.setDrawingColor(this.drawingColor);
            this.chart.setMagnet(this.magnet);
        }
    };

    // ---- Rendering --------------------------------------------------------------------------

    protected render(): React.ReactNode {
        return <>
            {this.renderSetup()}
            <div className='candle-main'>
                <div className='candle-chart-area'>
                    <div className='candle-chart' ref={this.attachChart} />
                    {this.paneDraft && this.renderPaneSettings(this.paneDraft)}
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
                <select className='theia-select' value={this.setup.interval} disabled={this.busy}
                    onChange={e => this.changeInterval(e.target.value)}>
                    {intervals.map(i => <option key={i} value={i}>{INTERVAL_LABELS[i] ?? i}</option>)}
                </select>
            </Field>
            <Field label='Départ'>
                <span className='candle-inline'>
                    {/* Uncontrolled: resetting the value on each key, as React does for controlled inputs, cancels the
                        date being typed (the widget renders after the change, not during it). */}
                    <input className='theia-input' type='date' ref={this.startInput} defaultValue={this.setup.start}
                        onChange={e => { this.setup.start = e.target.value; }} />
                    <button type='button' className='theia-button secondary candle-icon-button' title='Date aléatoire'
                        onClick={() => this.randomStart()}>
                        <i className='codicon codicon-question' />
                    </button>
                </span>
            </Field>
            <Field label='Historique'>
                <input className='theia-input candle-number' value={this.setup.warmup} placeholder='tout'
                    title='Bougies affichées avant le départ ; vide pour tout l&apos;historique disponible' onChange={set('warmup')} />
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
            <select className='theia-select' value='' title='Ajoute un indicateur dans un panneau sous le graphique'
                onChange={e => e.target.value && this.applyLayout([...this.chartLayout, newPane(e.target.value as ItemType)])}>
                <option value=''>+ Panneau…</option>
                {PANE_TYPES.map(type => <option key={type} value={type}>{kindOf(type).label}</option>)}
            </select>
        </form>;
    }

    protected renderPaneSettings(draft: PaneDraft): React.ReactNode {
        const layoutWithDraft = this.chartLayout.map((pane, index) => index === draft.index ? draft.pane : pane);
        return <PaneSettings
            pane={draft.pane}
            isPrice={draft.index === 0}
            labels={layoutLabels(layoutWithDraft, this.activeProvider, this.activeSymbol)}
            providers={(this.providers.length ? this.providers.map(p => p.name) : ['yahoo', 'binance'])
                .map(name => ({ name, label: PROVIDER_LABELS[name] ?? name }))}
            provider={this.activeProvider}
            symbol={this.activeSymbol}
            interval={this.session?.interval ?? this.setup.interval}
            warmup={Number(this.setup.warmup) || Infinity}
            defaultLevel={this.chart?.lastValueOfPane(draft.index) ?? DEFAULT_LEVELS[draft.pane.items[0]?.type] ?? 0}
            busy={this.busy}
            search={(provider, query) => this.api.searchSymbols(provider, query)}
            onChange={() => this.update()}
            onCancel={() => this.closePaneSettings()}
            onApply={() => this.applyLayout(layoutWithDraft)}
            onRemovePane={draft.index === 0 ? undefined : () => this.applyLayout(this.chartLayout.filter((_, i) => i !== draft.index))} />;
    }

    protected renderReplayBar(): React.ReactNode {
        const disabled = !this.session || this.finished;
        const provider = this.providers.find(p => p.name === (this.session?.provider ?? this.setup.provider));
        const intervals = provider?.intervals ?? Object.keys(INTERVAL_LABELS);
        const shown = this.session?.interval ?? this.setup.interval;
        return <div className='candle-replay-bar'>
            <span className='candle-segmented' title='Unité du graphique, avec ses indicateurs : le replay continue à la même date'>
                {intervals.map(interval => <button key={interval} disabled={this.busy}
                    className={`theia-button secondary${shown === interval ? ' candle-active' : ''}`}
                    onClick={() => this.changeInterval(interval)}>{INTERVAL_LABELS[interval] ?? interval}</button>)}
            </span>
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
            {CHART_TOOLS.map(tool => <button key={tool.kind} disabled={!this.session}
                className={`theia-button secondary candle-drawing-tool${this.drawingTool === tool.kind ? ' candle-active' : ''}`}
                title={tool.title}
                onClick={() => this.selectDrawingTool(this.drawingTool === tool.kind ? undefined : tool.kind)}>{tool.label}</button>)}
            <span className='candle-swatches' title='Couleur du tracé sélectionné et des suivants'>
                {DRAWING_COLORS.map(color => <button key={color} disabled={!this.session} style={{ background: color }}
                    className={`candle-swatch${(this.selectedDrawingColor ?? this.drawingColor) === color ? ' candle-active' : ''}`}
                    onClick={() => this.selectDrawingColor(color)} />)}
            </span>
            <button disabled={!this.session} onClick={() => this.toggleMagnet()}
                className={`theia-button secondary candle-drawing-tool${this.magnet ? ' candle-active' : ''}`}
                title='Aimant : les points tracés ou mesurés se collent au plus proche de l&apos;ouverture, du plus haut, du plus bas ou de la clôture de la bougie (ou à la valeur de l&apos;indicateur dans son panneau)'>
                <i className='codicon codicon-magnet' /> Aimant
            </button>
            <span className='candle-spacer' />
            {this.session && this.lastBar && <span className='candle-muted'>
                {this.session.name ? `${this.session.name} (${this.session.symbol})` : this.session.symbol} · {formatBarTime(this.currentTime ?? this.lastBar.time)} ·{' '}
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
            <div className='candle-hint'>Les ordres sont exécutés à l'ouverture du jour suivant.</div>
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
                            <td>{this.formatTime(trade.entryTime)}</td>
                            <td>{this.formatPrice(trade.exitPrice)}</td>
                            <td>{this.formatTime(trade.exitTime)}</td>
                            <td>{EXIT_REASONS[trade.exitReason]}</td>
                            <td>{formatMoney(trade.fees)}</td>
                            <td><Signed value={trade.pnl} /></td>
                        </tr>)}
                    </tbody>
                </table>}
        </div>;
    }

    /** Trades are filled on days, which their date shows whatever the unit. */
    protected formatTime(unixSeconds: number): string {
        return formatBarTime(unixSeconds);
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
