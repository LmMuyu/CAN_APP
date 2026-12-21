<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useCanStore } from '../stores/can'
import FrameInspector from './FrameInspector.vue'
import { bytesToHex, formatCanId, parseCanId } from '@shared/hex'
import {
  convertFloatRule,
  convertIntRule,
  createDefaultConverterState,
  createFloatRule,
  createIntRule
} from '@shared/convert'
import type {
  ConverterState,
  FloatConversionRule,
  IntConversionRule
} from '@shared/convert'
import type { CanFrame } from '@shared/can'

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

// ---- 数据转换面板（默认展开；浮点 / 整数各维护独立的多帧跟踪规则列表）----
const inspectorVisible = ref(true)
const converterState = ref<ConverterState>(createDefaultConverterState())
/** 最近点击的表格行，仅用于行高亮反馈 */
const selectedFrame = ref<CanFrame | null>(null)

type AnyRule = FloatConversionRule | IntConversionRule

/** 规则 ID（HEX）→ 规则 的索引：规则增删 / ID 改动时重建，表格行按帧 ID O(1) 命中 */
const floatRuleMap = computed(() => buildRuleMap(converterState.value.floatRules))
const intRuleMap = computed(() => buildRuleMap(converterState.value.intRules))

function buildRuleMap(rules: AnyRule[]): Map<number, AnyRule> {
  const map = new Map<number, AnyRule>()
  for (const rule of rules) {
    const text = rule.idText.trim()
    if (!text) continue
    try {
      map.set(parseCanId(text, true), rule)
    } catch {
      // 非法 HEX（如输入到一半）时该规则暂不生效，静默忽略
    }
  }
  return map
}

function hasRuleForId(rules: AnyRule[], id: number): boolean {
  for (const rule of rules) {
    try {
      if (parseCanId(rule.idText, true) === id) return true
    } catch {
      // 跳过非法 HEX 规则
    }
  }
  return false
}

/** 规则任何深层改动都会 bump 版本，使行转换缓存失效 */
const columnVersion = ref(0)
watch(converterState, () => {
  columnVersion.value += 1
}, { deep: true })

/**
 * 行转换结果按帧对象缓存：接收批次只产生新帧对象、旧帧引用不变，
 * 因此规则未改动时每批只需转换新到达的帧，可见行重渲染直接命中缓存。
 */
const columnCache = new WeakMap<CanFrame, { version: number; result: { float: string; int: string } }>()

/** 表格两列的行级转换：按帧 ID 分别命中浮点 / 整数规则，两套规则互不干扰 */
function rowColumns(frame: CanFrame): { float: string; int: string } {
  const cached = columnCache.get(frame)
  if (cached && cached.version === columnVersion.value) return cached.result

  const floatRule = floatRuleMap.value.get(frame.id) as FloatConversionRule | undefined
  const intRule = intRuleMap.value.get(frame.id) as IntConversionRule | undefined
  const result = {
    float: floatRule ? convertFloatRule(frame, floatRule) : '',
    int: intRule ? convertIntRule(frame, intRule) : ''
  }
  columnCache.set(frame, { version: columnVersion.value, result })
  return result
}

/** 工具栏按钮：显示 / 收起数据转换面板（面板默认展开） */
function toggleInspector(): void {
  inspectorVisible.value = !inspectorVisible.value
}

/**
 * 点击数据行：把该帧 ID 快速加入浮点与整数跟踪列表（同一 ID 不重复添加）。
 * 加入后两类规则各自独立调整区间 / 字节序 / 参数；只新增跟踪，不删除任何已接收帧。
 */
function onRowClick(frame: CanFrame): void {
  selectedFrame.value = frame
  const idText = formatCanId(frame.id, frame.extended)
  if (!hasRuleForId(converterState.value.floatRules, frame.id)) {
    converterState.value.floatRules.push(createFloatRule(idText))
  }
  if (!hasRuleForId(converterState.value.intRules, frame.id)) {
    converterState.value.intRules.push(createIntRule(idText))
  }
}

function isRowSelected(frame: CanFrame): boolean {
  return selectedFrame.value === frame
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
        <button
          type="button"
          class="flag-toggle flag-toggle--blue"
          :class="{ 'is-active': inspectorVisible }"
          :aria-pressed="inspectorVisible"
          title="显示/收起数据转换面板：为一个或多个 CAN ID 分别配置浮点、整数跟踪规则"
          @click="toggleInspector"
        >
          数据转换
        </button>
        <el-button size="small" @click="store.clearFrames()">清空视图</el-button>
      </div>
    </div>

    <div class="monitor-body">
      <div class="table-column">
        <div class="grid-row grid-head">
          <span>#</span>
          <span>时间</span>
          <span>方向</span>
          <span>CAN ID</span>
          <span>类型</span>
          <span>DLC</span>
          <span>数据 (HEX)</span>
          <span>浮点数</span>
          <span>整数</span>
        </div>

        <div ref="viewport" class="grid-viewport" @scroll.passive="onScroll">
          <div :style="{ height: `${topPadding}px` }"></div>

          <div
            v-for="(frame, i) in visibleRows"
            :key="startIndex + i"
            class="grid-row data-row"
            :class="[frame.direction, { 'is-selected': isRowSelected(frame) }]"
            :style="{ height: `${ROW_HEIGHT}px` }"
            :title="'点击把该帧 ID 加入数据转换跟踪（浮点 + 整数各一条规则）'"
            @click="onRowClick(frame)"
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
            <span class="mono cell-float">{{ rowColumns(frame).float }}</span>
            <span class="mono cell-int" :title="rowColumns(frame).int">{{ rowColumns(frame).int }}</span>
          </div>
          <div :style="{ height: `${bottomPadding}px` }"></div>

          <div v-if="total === 0" class="empty-hint">暂无报文 — 先在左上角选择「虚拟设备」体验完整链路，或连接真实 CAN 适配器</div>
        </div>
      </div>

      <FrameInspector
        v-if="inspectorVisible"
        v-model="converterState"
        @close="inspectorVisible = false"
      />
    </div>
  </section>
</template>
