// Keep resolution decisions event-driven; never use instantaneous FPS to change DPR.
export const QUALITY_MODES = Object.freeze(['auto', 'balanced', 'high'])
export const AUTO_PIXEL_BUDGET = 6_000_000

/** CSS scene dimensions, not the whole scrollable page. Explicit modes favor clarity. */
export function resolveQuality({ mode = 'auto', deviceDpr = 1, width = 1, height = 1 } = {}) {
    const quality = QUALITY_MODES.includes(mode) ? mode : 'auto'
    const device = Number.isFinite(deviceDpr) && deviceDpr > 0 ? Math.max(1, deviceDpr) : 1
    const area = Math.max(1, Number.isFinite(width) ? width : 1) * Math.max(1, Number.isFinite(height) ? height : 1)
    const ceiling = Math.min(device, quality === 'balanced' ? 1.5 : 2)
    // Auto keeps mobile DPR crisp while bounding large desktop render targets.
    // One physical pixel per CSS pixel is the floor, even above the budget.
    const target = quality === 'auto' ? Math.min(ceiling, Math.sqrt(AUTO_PIXEL_BUDGET / area)) : ceiling
    const dpr = Math.max(1, Math.floor(target * 100) / 100)
    return { mode: quality, dpr, deviceDpr: device, estimatedPixels: Math.round(area * dpr * dpr) }
}
