import { ContainerModule } from '@theia/core/shared/inversify';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { CandleServerLauncher } from './candle-server-launcher';

export default new ContainerModule(bind => {
    bind(CandleServerLauncher).toSelf().inSingletonScope();
    bind(BackendApplicationContribution).toService(CandleServerLauncher);
});
