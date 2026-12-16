<script setup>
import { ref, watchEffect, onMounted } from 'vue'
import { api, prefs, toast, toasts, dismiss } from './lib'
import ConnectView from './components/ConnectView.vue'
import Browser from './components/Browser.vue'
import Icon from './components/Icon.vue'
import logo from './assets/logo.svg'

const theme = ref(prefs.get('theme', 'system')) // system | light | dark
const media = matchMedia('(prefers-color-scheme: dark)')
const systemDark = ref(media.matches)
media.addEventListener('change', (e) => { systemDark.value = e.matches })
watchEffect(() => {
  document.documentElement.dataset.theme = theme.value === 'system' ? (systemDark.value ? 'dark' : 'light') : theme.value
  prefs.set('theme', theme.value)
})
const cycleTheme = () => { theme.value = { system: 'light', light: 'dark', dark: 'system' }[theme.value] }

const active = ref(null)
const booting = ref(true)

onMounted(async () => {
  const last = prefs.get('lastProfile', null)
  if (last) {
    try { active.value = await api('open', last) } catch (e) { toast(e.message, 'error') }
  }
  booting.value = false
})

function connected(profile) {
  active.value = profile
  prefs.set('lastProfile', profile.id)
}

async function disconnect() {
  await api('close').catch(() => {})
  active.value = null
  prefs.set('lastProfile', null)
}

addEventListener('offline', () => toast('Internet connection lost.', 'error'))
addEventListener('online', () => toast('Internet connection restored.', 'info'))
const FLAG_ICON = { success: 'check-circle', error: 'error', info: 'info' }
</script>

<template>
  <div v-if="booting" class="boot" aria-busy="true">
    <img :src="logo" alt="" width="56" height="56" />
    <div class="spinner" aria-label="Loading" />
  </div>
  <Browser v-else-if="active" :key="active.id" :profile="active" :theme="theme" @toggle-theme="cycleTheme"
    @disconnect="disconnect" @switch="connected" />
  <ConnectView v-else :theme="theme" @toggle-theme="cycleTheme" @connected="connected" />

  <div class="flags" role="status" aria-live="polite">
    <div v-for="t in toasts" :key="t.id" class="flag" :class="t.type">
      <Icon :name="FLAG_ICON[t.type]" :size="20" />
      <p>{{ t.message }}</p>
      <button class="btn subtle sm icon" aria-label="Dismiss notification" @click="dismiss(t.id)"><Icon name="close" :size="14" /></button>
    </div>
  </div>
</template>

<style scoped>
.boot { height: 100%; display: grid; place-content: center; justify-items: center; gap: 24px; color: var(--ds-text-brand); }
</style>
