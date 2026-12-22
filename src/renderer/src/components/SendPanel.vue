<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Clock, Delete, Loading, Promotion } from '@element-plus/icons-vue'
import { useCanStore } from '../stores/can'
import type { SendHistoryEntry } from '../stores/can'
import type { CanFrameInput } from '@shared/can'
import { asciiToBytes, bytesToHex, formatCanId, hexToBytes, parseCanId } from '@shared/hex'

const store = useCanStore()

const idText = ref('')
const extended = ref(false)
const fd = ref(false)
const brs = ref(true)
const inputMode = ref<'hex' | 'text'>('hex')
const hexData = ref('')
const textData = ref('')
const sending = ref(false)
const sendingEntryId = ref<string | null>(null)

const historyOpen = ref(false)
const historyRoot = ref<HTMLElement | null>(null)
const historyLimitModel = computed<number | undefined>({
  get: () => store.historyLimit,
  set: (value) => store.setHistoryLimit(value)
})

const dataBytes = computed<number[]>(() => {
  try {
    return inputMode.value === 'hex' ? hexToBytes(hexData.value) : asciiToBytes(textData.value)
  } catch {
    return []
  }
})

const dataError = computed(() => {
  try {
    const bytes = inputMode.value === 'hex' ? hexToBytes(hexData.value) : asciiToBytes(textData.value)
    const max = fd.value ? 64 : 8
    if (bytes.length > max) {
      return fd.value ? 'CAN FD 单帧最多 64 字节' : '经典 CAN 单帧最多 8 字节；如需更长数据请勾选 CAN FD'
    }
    return ''
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
})

const fdUnsupported = computed(() => fd.value && store.currentDriver && !store.currentDriver.supportsFd)

/** 校验当前表单与历史记录直发共用的帧约束；CAN ID 本身已在入库前校验 */
function validateOutgoing(input: CanFrameInput): string {
  const maxDataLength = input.fd ? 64 : 8
  if (!Array.isArray(input.data) || input.data.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) {
    return '发送数据无效'
  }
  if (input.data.length > maxDataLength) {
    return input.fd
      ? 'CAN FD 单帧最多 64 字节'
      : '经典 CAN 单帧最多 8 字节；如需更长数据请使用 CAN FD 历史记录'
  }
  const maxId = input.extended ? 0x1fffffff : 0x7ff
  if (!Number.isInteger(input.id) || input.id < 0 || input.id > maxId) {
    return input.extended ? '扩展帧 ID 范围为 0x0 ~ 0x1FFFFFFF' : '标准帧 ID 范围为 0x0 ~ 0x7FF'
  }
  if (input.fd && fdUnsupported.value) {
    return '当前驱动/设备不支持 CAN FD，请切换 FD 适配器驱动'
  }
  return ''
}

async function transmit(
  input: CanFrameInput,
  context: { inputMode: 'hex' | 'text'; text?: string },
  historyId: string | null = null
): Promise<void> {
  if (sending.value) return
  const validationError = validateOutgoing(input)
  if (validationError) {
    ElMessage.error(validationError)
    return
  }

  sending.value = true
  sendingEntryId.value = historyId
  try {
    await store.send(input, context)
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
  } finally {
    sending.value = false
    sendingEntryId.value = null
  }
}

async function onSend(): Promise<void> {
  if (dataError.value) {
    ElMessage.error(dataError.value)
    return
  }

  let id: number
  try {
    id = parseCanId(idText.value, extended.value)
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
    return
  }

  await transmit(
    {
      id,
      extended: extended.value,
      fd: fd.value,
      brs: fd.value ? brs.value : undefined,
      data: dataBytes.value
    },
    {
      inputMode: inputMode.value,
      text: inputMode.value === 'text' ? textData.value : undefined
    }
  )
}

/** 点击历史主体只回填表单，不直接发送，避免误操作总线 */
function applyHistory(entry: SendHistoryEntry): void {
  const input = entry.input
  idText.value = formatCanId(input.id, input.extended)
  extended.value = input.extended
  fd.value = input.fd
  brs.value = input.brs ?? true
  inputMode.value = entry.inputMode
  if (entry.inputMode === 'hex') {
    hexData.value = bytesToHex(input.data)
  } else {
    textData.value = entry.text ?? new TextDecoder().decode(Uint8Array.from(input.data))
  }
}

/** 左侧发送图标：使用该条历史的完整快照直发，不依赖当前表单内容 */
function resendHistory(entry: SendHistoryEntry): Promise<void> {
  return transmit(
    { ...entry.input, data: [...entry.input.data] },
    { inputMode: entry.inputMode, text: entry.text },
    entry.id
  )
}

/** 右侧删除图标：按稳定 ID 删除当前记录，并由 store 同步本地存储 */
function deleteHistory(entry: SendHistoryEntry): void {
  store.removeSendHistory(entry.id)
}

function historyDataText(entry: SendHistoryEntry): string {
  if (entry.inputMode === 'text') return entry.text || '（空文本）'
  return bytesToHex(entry.input.data) || '（空数据）'
}

function historyTimeText(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function historyFullTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false })
}

function toggleHistory(): void {
  historyOpen.value = !historyOpen.value
}

/** 只保留一个 document 级监听器；入口和弹层同属 historyRoot，外部任意点击统一关闭 */
function onDocumentPointerDown(event: PointerEvent): void {
  if (!historyOpen.value) return
  const target = event.target
  if (target instanceof Node && historyRoot.value?.contains(target)) return
  historyOpen.value = false
}

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && historyOpen.value) historyOpen.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true)
  document.addEventListener('keydown', onDocumentKeyDown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown, true)
  document.removeEventListener('keydown', onDocumentKeyDown)
})
</script>

<template>
  <section class="card send-panel">
    <div class="send-title">
      <span>报文发送</span>
      <el-radio-group v-model="inputMode" size="small">
        <el-radio-button value="hex">HEX</el-radio-button>
        <el-radio-button value="text">文本</el-radio-button>
      </el-radio-group>
    </div>

    <div class="send-form">
      <div class="send-field id-field">
        <label>CAN ID</label>
        <el-input v-model="idText" size="small" placeholder="如 123 / 0x18FF50E5" class="mono" />
      </div>

      <div class="send-field switches-field" role="group" aria-label="帧选项">
        <button
          type="button"
          class="flag-toggle"
          :class="{ 'is-active': extended }"
          :aria-pressed="extended"
          @click="extended = !extended"
    >
          扩展帧
        </button>
        <button
          type="button"
          class="flag-toggle"
          :class="{ 'is-active': fd }"
          :aria-pressed="fd"
          @click="fd = !fd"
        >
          CAN FD
        </button>
        <button
          type="button"
          class="flag-toggle"
          :class="{ 'is-active': fd && brs }"
          :aria-pressed="fd && brs"
          :disabled="!fd"
          :title="fd ? '切换 Bit Rate Switch' : '勾选 CAN FD 后可配置 BRS'"
          @click="brs = !brs"
        >
          BRS
        </button>
      </div>

      <div class="send-field data-field">
        <label>{{ inputMode === 'hex' ? '数据 (HEX，空格分隔)' : '数据 (UTF-8 文本)' }}</label>
        <el-input
          v-if="inputMode === 'hex'"
          v-model="hexData"
          size="small"
          placeholder="如 01 02 AA BB CC"
          class="mono"
        />
        <el-input v-else v-model="textData" size="small" placeholder="输入文本，按 UTF-8 编码发送" />
      </div>

      <div class="send-meta">
        <el-tag size="small" :type="dataError ? 'danger' : 'success'" effect="plain">
          {{ dataError || `${dataBytes.length} 字节` }}
        </el-tag>
        <el-tooltip v-if="fdUnsupported" content="当前驱动不支持 CAN FD" placement="top">
          <el-tag size="small" type="warning">FD 不可用</el-tag>
        </el-tooltip>
      </div>

      <div ref="historyRoot" class="send-history">
        <button
          type="button"
          class="history-trigger"
          :class="{ 'is-active': historyOpen }"
          :aria-expanded="historyOpen"
          aria-haspopup="dialog"
          title="查看发送历史；点击记录回填，悬停记录后可直接重发"
          @click="toggleHistory"
        >
          <el-icon><Clock /></el-icon>
          <span>发送历史</span>
          <span class="history-trigger-count">{{ store.sendHistory.length }}</span>
        </button>

        <div
          v-if="historyOpen"
          class="send-history-popover"
          role="dialog"
          aria-label="发送历史"
        >
          <div class="history-popover-head">
            <div class="history-heading">
              <span>最近发送</span>
              <span class="history-heading-count">{{ store.sendHistory.length }} 条记录</span>
            </div>
            <label class="history-limit" title="只保留最近指定数量的成功发送记录，修改后立即生效">
              <span>最多保留</span>
              <el-input-number
                v-model="historyLimitModel"
                size="small"
                :min="1"
                :max="500"
                :step="10"
                :step-strictly="false"
                controls-position="right"
                class="history-limit-input"
              />
              <span>条</span>
            </label>
          </div>

          <div class="history-list">
            <div v-if="store.sendHistory.length === 0" class="history-empty">
              暂无发送历史<br />
              <span>成功发送的报文会显示在这里</span>
            </div>

            <div
              v-for="entry in store.sendHistory"
              :key="entry.id"
              :data-entry-id="entry.id"
              class="history-row"
              :class="{ 'is-sending': sendingEntryId === entry.id }"
            >
              <button
                type="button"
                class="history-resend"
                :disabled="sending"
                :title="`直接发送 ${formatCanId(entry.input.id, entry.input.extended)}`"
                aria-label="直接发送此历史记录"
                @click="resendHistory(entry)"
              >
                <el-icon v-if="sendingEntryId === entry.id" class="is-loading"><Loading /></el-icon>
                <el-icon v-else><Promotion /></el-icon>
              </button>

              <button
                type="button"
                class="history-load"
                title="点击填入发送框"
                @click="applyHistory(entry)"
              >
                <span class="history-row-top">
                  <span class="history-id mono">
                    {{ formatCanId(entry.input.id, entry.input.extended) }}
                  </span>
                  <span class="history-flags">
                    <span>{{ entry.input.extended ? '扩展' : '标准' }}</span>
                    <span :class="{ 'is-fd': entry.input.fd }">
                      {{ entry.input.fd ? 'CAN FD' : 'CAN' }}
                    </span>
                    <span v-if="entry.input.fd && entry.input.brs">BRS</span>
                    <span>{{ entry.input.data.length }} 字节</span>
                  </span>
                  <time class="history-time" :title="historyFullTime(entry.sentAt)">
                    {{ historyTimeText(entry.sentAt) }}
                  </time>
                </span>
                <span class="history-data mono">{{ historyDataText(entry) }}</span>
              </button>

              <button
                type="button"
                class="history-delete"
                :disabled="sendingEntryId === entry.id"
                :title="`删除 ${formatCanId(entry.input.id, entry.input.extended)} 的历史记录`"
                aria-label="删除此历史记录"
                @click="deleteHistory(entry)"
              >
                <el-icon><Delete /></el-icon>
              </button>
            </div>
          </div>

          <div v-if="store.sendHistory.length > 0" class="history-popover-foot">
            单击记录填入发送框 · 左侧箭头直接发送 · 右侧图标删除
          </div>
        </div>
      </div>

      <el-button type="primary" size="default" :icon="Promotion" :loading="sending" @click="onSend">
        发送
      </el-button>
    </div>
  </section>
</template>
