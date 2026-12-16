<script setup>
import { ref, reactive, onMounted, nextTick } from 'vue'
import { api, toast } from '../lib'
import Icon from './Icon.vue'
import Modal from './Modal.vue'
import About from './About.vue'
import logo from '../assets/logo.svg'

defineProps({ theme: String })
const emit = defineEmits(['connected', 'toggle-theme'])

const secure = ref({ available: true })
const profiles = ref([])
const mode = ref('list') // list | form
const blank = () => ({ id: null, name: '', endpoint: '', region: 'us-east-1', bucket: '', accessKeyId: '', secretAccessKey: '' })
const form = reactive(blank())
const errors = ref({})
const showSecret = ref(false)
const busy = ref('') // test | save | connect:<id>
const testResult = ref(null)
const toDelete = ref(null)
const showAbout = ref(false)
const firstInput = ref()

const FIELDS = [
  { k: 'name', label: 'Connection name', placeholder: 'e.g. Production Storage' },
  { k: 'endpoint', label: 'S3 Endpoint', placeholder: 'https://s3.example.com', help: 'S3 endpoint URL from your storage provider (https required). AWS example: https://s3.ap-southeast-1.amazonaws.com' },
  { k: 'region', label: 'Region', placeholder: 'us-east-1', help: 'Use us-east-1 if your provider does not use regions.' },
  { k: 'bucket', label: 'Default bucket', placeholder: 'bucket-name', help: 'Opened first. Other buckets can be opened once connected.' },
  { k: 'accessKeyId', label: 'Access Key', placeholder: 'Access Key' },
  { k: 'secretAccessKey', label: 'Secret Key', secret: true },
]

onMounted(async () => {
  try {
    secure.value = await api('secureStatus')
    await refresh()
  } catch (e) { toast(e.message, 'error') }
  if (!profiles.value.length) openForm()
})

async function refresh() { profiles.value = await api('profiles') }

function openForm(p) {
  Object.assign(form, blank(), p ? { ...p, secretAccessKey: '' } : {})
  errors.value = {}
  testResult.value = null
  showSecret.value = false
  mode.value = 'form'
  nextTick(() => firstInput.value?.[0]?.focus())
}

const payload = () => ({ ...form })

async function test() {
  busy.value = 'test'
  errors.value = {}
  testResult.value = null
  try {
    const r = await api('testProfile', payload())
    if (r.errors) errors.value = r.errors
    else testResult.value = { ok: true, message: 'Connection successful. The bucket is accessible.' }
  } catch (e) {
    testResult.value = { ok: false, message: e.message }
  } finally { busy.value = '' }
}

async function save(connect) {
  busy.value = 'save'
  errors.value = {}
  try {
    const r = await api('saveProfile', payload())
    if (r.errors) { errors.value = r.errors; return }
    form.id = r.profile.id
    form.secretAccessKey = ''
    toast(secure.value.available ? 'Connection saved securely.' : 'Connection saved temporarily (keyring unavailable).')
    await refresh()
    if (connect) await connectTo(r.profile)
    else mode.value = 'list'
  } catch (e) { toast(e.message, 'error') } finally { if (busy.value === 'save') busy.value = '' }
}

async function connectTo(p) {
  busy.value = 'connect:' + p.id
  try { emit('connected', await api('open', p.id)) } catch (e) { toast(e.message, 'error') } finally { busy.value = '' }
}

async function confirmDelete() {
  try {
    await api('deleteProfile', toDelete.value.id)
    toast(`Connection "${toDelete.value.name}" deleted.`)
    toDelete.value = null
    await refresh()
    if (!profiles.value.length) openForm()
  } catch (e) { toast(e.message, 'error') }
}

const host = (url) => { try { return new URL(url).host } catch { return url } }
const THEME_ICON = { system: 'monitor', light: 'sun', dark: 'moon' }
const THEME_LABEL = { system: 'Theme: follow system', light: 'Theme: light', dark: 'Theme: dark' }
</script>

<template>
  <div class="page">
    <button class="btn subtle icon theme" :title="THEME_LABEL[theme]" :aria-label="THEME_LABEL[theme]" @click="emit('toggle-theme')">
      <Icon :name="THEME_ICON[theme]" />
    </button>
    <button class="btn subtle icon about-btn" title="About" aria-label="About" @click="showAbout = true"><Icon name="info" /></button>

    <main class="wrap">
      <header class="brand">
        <img :src="logo" alt="" width="48" height="48" />
        <div>
          <h1>Genna S3 Browser</h1>
          <p class="muted">Manage files in S3-compatible object storage, simply and securely.</p>
        </div>
      </header>

      <div v-if="!secure.available" class="banner warning" role="alert">
        <Icon name="alert" />
        <div>
          <h3>System keyring unavailable</h3>
          <p>Credentials are kept only while the app is open and are never written to disk. Install/enable GNOME Keyring to store connections securely.</p>
        </div>
      </div>

      <!-- Saved connections -->
      <section v-if="mode === 'list'" class="card panel" aria-labelledby="saved-title">
        <div class="panel-head">
          <h2 id="saved-title">Saved connections</h2>
          <button class="btn primary" @click="openForm()"><Icon name="plus" /> New connection</button>
        </div>
        <ul class="profiles">
          <li v-for="p in profiles" :key="p.id" class="profile">
            <div class="avatar"><Icon name="database" :size="20" /></div>
            <div class="ellipsis info">
              <strong class="ellipsis">{{ p.name }}</strong>
              <span class="muted small ellipsis">{{ p.bucket }} · {{ host(p.endpoint) }} · {{ p.accessKeyMasked }}</span>
            </div>
            <button class="btn subtle icon" :aria-label="`Edit ${p.name}`" title="Edit" @click="openForm(p)"><Icon name="edit" /></button>
            <button class="btn subtle icon" :aria-label="`Delete ${p.name}`" title="Delete" @click="toDelete = p"><Icon name="trash" /></button>
            <button class="btn primary" :disabled="!!busy" @click="connectTo(p)">
              <span v-if="busy === 'connect:' + p.id" class="spinner" /> Connect
            </button>
          </li>
        </ul>
      </section>

      <!-- Connection form -->
      <form v-else class="card panel" novalidate @submit.prevent="save(true)" aria-labelledby="form-title">
        <div class="panel-head">
          <button v-if="profiles.length" type="button" class="btn subtle icon" aria-label="Back" @click="mode = 'list'"><Icon name="arrow-left" /></button>
          <h2 id="form-title">{{ form.id ? 'Edit connection' : 'New connection' }}</h2>
        </div>

        <div class="grid">
          <div v-for="f in FIELDS" :key="f.k" class="field" :class="{ wide: f.k === 'endpoint' || f.k === 'name' }">
            <label :for="'f-' + f.k">{{ f.label }}</label>
            <div class="input" :class="{ invalid: errors[f.k] }">
              <input :id="'f-' + f.k" ref="firstInput" v-model="form[f.k]"
                :type="f.secret && !showSecret ? 'password' : 'text'"
                :placeholder="f.secret && form.id ? 'Leave empty to keep the saved Secret Key' : f.placeholder"
                :aria-invalid="!!errors[f.k]" :aria-describedby="errors[f.k] ? 'e-' + f.k : undefined"
                autocomplete="off" spellcheck="false" autocapitalize="off" @input="delete errors[f.k]" />
              <button v-if="f.secret" type="button" class="btn subtle sm icon" :aria-label="showSecret ? 'Hide Secret Key' : 'Show Secret Key'"
                @click="showSecret = !showSecret">
                <Icon :name="showSecret ? 'eye-off' : 'eye'" :size="14" />
              </button>
            </div>
            <span v-if="errors[f.k]" :id="'e-' + f.k" class="error"><Icon name="error" :size="12" /> {{ errors[f.k] }}</span>
            <span v-else-if="f.help" class="help">{{ f.help }}</span>
          </div>
        </div>

        <div v-if="errors.form" class="banner danger"><Icon name="error" /><p>{{ errors.form }}</p></div>
        <div v-if="testResult" class="banner" :class="testResult.ok ? 'success' : 'danger'" role="status">
          <Icon :name="testResult.ok ? 'check-circle' : 'error'" />
          <p>{{ testResult.message }}</p>
        </div>

        <p class="muted small row"><Icon name="shield" :size="14" /> The Secret Key is encrypted with the system keyring and never shown again.</p>

        <div class="actions">
          <button type="button" class="btn" :disabled="!!busy" @click="test">
            <span v-if="busy === 'test'" class="spinner" /><Icon v-else name="plug" /> Test connection
          </button>
          <span class="spacer" />
          <button type="button" class="btn subtle" :disabled="!!busy" @click="save(false)">Save</button>
          <button type="submit" class="btn primary" :disabled="!!busy">
            <span v-if="busy === 'save' || busy.startsWith('connect')" class="spinner" /> Save &amp; connect
          </button>
        </div>
      </form>
    </main>

    <Modal :open="!!toDelete" title="Delete connection?" width="420px" @close="toDelete = null">
      <p>The connection <strong>{{ toDelete?.name }}</strong> and its credentials will be removed from this device. Files in the bucket are not affected.</p>
      <template #footer>
        <button class="btn subtle" @click="toDelete = null">Cancel</button>
        <button class="btn danger" @click="confirmDelete">Delete</button>
      </template>
    </Modal>

    <About :open="showAbout" @close="showAbout = false" />
  </div>
</template>

<style scoped>
.page { min-height: 100%; overflow: auto; background: var(--ds-surface-sunken); }
.theme { position: fixed; top: 16px; right: 16px; }
.about-btn { position: fixed; top: 16px; right: 56px; }
.wrap { max-width: 720px; margin: 0 auto; padding: 64px 24px; display: flex; flex-direction: column; gap: 24px; }
.brand { display: flex; align-items: center; gap: 16px; }
.brand p { margin-top: 4px; }
.panel { padding: 24px; display: flex; flex-direction: column; gap: 20px; }
.panel-head { display: flex; align-items: center; gap: 8px; }
.panel-head h2 { flex: 1; }
.profiles { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.profile { display: flex; align-items: center; gap: 12px; padding: 12px 8px; border-radius: var(--ds-radius); }
.profile + .profile { border-top: 1px solid var(--ds-border); }
.profile:hover { background: var(--ds-background-neutral-subtle-hovered); }
.info { flex: 1; display: flex; flex-direction: column; }
.avatar { display: grid; place-items: center; width: 40px; height: 40px; flex: none; border-radius: var(--ds-radius-lg); background: var(--ds-background-selected); color: var(--ds-text-brand); }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.wide { grid-column: span 2; }
.actions { display: flex; gap: 8px; }
.banner h3 { margin-bottom: 4px; }
</style>
