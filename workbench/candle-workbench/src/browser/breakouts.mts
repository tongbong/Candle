import {
    IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesAttachedParameter, SeriesType, Time
} from 'lightweight-charts';
import { Bar } from './candle-api.js';

/** Lines of the server's breakouts indicator, one value per bar shown (see Breakouts.cs). */
export type BreakoutSignals = Record<string, (number | null)[]>;

/** What validated a breakout, in the line `signal`. */
const PEAK = 1, SIGN_OF_STRENGTH_BEFORE = 2, UNCONFIRMED = 3;

const LATE_WINDOW = 6;

/** The colors of the ProRealTime indicator, lightened where they would not read on a dark chart. */
const BLUE = '#2f80ed';
const GREEN = '#00a86b';
const VIOLET = '#a259d9';
const ORANGE = '#f08c00';
const GREY = '#9e9e9e';

const UNIT_SHORT: Record<string, string> = { '1d': 'j', '1w': 'sem.', '1mo': 'mois' };

/** Space between the wick and the first mark, in pixels. */
const WICK_GAP = 22;
const FONT = '11px sans-serif';
const LINE_HEIGHT = 13;

export interface BreakoutMark {
    /** Index of the bar among the bars shown. */
    index: number;
    /** Over the high, or under the low. */
    above: boolean;
    shape: 'arrow' | 'dot' | 'square';
    color: string;
    text: string;
}

/**
 * Marks of the ProRealTime indicator cassures. Under the bars: a blue arrow for a breakout on a volume peak, green
 * when a sign of strength came before it, a grey dot without volume; violet for a sustained volume, under the
 * breakout and « achat » under the bar that confirms it 2 bars later; orange for a late peak. Over the bars: the signs
 * of strength, and on the last bar a resistance breakout still waiting for its peak.
 * @param showStrength whether to mark each sign of strength with « SOS »
 */
export function breakoutMarks(signals: BreakoutSignals, bars: Bar[], showStrength: boolean, interval: string): BreakoutMark[] {
    const marks: BreakoutMark[] = [];
    const value = (line: string, index: number) => signals[line]?.[index] ?? null;
    const add = (index: number, mark: Omit<BreakoutMark, 'index'>) => {
        if (index >= 0 && index < bars.length) {
            marks.push({ index, ...mark });
        }
    };
    const count = Math.min(bars.length, signals.signal?.length ?? 0);
    for (let i = 0; i < count; i++) {
        const signal = value('signal', i);
        const volume = times(value('volume', i));
        if (signal === PEAK) {
            add(i, { above: false, shape: 'arrow', color: BLUE, text: `${levelLabel(value('level', i))} ${volume}` });
        } else if (signal === SIGN_OF_STRENGTH_BEFORE) {
            add(i, { above: false, shape: 'arrow', color: GREEN, text: `SOS avant ${value('strengthAge', i)} ${UNIT_SHORT[interval] ?? 'bougies'}` });
        } else if (signal === UNCONFIRMED) {
            add(i, { above: false, shape: 'dot', color: GREY, text: volume });
        }
        const sustained = value('sustained', i);
        if (sustained !== null) {
            add(i - 2, { above: false, shape: 'arrow', color: VIOLET, text: `soutenu ${times(sustained)}` });
            add(i, { above: false, shape: 'square', color: VIOLET, text: 'achat (soutenu)' });
        }
        const late = value('late', i);
        if (late !== null) {
            add(i, { above: false, shape: 'arrow', color: ORANGE, text: `pic tardif ${times(late)}` });
        }
        if (showStrength && value('strength', i) === 1) {
            add(i, { above: true, shape: 'dot', color: GREEN, text: 'SOS' });
        }
    }
    const waiting = value('waiting', count - 1);
    if (count > 0 && count === bars.length && waiting !== null) {
        add(count - 1, { above: true, shape: 'dot', color: ORANGE, text: `en attente ${waiting}/${LATE_WINDOW}` });
    }
    return marks;
}

function levelLabel(level: number | null): string {
    return level === 104 ? 'R104' : level === 26 ? 'R26' : 'MM30';
}

/** « 3,4× » */
function times(value: number | null): string {
    return value === null ? '' : `${value.toLocaleString('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}×`;
}

type Draw = Parameters<IPrimitivePaneRenderer['draw']>[0];

/**
 * Draws the breakout marks over every series, so that no moving average hides their text, away from the wicks:
 * under the low or over the high of their bar, several marks of a bar stacked outwards.
 */
export class BreakoutsPrimitive implements ISeriesPrimitive<Time> {

    protected marks: BreakoutMark[] = [];
    protected bars: Bar[] = [];
    protected chart?: IChartApi;
    protected series?: ISeriesApi<SeriesType>;
    protected requestUpdate?: () => void;
    protected readonly views: IPrimitivePaneView[];

    /**
     * @param timeToX x coordinate of a bar's time
     * @param background color the text is outlined with, to stay readable over the lines it crosses
     */
    constructor(protected readonly timeToX: (time: number) => number | null, protected readonly background: () => string) {
        const renderer: IPrimitivePaneRenderer = { draw: target => this.draw(target) };
        this.views = [{ renderer: () => renderer, zOrder: () => 'top' }];
    }

    attached({ chart, series, requestUpdate }: SeriesAttachedParameter<Time>): void {
        this.chart = chart;
        this.series = series;
        this.requestUpdate = requestUpdate;
    }

    detached(): void {
        this.chart = this.series = this.requestUpdate = undefined;
    }

    setMarks(marks: BreakoutMark[], bars: Bar[]): void {
        this.marks = marks;
        this.bars = bars;
        this.requestUpdate?.();
    }

    paneViews(): readonly IPrimitivePaneView[] {
        return this.views;
    }

    protected draw(target: Draw): void {
        const series = this.series;
        if (!series || !this.marks.length) {
            return;
        }
        target.useMediaCoordinateSpace(({ context }) => {
            context.font = FONT;
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            context.lineJoin = 'round';
            // How far each side of each bar is already taken.
            const used = new Map<string, number>();
            for (const mark of this.marks) {
                const bar = this.bars[mark.index];
                const x = bar && this.timeToX(bar.time);
                const edge = bar && series.priceToCoordinate(mark.above ? bar.high : bar.low);
                if (x === undefined || x === null || edge === undefined || edge === null) {
                    continue;
                }
                const key = `${mark.index}:${mark.above}`;
                const offset = used.get(key) ?? WICK_GAP;
                const direction = mark.above ? -1 : 1;
                // The shape nearest to the bar, then its text.
                const shapeY = edge + direction * (offset + 5);
                const textY = edge + direction * (offset + 10 + LINE_HEIGHT / 2);
                this.drawShape(context, mark, x, shapeY);
                if (mark.text) {
                    context.strokeStyle = this.background();
                    context.lineWidth = 3;
                    context.strokeText(mark.text, x, textY);
                    context.fillStyle = mark.color;
                    context.fillText(mark.text, x, textY);
                }
                used.set(key, offset + 10 + LINE_HEIGHT + 4);
            }
        });
    }

    protected drawShape(context: CanvasRenderingContext2D, mark: BreakoutMark, x: number, y: number): void {
        context.fillStyle = mark.color;
        context.beginPath();
        if (mark.shape === 'arrow') {
            // Points up, at the bar when under it.
            context.moveTo(x, y - 5);
            context.lineTo(x - 5, y + 4);
            context.lineTo(x + 5, y + 4);
            context.closePath();
        } else if (mark.shape === 'square') {
            context.rect(x - 3, y - 3, 6, 6);
        } else {
            context.arc(x, y, 3, 0, 2 * Math.PI);
        }
        context.fill();
    }
}
