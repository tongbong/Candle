import * as React from '@theia/core/shared/react';
import { SymbolInfo } from './candle-api';
import {
    hasOwnUnit, higherUnits, ItemType, kindOf, LayoutItem, LINE_DASHES, LineDash, LineDef, lineStyle, longestPeriod, newItem,
    PaneLayout, PRICE_ITEM_TYPES, resolveBenchmark, SINGLE_ITEM_TYPES, unitLabel
} from './indicators';
import { SymbolSearch } from './symbol-search';

export interface ProviderOption {
    name: string;
    label: string;
}

export interface PaneSettingsProps {
    /** Working copy of the pane, edited in place; `onChange` asks for a redraw. */
    pane: PaneLayout;
    isPrice: boolean;
    labels: Record<string, string>;
    providers: ProviderOption[];
    /** Provider and symbol of the loaded session, used to resolve the automatic benchmark. */
    provider: string;
    symbol: string;
    /** Unit of the chart: an indicator may be computed in a longer one. */
    interval: string;
    warmup: number;
    /** Starting value of a new horizontal line, usually the last value of the pane. */
    defaultLevel: number;
    busy: boolean;
    search(provider: string, query: string): Promise<SymbolInfo[]>;
    onChange(): void;
    onApply(): void;
    onCancel(): void;
    onRemovePane?(): void;
}

/** Settings of one chart pane: its items, their parameters and the style of every line. */
export function PaneSettings(props: PaneSettingsProps): React.ReactElement {
    const { pane, isPrice, labels, onChange } = props;
    const main = isPrice ? undefined : pane.items[0];

    const addOptions: { value: string, label: string }[] = isPrice
        ? [
            // One set of chart patterns, or of breakouts, is enough.
            ...PRICE_ITEM_TYPES.filter(type => !SINGLE_ITEM_TYPES.includes(type) || !pane.items.some(i => i.type === type))
                .map(type => ({ value: type, label: kindOf(type).label })),
            { value: 'sma:volume', label: 'MM du volume' },
            { value: 'ema:volume', label: 'EMA du volume' }
        ]
        : [
            { value: 'hline', label: 'Ligne horizontale' },
            ...kindOf(main!.type).lines.filter(l => l.kind === 'line').flatMap(l => [
                { value: `sma:${l.name}`, label: `MM de ${l.label}` },
                { value: `ema:${l.name}`, label: `EMA de ${l.label}` }
            ])
        ];

    const add = (value: string) => {
        const [type, sourceLine] = value.split(':') as [ItemType, string | undefined];
        const item = type === 'hline'
            ? newItem('hline', { params: { value: roundLevel(props.defaultLevel) } })
            : isPrice && sourceLine === 'volume'
                ? newItem(type, { params: { period: 20 }, onVolume: true, lines: { value: { color: '#90a4ae', width: 1, dash: 'solid' } } })
            : sourceLine
                ? newItem(type, { params: { period: 9 }, source: { id: main!.id, line: sourceLine } })
                : newItem(type);
        pane.items.push(item);
        onChange();
    };

    const remove = (item: LayoutItem) => {
        // Moving averages of a removed indicator have nothing left to average.
        pane.items = pane.items.filter(i => i.id !== item.id && i.source?.id !== item.id);
        onChange();
    };

    const longest = longestPeriod(pane.items);
    return <div className='candle-indicator-panel'>
        <div className='candle-indicator-header'>
            <h3>{isPrice ? 'Graphique des cours' : `Panneau ${labels[main!.id] ?? ''}`}</h3>
            <span className='candle-spacer' />
            {props.onRemovePane && <button className='theia-button secondary' onClick={props.onRemovePane}>
                <i className='codicon codicon-trash' /> Supprimer le panneau
            </button>}
        </div>
        {pane.items.length === 0 && <div className='candle-muted'>Aucun indicateur sur ce graphique.</div>}
        {pane.items.map(item => <ItemEditor
            key={item.id}
            item={item}
            label={item.source || item.onVolume ? labels[item.id] : undefined}
            removable={item !== main}
            {...props}
            onRemove={() => remove(item)} />)}
        {longest > props.warmup && <div className='candle-hint'>
            La plus longue période ({longest}) dépasse l'historique chargé ({props.warmup} bougies) : augmentez
            « Historique » pour que les indicateurs soient complets dès le départ.
        </div>}
        <div className='candle-indicator-actions'>
            <select className='theia-select' value='' onChange={e => e.target.value && add(e.target.value)}>
                <option value=''>Ajouter…</option>
                {addOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <span className='candle-spacer' />
            <button className='theia-button secondary' onClick={props.onCancel}>Annuler</button>
            <button className='theia-button' disabled={props.busy} onClick={props.onApply}>Appliquer</button>
        </div>
    </div>;
}

interface ItemEditorProps extends PaneSettingsProps {
    item: LayoutItem;
    /** Full label for moving averages of an indicator, which the kind name alone does not identify. */
    label?: string;
    removable: boolean;
    onRemove(): void;
}

function ItemEditor(props: ItemEditorProps): React.ReactElement {
    const { item, onChange } = props;
    const kind = kindOf(item.type);
    const benchmarkProvider = item.benchmarkProvider || props.provider;
    return <div className='candle-indicator-item'>
        <div className='candle-indicator-row'>
            <span className='candle-indicator-name'>
                {props.label ?? kind.label}
            </span>
            {kind.params.map(param => param.checkbox
                ? <label key={param.name} className='candle-indicator-param candle-indicator-check' title={item.type === 'patterns'
                    ? 'Toutes les figures de l\'historique, ou seulement la meilleure en formation ou cassée récemment' : undefined}>
                    <input type='checkbox' checked={(item.params[param.name] ?? param.default) !== 0}
                        onChange={e => { item.params[param.name] = e.target.checked ? 1 : 0; onChange(); }} />
                    <span>{param.label}</span>
                </label>
                : <label key={param.name} className='candle-indicator-param'>
                    <span>{param.label}</span>
                    <input className='theia-input candle-number' type='number' step={param.step ?? 1}
                        value={item.params[param.name] ?? param.default}
                        onChange={e => { item.params[param.name] = Number(e.target.value); onChange(); }} />
                </label>)}
            {hasOwnUnit(item) && higherUnits(props.interval).length > 0 && <label className='candle-indicator-param'
                title='Unité de calcul : sur un graphique en semaines, une MM en mois donne à chaque semaine la valeur de son mois'>
                <span>Unité</span>
                <select className='theia-select' value={item.interval ?? ''}
                    onChange={e => { item.interval = e.target.value || undefined; onChange(); }}>
                    <option value=''>{unitLabel(props.interval)} (graphique)</option>
                    {higherUnits(props.interval).map(unit => <option key={unit} value={unit}>{unitLabel(unit)}</option>)}
                </select>
            </label>}
            {item.type === 'relativeStrength' && <>
                <label className='candle-indicator-param'>
                    <span>Source</span>
                    <select className='theia-select' value={benchmarkProvider}
                        onChange={e => { item.benchmarkProvider = e.target.value; item.benchmark = ''; onChange(); }}>
                        {props.providers.map(p => <option key={p.name} value={p.name}>{p.label}</option>)}
                    </select>
                </label>
                <label className='candle-indicator-param'>
                    <span>Comparer à</span>
                    <SymbolPicker {...props} provider={benchmarkProvider}
                        placeholder={`auto : ${resolveBenchmark({ ...item, benchmark: '' }, props.provider, props.symbol)}`} />
                </label>
            </>}
            <span className='candle-spacer' />
            {props.removable && <button className='theia-button secondary candle-icon-button' title='Retirer' onClick={props.onRemove}>
                <i className='codicon codicon-trash' />
            </button>}
        </div>
        <div className='candle-line-styles'>
            {kind.lines.map(def => <LineStyleEditor key={def.name} item={item} def={def} showLabel={kind.lines.length > 1} onChange={onChange} />)}
        </div>
    </div>;
}

function SymbolPicker(props: ItemEditorProps & { placeholder: string }): React.ReactElement {
    return <SymbolSearch
        provider={props.provider}
        symbol={props.item.benchmark ?? ''}
        placeholder={props.placeholder}
        search={props.search}
        onChange={value => { props.item.benchmark = value; props.onChange(); }} />;
}

function LineStyleEditor(props: { item: LayoutItem, def: LineDef, showLabel: boolean, onChange(): void }): React.ReactElement {
    const { item, def } = props;
    const style = lineStyle(item, def);
    const update = (change: Partial<typeof style>) => {
        item.lines[def.name] = { ...style, ...change };
        props.onChange();
    };
    return <span className='candle-line-style'>
        {props.showLabel && <span className='candle-muted'>{def.label}</span>}
        <input type='color' className='candle-color' value={style.color} title='Couleur'
            onChange={e => update({ color: e.target.value })} />
        {def.kind === 'histogram'
            ? <input type='color' className='candle-color' value={style.negativeColor ?? '#ef5350'} title='Couleur sous zéro'
                onChange={e => update({ negativeColor: e.target.value })} />
            : <select className='theia-select' value={style.width} title={def.kind === 'points' ? 'Taille des points' : 'Épaisseur'}
                onChange={e => update({ width: Number(e.target.value) })}>
                {[1, 2, 3, 4].map(w => <option key={w} value={w}>{w} px</option>)}
            </select>}
        {def.kind === 'line' && <select className='theia-select' value={style.dash} title='Style'
            onChange={e => update({ dash: e.target.value as LineDash })}>
            {LINE_DASHES.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
        </select>}
    </span>;
}

/** Rounds a default level to a few significant digits so it is easy to edit. */
function roundLevel(value: number): number {
    return value ? Number(value.toPrecision(3)) : 0;
}
