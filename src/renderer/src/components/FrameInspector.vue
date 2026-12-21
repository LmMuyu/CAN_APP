<script setup lang="ts">
import { computed } from 'vue'
import { useCanStore } from '../stores/can'
import { formatCanId, parseCanId } from '@shared/hex'
import {
  convertFloatRule,
  convertIntRule,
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
 * 数据转换面板（右侧）：
 * 浮点 / 整数各维护一个独立的「多帧跟踪规则」列表。
 * 每条规则跟踪一个 CAN ID，对该 ID 最新帧按自己的区间 / 字节序 / 类型参数实时转换，
 * 结果同时驱动左侧表格的「浮点数」「整数」两列。规则仅保存在内存中。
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

/** 当前缓存中每个 ID 的最新帧：每批帧只扫描一次，所有规则预览共用 */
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

function floatPreview(rule: FloatConversionRule): string | null {
  const frame = ruleFrame(rule)
  return frame ? convertFloatRule(frame, rule) : null
}

function intPreview(rule: IntConversionRule): string | null {
  const frame = ruleFrame(rule)
  return frame ? convertIntRule(frame, rule) : null
}

/** 新增规则时默认跟踪缓存中的最新一帧 ID，没有帧则留空让用户选择 */
function latestIdText(): string {
  const frame = store.frames[store.frames.length - 1]
  return frame ? formatCanId(frame.id, frame.extended) : ''
}

function addFloatRule(): void {
  state.value.floatRules.push(createFloatRule(latestIdText()))
}

function addIntRule(): void {
  state.value.intRules.push(createIntRule(latestIdText()))
}

function removeFloatRule(index: number): void {
  state.value.floatRules.splice(index, 1)
}

function removeIntRule(index: number): void {
  state.value.intRules.splice(index, 1)
}

function clearFloatRules(): void {
  state.value.floatRules = []
}

function clearIntRules(): void {
  state.value.intRules = []
}
</script>

<template>
  <aside class="frame-inspector converter-panel">
    <header class="fi-header">
      <span class="fi-title">数据转换</span>
      <button class="fi-close" title="收起面板" @click="$emit('close')">×</button>
    </header>

    <div class="fi-body conv-body">
      <!-- ============ 浮点转换：独立的多帧跟踪列表 ============ -->
      <section class="conv-section conv-section--float">
        <div class="conv-section-head">
          <span class="conv-section-title">
            <i class="conv-dot conv-dot--float"></i>
            浮点转换
            <span class="conv-count">{{ state.floatRules.length }}</span>
          </span>
          <span class="conv-actions">
            <el-button size="small" text type="primary" @click="addFloatRule">+ 添加跟踪帧</el-button>
            <el-button
              size="small"
              text
              :disabled="state.floatRules.length === 0"
              @click="clearFloatRules"
            >全部清除</el-button>
          </span>
        </div>

        <div v-if="state.floatRules.length === 0" class="conv-empty">
          尚未跟踪浮点数据帧。点击「+ 添加跟踪帧」选择 CAN ID，或直接点击左侧表格中的报文行快速加入。
        </div>

        <article
          v-for="(rule, index) in state.floatRules"
          :key="ruleKey(rule)"
          class="conv-card conv-card--float"
        >
          <div class="conv-rule-head">
            <el-select
              v-model="rule.idText"
              class="conv-id-select"
              size="small"
              filterable
              allow-create
              default-first-option
              placeholder="选择/输入 HEX ID，如 0x123"
            >
              <el-option v-for="opt in idOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
            </el-select>
            <span
              class="conv-preview"
              :class="{ 'is-empty': floatPreview(rule) === null }"
              :title="floatPreview(rule) ?? '等待该 ID 的报文'"
            >
              <span class="mono conv-preview-value">{{ floatPreview(rule) ?? '等待报文' }}</span>
            </span>
            <button class="conv-remove" title="清除该跟踪帧" @click="removeFloatRule(index)">×</button>
          </div>

          <div class="conv-controls">
            <label class="fi-num-field">
              <span class="fi-label">起始</span>
              <el-input-number
                v-model="rule.rangeStart"
                size="small"
                :min="0"
                :max="64"
                :step="1"
                controls-position="right"
                class="fi-num conv-num"
              />
            </label>
            <label class="fi-num-field">
              <span class="fi-label">长度</span>
              <el-input-number
                v-model="rule.rangeLength"
                size="small"
                :min="1"
                :max="64"
                :step="1"
                controls-position="right"
                class="fi-num conv-num"
              />
            </label>
            <el-radio-group v-model="rule.byteOrder" size="small">
              <el-radio-button value="intel">Intel</el-radio-button>
              <el-radio-button value="motorola">Motorola</el-radio-button>
            </el-radio-group>
            <el-radio-group v-model="rule.precision" size="small">
              <el-radio-button value="auto">自动</el-radio-button>
              <el-radio-button value="f32">F32</el-radio-button>
              <el-radio-button value="f64">F64</el-radio-button>
            </el-radio-group>
          </div>
          <div class="conv-hint">自动：区间恰好 4 字节按 Float32、8 字节按 Float64；长度不满足时表格显示 —。</div>
        </article>
      </section>

      <!-- ============ 整数转换：独立的多帧跟踪列表 ============ -->
      <section class="conv-section conv-section--int">
        <div class="conv-section-head">
          <span class="conv-section-title">
            <i class="conv-dot conv-dot--int"></i>
            整数转换
            <span class="conv-count">{{ state.intRules.length }}</span>
          </span>
          <span class="conv-actions">
            <el-button size="small" text type="primary" @click="addIntRule">+ 添加跟踪帧</el-button>
            <el-button
              size="small"
              text
              :disabled="state.intRules.length === 0"
              @click="clearIntRules"
            >全部清除</el-button>
          </span>
        </div>

        <div v-if="state.intRules.length === 0" class="conv-empty">
          尚未跟踪整数数据帧。点击「+ 添加跟踪帧」选择 CAN ID，或直接点击左侧表格中的报文行快速加入。
        </div>

        <article
          v-for="(rule, index) in state.intRules"
          :key="ruleKey(rule)"
          class="conv-card conv-card--int"
        >
          <div class="conv-rule-head">
            <el-select
              v-model="rule.idText"
              class="conv-id-select"
              size="small"
              filterable
              allow-create
              default-first-option
              placeholder="选择/输入 HEX ID，如 0x123"
            >
              <el-option v-for="opt in idOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
            </el-select>
            <span
              class="conv-preview"
              :class="{ 'is-empty': intPreview(rule) === null }"
              :title="intPreview(rule) ?? '等待该 ID 的报文'"
            >
              <span class="mono conv-preview-value">{{ intPreview(rule) ?? '等待报文' }}</span>
            </span>
            <button class="conv-remove" title="清除该跟踪帧" @click="removeIntRule(index)">×</button>
          </div>

          <div class="conv-controls">
            <label class="fi-num-field">
              <span class="fi-label">起始</span>
              <el-input-number
                v-model="rule.rangeStart"
                size="small"
                :min="0"
                :max="64"
                :step="1"
                controls-position="right"
                class="fi-num conv-num"
              />
            </label>
            <label class="fi-num-field">
              <span class="fi-label">长度</span>
              <el-input-number
                v-model="rule.rangeLength"
                size="small"
                :min="1"
                :max="64"
                :step="1"
                controls-position="right"
                class="fi-num conv-num"
              />
            </label>
            <el-radio-group v-model="rule.byteOrder" size="small">
              <el-radio-button value="intel">Intel</el-radio-button>
              <el-radio-button value="motorola">Motorola</el-radio-button>
            </el-radio-group>
            <el-radio-group v-model="rule.sign" size="small">
              <el-radio-button value="unsigned">无符号</el-radio-button>
              <el-radio-button value="signed">有符号</el-radio-button>
            </el-radio-group>
          </div>
          <div class="conv-hint">支持 1~8 字节整数；有符号按二补码解释。与浮点规则各自独立，可同时跟踪不同 ID。</div>
        </article>
      </section>
    </div>
  </aside>
</template>
