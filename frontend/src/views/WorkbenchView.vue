<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div v-if="releaseMode" class="release-bar" data-testid="release-bar">
      <div class="release-info">
        <strong>发布演练（v{{ archiveVersion }} 版本化本机档）</strong>
        <span v-if="handoff" data-testid="handoff-status">
          回退交接：{{ handoffText }}（编号 {{ handoff.id }}）
        </span>
        <span v-else>暂无回退交接，当前由新版办理</span>
        <span v-if="sampleOnly" class="warn" data-testid="sample-only-warning">当前仅有示例数据</span>
      </div>
      <div class="page-actions">
        <button class="btn" data-testid="request-rollback" type="button" @click="onRequestRollback">
          发出回退请求
        </button>
        <button class="btn" data-testid="prepare-rollback" type="button" @click="onPrepareRollback">
          完成兼容准备
        </button>
        <button class="btn" data-testid="interrupt-rollback" type="button" @click="onInterruptRollback">
          中断兼容准备
        </button>
        <button class="btn" data-testid="complete-rollback" type="button" @click="onCompleteRollback">
          交给旧版接办
        </button>
      </div>
    </div>

    <div v-if="meta.key === 'adjustment'" class="ledger-panel" data-testid="adjustment-ledger">
      <h3>平差台账（确认即同步）</h3>
      <p v-if="!ledger.length" class="empty-state">台账暂无已确认平差记录</p>
      <table v-else class="data-table">
        <thead>
          <tr><th>登记编号</th><th>计算方案</th><th>状态</th><th>确认时间</th></tr>
        </thead>
        <tbody>
          <tr v-for="item in ledger" :key="item.登记编号" :data-testid="`ledger-${item.登记编号}`">
            <td>{{ item.登记编号 }}</td>
            <td>{{ item.计算方案 }}</td>
            <td>{{ item.status }}</td>
            <td>{{ item.confirmedAt }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text" data-testid="page-error">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'

import {
  archiveHasBusinessData,
  completeRollback,
  createEntry,
  downloadEntries,
  getAdjustmentLedger,
  getArchiveInfo,
  getHandoffState,
  interruptRollback,
  listEntries,
  moduleMeta,
  prepareRollback,
  requestRollback,
  runAction as applyAction,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import type { HandoffState, LedgerEntry } from '@/data/archive'

const props = defineProps<{ moduleKey: string }>()
const route = useRoute()
const meta = moduleMeta(props.moduleKey)
const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})
const ledger = ref<LedgerEntry[]>([])
const handoff = ref<HandoffState | undefined>(undefined)
const releaseMode = route.query.release === '1'
const archiveVersion = getArchiveInfo().version
const sampleOnly = ref(false)

const HANDOFF_TEXT: Record<string, string> = {
  requested: '已请求，兼容准备未完成（仍由新版办理）',
  interrupted: '兼容准备被中断（仍由新版办理，可接着办）',
  prepared: '兼容准备完成（旧版可接办）',
  completed: '已交给旧版接办',
}
const handoffText = computed(() => (handoff.value ? (HANDOFF_TEXT[handoff.value.status] ?? handoff.value.status) : ''))

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function refreshHandoff() {
  handoff.value = getHandoffState()
  sampleOnly.value = !archiveHasBusinessData()
}

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

async function onRequestRollback() {
  errorMessage.value = requestRollback().message
  refreshHandoff()
}

async function onPrepareRollback() {
  errorMessage.value = prepareRollback().message
  refreshHandoff()
}

async function onInterruptRollback() {
  errorMessage.value = interruptRollback().message
  refreshHandoff()
}

async function onCompleteRollback() {
  errorMessage.value = completeRollback().message
  refreshHandoff()
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    if (meta.key === 'adjustment') {
      ledger.value = getAdjustmentLedger()
    }
    refreshHandoff()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>
