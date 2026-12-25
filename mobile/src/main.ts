import { createApp } from 'vue'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { IonicVue } from '@ionic/vue'
import '@ionic/vue/css/core.css'
import '@fontsource-variable/plus-jakarta-sans'
import './style.css'
import App from './App.vue'

const launch = registerPlugin<{ hide(): Promise<void> }>('LaunchScreen')
function onReady() {
  if (!Capacitor.isNativePlatform()) return
  // One frame to paint the restored screen, then fade the native artwork.
  requestAnimationFrame(() => requestAnimationFrame(() => void launch.hide()))
}

createApp(App, { onReady }).use(IonicVue, { mode: 'ios' }).mount('#app')
