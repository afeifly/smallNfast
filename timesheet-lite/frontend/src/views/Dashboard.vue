<template>
  <div class="dashboard">
    <el-container>
      <el-main>
        <el-row :gutter="20">
          <!-- Activity Feed -->
          <el-col :span="12" :xs="24">
            <el-card class="dashboard-card">
              <template #header>
                <div class="card-header">
                  <h3>Activity Feed</h3>
                  <el-button link type="primary" @click="fetchLogs">Refresh</el-button>
                </div>
              </template>
              
              <div class="activity-feed-container">
                <div v-if="loading" class="loading">
                  <el-skeleton :rows="5" animated />
                </div>
                
                <el-timeline v-else>
                  <el-timeline-item
                    v-for="(log, index) in logs"
                    :key="index"
                    :timestamp="formatDate(log.timestamp)"
                    :type="getLogType(log.action)"
                    :size="log.action.includes('ASSIGN') ? 'large' : 'normal'"
                  >
                    <h4>{{ formatAction(log.action) }} <small class="text-gray">by {{ log.username }}</small></h4>
                    <p>{{ log.details }}</p>
                  </el-timeline-item>
                </el-timeline>
                
                <el-empty v-if="!loading && logs.length === 0" description="No recent activity" />
              </div>
            </el-card>
          </el-col>

          <!-- My Statistics -->
          <el-col :span="12" :xs="24">
            <el-card class="dashboard-card">
              <template #header>
                <div class="card-header">
                  <h3>My Statistics</h3>
                </div>
              </template>
              
              <div v-if="statsLoading">
                <el-skeleton :rows="5" animated />
              </div>
              
              <div v-else class="stats-container">
                <div class="stats-summary">
                  <div class="stat-item">
                    <div class="stat-label">Projects Participated</div>
                    <div class="stat-value">{{ userStats.projects_count }}</div>
                  </div>
                  <div class="stat-item">
                    <div class="stat-label">Total Hours</div>
                    <div class="stat-value">{{ userStats.total_hours }}h</div>
                  </div>
                  <div
                    v-if="!authStore.isAdmin"
                    class="stat-item stat-item-clickable"
                    role="button"
                    tabindex="0"
                    @click="openMissingDialog"
                    @keydown.enter="openMissingDialog"
                  >
                    <div class="stat-label">Missing Log Work ({{ currentYear }})</div>
                    <div
                      class="stat-value"
                      :class="currentYearMissingSummary.total_incomplete_hours > 0 ? 'stat-value-warning' : 'stat-value-ok'"
                    >
                      {{ missingInitialLoading ? '...' : `${currentYearMissingSummary.total_incomplete_hours}h` }}
                    </div>
                    <div class="stat-sublabel">
                      <template v-if="currentYearMissingSummary.total_incomplete_hours > 0">
                        No log: {{ currentYearMissingSummary.missing_hours }}h · Unapproved: {{ currentYearMissingSummary.unapproved_hours }}h
                      </template>
                      <template v-else>
                        All caught up · Click for history
                      </template>
                    </div>
                  </div>
                </div>

                <div class="project-list">
                  <h4>Project Time Percentage</h4>
                  <div v-if="userStats.projects && userStats.projects.length > 0" class="chart-container">
                    <Pie :key="chartKey" :data="chartData" :options="chartOptions" />
                  </div>
                  <el-empty v-else description="No project data" />
                </div>
              </div>
            </el-card>
          </el-col>
        </el-row>
      </el-main>
    </el-container>

    <!-- Missing / Unapproved Log Work Dialog -->
    <el-dialog
      v-model="missingDialogVisible"
      title="Missing & Unapproved Log Work"
      width="780px"
      destroy-on-close
    >
      <div class="missing-toolbar">
        <div class="missing-toolbar-left">
          <span class="toolbar-label">Year:</span>
          <el-select
            v-model="selectedYear"
            style="width: 110px"
            :disabled="missingLoading"
            @change="handleYearChange"
          >
            <el-option
              v-for="yr in availableYears"
              :key="yr"
              :label="String(yr)"
              :value="yr"
            />
          </el-select>

          <el-radio-group v-model="statusFilter" size="small" style="margin-left: 12px">
            <el-radio-button value="all">All</el-radio-button>
            <el-radio-button value="no_log">No Log</el-radio-button>
            <el-radio-button value="unapproved">Unapproved</el-radio-button>
          </el-radio-group>
        </div>

        <div v-if="activeMissingReport?.date_range?.start_date" class="missing-range-hint">
          Checked: {{ activeMissingReport.date_range.start_date }} ~ {{ activeMissingReport.date_range.end_date }}
        </div>
      </div>

      <div v-if="activeMissingReport" class="missing-summary-strip">
        <div class="summary-chip">
          <span class="chip-label">Total Missing & Unapproved</span>
          <span class="chip-value chip-total">{{ activeMissingReport.summary.total_incomplete_hours }}h</span>
        </div>
        <div class="summary-chip">
          <span class="chip-label">No Log</span>
          <span class="chip-value chip-danger">
            {{ activeMissingReport.summary.missing_hours }}h ({{ activeMissingReport.summary.missing_days }}d)
          </span>
        </div>
        <div class="summary-chip">
          <span class="chip-label">Logged - Unapproved</span>
          <span class="chip-value chip-warning">
            {{ activeMissingReport.summary.unapproved_hours }}h ({{ activeMissingReport.summary.unapproved_days }}d)
          </span>
        </div>
      </div>

      <div v-loading="missingLoading">
        <el-table
          v-if="filteredPeriods.length > 0"
          :data="filteredPeriods"
          stripe
          max-height="380"
          style="width: 100%"
        >
          <el-table-column label="Time Period" min-width="230">
            <template #default="{ row }">
              <div class="period-dates">{{ formatPeriodRange(row) }}</div>
              <div class="period-days">{{ row.work_days }} {{ row.work_days === 1 ? 'workday' : 'workdays' }}</div>
            </template>
          </el-table-column>

          <el-table-column label="Status" width="165">
            <template #default="{ row }">
              <el-tag :type="getStatusTagType(row.status)" size="small">
                {{ getStatusLabel(row.status) }}
              </el-tag>
            </template>
          </el-table-column>

          <el-table-column label="Hours" min-width="210">
            <template #default="{ row }">
              <span>{{ formatPeriodHours(row) }}</span>
            </template>
          </el-table-column>

          <el-table-column label="Action" width="105" align="right">
            <template #default="{ row }">
              <el-button link type="primary" @click="goToLogWork(row.start_date)">
                {{ row.status === 'unapproved' ? 'View Week' : 'Log Work' }}
              </el-button>
            </template>
          </el-table-column>
        </el-table>

        <el-empty
          v-else-if="!missingLoading"
          :description="`No missing or unapproved work found for ${selectedYear}`"
        />
      </div>
    </el-dialog>
  </div>
</template>

<script setup>
import { ref, onMounted, computed } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import api from '../api/axios'
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import { Pie } from 'vue-chartjs'
import { Chart as ChartJS, Title, Tooltip, Legend, ArcElement } from 'chart.js'

ChartJS.register(Title, Tooltip, Legend, ArcElement)

dayjs.extend(relativeTime)

const router = useRouter()
const authStore = useAuthStore()

const logs = ref([])
const loading = ref(false)
const userStats = ref({ projects_count: 0, total_hours: 0, projects: [] })
const statsLoading = ref(false)

const currentYear = dayjs().year()
const missingWorkCache = ref({})
const missingInitialLoading = ref(false)
const missingLoading = ref(false)
const missingDialogVisible = ref(false)
const selectedYear = ref(currentYear)
const statusFilter = ref('all')

const emptyMissingSummary = {
  missing_hours: 0,
  unapproved_hours: 0,
  total_incomplete_hours: 0,
  missing_days: 0,
  unapproved_days: 0,
}

const currentYearMissingSummary = computed(() => {
  return missingWorkCache.value[currentYear]?.summary || emptyMissingSummary
})

const activeMissingReport = computed(() => {
  return missingWorkCache.value[selectedYear.value] || null
})

const availableYears = computed(() => {
  return (
    activeMissingReport.value?.available_years ||
    missingWorkCache.value[currentYear]?.available_years ||
    [currentYear]
  )
})

const filteredPeriods = computed(() => {
  const periods = activeMissingReport.value?.periods || []
  if (statusFilter.value === 'no_log') {
    return periods.filter(p => p.status === 'no_log' || p.status === 'partial')
  }
  if (statusFilter.value === 'unapproved') {
    return periods.filter(
      p => p.status === 'unapproved' || (p.status === 'partial' && p.unapproved_hours > 0)
    )
  }
  return periods
})

const chartData = computed(() => ({
  labels: userStats.value.projects.map(p => p.full_name || p.name),
  datasets: [{
    label: 'Hours',
    data: userStats.value.projects.map(p => p.hours),
    backgroundColor: [
      'rgba(255, 99, 132, 0.7)',
      'rgba(54, 162, 235, 0.7)',
      'rgba(255, 206, 86, 0.7)',
      'rgba(75, 192, 192, 0.7)',
      'rgba(153, 102, 255, 0.7)',
      'rgba(255, 159, 64, 0.7)',
    ],
    borderColor: [
      'rgba(255, 99, 132, 1)',
      'rgba(54, 162, 235, 1)',
      'rgba(255, 206, 86, 1)',
      'rgba(75, 192, 192, 1)',
      'rgba(153, 102, 255, 1)',
      'rgba(255, 159, 64, 1)',
    ],
    borderWidth: 1
  }]
}))

const chartKey = computed(() => {
  return userStats.value.projects.length > 0 ? `chart-${userStats.value.projects.length}` : 'empty'
})


const chartOptions = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: {
      display: true,
      position: 'right'
    },
    tooltip: {
      callbacks: {
        label: function(context) {
          const hours = context.parsed
          const project = userStats.value.projects[context.dataIndex]
          return `${project.full_name || project.name}: ${hours}h (${project.percentage}%)`
        }
      }
    }
  }
}


const customColors = [
  { color: '#f56c6c', percentage: 20 },
  { color: '#e6a23c', percentage: 40 },
  { color: '#5cb87a', percentage: 60 },
  { color: '#1989fa', percentage: 80 },
  { color: '#6f7ad3', percentage: 100 },
]

const fetchLogs = async () => {
  loading.value = true
  try {
    const response = await api.get('/activity_logs/', { params: { limit: 20 } })
    logs.value = response.data
  } catch (error) {
    console.error('Failed to fetch logs', error)
  } finally {
    loading.value = false
  }
}

const fetchUserStats = async () => {
  statsLoading.value = true
  try {
    const response = await api.get('/reports/user_stats')
    userStats.value = response.data
  } catch (error) {
    console.error('Failed to fetch user stats', error)
  } finally {
    statsLoading.value = false
  }
}

const fetchMissingWork = async (year, forceRefresh = false) => {
  if (authStore.isAdmin) return
  if (!forceRefresh && missingWorkCache.value[year]) return

  const isInitialCurrentYear = year === currentYear && !missingDialogVisible.value
  if (isInitialCurrentYear) {
    missingInitialLoading.value = true
  } else {
    missingLoading.value = true
  }

  try {
    const response = await api.get('/reports/missing_work', { params: { year } })
    missingWorkCache.value = {
      ...missingWorkCache.value,
      [year]: response.data,
    }
  } catch (error) {
    ElMessage.error('Failed to load missing log work: ' + (error.response?.data?.detail || error.message))
  } finally {
    missingInitialLoading.value = false
    missingLoading.value = false
  }
}

const openMissingDialog = async () => {
  if (authStore.isAdmin) return
  selectedYear.value = currentYear
  statusFilter.value = 'all'
  missingDialogVisible.value = true
  await fetchMissingWork(currentYear)
}

const handleYearChange = async (year) => {
  await fetchMissingWork(year)
}

const formatPeriodRange = (period) => {
  if (period.start_date === period.end_date) {
    return period.start_date
  }
  return `${period.start_date} ~ ${period.end_date}`
}

const getStatusTagType = (status) => {
  if (status === 'no_log') return 'danger'
  return 'warning'
}

const getStatusLabel = (status) => {
  if (status === 'no_log') return 'No Log'
  if (status === 'partial') return 'Partial Log'
  return 'Logged - Unapproved'
}

const formatPeriodHours = (period) => {
  if (period.status === 'no_log') {
    return `${period.missing_hours}h missing (0h / ${period.expected_hours}h)`
  }
  if (period.status === 'partial') {
    return `${period.missing_hours}h missing, ${period.unapproved_hours}h unapproved (${period.logged_hours}h / ${period.expected_hours}h)`
  }
  return `${period.unapproved_hours}h unapproved (${period.logged_hours}h / ${period.expected_hours}h)`
}

const goToLogWork = (dateStr) => {
  missingDialogVisible.value = false
  router.push({ path: '/log-work', query: { date: dateStr } })
}

const formatDate = (date) => {
  if (!date.endsWith('Z')) {
    date += 'Z'
  }
  return dayjs(date).fromNow()
}

const formatAction = (action) => {
  return action.replace(/_/g, ' ')
}

const getLogType = (action) => {
  if (action.includes('CREATE')) return 'success'
  if (action.includes('DELETE')) return 'danger'
  if (action.includes('ASSIGN')) return 'primary'
  return 'info'
}

onMounted(() => {
  fetchLogs()
  fetchUserStats()
  if (!authStore.isAdmin) {
    fetchMissingWork(currentYear)
  }
})
</script>

<style scoped>
.dashboard {
  padding: 20px;
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.dashboard-card {
  height: 100%;
  margin-bottom: 20px;
}
.activity-feed-container {
  height: 500px;
  overflow-y: auto;
  padding-right: 10px;
}
.stats-summary {
  display: flex;
  justify-content: space-around;
  align-items: stretch;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 30px;
  text-align: center;
}
.stat-item {
  flex: 1;
  padding: 10px 12px;
  border-radius: 8px;
}
.stat-item-clickable {
  cursor: pointer;
  border: 1px solid #e2e8f0;
  background-color: #f8fafc;
  transition: transform 150ms ease, box-shadow 150ms ease, border-color 150ms ease;
}
.stat-item-clickable:hover {
  transform: translateY(-1px);
  border-color: #6366f1;
  box-shadow: 0 4px 12px rgba(99, 102, 241, 0.12);
}
.stat-label {
  color: #909399;
  font-size: 14px;
  margin-bottom: 5px;
}
.stat-value {
  font-size: 24px;
  font-weight: bold;
  color: #409EFF;
}
.stat-value-warning {
  color: #f43f5e;
}
.stat-value-ok {
  color: #10b981;
}
.stat-sublabel {
  margin-top: 4px;
  font-size: 12px;
  color: #64748b;
}
.missing-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 16px;
}
.missing-toolbar-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.toolbar-label {
  font-size: 14px;
  font-weight: 500;
  color: #475569;
}
.missing-range-hint {
  font-size: 12px;
  color: #64748b;
}
.missing-summary-strip {
  display: flex;
  gap: 12px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}
.summary-chip {
  flex: 1;
  min-width: 160px;
  background-color: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 10px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.chip-label {
  font-size: 12px;
  color: #64748b;
}
.chip-value {
  font-size: 16px;
  font-weight: 600;
}
.chip-total {
  color: #6366f1;
}
.chip-danger {
  color: #f43f5e;
}
.chip-warning {
  color: #f59e0b;
}
.period-dates {
  font-weight: 600;
  color: #1e293b;
}
.period-days {
  font-size: 12px;
  color: #64748b;
}
.chart-container {
  height: 300px;
  margin-top: 20px;
}

.project-info {
  display: flex;
  justify-content: space-between;
  margin-bottom: 5px;
  font-size: 14px;
}
.project-name {
  font-weight: 500;
}
.project-hours {
  color: #909399;
}
.text-gray {
  color: #909399;
  font-size: 0.9em;
  margin-left: 8px;
}
</style>
```
