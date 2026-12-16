<script setup>
import { productName, version, description, license, homepage } from '../../package.json'
import Modal from './Modal.vue'
import logo from '../assets/logo.svg'

defineProps({ open: Boolean })
const emit = defineEmits(['close'])
const v = window.genna.versions
const ROWS = [['Version', version], ['Electron', v.electron], ['Chromium', v.chrome], ['Node.js', v.node], ['License', license]]
</script>

<template>
  <Modal :open="open" title="About" width="440px" @close="emit('close')">
    <div class="about">
      <img :src="logo" alt="" width="64" height="64" />
      <h2>{{ productName }}</h2>
      <p class="muted">{{ description }}</p>
    </div>
    <dl>
      <template v-for="[k, val] in ROWS" :key="k"><dt>{{ k }}</dt><dd class="selectable">{{ val }}</dd></template>
      <dt>Website</dt><dd class="selectable break">{{ homepage }}</dd>
    </dl>
    <template #footer>
      <button class="btn primary" @click="emit('close')">Close</button>
    </template>
  </Modal>
</template>

<style scoped>
.about { display: flex; flex-direction: column; align-items: center; gap: 8px; text-align: center; margin-bottom: 24px; }
dl { display: grid; grid-template-columns: 96px 1fr; gap: 8px 16px; margin: 0; }
dt { color: var(--ds-text-subtlest); }
dd { margin: 0; }
</style>
