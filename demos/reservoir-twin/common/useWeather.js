import { computed, getCurrentScope, onScopeDispose, ref, shallowRef } from 'vue'
import { createWeatherController, getFollowAvailability, weatherSourceLabel } from '../data/weather.js'

// 在 setup 内调用会随作用域卸载清理；也可在作用域外调用并显式 dispose()。
// statusText / error / weather / mode / canFollow 均为 ref；mode 为只读，使用 setMode。
// options.disallowDirectProvider 透传给天气模块：平台模式禁止直连 open-meteo。
export function useWeather(site, options = {}) {
    const weather = shallowRef(null)
    const modeValue = ref('manual')
    const status = ref('manual')
    const statusText = ref('')
    const error = ref('')
    const sourceLabel = ref('手动演示')
    function sync(state) {
        weather.value = state.weather
        modeValue.value = state.mode
        status.value = state.status
        statusText.value = state.statusText
        error.value = state.error
        sourceLabel.value = state.sourceLabel
    }
    const controller = createWeatherController(site, { onChange: sync, disallowDirectProvider: options.disallowDirectProvider })
    sync(controller.getSnapshot())
    if (getCurrentScope()) onScopeDispose(controller.dispose)
    return {
        weather,
        mode: computed(() => modeValue.value),
        status, statusText, error, sourceLabel,
        canFollow: computed(() => getFollowAvailability(site, { disallowDirectProvider: options.disallowDirectProvider }).canFollow),
        liveSourceLabel: computed(() => weatherSourceLabel(site)),
        refresh: controller.refresh,
        setManual: controller.setManual,
        setMode: controller.setMode,
        dispose: controller.dispose,
    }
}
