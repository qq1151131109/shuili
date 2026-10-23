import { createApp } from 'vue'
import Tres from '@tresjs/core'
import Reservoir from './pages/reservoir.vue'

createApp(Reservoir).use(Tres).mount('#app')
