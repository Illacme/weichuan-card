<template>
  <div class="vendor-guide">
    <button
      type="button"
      class="vendor-guide-toggle"
      :aria-expanded="open ? 'true' : 'false'"
      @click="open = !open"
    >
      <strong>{{ guide.label }}</strong>
      <span class="vendor-guide-q">{{ open ? '收起配置说明' : '不知道这几项去哪拿？' }}</span>
      <span class="vendor-guide-arrow">{{ open ? '↑' : '↓' }}</span>
    </button>

    <div v-if="open" class="vendor-guide-body">
      <p>{{ guide.summary }}</p>
      <p>适合：{{ guide.when }}</p>

      <!-- 主路径：按顺序照做。每步尽量带直达链接与「填到哪」，
           省得管理员把下面那段说明文字和链接列表自己对号入座。 -->
      <ol v-if="guide.steps && guide.steps.length" class="guide-steps">
        <li v-for="(s, i) in guide.steps" :key="i" class="guide-step">
          <span class="guide-step-no">{{ i + 1 }}</span>
          <div class="guide-step-main">
            <span class="guide-step-action">{{ s.action }}</span>
            <a
              v-if="s.url"
              class="guide-step-link"
              :href="s.url"
              target="_blank"
              rel="noopener noreferrer"
            >{{ s.linkLabel || '去操作' }} ↗</a>
            <span v-if="s.fill" class="guide-step-fill">填「{{ s.fill }}」</span>
          </div>
        </li>
      </ol>

      <!-- 没有步骤的（本地磁盘 / 不启用 CDN）：退回一句话说明 -->
      <p v-else-if="guide.credential" class="guide-credential">{{ guide.credential }}</p>

      <!-- 步骤之外还想翻文档的，入口留在这里，不再抢占主路径 -->
      <div v-if="guide.links.length" class="guide-links">
        <span class="guide-links-label">官方入口：</span>
        <a
          v-for="link in guide.links"
          :key="link.url"
          :href="link.url"
          target="_blank"
          rel="noopener noreferrer"
        >{{ link.label }} ↗</a>
      </div>

      <!-- 驱动专属补充内容（如 S3 兼容厂商端点表）由调用方塞进来 -->
      <slot />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import type { PlatformGuide } from '@/utils/storageGuides'

defineProps<{ guide: PlatformGuide }>()

// 展开状态由组件自己管：以前两个弹窗共用一个 ref，打开存储弹窗的小抄会顺带
// 展开 CDN 弹窗的，切来切去很怪。各自独立更符合预期，且切厂商时保持展开。
const open = ref(false)
</script>

<style scoped>
.vendor-guide { margin-bottom: 14px; border: 1px solid #ebeef5; border-radius: 6px; background: #fafcff; }
.vendor-guide-toggle { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 12px; border: 0; background: transparent; font-size: 12px; text-align: left; cursor: pointer; }
.vendor-guide-toggle strong { font-size: 12px; color: #303133; }
.vendor-guide-q { color: #409eff; }
.vendor-guide-arrow { margin-left: auto; color: #909399; }
.vendor-guide-body { padding: 0 12px 10px; }
.vendor-guide-body p { margin: 0 0 6px; color: #606266; font-size: 12px; line-height: 1.7; }

.guide-steps { margin: 8px 0 6px; padding: 0; list-style: none; }
.guide-step { display: flex; gap: 8px; padding: 6px 0; border-top: 1px dashed #eef1f5; }
.guide-step:first-child { border-top: 0; }
.guide-step-no { flex: none; width: 18px; height: 18px; margin-top: 1px; border-radius: 50%; background: #409eff; color: #fff; font-size: 11px; line-height: 18px; text-align: center; }
.guide-step-main { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; min-width: 0; }
.guide-step-action { color: #303133; font-size: 12px; line-height: 1.7; }
.guide-step-link { color: #409eff; font-size: 12px; text-decoration: none; white-space: nowrap; }
.guide-step-link:hover { text-decoration: underline; }
.guide-step-fill { color: #67a23a; font-size: 12px; white-space: nowrap; }

.guide-links { display: flex; flex-wrap: wrap; gap: 6px 14px; margin-top: 8px; padding-top: 8px; border-top: 1px solid #f2f4f7; }
.guide-links-label { color: #a8abb2; font-size: 12px; }
.guide-links a { color: #409eff; font-size: 12px; text-decoration: none; }
.guide-links a:hover { text-decoration: underline; }
</style>
