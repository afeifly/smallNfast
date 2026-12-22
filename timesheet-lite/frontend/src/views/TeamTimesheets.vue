<template>
  <div class="team-timesheets">
    <el-container>
      <el-aside width="250px" class="employee-aside">
        <div class="aside-header">
          <span class="aside-title">Team Members</span>
          <el-checkbox v-model="showLeftEmployees" size="small">Show Left</el-checkbox>
        </div>
        <el-menu :default-active="selectedEmployeeId?.toString()" @select="handleEmployeeSelect">
          <el-menu-item v-for="emp in visibleEmployees" :key="emp.id" :index="emp.id.toString()">
            <span class="emp-menu-label">
              <span>{{ emp.username }} ({{ emp.full_name || 'No Name' }})</span>
              <el-tag
                v-if="emp.end_date && emp.end_date <= weekDays[6].date"
                size="small"
                type="info"
                style="margin-left: 6px;"
              >
                Left
              </el-tag>
            </span>
          </el-menu-item>
        </el-menu>
      </el-aside>
      
      <el-main>
        <div v-if="!selectedEmployeeId" class="empty-state">
          Select an employee to view their timesheet
        </div>
        
        <el-card v-else class="timesheet-card">
          <div class="loading-bar-track">
            <el-progress
              v-if="loading"
              :percentage="100"
              :indeterminate="true"
              :duration="1"
              :show-text="false"
              :stroke-width="3"
              color="#6366f1"
            />
          </div>
          <div v-if="isWeekFullyApproved" class="approved-stamp">APPROVED</div>
          <div class="timesheet-header">
            <h3>{{ selectedEmployee?.username }}'s Timesheet</h3>
            <div class="header-actions">
                <div class="week-navigation">
                  <el-button @click="changeWeek(-1)" :disabled="loading">Previous Week</el-button>
                  <WeekRangePicker v-model="currentDate" :week-range="weekRange" :disabled="loading" @change="fetchData" />
                  <el-button @click="changeWeek(1)" :disabled="isCurrentWeek || loading">Next Week</el-button>
                </div>
                <el-button type="primary" @click="saveTimesheet" :loading="saving" :disabled="!canApprove || loading">Approve</el-button>
            </div>
          </div>

          <!-- Header Row -->
          <div class="header-row">
            <div class="project-info-header">Project</div>
            <div class="days-header">
              <div v-for="(day, index) in weekDays" :key="index" class="day-header-item">
                <div>{{ day.label }}</div>
                <div v-if="isEmployeeLeftOnDate(day.date)" style="font-size: 0.8em; color: #909399; font-weight: bold;">
                  (LEFT)
                </div>
                <div v-else-if="getExpectedHours(index) < 8" style="font-size: 0.8em; color: #E6A23C; font-weight: bold;">
                  {{ getExpectedHours(index) === 0 ? '(OFF)' : '(HALF)' }}
                </div>
                <div :class="['header-total', { 'warning': getDailyTotal(index) > getExpectedHours(index) }]" v-if="getExpectedHours(index) > 0">
                  {{ getDailyTotal(index) }}h / {{ getExpectedHours(index) }}h
                </div>
                <el-tag v-if="isDayVerified(index)" type="success" size="small" class="verify-badge">Approved</el-tag>
                <el-tag v-else-if="getExpectedHours(index) > 0" type="info" size="small" class="verify-badge">Unapproved</el-tag>
              </div>
            </div>

          </div>

          <div v-for="project in projectRows" :key="project.id" class="project-row-wrapper">
            <div class="project-row">
              <div class="project-info">
                <h4>
                  {{ project.name }}
                  <el-tag v-if="project.actual_closed_date && project.actual_closed_date <= weekDays[6].date" size="small" type="info">Closed {{ project.actual_closed_date }}</el-tag>
                </h4>
              </div>
              <div class="days-container">
                <div v-for="(day, index) in weekDays" :key="index" class="day-column">
                  <div class="slider-wrapper" v-if="getExpectedHours(index) > 0 && (!isProjectClosedOnDate(project, day.date) || project.existingHours[index] > 0)" :style="{ width: getSliderWidth(index, project.hours[index], project) }">
                    <el-slider 
                      v-model="project.hours[index]" 
                      :min="0" 
                      :max="getMaxHours(index, project.hours[index], project)" 
                      :step="1" 
                      show-stops
                      @change="handleHoursChange(project.id, day.date, project.hours[index])"
                    />
                  </div>
                  <div class="hours-display" v-if="getExpectedHours(index) > 0 && (!isProjectClosedOnDate(project, day.date) || project.existingHours[index] > 0)">{{ project.hours[index] }}h</div>
                </div>
              </div>

            </div>
            <!-- Removed el-divider -->
          </div>


        </el-card>
      </el-main>
    </el-container>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted, watch } from 'vue'
import { useAuthStore } from '../stores/auth'
import api from '../api/axios'
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import WeekRangePicker from '../components/WeekRangePicker.vue'

const authStore = useAuthStore()

const employees = ref([])
const showLeftEmployees = ref(false)
const selectedEmployeeId = ref(null)
const selectedEmployee = computed(() => employees.value.find(e => e.id == selectedEmployeeId.value))

const visibleEmployees = computed(() => {
  if (showLeftEmployees.value) return employees.value
  const weekStart = weekDays.value[0].date
  return employees.value.filter(emp => !emp.end_date || emp.end_date >= weekStart)
})

const currentDate = ref(dayjs())
const projects = ref([])
const timesheets = ref([])
const projectRows = ref([])
const workDays = ref({})
const saving = ref(false)
const loading = ref(false)
const projectsEmployeeId = ref(null)
let activeController = null

const weekDays = computed(() => {
  const startOfWeek = currentDate.value.startOf('week')
  return Array.from({ length: 7 }, (_, i) => {
    const d = startOfWeek.add(i, 'day')
    return {
      label: d.format('ddd M-D'),
      date: d.format('YYYY-MM-DD')
    }
  })
})

const weekRange = computed(() => {
  const start = weekDays.value[0].date
  const end = weekDays.value[6].date
  return `${start} - ${end}`
})

const isCurrentWeek = computed(() => {
  const today = dayjs()
  const startOfCurrentWeek = today.startOf('week')
  const startOfDisplayedWeek = currentDate.value.startOf('week')
  return startOfDisplayedWeek.isSame(startOfCurrentWeek, 'day') || startOfDisplayedWeek.isAfter(startOfCurrentWeek)
})

const canApprove = computed(() => {
  // Check if every day (Mon-Fri) has MET its expected hours
  return weekDays.value.every((_, index) => {
      const total = getDailyTotal(index)
      const expected = getExpectedHours(index)
      return total === expected
  })
})

const isWeekFullyApproved = computed(() => {
  if (!weekDays.value.length) return false
  return weekDays.value.every((_, index) => {
    // Week is fully approved if every day is either OFF (0 expected) 
    // OR is verified (approved)
    return getExpectedHours(index) === 0 || isDayVerified(index)
  })
})

const fetchEmployees = async () => {
  try {
    const response = await api.get('/users/')
    // Filter for employees assigned to me (Backend doesn't filter by default, so we filter here or need backend endpoint)
    // Actually, backend /users/ returns all users. We need to filter by team_leader_id if we had current user id.
    // But better to have an endpoint /users/my-employees. 
    // For now, let's assume we can filter on frontend if we know our ID.
    // Wait, we can use authStore.user.id
    // But `read_users` returns ALL users.
    // Let's filter on frontend.
    // Let's filter on frontend.
    const myId = authStore.user?.id
    if (myId) {
        employees.value = response.data.filter(u => u.team_leader_id === myId)
        // Check if previously selected employee is still in visible list
        if (selectedEmployeeId.value && !visibleEmployees.value.find(e => e.id == selectedEmployeeId.value)) {
            selectedEmployeeId.value = null
        }
        
        // Default select first visible employee if available and nothing selected
        if (!selectedEmployeeId.value && visibleEmployees.value.length > 0) {
           selectedEmployeeId.value = visibleEmployees.value[0].id
           fetchData()
        }
    }
  } catch (error) {
    ElMessage.error('Failed to fetch employees')
  }
}

const fetchData = async () => {
  if (!selectedEmployeeId.value) return

  if (activeController) {
    activeController.abort()
  }
  const controller = new AbortController()
  activeController = controller
  loading.value = true

  const needProjects = projectsEmployeeId.value !== selectedEmployeeId.value

  try {
    const requests = [
      api.get('/timesheets/', {
        params: {
          start_date: weekDays.value[0].date,
          end_date: weekDays.value[6].date,
          user_id: selectedEmployeeId.value
        },
        signal: controller.signal
      }),
      api.get('/workdays/', {
        params: {
          start_date: weekDays.value[0].date,
          end_date: weekDays.value[6].date,
          user_id: selectedEmployeeId.value
        },
        signal: controller.signal
      })
    ]

    if (needProjects) {
      requests.push(
        api.get('/projects/', { signal: controller.signal }),
        api.get(`/users/${selectedEmployeeId.value}/projects`, { signal: controller.signal })
      )
    }

    const results = await Promise.all(requests)
    const [tRes, workDaysRes] = results

    if (needProjects) {
      const allProjects = results[2].data
      const assignedProjects = results[3].data
      const assignedIds = new Set(assignedProjects.map(p => p.id))

      // Filter: Default projects OR Assigned projects, then sort: Custom > Default
      projects.value = allProjects
        .filter(p => p.is_default || assignedIds.has(p.id))
        .sort((a, b) => {
          if (a.is_default === b.is_default) return 0
          return a.is_default ? 1 : -1
        })
      projectsEmployeeId.value = selectedEmployeeId.value
    }

    // Process WorkDays
    const wdMap = {}
    workDaysRes.data.forEach(item => {
      wdMap[item.date] = item.day_type
    })
    workDays.value = wdMap

    timesheets.value = tRes.data

    const weekStart = weekDays.value[0].date
    projectRows.value = projects.value
      .filter(p => !p.actual_closed_date || p.actual_closed_date >= weekStart || timesheets.value.some(t => t.project_id === p.id && t.hours > 0))
      .map(p => {
        const hours = weekDays.value.map(day => {
          const entry = timesheets.value.find(t => t.project_id === p.id && t.date === day.date)
          return entry ? entry.hours : 0
        })
        return {
          id: p.id,
          name: p.name,
          actual_closed_date: p.actual_closed_date,
          hours,
          existingHours: [...hours]
        }
      })
  } catch (error) {
    if (error.name === 'CanceledError' || error.code === 'ERR_CANCELED') return
    console.error(error)
    ElMessage.error('Failed to load timesheet data')
  } finally {
    if (activeController === controller) {
      loading.value = false
      activeController = null
    }
  }
}

const handleEmployeeSelect = (index) => {
  selectedEmployeeId.value = index
  fetchData()
}

const changeWeek = (offset) => {
  if (loading.value) return
  currentDate.value = currentDate.value.add(offset, 'week')
  fetchData()
}

const isProjectClosedOnDate = (project, dateStr) => {
  if (!project.actual_closed_date) return false
  return dateStr > project.actual_closed_date
}

const isEmployeeLeftOnDate = (dateStr) => {
  const empEnd = selectedEmployee.value?.end_date
  if (!empEnd) return false
  return dateStr > empEnd
}

const getDailyTotal = (dayIndex) => {
  const dateStr = weekDays.value[dayIndex].date
  if (isEmployeeLeftOnDate(dateStr)) return 0
  if (getExpectedHours(dayIndex) === 0 && !workDays.value[dateStr]) { // simplistic check? Better to check type
     // actually getExpectedHours returns 0 for OFF days
  }
  // Better use getExpectedHours check or direct type check
  const type = workDays.value[dateStr] || 'work'
  // logic from getExpectedHours:
  const d = dayjs(dateStr)
  const isWeekend = d.day() === 0 || d.day() === 6
  let isOff = false
  if (isWeekend && !workDays.value[dateStr]) isOff = true
  if (type === 'off') isOff = true
  
  if (isOff) return 0
  
  return projectRows.value.reduce((sum, row) => sum + (row.hours[dayIndex] || 0), 0)
}

const getProjectTotal = (project) => {
  return project.hours.reduce((sum, h, index) => {
    // Check if day is OFF using same logic
    const dateStr = weekDays.value[index].date
    const type = workDays.value[dateStr] || 'work'
    const d = dayjs(dateStr)
    const isWeekend = d.day() === 0 || d.day() === 6
    let isOff = false
    if (isWeekend && !workDays.value[dateStr]) isOff = true
    if (type === 'off') isOff = true
    
    if (isOff) return sum
    return sum + (h || 0)
  }, 0)
}

const getExpectedHours = (dayIndex) => {
  const dateStr = weekDays.value[dayIndex].date
  if (isEmployeeLeftOnDate(dateStr)) return 0
  const type = workDays.value[dateStr] || 'work'
  
  // Default Sat/Sun to 0 if not specified
  const d = dayjs(dateStr)
  if (d.day() === 0 || d.day() === 6) {
      if (!workDays.value[dateStr]) return 0
  }

  if (type === 'off') return 0
  if (type === 'half_off') return 4
  return 8
}

const isDayVerified = (dayIndex) => {
  const date = weekDays.value[dayIndex].date
  // Check if any entry for this date is verified (all should be same)
  const entry = timesheets.value.find(t => t.date === date)
  return entry ? entry.verify : false
}

const getMaxHours = (dayIndex, currentHours, project) => {
  const dailyTotal = getDailyTotal(dayIndex)
  const otherProjectsTotal = dailyTotal - currentHours
  const max = getExpectedHours(dayIndex)
  const remainingHours = max - otherProjectsTotal
  const normalMax = Math.max(0, Math.min(remainingHours, max))
  const date = weekDays.value[dayIndex].date
  if (project && isProjectClosedOnDate(project, date)) {
    return Math.min(normalMax, project.existingHours[dayIndex])
  }
  return normalMax
}

const getSliderWidth = (dayIndex, currentHours, project) => {
  const maxHours = getMaxHours(dayIndex, currentHours, project)
  const widthPercentage = (maxHours / 8) * 100
  return `${widthPercentage}%`
}

const handleHoursChange = (projectId, date, hours) => {
  // Update local state
}

const saveTimesheet = async () => {
  saving.value = true
  try {
    const promises = []
    
    const dailyTotals = weekDays.value.map((day, index) => {
        return {
            date: day.date,
            total: getDailyTotal(index),
            expected: getExpectedHours(index)
        }
    })

    const batchEntries = []

    for (const row of projectRows.value) {
      row.hours.forEach((h, index) => {
        const date = weekDays.value[index].date
        if (isEmployeeLeftOnDate(date)) return
        const dayTotal = dailyTotals[index].total
        const expected = dailyTotals[index].expected
        
        // precise verification: total matches expected (e.g. 0/0, 4/4, 8/8)
        const shouldVerify = dayTotal === expected
        
        // Always save if > 0 or if existing entry > 0 (to clear it)
        if (h >= 0) {
           if (h > 0 || timesheets.value.some(t => t.project_id === row.id && t.date === date && t.hours > 0)) {
               batchEntries.push({
                 user_id: selectedEmployeeId.value,
                 project_id: row.id,
                 date: date,
                 hours: h,
                 verify: shouldVerify
               })
           }
        }
      })
    }
    
    if (batchEntries.length > 0) {
        await api.post('/timesheets/batch', batchEntries)
    }
    ElMessage.success('Timesheet saved and approved where applicable')
    fetchData()
    
    // Trigger refresh of pending approvals alert in NavBar
    window.dispatchEvent(new CustomEvent('refresh-pending-approvals'))
  } catch (error) {
    ElMessage.error('Failed to save: ' + (error.response?.data?.detail || error.message))
  } finally {
    saving.value = false
  }
}

watch(visibleEmployees, (list) => {
  if (selectedEmployeeId.value && !list.find(e => e.id == selectedEmployeeId.value)) {
    if (list.length > 0) {
      selectedEmployeeId.value = list[0].id
      fetchData()
    } else {
      selectedEmployeeId.value = null
    }
  } else if (!selectedEmployeeId.value && list.length > 0) {
    selectedEmployeeId.value = list[0].id
    fetchData()
  }
})

onMounted(() => {
  fetchEmployees()
})

onUnmounted(() => {
  if (activeController) {
    activeController.abort()
  }
})
</script>

<style scoped>
.team-timesheets {
  height: 100%;
}
.employee-aside {
  border-right: 1px solid #ebeef5;
}
.aside-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  border-bottom: 1px solid #ebeef5;
}
.aside-title {
  font-weight: 600;
  font-size: 14px;
  color: #303133;
}
.emp-menu-label {
  display: inline-flex;
  align-items: center;
  overflow: hidden;
  text-overflow: ellipsis;
}
.timesheet-card {
  margin-bottom: 20px;
  position: relative; /* For stamp positioning */
}
.loading-bar-track {
  height: 3px;
  margin-bottom: 10px;
}
.timesheet-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 20px;
}
.week-navigation {
   display: flex;
   align-items: center;
}
.header-row {
  display: flex;
  align-items: center;
  background-color: #f5f7fa;
  padding: 10px 0;
  border-radius: 4px;
  margin-bottom: 10px;
  font-weight: bold;
  color: #606266;
}
.project-info-header {
  width: 200px;
  padding-left: 10px;
  flex-shrink: 0;
}
.days-header {
  display: flex;
  flex: 1;
  gap: 5px;
}
.day-header-item {
  flex: 1;
  text-align: center;
  min-width: 80px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.header-total {
  font-size: 0.9em;
  color: #67C23A;
  margin-top: 4px;
}
.header-total.warning {
  color: #E6A23C;
}
.verify-badge {
  margin-top: 5px;
}

.project-row {
  display: flex;
  align-items: stretch;
  padding: 0;
  border-bottom: 1px solid #ebeef5;
}
.project-info {
  width: 200px;
  padding: 10px 10px;
  display: flex;
  align-items: center;
  flex-shrink: 0;
}
.days-container {
  display: flex;
  flex: 1;
  gap: 5px;
}
.day-column {
  flex: 1;
  min-width: 80px;
  text-align: center;
  padding: 10px 10px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  border-right: 1px dashed #dcdfe6;
}
.day-column:last-child {
  border-right: none;
}
.slider-wrapper {
  width: 100%;
}
.hours-display {
  margin-top: 5px;
  font-weight: bold;
  color: #409EFF;
}

.actions {
  margin-top: 20px;
  text-align: right;
}
.empty-state {
  text-align: center;
  color: #909399;
  margin-top: 50px;
}
.project-list {
  max-height: 300px;
  overflow-y: auto;
  margin: 20px 0;
}

.approved-stamp {
  position: absolute;
  top: 60px;
  right: 40px;
  border: 4px solid #F56C6C;
  color: #F56C6C;
  font-weight: bold;
  font-size: 2.5em;
  padding: 10px 20px;
  transform: rotate(-15deg);
  opacity: 0.8;
  pointer-events: none;
  z-index: 100;
  border-radius: 10px;
  letter-spacing: 2px;
  font-family: 'Courier New', Courier, monospace;
}
</style>
