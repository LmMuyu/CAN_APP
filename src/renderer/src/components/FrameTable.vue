<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCanStore } from '../stores/can'
import { bytesToHex, formatCanId } from '@shared/hex'

/**
 * 报文监控表：自研定高虚拟滚动。
 * 只渲染可视区 + overscan 行，即使保留大量缓存帧、每秒数千帧也不会创建海量 DOM。
 */
const ROW_HEIGHT = 26
const OVERSCAN = 8

const store = useCanStore()

/** 缓存上限双向代理：输入完成/步进时统一走 store 的规范化与即时裁剪 */
const maxFramesModel = computed<number | undefined>({
  get: () => store.maxFrames,
  set: (value) => store.setMaxFrames(value)
})
const viewport = ref<HTMLElement | null>(null)
const scrollTop = ref(0)
const viewportHeight = ref(600)
let resizeObserver: ResizeObserver | null = null

const rows = computed(() => store.filteredFrames)
const total = computed(() => rows.value.length)

const startIndex = computed(() => Math.max(0, Math.floor(scrollTop.value / ROW_HEIGHT) - OVERSCAN))
const visibleCount = computed(() => Math.ceil(viewportHeight.value / ROW_HEIGHT) + OVERSCAN * 2)
const endIndex = computed(() => Math.min(total.value, startIndex.value + visibleCount.value))
const visibleRows = computed(() => rows.value.slice(startIndex.value, endIndex.value))
const topPadding = computed(() => startIndex.value * ROW_HEIGHT)
const bottomPadding = computed(() => Math.max(0, (total.value - endIndex.value) * ROW_HEIGHT))

function onScroll(event: Event): void {
  scrollTop.value = (event.target as HTMLElement).scrollTop
}

function timeText(ts: number): string {
  const d = new Date(ts)
  const p = (n: number, len = 2) => String(n).padStart(len, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`
}

// 新帧到达且处于自动滚动时贴底
watch(
  () => rows.value.length,
  async () => {
    if (!store.autoscroll || store.paused) return
    await nextTick()
    const el = viewport.value
    if (el) el.scrollTop = el.scrollHeight
  }
)

onMounted(() => {
  const el = viewport.value
  if (!el) return
  viewportHeight.value = el.clientHeight
  resizeObserver = new ResizeObserver(() => {
    if (viewport.value) viewportHeight.value = viewport.value.clientHeight
  })
  resizeObserver.observe(el)
})

onBeforeUnmount(() => resizeObserver?.disconnect())
</script>

<template>
  <section class="frame-panel card">
    <div class="panel-toolbar">
      <div class="toolbar-left">
        <el-input
          v-model="store.filterIdText"
          size="small"
          clearable
          placeholder="按 ID 过滤，如 123, 0x18FF"
          style="width: 230px"
        />
        <el-radio-group v-model="store.filterDirection" size="small">
          <el-radio-button value="all">全部</el-radio-button>
          <el-radio-button value="rx">接收 RX</el-radio-button>
          <el-radio-button value="tx">发送 TX</el-radio-button>
        </el-radio-group>
        <el-tag size="small" type="info" effect="plain">
          显示 {{ store.filteredFrames.length }} / 缓存 {{ store.frames.length }}
        </el-tag>
        <el-tag v-if="store.paused" size="small" type="warning">刷新已暂停（记录不受影响）</el-tag>
      </div>
      <div class="toolbar-right">
        <label class="cache-limit" title="接收缓存最多保留的帧数，超出后自动丢弃最旧的帧；CSV 记录不受此上限影响">
          <span class="cache-limit-label">最大缓存：</span>
          <el-input-number
            v-model="maxFramesModel"
            size="small"
            :min="1"
            :max="200000"
            :step="100"
            :step-strictly="false"
            controls-position="right"
            class="cache-limit-input"
          />
          <span class="cache-limit-unit"> 条</span>
        </label>
        <button
          type="button"
          class="flag-toggle flag-toggle--blue"
          :class="{ 'is-active': store.paused }"
          :aria-pressed="store.paused"
          title="暂停/恢复列表刷新（CSV 记录不受影响）"
          @click="store.paused = !store.paused"
        >
          暂停刷新
        </button>
        <button
          type="button"
          class="flag-toggle flag-toggle--blue"
          :class="{ 'is-active': store.autoscroll }"
          :aria-pressed="store.autoscroll"
          title="新帧到达时自动滚动到底部"
          @click="store.autoscroll = !store.autoscroll"
        >
          自动滚动
        </button>
        <el-button size="small" @click="store.clearFrames()">清空视图</el-button>
      </div>
    </div>

    <div class="grid-row grid-head">
      <span>#</span>
      <span>时间</span>
      <span>方向</span>
      <span>CAN ID</span>
      <span>类型</span>
      <span>DLC</span>
      <span>数据 (HEX)</span>
    </div>

    <div ref="viewport" class="grid-viewport" @scroll.passive="onScroll">
      <div :style="{ height: `${topPadding}px` }"></div>

      <div
        v-for="(frame, i) in visibleRows"
        :key="startIndex + i"
        class="grid-row data-row"
        :class="frame.direction"
        :style="{ height: `${ROW_HEIGHT}px` }"
      >
        <span class="cell-index">{{ startIndex + i + 1 }}</span>
        <span class="cell-time mono">{{ timeText(frame.ts) }}</span>
        <span class="cell-dir">
          <el-tag
            size="small"
            :type="frame.direction === 'rx' ? 'success' : 'warning'"
            effect="dark"
            class="dir-tag"
          >
            {{ frame.direction.toUpperCase() }}
          </el-tag>
        </span>
        <span class="mono cell-id">{{ formatCanId(frame.id, frame.extended) }}</span>
        <span class="cell-type">
           <el-tag size="small" :type="frame.fd ? 'danger' : 'info'" effect="plain" disable-transitions>
            {{ frame.fd ? 'CAN FD' : 'CAN' }}{{ frame.extended ? ' EXT' : ' STD' }}
          </el-tag>
          <el-tag
            v-if="frame.brs"
            size="small"
            type="danger"
            effect="plain"
            class="brs-tag"
            disable-transitions
          >
            BRS
          </el-tag>
        </span>
        <span class="mono cell-dlc">{{ frame.dlc }}</span>
        <span class="mono cell-data" :title="bytesToHex(frame.data)">{{ bytesToHex(frame.data) }}</span>
      </div>
      <div :style="{ height: `${bottomPadding}px` }"></div>

      <div v-if="total === 0" class="empty-hint">暂无报文 — 先在左上角选择「虚拟设备」体验完整链路，或连接真实 CAN 适配器</div>
    </div>
  </section>
</template>
