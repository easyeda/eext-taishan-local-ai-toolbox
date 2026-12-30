import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import process from 'node:process';

const local = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python';
const fallback = process.platform === 'win32' ? 'python' : 'python3';
const python = process.env.PYTHON || (existsSync(local) ? local : fallback);
const result = spawnSync(python, ['-X', 'utf8', ...process.argv.slice(2)], {
	stdio: 'inherit',
	env: { ...process.env, PYTHONUTF8: '1' },
});
if (result.error) {
	console.error('请安装 Python 3，或用 PYTHON 指定解释器路径。', result.error.message);
}
process.exitCode = result.status ?? 1;
