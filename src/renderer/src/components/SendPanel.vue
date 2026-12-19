<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Promotion } from '@element-plus/icons-vue'
import { useCanStore } from '../stores/can'
import { asciiToBytes, hexToBytes, parseCanId } from '@shared/hex'

const store = useCanStore()

const idText = ref('123')
const extended = ref(false)
const fd = ref(false)
const brs = ref(true)
const inputMode = ref<'hex' | 'text'>('hex')
const hexData = ref('01 02 03 04 05 06 07 08')
const textData = ref('Hello CAN')
const sending = ref(false)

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

async function onSend(): Promise<void> {
  if (dataError.value) {
    ElMessage.error(dataError.value)
    return
  }
  if (fdUnsupported.value) {
    ElMessage.error('当前驱动/设备不支持 CAN FD，请切换 FD 适配器驱动')
    return
  }

  let id: number
  try {
    id = parseCanId(idText.value, extended.value)
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
    return
  }

  sending.value = true
  try {
    await store.send({
      id,
      extended: extended.value,
      fd: fd.value,
      brs: fd.value ? brs.value : undefined,
      data: dataBytes.value
    })
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
  } finally {
    sending.value = false
  }
}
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

      <el-button type="primary" size="default" :icon="Promotion" :loading="sending" @click="onSend">
        发送
      </el-button>
    </div>
  </section>
</template>
