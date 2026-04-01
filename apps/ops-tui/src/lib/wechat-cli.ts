import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { healthCheckPath, repoRoot, wechatToolPath } from './paths.js';

const execFileAsync = promisify(execFile);

export async function runWechatCli(args: string[], timeout = 120_000): Promise<string> {
  const { stdout, stderr } = await execFileAsync(
    'python3',
    [wechatToolPath, ...args],
    {
      cwd: repoRoot,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env: process.env,
    },
  );

  const output = `${stdout ?? ''}${stderr ?? ''}`.trim();
  return output || '(no output)';
}

export async function runHealthCheck(): Promise<string> {
  const { stdout, stderr } = await execFileAsync('bash', [healthCheckPath], {
    cwd: repoRoot,
    timeout: 30_000,
    maxBuffer: 4 * 1024 * 1024,
    env: process.env,
  });

  return `${stdout ?? ''}${stderr ?? ''}`.trim() || '(no output)';
}
