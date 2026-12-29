<!-- 联系方式单元格：号码 + 一键复制 + 手机端拨号。
     列表里默认弱化按钮、hover / 聚焦时加深，不撑宽已经算紧的列宽预算；
     详情 / 卡片里传 always 让按钮始终清晰可见。
     点击按钮 @click.stop，避免触发表格行或外层卡片的点击。 -->
<template>
  <span class="contact-cell" :class="{ 'contact-cell-hover': !always }">
    <span class="contact-row">
      <span class="contact-number">{{ phone || '—' }}</span>
      <span v-if="phone" class="contact-btns">
        <el-button
          link
          size="small"
          class="contact-btn"
          :icon="CopyDocument"
          title="复制手机号"
          aria-label="复制手机号"
          @click.stop="onCopy(phone, '手机号')"
        />
        <a
          v-if="allowDial && dial"
          class="contact-btn contact-dial"
          :href="dial"
          title="拨打手机号"
          aria-label="拨打手机号"
          @click.stop
        >
          <el-icon><Phone /></el-icon>
        </a>
      </span>
    </span>
    <span v-if="secondary" class="contact-sub">
      <span class="contact-number">{{ secondary }}</span>
      <el-button
        link
        size="small"
        class="contact-btn contact-btn-sub"
        :icon="CopyDocument"
        title="复制备用手机号"
        aria-label="复制备用手机号"
        @click.stop="onCopy(secondary, '备用手机号')"
      />
    </span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { CopyDocument, Phone } from '@element-plus/icons-vue'
import { copyContact, telHref } from '@/utils/contactActions'

const props = withDefaults(
  defineProps<{
    phone?: string
    secondary?: string
    /** 手机浏览器才露出拨号入口；桌面端拨号没有意义 */
    allowDial?: boolean
    /** 详情 / 卡片等宽松场景让按钮常显 */
    always?: boolean
  }>(),
  { phone: '', secondary: '', allowDial: false, always: false }
)

const dial = computed(() => (props.allowDial ? telHref(props.phone) : ''))
const onCopy = copyContact
</script>

<style scoped>
.contact-cell {
  display: inline-flex;
  flex-direction: column;
  gap: 2px;
  max-width: 100%;
  vertical-align: middle;
}
.contact-row,
.contact-sub {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.contact-number {
  white-space: nowrap;
}
.contact-btns {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.contact-cell-hover .contact-btns,
.contact-cell-hover .contact-btn-sub {
  opacity: 0.35;
  transition: opacity 0.12s ease;
}
.contact-cell-hover:hover .contact-btns,
.contact-cell-hover:hover .contact-btn-sub,
.contact-cell-hover:focus-within .contact-btns,
.contact-cell-hover:focus-within .contact-btn-sub {
  opacity: 1;
}
.contact-btn {
  padding: 2px;
  height: auto;
  color: var(--el-color-primary);
}
.contact-dial {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  color: var(--el-color-success);
  text-decoration: none;
}
.contact-sub {
  color: #a8abb2;
  font-size: 12px;
  line-height: 1.4;
}
</style>
