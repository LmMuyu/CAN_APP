import { computed, ref, shallowRef, watch } from 'vue'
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
/**
 * 渲染端连接看门狗：主进程已对串口 open/write/close 做超时兜底（最坏约 16s），
 * 这里再留一层 20s 保险，任何 IPC 异常悬挂都不能让连接按钮永久转圈。
 */
const CONNECT_WATCHDOG_MS = 20_000

/** 发送历史：仅保存在本机渲染进程 localStorage，不经过主进程或 CSV */
const DEFAULT_HISTORY_LIMIT = 20
const HARD_MAX_HISTORY = 500
const HISTORY_STORAGE_KEY = 'can-studio:send-history:v1'
const HISTORY_LIMIT_STORAGE_KEY = 'can-studio:send-history-limit:v1'

export interface SendHistoryContext {
  inputMode: 'hex' | 'text'
  /** 文本模式的原始输入，便于再次回填；HEX 模式可省略 */
  text?: string
}

export interface SendHistoryEntry extends SendHistoryContext {
  /** 本地生成的稳定标识；列表重排或裁剪时不复用数组下标 */
  id: string
  input: CanFrameInput
  sentAt: number
}

function normalizeHistoryLimit(value: unknown): number {
  const n = Math.trunc(Number(value))
  if (!Number.isFinite(n) || n < 1) return DEFAULT_HISTORY_LIMIT
  return Math.min(n, HARD_MAX_HISTORY)
}

function loadHistoryLimit(): number {
  try {
    const raw = localStorage.getItem(HISTORY_LIMIT_STORAGE_KEY)
    return raw === null ? DEFAULT_HISTORY_LIMIT : normalizeHistoryLimit(raw)
  } catch {
    return DEFAULT_HISTORY_LIMIT
  }
}

function isHistoryEntry(value: unknown): value is SendHistoryEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<SendHistoryEntry>
  const input = entry.input
  return (
    typeof entry.id === 'string' &&
    typeof entry.sentAt === 'number' &&
    (entry.inputMode === 'hex' || entry.inputMode === 'text') &&
    !!input &&
    typeof input.id === 'number' &&
    Number.isFinite(input.id) &&
    typeof input.extended === 'boolean' &&
    typeof input.fd === 'boolean' &&
    Array.isArray(input.data) &&
    input.data.length <= 64 &&
    input.data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255) &&
    (input.brs === undefined || typeof input.brs === 'boolean') &&
    (entry.inputMode !== 'text' || typeof entry.text === 'string')
  )
}

function loadSendHistory(limit: number): SendHistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(isHistoryEntry)
      .sort((a, b) => b.sentAt - a.sentAt)
      .slice(0, limit)
  } catch {
    return []
  }
}

function persistLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // 隐私模式、存储空间不足等情况下仍允许本次运行使用历史，只是无法持久化
  }
}

/** 把底层串口/IPC 错误翻译成可操作的中文提示 */
function toFriendlyConnectError(err: unknown, portPath?: string): string {
  const raw = err instanceof Error ? err.message : String(err)
  const port = portPath || '所选串口'
  if (/Access denied|EACCES|EBUSY|EPERM|sharing violation|being used by another process|拒绝访问|占用/i.test(raw)) {
    return `串口 ${port} 被占用或无访问权限`
  }
  if (/ENOENT|does not exist|cannot find|找不到|不存在/i.test(raw)) {
    return `串口 ${port} 不存在或已被拔出，请重新选择串口。原始错误：${raw}`
  }
  if (/超时|timeout/i.test(raw)) {
    return raw
  }
  return raw
}

/**
 * 环形缓存裁剪：超出上限时优先丢弃最旧的 RX 帧，尽量保留用户主动发送的 TX 帧。
 * TX 仅来自手动发送、频率很低；若与高速 RX 按同一时间序淘汰，发送后切到「发送 TX」
 * 过滤时帧往往已被挤出缓存，表格会误显示“暂无报文”。CSV 全量记录不受此缓存上限影响。
 */
function trimFrames(list: CanFrame[], limit: number): CanFrame[] {
  if (list.length <= limit) return list
  const overflow = list.length - limit
  const kept: CanFrame[] = []
  let removedRx = 0
  for (const frame of list) {
    if (frame.direction === 'rx' && removedRx < overflow) {
      removedRx += 1
      continue
    }
    kept.push(frame)
  }
  // RX 数量不足（缓存中 TX 占比极高）时，再从最旧处补足到上限
  if (kept.length > limit) kept.splice(0, kept.length - limit)
  return kept
}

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

  // ---- 发送历史（最新在前；limit 与列表分别持久化）----
  const historyLimit = ref(loadHistoryLimit())
  const sendHistory = ref<SendHistoryEntry[]>(loadSendHistory(historyLimit.value))

  watch(
    sendHistory,
    (list) => persistLocal(HISTORY_STORAGE_KEY, JSON.stringify(list)),
    { deep: true }
  )
  watch(historyLimit, (limit) => persistLocal(HISTORY_LIMIT_STORAGE_KEY, String(limit)))

  // ---- 过滤 ----
  const filterIdText = ref('')
  const filterDirection = ref<'all' | 'rx' | 'tx'>('all')

  let unsubscribeFrames: (() => void) | null = null
  let firstBatchLogged = false
  let connectInFlight: Promise<void> | null = null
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

  function connect(): Promise<void> {
    // 并发去重：开发模式自动连接、手动点击与 HMR 重入共享同一次进行中的连接
    if (connectInFlight) return connectInFlight
    connectInFlight = performConnect().finally(() => {
      connectInFlight = null
    })
    return connectInFlight
  }

  async function performConnect(): Promise<void> {
    connecting.value = true
    lastError.value = ''

    let watchdog: ReturnType<typeof setTimeout> | undefined
    const watchdogPromise = new Promise<never>((_resolve, reject) => {
      watchdog = setTimeout(() => {
        reject(
          new Error(
            `连接超过 ${CONNECT_WATCHDOG_MS / 1000} 秒未响应，已自动停止等待。请检查串口是否被占用、设备驱动是否卡死，或重新插拔设备后重试`
          )
        )
      }, CONNECT_WATCHDOG_MS)
    })

    try {
      await Promise.race([window.canAPI.connect(buildConnectOptions()), watchdogPromise])
      connected.value = true
    } catch (err) {
      const message = toFriendlyConnectError(err, portPath.value)
      lastError.value = message
      throw new Error(message)
    } finally {
      if (watchdog) clearTimeout(watchdog)
      connecting.value = false
    }
  }

  async function disconnect(): Promise<void> {
    try {
      await window.canAPI.disconnect()
    } finally {
      // 即使断开 IPC 异常，渲染端连接状态也必须复位，避免界面与按钮状态卡死
      connected.value = false
    }
  }

  async function send(input: CanFrameInput, context?: SendHistoryContext): Promise<void> {
    await window.canAPI.send(input)

    // 仅记录真正发送成功的帧，并复制 data，避免后续表单修改影响历史快照
    const entry: SendHistoryEntry = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
      input: { ...input, data: [...input.data] },
      inputMode: context?.inputMode ?? 'hex',
      text: context?.text,
      sentAt: Date.now()
    }
    sendHistory.value = [entry, ...sendHistory.value].slice(0, historyLimit.value)
  }

  /** 调整历史条数上限；调小后立即丢弃最旧的记录 */
  function setHistoryLimit(value: number | string | null | undefined): void {
    const n = Math.trunc(Number(value))
    if (!Number.isFinite(n) || n < 1) return
    historyLimit.value = Math.min(n, HARD_MAX_HISTORY)
    if (sendHistory.value.length > historyLimit.value) {
      sendHistory.value = sendHistory.value.slice(0, historyLimit.value)
    }
  }

  /** 按稳定 ID 删除单条历史；响应式列表变更后由 watcher 同步 localStorage */
  function removeSendHistory(id: string): void {
    if (!id) return
    sendHistory.value = sendHistory.value.filter((entry) => entry.id !== id)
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

    frames.value = trimFrames(frames.value.concat(batch), maxFrames.value)
  }

  /** 修改缓存上限：规范化为 1 ~ 硬上限 的整数；调小时立即裁剪最旧帧 */
  function setMaxFrames(value: number | string | null | undefined): void {
    const n = Math.trunc(Number(value))
    if (!Number.isFinite(n) || n < 1) return
    const clamped = Math.min(n, HARD_MAX_FRAMES)
    maxFrames.value = clamped
    if (frames.value.length > clamped) {
      frames.value = trimFrames(frames.value, clamped)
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
    historyLimit,
    sendHistory,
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
    setHistoryLimit,
    removeSendHistory,
    toggleRecording,
    setMaxFrames,
    clearFrames
  }
})
