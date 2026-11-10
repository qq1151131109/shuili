import { computed, getCurrentScope, onScopeDispose, shallowRef } from 'vue'
import { createDaylightController } from './solar.js'

// 在 setup 内随作用域卸载清理；作用域外须显式 dispose()。
// refs 为只读：时间操作走下列方法，避免值与 controller 脱节。
// minute 为站址当地时间的整数 0..1439，可直接绑定 24h 时间轴。
// setMinute 拖动后进入 manual 并暂停；setPlaying(false) 冻结当前时刻；
// advanceDay() 从当前时刻加速播放 24h 后暂停；setLive() 返回当前站址时间。
// 第二参数用于无网络 Node 检查时注入 clock/timer，常规使用 useDaylight(SITE_CONFIG)。
export function useDaylight(site, options = {}) {
    const state = shallowRef(null)
    const controller = createDaylightController(site, {
        ...options,
        onChange: (snapshot) => { state.value = snapshot },
    })
    if (getCurrentScope()) onScopeDispose(controller.dispose)
    return {
        daylight: computed(() => state.value.daylight),
        timestamp: computed(() => state.value.timestamp),
        timeMode: computed(() => state.value.timeMode),
        playing: computed(() => state.value.playing),
        minute: computed(() => state.value.minute),
        dateLabel: computed(() => state.value.dateLabel),
        timeLabel: computed(() => state.value.timeLabel),
        locationLabel: computed(() => state.value.locationLabel),
        setMinute: controller.setMinute,
        setPlaying: controller.setPlaying,
        setLive: controller.setLive,
        setTimestamp: controller.setTimestamp,
        advanceDay: controller.advanceDay,
        dispose: controller.dispose,
    }
}
