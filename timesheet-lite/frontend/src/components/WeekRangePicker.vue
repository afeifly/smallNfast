<template>
  <div class="week-range-picker">
    <el-tooltip content="Click to pick a week" placement="top" :show-after="400" :disabled="disabled">
      <span
        :class="['week-range', { 'is-disabled': disabled }]"
        role="button"
        :tabindex="disabled ? -1 : 0"
        :aria-disabled="disabled"
        @click="openPicker"
        @keydown.enter.prevent="openPicker"
        @keydown.space.prevent="openPicker"
      >
        <el-icon class="calendar-icon"><Calendar /></el-icon>
        <span>{{ weekRange }}</span>
      </span>
    </el-tooltip>

    <el-config-provider :locale="weekLocale">
      <el-date-picker
        ref="pickerRef"
        :model-value="pickerDate"
        type="week"
        :clearable="false"
        :editable="false"
        :disabled-date="disableFutureWeeks"
        :shortcuts="weekShortcuts"
        class="hidden-week-picker"
        @update:model-value="handleWeekSelect"
      />
    </el-config-provider>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue'
import dayjs from 'dayjs'
import en from 'element-plus/es/locale/lang/en'

const props = defineProps({
  modelValue: {
    type: Object,
    required: true
  },
  weekRange: {
    type: String,
    required: true
  },
  disabled: {
    type: Boolean,
    default: false
  }
})

const emit = defineEmits(['update:modelValue', 'change'])

const pickerRef = ref(null)

// Use en-gb dayjs locale (Monday start) with English Element Plus labels
const weekLocale = {
  ...en,
  name: 'en-gb'
}

const pickerDate = computed(() => {
  return props.modelValue ? props.modelValue.startOf('week').toDate() : new Date()
})

const weekShortcuts = [
  {
    text: 'This Week',
    value: () => dayjs().startOf('week').toDate()
  },
  {
    text: 'Last Week',
    value: () => dayjs().subtract(1, 'week').startOf('week').toDate()
  },
  {
    text: '2 Weeks Ago',
    value: () => dayjs().subtract(2, 'week').startOf('week').toDate()
  },
  {
    text: '4 Weeks Ago',
    value: () => dayjs().subtract(4, 'week').startOf('week').toDate()
  }
]

const disableFutureWeeks = (date) => {
  return dayjs(date).isAfter(dayjs().endOf('week'), 'day')
}

const openPicker = () => {
  if (props.disabled) return
  pickerRef.value?.handleOpen()
}

const handleWeekSelect = (val) => {
  if (!val) return
  const selectedWeek = dayjs(val).startOf('week')
  emit('update:modelValue', selectedWeek)
  emit('change', selectedWeek)
}
</script>

<style scoped>
.week-range-picker {
  position: relative;
  display: inline-flex;
  align-items: center;
  margin: 0 10px;
}

.week-range {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 12px;
  font-weight: bold;
  font-size: 1.05em;
  border-radius: 6px;
  border: 1px solid transparent;
  cursor: pointer;
  user-select: none;
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease, transform 150ms ease;
}

.week-range:hover {
  background-color: #eef2ff;
  border-color: #c7d2fe;
  color: #4f46e5;
  transform: translateY(-1px);
}

.week-range.is-disabled {
  opacity: 0.6;
  cursor: not-allowed;
  pointer-events: none;
  transform: none;
}

.week-range:focus-visible {
  outline: 2px solid #6366f1;
  outline-offset: 2px;
}

.calendar-icon {
  font-size: 1em;
  color: #6366f1;
}

.week-range-picker :deep(.hidden-week-picker) {
  position: absolute;
  inset: 0;
  width: 100% !important;
  height: 100% !important;
  opacity: 0;
  pointer-events: none;
  overflow: hidden;
}
</style>
