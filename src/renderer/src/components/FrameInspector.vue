<script setup lang="ts">
import { computed, reactive } from 'vue'
import { useCanStore } from '../stores/can'
import { formatCanId, parseCanId } from '@shared/hex'
import { convertRule, createTrackedRule } from '@shared/convert'
import type { ConverterState, TrackedConversionRule } from '@shared/convert'
import type { CanFrame } from '@shared/can'

/**
 * 数据转换面板（右侧）：
 * 一个「跟踪数据帧」卡片列表。添加跟踪帧后，在卡片内选择转换为浮点或整数；
 * 直接在卡片展示的最新报文字节条上两步点选转换区间——第一次点击确定起始字节、
 * 第二次点击确定结束字节（自动归一为连续区间）。转换结果实时显示在卡片上，
 * 同时驱动左侧表格的「浮点数」「整数」两列。规则仅保存在内存中。
 */
const state = defineModel<ConverterState>({ required: true })
defineEmits<{ close: [] }>()

const store = useCanStore()

/** 规则对象 → 稳定 v-for key（删除中间规则时不复用错组件状态） */
const ruleKeys = new WeakMap<object, number>()
let ruleSeq = 0
function ruleKey(rule: object): number {
  let key = ruleKeys.get(rule)
  if (key === undefined) {
    ruleSeq += 1
    key = ruleSeq
    ruleKeys.set(rule, key)
  }
  return key
}

/** ID 下拉选项：汇总当前缓存中出现过的 ID，按数值排序 */
const idOptions = computed(() => {
  const map = new Map<number, boolean>()
  for (const frame of store.frames) {
    if (!map.has(frame.id)) map.set(frame.id, frame.extended)
  }
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([id, extended]) => ({ value: formatCanId(id, extended), label: formatCanId(id, extended) }))
})

/** 当前缓存中每个 ID 的最新帧：每批帧只扫描一次，所有卡片共用 */
const latestFrameById = computed(() => {
  const map = new Map<number, CanFrame>()
  for (const frame of store.frames) map.set(frame.id, frame)
  return map
})

function parseRuleId(text: string): number | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    return parseCanId(trimmed, true)
  } catch {
    return null
  }
}

/** 规则目标 ID 的最新一帧；ID 非法或尚未收到时返回 null */
function ruleFrame(rule: { idText: string }): CanFrame | null {
  const id = parseRuleId(rule.idText)
  if (id === null) return null
  return latestFrameById.value.get(id) ?? null
}

/** 卡片字节条要渲染的最新帧字节；暂无报文时为空数组 */
function ruleBytes(rule: TrackedConversionRule): number[] {
  return ruleFrame(rule)?.data ?? []
}

/** 卡片上的实时转换结果；尚未收到该 ID 报文时返回 null（区间无法转换时转换器返回 —） */
function resultText(rule: TrackedConversionRule): string | null {
  const frame = ruleFrame(rule)
  return frame ? convertRule(frame, rule) : null
}

/** 新增规则时默认跟踪缓存中的最新一帧 ID，没有帧则留空让用户选择 */
function latestIdText(): string {
  const frame = store.frames[store.frames.length - 1]
  return frame ? formatCanId(frame.id, frame.extended) : ''
}

function addRule(): void {
  state.value.rules.push(createTrackedRule(latestIdText(), 'float'))
}

function removeRule(index: number): void {
  const rule = state.value.rules[index]
  if (rule) pickStartMap.delete(ruleKey(rule))
  state.value.rules.splice(index, 1)
}

function clearRules(): void {
  pickStartMap.clear()
  state.value.rules = []
}

// ---- 字节区间两步点选：第一次点起始，第二次点结束 ----
/**
 * 每张卡片第一次点击后暂存的起始字节下标（key 为 ruleKey）：
 * 无记录 = 等待第一次点击；有值 = 已选起始、等待第二次点击结束字节。
 * 删除卡片 / 清空列表 / 切换 ID 时同步清理，避免残留越界下标。
 */
const pickStartMap = reactive(new Map<number, number>())

function armedStart(rule: TrackedConversionRule): number | undefined {
  return pickStartMap.get(ruleKey(rule))
}

/** 点击字节：第一次记录起始；第二次以两点最小/最大值提交连续闭区间并换算长度 */
function onByteClick(rule: TrackedConversionRule, index: number): void {
  const key = ruleKey(rule)
  const start = pickStartMap.get(key)
  if (start === undefined) {
    pickStartMap.set(key, index)
    return
  }
  const lo = Math.min(start, index)
  const hi = Math.max(start, index)
  rule.rangeStart = lo
  rule.rangeLength = hi - lo + 1
  pickStartMap.delete(key)
}

/** 取消尚未完成的第二次点选，回到等待第一次点击的状态 */
function cancelPick(rule: TrackedConversionRule): void {
  pickStartMap.delete(ruleKey(rule))
}

/** 切换跟踪 ID 后旧暂存起点可能不适用于新帧，直接取消本次点选 */
function onIdChange(rule: TrackedConversionRule): void {
  cancelPick(rule)
}

/** 当前已提交区间的末端下标（含），用于字节高亮 */
function rangeEnd(rule: TrackedConversionRule): number {
  return rule.rangeStart + rule.rangeLength - 1
}

/** 字节按钮的悬停说明，随点选步骤变化 */
function byteTitle(rule: TrackedConversionRule, index: number): string {
  const bytes = ruleBytes(rule)
  const b = bytes[index]
  const hex = b === undefined ? '' : `0x${b.toString(16).toUpperCase().padStart(2, '0')}`
  const armed = armedStart(rule)
  if (armed === undefined) return `字节 ${index}（${hex}）：点击设为区间起始`
  if (armed === index) return `字节 ${index}：再次点击提交单字节区间，或点击其他字节作为区间结束`
  return `字节 ${index}（${hex}）：点击设为区间结束`
}
</script>

<template>
  <aside class="frame-inspector converter-panel">
    <header class="fi-header">
      <span class="fi-title">数据转换</span>
      <button class="fi-close" title="收起面板" @click="$emit('close')">×</button>
    </header>

    <div class="fi-body conv-body">
      <!-- ============ 跟踪数据帧卡片列表（浮点 / 整数在卡片内选择） ============ -->
      <section class="conv-section">
        <div class="conv-section-head">
          <span class="conv-section-title conv-section-title--track">
            跟踪数据帧
            <span class="conv-count">{{ state.rules.length }}</span>
          </span>
          <span class="conv-actions">
            <el-button size="small" text type="primary" @click="addRule">+ 添加跟踪帧</el-button>
            <el-button size="small" text :disabled="state.rules.length === 0" @click="clearRules">
              全部清除
            </el-button>
          </span>
        </div>

        <div v-if="state.rules.length === 0" class="conv-empty">
          尚未跟踪数据帧。点击「+ 添加跟踪帧」选择 CAN ID，或直接点击左侧表格中的报文行快速加入；
          添加后在卡片内选择转换为浮点或整数，并在字节条上点选转换区间。
        </div>

        <article
          v-for="(rule, index) in state.rules"
          :key="ruleKey(rule)"
          class="conv-card"
          :class="rule.kind === 'float' ? 'conv-card--float' : 'conv-card--int'"
        >
          <!-- 卡片头：跟踪 ID 选择 + 移除卡片 -->
          <div class="conv-rule-head">
            <el-select
              v-model="rule.idText"
              class="conv-id-select"
              size="small"
              filterable
              allow-create
              default-first-option
              placeholder="选择/输入 HEX ID，如 0x123"
              @change="onIdChange(rule)"
            >
              <el-option v-for="opt in idOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
            </el-select>
            <button class="conv-remove" title="清除该跟踪帧" @click="removeRule(index)">×</button>
          </div>

          <!-- 转换结果：实时显示在卡片上 -->
          <div
            class="conv-result"
            :class="rule.kind === 'float' ? 'conv-result--float' : 'conv-result--int'"
          >
            <span class="conv-result-label">
              <i
                class="conv-dot"
                :class="rule.kind === 'float' ? 'conv-dot--float' : 'conv-dot--int'"
              ></i>
              转换结果
            </span>
            <span
              class="conv-result-value mono"
              :class="{ 'is-waiting': resultText(rule) === null }"
              :title="resultText(rule) ?? '等待该 ID 的报文'"
            >{{ resultText(rule) ?? '等待报文' }}</span>
          </div>

          <!-- 字节条：两步点选转换区间（第一次起始，第二次结束） -->
          <div v-if="ruleBytes(rule).length > 0" class="conv-bytes">
            <button
              v-for="(b, i) in ruleBytes(rule)"
              :key="i"
              type="button"
              class="conv-byte mono"
              :class="{
                'is-in-range': i >= rule.rangeStart && i <= rangeEnd(rule),
                'is-range-start': i === rule.rangeStart,
                'is-range-end': i === rangeEnd(rule),
                'is-armed-start': armedStart(rule) === i
              }"
              :title="byteTitle(rule, i)"
              @click="onByteClick(rule, i)"
            >
              <span class="conv-byte-index">{{ i }}</span>
              <span class="conv-byte-value">{{ b.toString(16).toUpperCase().padStart(2, '0') }}</span>
            </button>
          </div>
          <div v-else class="conv-bytes conv-bytes--waiting">
            等待 ID {{ rule.idText.trim() || '…' }} 的报文到达，到达后在此点击字节选择转换区间。
          </div>

          <!-- 点选步骤提示 + 当前已提交区间摘要 -->
          <div class="conv-range-line">
            <template v-if="armedStart(rule) !== undefined">
              <span class="conv-pick-step is-armed">
                第 2 步：点击结束字节（已选起始 B{{ armedStart(rule) }}）
              </span>
              <button type="button" class="conv-pick-cancel" @click="cancelPick(rule)">取消</button>
            </template>
            <template v-else>
              <span class="conv-pick-step">两步点选：第 1 次点击起始字节，第 2 次点击结束字节</span>
              <span class="conv-range-summary mono">
                B{{ rule.rangeStart }} ~ B{{ rangeEnd(rule) }} · {{ rule.rangeLength }} 字节
              </span>
            </template>
          </div>

          <!-- 转换类型（浮点 / 整数）与类型参数、字节序 -->
          <div class="conv-controls">
            <el-radio-group v-model="rule.kind" size="small">
              <el-radio-button value="float">转浮点</el-radio-button>
              <el-radio-button value="int">转整数</el-radio-button>
            </el-radio-group>
            <el-radio-group v-model="rule.byteOrder" size="small">
              <el-radio-button value="intel">Intel</el-radio-button>
              <el-radio-button value="motorola">Motorola</el-radio-button>
            </el-radio-group>
            <el-radio-group v-if="rule.kind === 'float'" v-model="rule.precision" size="small">
              <el-radio-button value="auto">自动</el-radio-button>
              <el-radio-button value="f32">F32</el-radio-button>
              <el-radio-button value="f64">F64</el-radio-button>
            </el-radio-group>
            <el-radio-group v-else v-model="rule.sign" size="small">
              <el-radio-button value="unsigned">无符号</el-radio-button>
              <el-radio-button value="signed">有符号</el-radio-button>
            </el-radio-group>
          </div>

          <div class="conv-hint">
            <template v-if="rule.kind === 'float'">
              自动：区间恰好 4 字节按 Float32、8 字节按 Float64；长度不满足时结果显示 —。
            </template>
            <template v-else>支持 1~8 字节整数；有符号按二补码解释。</template>
          </div>
        </article>
      </section>
    </div>
  </aside>
</template>
