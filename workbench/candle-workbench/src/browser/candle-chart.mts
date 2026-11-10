import {
    CandlestickSeries, createChart, createSeriesMarkers, HistogramSeries, IChartApi, IPriceLine, ISeriesApi,
    ISeriesMarkersPluginApi, LineSeries, LineSeriesPartialOptions, LineStyle, PriceFormat, SeriesMarker, SeriesType, Time,
    UTCTimestamp
} from 'lightweight-charts';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Bar, IndicatorValues, TradingEvent } from './candle-api.js';
import { IndicatorConfig, kindOf } from './indicators.js';

export const UP_COLOR = '#26a69a';
export const DOWN_COLOR = '#ef5350';

/** Height of the price pane relative to each indicator pane. */
const MAIN_PANE_STRETCH = 3;

interface IndicatorLayer {
    config: IndicatorConfig;
    /** One series per indicator line, keyed like the server's lines. */
    series: Record<string, ISeriesApi<SeriesType>>;
}

export interface PriceLevel {
    price: number;
    title: string;
    color: string;
    dashed?: boolean;
}

/** Candlestick + volume chart backed by lightweight-charts. */
export class CandleChart implements Disposable {

    protected readonly chart: IChartApi;
    protected readonly candles: ISeriesApi<'Candlestick'>;
    protected readonly volume: ISeriesApi<'Histogram'>;
    protected readonly markers: ISeriesMarkersPluginApi<Time>;
    protected priceLines: IPriceLine[] = [];
    protected indicators: IndicatorLayer[] = [];
    protected priceFormat: PriceFormat = { type: 'price', precision: 2, minMove: 0.01 };

    constructor(container: HTMLElement) {
        this.chart = createChart(container, {
            autoSize: true,
            timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 8 },
            crosshair: { mode: 0 },
            localization: { locale: 'fr-FR' }
        });
        this.candles = this.chart.addSeries(CandlestickSeries, {
            upColor: UP_COLOR, downColor: DOWN_COLOR,
            wickUpColor: UP_COLOR, wickDownColor: DOWN_COLOR,
            borderVisible: false
        });
        this.volume = this.chart.addSeries(HistogramSeries, {
            priceScaleId: 'volume',
            priceFormat: { type: 'volume' },
            lastValueVisible: false,
            priceLineVisible: false
        });
        this.chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
        this.candles.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.22 } });
        this.markers = createSeriesMarkers(this.candles, []);
        this.applyTheme();
    }

    setBars(bars: Bar[]): void {
        const precision = pricePrecision(bars.at(-1)?.close ?? 1);
        this.priceFormat = { type: 'price', precision, minMove: 10 ** -precision };
        this.candles.applyOptions({ priceFormat: this.priceFormat });
        this.candles.setData(bars.map(toCandle));
        this.volume.setData(bars.map(toVolume));
        this.markers.setMarkers([]);
        this.setLevels([]);
        this.chart.timeScale().fitContent();
    }

    appendBars(bars: Bar[]): void {
        for (const bar of bars) {
            this.candles.update(toCandle(bar));
            this.volume.update(toVolume(bar));
        }
    }

    /**
     * Rebuilds the indicator series: overlays on the price pane, the others in panes of their own.
     * @param times the bar times the values are aligned with
     * @param labels display name of each indicator, by id
     */
    setIndicators(configs: IndicatorConfig[], values: IndicatorValues[], times: number[], labels: Record<string, string>): void {
        this.clearIndicators();
        let pane = 0;
        for (const config of configs) {
            const paneIndex = kindOf(config.type).overlay ? 0 : ++pane;
            this.indicators.push({ config, series: this.createIndicatorSeries(config, paneIndex, labels[config.id] ?? '') });
        }
        this.chart.panes().forEach((p, index) => p.setStretchFactor(index === 0 ? MAIN_PANE_STRETCH : 1));
        for (const value of values) {
            const layer = this.indicators.find(l => l.config.id === value.id);
            for (const [line, series] of Object.entries(layer?.series ?? {})) {
                series.setData((value.lines[line] ?? []).map((v, i) => indicatorPoint(layer!.config, line, times[i], v)));
            }
        }
    }

    /** Extends the indicators with the values of newly revealed bars. */
    appendIndicators(values: IndicatorValues[], times: number[]): void {
        for (const value of values) {
            const layer = this.indicators.find(l => l.config.id === value.id);
            for (const [line, series] of Object.entries(layer?.series ?? {})) {
                (value.lines[line] ?? []).forEach((v, i) => series.update(indicatorPoint(layer!.config, line, times[i], v)));
            }
        }
    }

    protected clearIndicators(): void {
        this.indicators.forEach(layer => Object.values(layer.series).forEach(series => this.chart.removeSeries(series)));
        this.indicators = [];
        while (this.chart.panes().length > 1) {
            this.chart.removePane(this.chart.panes().length - 1);
        }
    }

    protected createIndicatorSeries(config: IndicatorConfig, paneIndex: number, title: string): Record<string, ISeriesApi<SeriesType>> {
        const overlay = paneIndex === 0;
        const line = (color: string, options: LineSeriesPartialOptions = {}) => this.chart.addSeries(LineSeries, {
            color,
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: !overlay,
            crosshairMarkerVisible: false,
            priceFormat: overlay ? this.priceFormat : undefined,
            ...options
        }, paneIndex);

        switch (config.type) {
            case 'bollinger':
                return {
                    upper: line(config.color, { lineWidth: 1 }),
                    middle: line(config.color, { lineWidth: 1, lineStyle: LineStyle.Dashed }),
                    lower: line(config.color, { lineWidth: 1 })
                };
            case 'sar':
                return { value: line(config.color, { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2 }) };
            case 'supertrend':
                return { up: line(config.color), down: line(DOWN_COLOR) };
            case 'rsi': {
                const rsi = line(config.color, {
                    title,
                    autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } })
                });
                for (const level of [70, 30]) {
                    rsi.createPriceLine({ price: level, color: '#888', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' });
                }
                return { value: rsi };
            }
            case 'macd':
                return {
                    histogram: this.chart.addSeries(HistogramSeries, {
                        priceLineVisible: false, lastValueVisible: false, priceFormat: this.priceFormat
                    }, paneIndex),
                    macd: line(config.color, { lineWidth: 1, title, priceFormat: this.priceFormat }),
                    signal: line('#ff9800', { lineWidth: 1, lastValueVisible: false, priceFormat: this.priceFormat })
                };
            case 'relativeStrength':
                return {
                    ratio: line(config.color, { title }),
                    average: line('#9e9e9e', { lineWidth: 1, lineStyle: LineStyle.Dashed, lastValueVisible: false })
                };
            default:
                return { value: line(config.color) };
        }
    }

    setEvents(events: TradingEvent[]): void {
        this.markers.setMarkers(events.map(toMarker));
    }

    /** Replaces the horizontal lines (entry, stop, target). */
    setLevels(levels: PriceLevel[]): void {
        this.priceLines.forEach(line => this.candles.removePriceLine(line));
        this.priceLines = levels.map(level => this.candles.createPriceLine({
            price: level.price,
            title: level.title,
            color: level.color,
            lineWidth: 1,
            lineStyle: level.dashed ? LineStyle.Dashed : LineStyle.Solid,
            axisLabelVisible: true
        }));
    }

    /** Picks up colors from the active Theia theme. */
    applyTheme(): void {
        const style = getComputedStyle(document.body);
        const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
        const grid = color('--theia-editorIndentGuide-background', 'rgba(128, 128, 128, 0.15)');
        this.chart.applyOptions({
            layout: {
                background: { color: color('--theia-editor-background', '#1e1e1e') },
                textColor: color('--theia-foreground', '#cccccc'),
                fontFamily: color('--theia-ui-font-family', 'sans-serif'),
                panes: { separatorColor: color('--theia-panel-border', '#444') }
            },
            grid: { vertLines: { color: grid }, horzLines: { color: grid } },
            rightPriceScale: { borderColor: color('--theia-panel-border', '#444') },
            timeScale: { borderColor: color('--theia-panel-border', '#444') }
        });
    }

    dispose(): void {
        this.chart.remove();
    }
}

/** Enough decimals for both BTC (60000.00) and forex (1.08450). */
export function pricePrecision(price: number): number {
    return Math.min(8, Math.max(2, Math.ceil(-Math.log10(Math.abs(price) || 1)) + 4));
}

/** A null value becomes whitespace, which leaves a gap (warm-up, or the inactive supertrend band). */
function indicatorPoint(config: IndicatorConfig, line: string, time: number, value: number | null) {
    const t = time as UTCTimestamp;
    if (value === null || value === undefined) {
        return { time: t };
    }
    if (config.type === 'macd' && line === 'histogram') {
        return { time: t, value, color: value >= 0 ? 'rgba(38, 166, 154, 0.6)' : 'rgba(239, 83, 80, 0.6)' };
    }
    return { time: t, value };
}

function toCandle(bar: Bar) {
    return { time: bar.time as UTCTimestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
}

function toVolume(bar: Bar) {
    return {
        time: bar.time as UTCTimestamp,
        value: bar.volume,
        color: bar.close >= bar.open ? 'rgba(38, 166, 154, 0.35)' : 'rgba(239, 83, 80, 0.35)'
    };
}

function toMarker(event: TradingEvent): SeriesMarker<Time> {
    const time = event.time as UTCTimestamp;
    if (event.kind === 'opened') {
        return event.side === 'long'
            ? { time, position: 'belowBar', shape: 'arrowUp', color: UP_COLOR, text: 'Achat' }
            : { time, position: 'aboveBar', shape: 'arrowDown', color: DOWN_COLOR, text: 'Vente' };
    }
    const pnl = event.pnl ?? 0;
    return {
        time,
        position: event.side === 'long' ? 'aboveBar' : 'belowBar',
        shape: 'circle',
        color: pnl >= 0 ? UP_COLOR : DOWN_COLOR,
        text: `${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}`
    };
}
