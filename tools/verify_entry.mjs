import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import vm from 'node:vm';

// verify_package.py runs this after comparing the compiled entry with the EEXT.
async function verifyEntry() {
	const manifest = JSON.parse(readFileSync('extension.json', 'utf8'));
	const calls = [];
	const context = vm.createContext({
		eda: {
			sys_IFrame: {
				async openIFrame(...args) {
					calls.push(args);
					return true;
				},
			},
		},
	});
	vm.runInContext(readFileSync('dist/index.js', 'utf8'), context);
	const sdk = context.edaEsbuildExportName;
	assert.equal(sdk.getVersion(), manifest.version);
	sdk.activate();
	assert.equal(calls.length, 0);
	for (const editor of ['home', 'sch', 'pcb']) {
		const fn = manifest.headerMenus[editor][0].menuItems[0].registerFn;
		assert.equal(await sdk[fn](), true);
		assert.equal(calls.length, 1);
		const [path, width, height, id] = calls.pop();
		assert.equal(path, '/iframe/index.html');
		assert.equal(id, 'taishan-ai-panel');
		assert.ok(width > 0 && height > 0);
	}
	console.log('SDK menus and compiled extension entry passed.');
}

verifyEntry().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
