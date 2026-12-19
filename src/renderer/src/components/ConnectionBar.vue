<script setup lang="ts">
import { computed } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh, VideoPlay, VideoPause, FolderOpened } from '@element-plus/icons-vue'
import { useCanStore } from '../stores/can'

const store = useCanStore()

const serialBauds = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600]
const canBauds = [10000, 20000, 50000, 100000, 125000, 250000, 500000, 800000, 1000000]
const dataBauds = [1000000, 2000000, 4000000, 5000000]

const needsPort = computed(() => store.currentDriver?.needsSerialPort ?? false)
const supportsFd = computed(() => store.currentDriver?.supportsFd ?? false)

async function toggleConnect(): Promise<void> {
  try {
    if (store.connected) {
      await store.disconnect()
    } else {
      await store.connect()
      ElMessage.success('设备已连接')
    }
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
  }
}

async function refreshPorts(): Promise<void> {
  try {
    await store.refreshPorts()
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
  }
}

async function toggleRecording(): Promise<void> {
  try {
    await store.toggleRecording()
    if (store.recording) ElMessage.success(`开始记录：${store.recordPath}`)
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : String(err))
  }
}
</script>

<template>
  <header class="conn-bar">
    <div class="brand">
      <span class="brand-mark">CAN</span>
      <span class="brand-name">CAN Studio</span>
    </div>

    <div class="conn-group">
      <span class="field-label">驱动</span>
      <el-select v-model="store.driverId" size="small" style="width: 250px" :disabled="store.connected">
        <el-option v-for="d in store.drivers" :key="d.id" :label="d.label" :value="d.id" />
      </el-select>
    </div>

    <div v-if="needsPort" class="conn-group">
      <span class="field-label">串口</span>
      <el-select
        v-model="store.portPath"
        size="small"
        style="width: 150px"
        placeholder="选择 COM 口"
        :disabled="store.connected"
      >
        <el-option
          v-for="p in store.ports"
          :key="p.path"
          :label="p.manufacturer ? `${p.path} · ${p.manufacturer}` : p.path"
          :value="p.path"
        />
      </el-select>
      <el-button size="small" :icon="Refresh" circle title="刷新串口列表" @click="refreshPorts" />
      <el-select v-model="store.serialBaud" size="small" style="width: 110px" :disabled="store.connected">
        <el-option v-for="b in serialBauds" :key="b" :label="`${b} bps`" :value="b" />
      </el-select>
    </div>

    <div class="conn-group">
      <span class="field-label">CAN 速率</span>
      <el-select v-model="store.canBaud" size="small" style="width: 110px" :disabled="store.connected">
        <el-option v-for="b in canBauds" :key="b" :label="`${b / 1000} k`" :value="b" />
      </el-select>
    </div>

    <div class="conn-group">
      <el-tooltip
        :disabled="supportsFd"
        content="当前驱动为经典 CAN（标准 slcan），CAN FD 需厂商 FD 协议/DLL 适配器"
        placement="bottom"
      >
        <span>
          <el-switch
            v-model="store.fdEnabled"
            active-text="CAN FD"
            inline-prompt
            :disabled="store.connected || !supportsFd"
          />
        </span>
      </el-tooltip>
      <el-select
        v-if="store.fdEnabled"
        v-model="store.dataBaud"
        size="small"
        style="width: 120px"
        :disabled="store.connected"
      >
        <el-option v-for="b in dataBauds" :key="b" :label="`数据 ${b / 1_000_000} M`" :value="b" />
      </el-select>
    </div>

    <el-button
      :type="store.connected ? 'danger' : 'primary'"
      size="small"
      :loading="store.connecting"
      :icon="store.connected ? VideoPause : VideoPlay"
      @click="toggleConnect"
    >
      {{ store.connected ? '断开' : '连接' }}
    </el-button>

    <div class="conn-divider"></div>

    <el-button
      :type="store.recording ? 'danger' : 'default'"
      size="small"
      :icon="FolderOpened"
      @click="toggleRecording"
    >
      {{ store.recording ? `停止记录 (${store.recordCount})` : '记录 CSV' }}
    </el-button>
    <span v-if="store.recording && store.recordPath" class="record-path" :title="store.recordPath">
      {{ store.recordPath }}
    </span>

    <div class="conn-spacer"></div>

    <div class="stat-group">
      <span class="stat-item">帧率 <b>{{ store.frameRate }}</b> fps</span>
      <span class="stat-item">总计 <b>{{ store.totalReceived }}</b></span>
      <span class="conn-state" :class="{ online: store.connected }">
        <i class="status-dot"></i>{{ store.connected ? '已连接' : '未连接' }}
      </span>
    </div>
  </header>
</template>
