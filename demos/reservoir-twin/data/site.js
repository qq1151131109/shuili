// 站址尚未配置；Asia/Shanghai 仅为演示显示时区，不代表真实水库所在地。
export const SITE_CONFIG = {
    name: '水库演示站址（待配置）',
    timezone: 'Asia/Shanghai',
    coordinates: { lat: null, lon: null },
    // 示意模型北向从 -Z 向 +X 旋转的角度；0 表示 +X 东、+Y 上、+Z 南，未经现场方向校准。
    northOffsetDeg: 0,
    // 业务对象上图用的站址配准：锚点经纬度对应场景 (x, z)，按 metersPerUnit 压缩。
    // 只把带经纬度的巡检点/危险源/堤防/视频落到示意场景，不是测绘成果；
    // 现场接入 DEM 或倾斜摄影后应改用真实投影参数。
    geoAnchor: {
        lon: 119.7985,        lat: 30.2485,
        x: 0,
        z: 66,
        metersPerUnit: 4,
        rotationDeg: 0,
    },
    // 仅供太阳/时间演示；不代表真实水库位置，也不作为实时天气请求坐标。
    solarFallback: {
        name: '太阳时间演示点（非真实站址）',
        coordinates: { lat: 30, lon: 120 },
        timezone: 'Asia/Shanghai',
    },
    cameras: [],
    // 实景底板。仓库自带两份合成资产（由示意地形采样生成），用于验证 3DGS 与
    // 3D Tiles 读取链路；它们不是航拍/测绘成果，页面必须标注“合成”。
    // selected 为空串时使用程序化示意地形；现场接入真实模型时把 options 换成自己的地址。
    baseLayer: {
        selected: 'tiles',
        options: [
            {
                id: '3dgs',
                kind: '3dgs',
                url: '/twin-assets/synthetic-valley.splat',
                label: '合成 3DGS 底板（非航拍重建）',
                simulated: true,
                replacesTerrain: true,
            },
            {
                id: 'tiles',
                kind: 'tileset',
                url: '/twin-assets/synthetic-terrain/tileset.json',
                label: '合成 3D Tiles 底板（非测绘）',
                simulated: true,
                replacesTerrain: true,
                sse: 16,
            },
        ],
        url: '',
        label: '',
        // 多级底板：按相机距离选层，没有配置时用上面的单文件 url。
        // levels: [{ url: '/twin-assets/basin-l2.glb', maxDistance: 400, label: '库区 L2' }],
        levels: [],
        // 与示意场景的对齐参数：米/场景单位与旋转角，现场接入时按模型标定。
        metersPerUnit: 1,
        rotationDeg: 0,
    },
    // DEM 高程底板：覆盖与场景相同的 bounds 的灰度影像（PNG/JPG）。
    // 配置后地形顶点、水面岸线判断和淹没遮罩都用同一张高程图；留空时仍是示意地形。
    // 8 位灰度垂直精度约 (maxElevation - minElevation) / 255，不代表测绘成果精度。
    // 视频投影四角标定：画面四角在场景中的坐标 [{x,y,z} × 4]，顺时针。
    // 留空时视频只做示意贴面，不假称已配准。
    videoFusion: {
        corners: [],
    },
    dem: {
        url: '',
        label: '',
        source: '',
        minElevation: 160,
        maxElevation: 320,
        flipY: false,
    },
    weather: {
        enabled: false,
        provider: null, // 'open-meteo' | 'proxy'；配置后仍须用户点击“跟随天气”。
        // Open-Meteo 免费接口仅供非商用开发评估；商用须另行取得许可/订阅。
        // 使用前核对 https://open-meteo.com/en/terms 与 https://open-meteo.com/en/pricing。
        openMeteoNonCommercial: false,
        // 商用：本站后端代理地址，如 '/api/weather'。密钥仅保存在服务端。
        // 代理接收 latitude/longitude/timezone/current/timeformat 等查询参数，
        // 返回与 Open-Meteo current/current_units 相同的公开天气字段和单位。
        proxyUrl: '',
        proxySourceLabel: '站址天气服务',
    },
}
