import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import type {
  CanFrame,
  CanFrameInput,
  ConnectOptions,
  DriverDescriptor,
  SerialPortInfo
} from '@shared/can'

/** 缓存帧数的硬安全上限（防止误输入超大值导致内存膨胀）；用户可在界面下调 */
const HARD_MAX_FRAMES = 200_000
/** 表格默认保留的渲染帧（环形裁剪），原始数据以 CSV 记录为准 */
const DEFAULT_MAX_FRAMES = 1000

export const useCanStore = defineStore('can', () => {
  // ---- 设备与连接配置 ----
  const drivers = ref<DriverDescriptor[]>([])
  const ports = ref<SerialPortInfo[]>([])
  const driverId = ref('virtual')
  const portPath = ref('')
  const serialBaud = ref(115200)
  const canBaud = ref(500000)
  const dataBaud = ref(2000000)
  const fdEnabled = ref(false)

  const connected = ref(false)
  const connecting = ref(false)
  const lastError = ref('')

  // ---- 记录状态 ----
  const recording = ref(false)
  const recordPath = ref('')
  const recordCount = ref(0)

  // ---- 视图状态 ----
  const paused = ref(false)
  const autoscroll = ref(true)
  /** 接收缓存上限（环形裁剪），用户可在监控工具栏自定义，默认 1000 条 */
  const maxFrames = ref(DEFAULT_MAX_FRAMES)
  const frames = shallowRef<CanFrame[]>([])
  const totalReceived = ref(0)
  const frameRate = ref(0)

  // ---- 过滤 ----
  const filterIdText = ref('')
  const filterDirection = ref<'all' | 'rx' | 'tx'>('all')

  let unsubscribeFrames: (() => void) | null = null
  let firstBatchLogged = false
  const rateTimestamps: number[] = []

  const currentDriver = computed(() => drivers.value.find((d) => d.id === driverId.value))

  /** 按 ID 列表（逗号/空格分隔，支持 0x）+ 方向过滤 */
  const filteredFrames = computed<CanFrame[]>(() => {
    const idFilter = filterIdText.value
      .split(/[\s,，;；]+/)
      .map((s) => s.trim().replace(/^0[xX]/, '').toLowerCase())
      .filter(Boolean)
      .map((hex) => parseInt(hex, 16))
      .filter((n) => Number.isFinite(n))

    return frames.value.filter((f) => {
      if (filterDirection.value !== 'all' && f.direction !== filterDirection.value) return false
      if (idFilter.length > 0 && !idFilter.includes(f.id)) return false
      return true
    })
  })

  async function init(): Promise<void> {
    if (unsubscribeFrames) return
    try {
      const [driverList, portList] = await Promise.all([
        window.canAPI.listDrivers(),
        window.canAPI.listPorts()
      ])
      drivers.value = driverList
      ports.value = portList
      if (driverList.length > 0) driverId.value = driverList[0].id
      if (portList.length > 0) portPath.value = portList[0].path
    } catch (err) {
      lastError.value = err instanceof Error ? err.message : String(err)
    }
    unsubscribeFrames = window.canAPI.onFrames(ingest)
  }

  async function refreshPorts(): Promise<void> {
    ports.value = await window.canAPI.listPorts()
    if (!portPath.value && ports.value.length > 0) portPath.value = ports.value[0].path
  }

  function buildConnectOptions(): ConnectOptions {
    return {
      driverId: driverId.value,
      path: portPath.value || undefined,
      serialBaud: serialBaud.value,
      canBaud: canBaud.value,
      dataBaud: dataBaud.value,
      fd: fdEnabled.value
    }
  }

  async function connect(): Promise<void> {
    connecting.value = true
    lastError.value = ''
    try {
      await window.canAPI.connect(buildConnectOptions())
      connected.value = true
    } catch (err) {
      lastError.value = err instanceof Error ? err.message : String(err)
      throw err
    } finally {
      connecting.value = false
    }
  }

  async function disconnect(): Promise<void> {
    await window.canAPI.disconnect()
    connected.value = false
  }

  async function send(input: CanFrameInput): Promise<void> {
    await window.canAPI.send(input)
  }

  async function toggleRecording(): Promise<void> {
    if (recording.value) {
      await window.canAPI.stopRecord()
      recording.value = false
      return
    }
    const result = await window.canAPI.startRecord()
    if (result.recording) {
      recording.value = true
      recordPath.value = result.filePath ?? ''
      recordCount.value = 0
    }
  }

  /** 接收主进程 32ms 聚合的帧批次：统计 + 裁剪 + 触发视图更新 */
  function ingest(batch: CanFrame[]): void {
    if (!firstBatchLogged) {
      firstBatchLogged = true
      console.info('[renderer] first frame batch received, size =', batch.length)
    }
    totalReceived.value += batch.length
    if (recording.value) recordCount.value += batch.length

    const now = Date.now()
    for (const f of batch) rateTimestamps.push(f.ts)
    while (rateTimestamps.length > 0 && now - rateTimestamps[0] > 1000) {
      rateTimestamps.shift()
    }
    frameRate.value = rateTimestamps.length

    if (paused.value) return

    const limit = maxFrames.value
    const next = frames.value.concat(batch)
    if (next.length > limit) next.splice(0, next.length - limit)
    frames.value = next
  }

  /** 修改缓存上限：规范化为 1 ~ 硬上限 的整数；调小时立即裁剪最旧帧 */
  function setMaxFrames(value: number | string | null | undefined): void {
    const n = Math.trunc(Number(value))
    if (!Number.isFinite(n) || n < 1) return
    const clamped = Math.min(n, HARD_MAX_FRAMES)
    maxFrames.value = clamped
    if (frames.value.length > clamped) {
      frames.value = frames.value.slice(frames.value.length - clamped)
    }
  }

  function clearFrames(): void {
    frames.value = []
  }

  return {
    // state
    drivers,
    ports,
    driverId,
    portPath,
    serialBaud,
    canBaud,
    dataBaud,
    fdEnabled,
    connected,
    connecting,
    lastError,
    recording,
    recordPath,
    recordCount,
    paused,
    autoscroll,
    maxFrames,
    frames,
    totalReceived,
    frameRate,
    filterIdText,
    filterDirection,
    // getters
    currentDriver,
    filteredFrames,
    // actions
    init,
    refreshPorts,
    connect,
    disconnect,
    send,
    toggleRecording,
    setMaxFrames,
    clearFrames
  }
})
