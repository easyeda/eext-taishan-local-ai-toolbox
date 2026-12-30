import extensionConfig from '../extension.json' with { type: 'json' };

/** 扩展按菜单调用加载，打开控制台后才会尝试恢复已保存的连接。 */
export function activate(): void {}

/** 首页、原理图与 PCB 复用同一个控制台。 */
export function openConsole(): Promise<boolean> {
	return eda.sys_IFrame.openIFrame('/iframe/index.html', 1040, 700, 'taishan-ai-panel', {
		title: '泰山派 · 本地 AI 增强',
		minimizeButton: true,
		maximizeButton: true,
		grayscaleMask: false,
	});
}

/** 供 EDA 的扩展调试接口核对当前构建版本。 */
export function getVersion(): string {
	return extensionConfig.version;
}
