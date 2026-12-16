<script setup>
// Native <dialog>: focus trap, Esc handling and backdrop come from the platform.
import { ref, watch, onMounted, useId } from 'vue'
import Icon from './Icon.vue'

const props = defineProps({ open: Boolean, title: String, width: { type: String, default: '480px' } })
const emit = defineEmits(['close'])
const el = ref()
const titleId = useId()

function sync(open) {
  if (!el.value) return
  if (open && !el.value.open) el.value.showModal()
  else if (!open && el.value.open) el.value.close()
}
watch(() => props.open, sync, { flush: 'post' })
onMounted(() => sync(props.open))
</script>

<template>
  <dialog ref="el" class="modal" :style="{ width }" :aria-labelledby="titleId" @cancel.prevent="emit('close')"
    @close="open && emit('close')">
    <template v-if="open">
      <header class="modal-header">
        <h2 :id="titleId" class="ellipsis">{{ title }}</h2>
        <button class="btn subtle icon" type="button" aria-label="Close" @click="emit('close')"><Icon name="close" /></button>
      </header>
      <div class="modal-body"><slot /></div>
      <footer v-if="$slots.footer" class="modal-footer"><slot name="footer" /></footer>
    </template>
  </dialog>
</template>
