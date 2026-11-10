import {
    CandlestickSeries, createChart, createSeriesMarkers, HistogramSeries, IChartApi, IPriceLine, ISeriesApi,
    ISeriesMarkersPluginApi, LineStyle, SeriesMarker, Time, UTCTimestamp
} from 'lightweight-charts';
import { Disposable } from '@theia/core/lib/common/disposable';
import { Bar, TradingEvent } from './candle-api.js';

export const UP_COLOR = '#26a69a';
export const DOWN_COLOR = '#ef5350';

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
        this.candles.applyOptions({ priceFormat: { type: 'price', precision, minMove: 10 ** -precision } });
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
                fontFamily: color('--theia-ui-font-family', 'sans-serif')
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
