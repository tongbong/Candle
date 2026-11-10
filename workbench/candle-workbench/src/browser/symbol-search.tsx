import * as React from '@theia/core/shared/react';
import { SymbolInfo } from './candle-api';

const DEBOUNCE_MS = 250;

export interface SymbolSearchProps {
    provider: string;
    symbol: string;
    placeholder?: string;
    search(provider: string, query: string): Promise<SymbolInfo[]>;
    /** Called with a picked suggestion, or with the raw text while typing (name unknown). */
    onChange(symbol: string, name?: string): void;
}

/** Symbol input that suggests tickers as you type a company or asset name. */
export function SymbolSearch(props: SymbolSearchProps): React.ReactElement {
    const { provider, symbol, search, onChange } = props;
    const [query, setQuery] = React.useState(symbol);
    const [open, setOpen] = React.useState(false);
    const [results, setResults] = React.useState<SymbolInfo[]>([]);
    const [loading, setLoading] = React.useState(false);
    const [active, setActive] = React.useState(0);
    const latestRequest = React.useRef(0);

    // Follow external changes, such as the default symbol set when switching provider.
    React.useEffect(() => setQuery(symbol), [symbol]);

    React.useEffect(() => {
        const text = query.trim();
        if (!open || !text) {
            setResults([]);
            return;
        }
        const request = ++latestRequest.current;
        setLoading(true);
        const timer = setTimeout(async () => {
            let found: SymbolInfo[] = [];
            try {
                found = await search(provider, text);
            } catch {
                // An unreachable server is reported elsewhere; just show no suggestions.
            }
            if (request === latestRequest.current) {
                setResults(found);
                setActive(0);
                setLoading(false);
            }
        }, DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [query, open, provider]);

    const pick = (info: SymbolInfo) => {
        setQuery(info.symbol);
        setOpen(false);
        onChange(info.symbol, info.name);
    };

    const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (!open || results.length === 0) {
            return;
        }
        if (event.key === 'ArrowDown') {
            setActive((active + 1) % results.length);
        } else if (event.key === 'ArrowUp') {
            setActive((active - 1 + results.length) % results.length);
        } else if (event.key === 'Enter') {
            // Pick the suggestion instead of submitting the form.
            pick(results[active]);
        } else if (event.key === 'Escape') {
            setOpen(false);
        } else {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    };

    return <div className='candle-symbol-search'>
        <input
            className='theia-input'
            value={query}
            placeholder={props.placeholder}
            spellCheck={false}
            onChange={e => {
                setQuery(e.target.value);
                setOpen(true);
                onChange(e.target.value.trim());
            }}
            onFocus={e => e.target.select()}
            onBlur={() => setOpen(false)}
            onKeyDown={onKeyDown} />
        {open && query.trim() && <ul className='candle-symbol-results'>
            {results.length === 0
                ? <li className='candle-symbol-empty'>{loading ? 'Recherche…' : 'Aucun résultat'}</li>
                : results.map((info, index) => <li
                    key={info.symbol}
                    className={index === active ? 'candle-symbol-active' : undefined}
                    // mousedown, not click: the input would otherwise blur and close the list first.
                    onMouseDown={e => { e.preventDefault(); pick(info); }}
                    onMouseEnter={() => setActive(index)}>
                    <span className='candle-symbol-code'>{info.symbol}</span>
                    <span className='candle-symbol-name' title={info.name}>{info.name}</span>
                    <span className='candle-symbol-meta'>{[info.exchange, info.type].filter(Boolean).join(' · ')}</span>
                </li>)}
        </ul>}
    </div>;
}
