import { ContainerModule } from '@theia/core/shared/inversify';
import { CandleApi } from './candle-api';
import { bindCandleWorkbench } from './candle-workbench-bindings';
import { HttpCandleApi } from './http-candle-api';

export default new ContainerModule(bind => {
    bind(HttpCandleApi).toSelf().inSingletonScope();
    bind(CandleApi).toService(HttpCandleApi);
    bindCandleWorkbench(bind);
});
