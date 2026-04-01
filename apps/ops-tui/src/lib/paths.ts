import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const repoRoot = path.resolve(__dirname, '../../../../');
export const wechatToolPath = path.join(repoRoot, 'src', 'wechat_tool.py');
export const healthCheckPath = path.join(
  repoRoot,
  'skills',
  'wechat-toolkit',
  'scripts',
  'health_check.sh',
);
