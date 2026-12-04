/**
 * Publishes Candle.Wasm and copies its runtime (_framework/) next to the application, where
 * WasmCandleApi loads it from. Always in Release: a Debug publish also asks for a hot reload module.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const configuration = 'Release';
const project = resolve(here, '../../server/Candle.Wasm');
const output = resolve(project, 'bin', configuration, 'net10.0', 'publish', 'wwwroot', '_framework');
const target = resolve(here, 'lib', 'frontend', '_framework');

execFileSync('dotnet', ['publish', project, '-c', configuration, '--nologo'], { stdio: 'inherit' });
rmSync(target, { recursive: true, force: true });
cpSync(output, target, { recursive: true });
console.log(`Candle engine (${configuration}) copied to ${target}`);
