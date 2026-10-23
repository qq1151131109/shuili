export default {
    name: 'reservoir',
    title: '水库数字孪生',
    intro: '水库大坝、库区水情与调度推演的可交互三维演示（程序化场景 + 模拟数据）',
    version: '0.1.0',
    author: 'shuili',
    website: 'https://github.com/qq1151131109/shuili',
    state: 'active',
    preview: [
        {
            catalog: { type: 'block', category: 'environment', tags: ['水库', '数字孪生', '大坝', '水位', '调度'] },
            src: 'plugins/reservoir/preview/reservoir.png',
            type: 'img',
            name: 'reservoir',
            title: '水库数字孪生 Lite',
            disableSrcBtn: true,
            disableFPSGraph: true,
        },
    ],
}
