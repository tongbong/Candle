import { ContainerModule } from '@theia/core/shared/inversify';
import { CandleApi } from '../browser/candle-api';
import { bindCandleWorkbench } from '../browser/candle-workbench-bindings';
import { WasmCandleApi } from './wasm-candle-api';

/** The workbench of the browser-only build, which runs the engine in the page instead of calling Candle.Api. */
export default new ContainerModule(bind => {
    bind(WasmCandleApi).toSelf().inSingletonScope();
    bind(CandleApi).toService(WasmCandleApi);
    bindCandleWorkbench(bind);
});
