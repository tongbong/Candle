import { ChildProcess, spawn, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { injectable } from '@theia/core/shared/inversify';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import { CANDLE_SERVER_URL } from '../common/candle-server';

const PROJECT_PATH = path.join('server', 'Candle.Api', 'Candle.Api.csproj');

/**
 * Starts the C# Candle.Api service with `dotnet run` when the workbench starts, unless one is
 * already listening (e.g. launched from the IDE), and stops it on shutdown. The service also
 * watches this process through CANDLE_PARENT_PID and exits if the workbench dies.
 */
@injectable()
export class CandleServerLauncher implements BackendApplicationContribution {

    protected server?: ChildProcess;

    async onStart(): Promise<void> {
        if (await isServerUp()) {
            console.info(`[candle-server] Already running on ${CANDLE_SERVER_URL}, reusing it.`);
            return;
        }
        const project = process.env.CANDLE_SERVER_PROJECT ?? findProject(__dirname);
        if (!project) {
            console.error(`[candle-server] ${PROJECT_PATH} not found above ${__dirname}; set CANDLE_SERVER_PROJECT.`);
            return;
        }

        console.info(`[candle-server] Starting ${project}`);
        const server = spawn('dotnet', ['run', '--project', project, '--launch-profile', 'http'], {
            env: { ...process.env, CANDLE_PARENT_PID: String(process.pid) },
            windowsHide: true
        });
        server.stdout?.on('data', data => process.stdout.write(prefixLines(data)));
        server.stderr?.on('data', data => process.stderr.write(prefixLines(data)));
        server.on('error', error => console.error(`[candle-server] Could not start dotnet: ${error.message}`));
        server.on('exit', code => {
            console.info(`[candle-server] Exited with code ${code}`);
            this.server = undefined;
        });
        this.server = server;
    }

    onStop(): void {
        const pid = this.server?.pid;
        if (!pid) {
            return;
        }
        // `dotnet run` hosts the service in a child process, so the whole tree must go.
        if (process.platform === 'win32') {
            spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
        } else {
            this.server?.kill();
        }
    }
}

async function isServerUp(): Promise<boolean> {
    try {
        const response = await fetch(`${CANDLE_SERVER_URL}/api/providers`, { signal: AbortSignal.timeout(1000) });
        return response.ok;
    } catch {
        return false;
    }
}

/** Walks up from the bundled backend to the repository that holds the C# project. */
function findProject(start: string): string | undefined {
    for (let dir = start; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, PROJECT_PATH);
        if (fs.existsSync(candidate)) {
            return candidate;
        }
        if (path.dirname(dir) === dir) {
            return undefined;
        }
    }
}

function prefixLines(data: Buffer): string {
    return data.toString().replace(/^(?=.)/gm, '[candle-server] ');
}
