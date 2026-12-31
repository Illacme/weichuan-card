<template>
  <div>
    <!-- 员工自助样式（原在「小程序设置 → 外观风格」页第 8 步，2026-12-28 移到员工管理）：
         这是「员工能自己改什么」的权限开关，绝大多数企业用不到，所以默认收起成一行状态条
         （只占一行，不抢员工列表的版面），点「配置」才展开两个开关。
         读写的是同一份 /api/admin/home-layout（后端 PUT 指针语义，只提交这两个字段，不冲别的页签配置）。 -->
    <div class="self-style-bar" :class="{ open: selfExpanded }">
      <div class="self-bar-head">
        <div class="self-bar-info">
          <span class="self-bar-name">员工自助样式</span>
          <span class="self-bar-summary" :class="{ on: selfOnCount > 0 }">{{ selfSummaryText }}</span>
        </div>
        <el-button link type="primary" class="self-toggle" @click="selfExpanded = !selfExpanded">
          {{ selfExpanded ? '收起' : '配置' }}<span class="self-caret">{{ selfExpanded ? '▴' : '▾' }}</span>
        </el-button>
      </div>
      <div v-if="selfExpanded" class="self-panel">
        <p class="self-intro">
          默认由企业统一配置名片样式（在「小程序设置 → 外观风格」里配）。打开后员工可在小程序
          「我的 → 名片样式」里按下面的白名单自选；关掉后员工已保存的选择会保留但不再生效，
          重新打开即恢复。两个开关都关时员工端不出现「名片样式」入口。
        </p>
        <div class="self-rows">
          <div class="self-row">
            <div class="self-txt">
              <div class="self-title">允许员工自选整体风格</div>
              <div class="self-sub">4 套整体风格任选；品牌配色仍由企业统一控制</div>
            </div>
            <el-switch v-model="selfStyleEnabled" />
          </div>
          <div class="self-row">
            <div class="self-txt">
              <div class="self-title">允许员工自选名片卡背景</div>
              <div class="self-sub">跟随企业 / 无背景 / 内置素材，并可调遮罩浓度</div>
            </div>
            <el-switch v-model="selfCardBgEnabled" />
          </div>
        </div>
        <div class="self-custom">
          <div class="self-custom-info">
            <span class="self-custom-label">已自定义名片样式的员工</span>
            <span class="self-custom-count" :class="{ on: selfCustomCount > 0 }">
              {{ selfCustomLoaded ? `${selfCustomCount} 人` : '—' }}
            </span>
          </div>
          <el-button
            size="small"
            :loading="selfResetLoading"
            :disabled="!selfCustomLoaded || selfCustomCount === 0"
            @click="resetSelfOverrides"
          >全部恢复企业默认</el-button>
          <div class="self-custom-hint">
            清空所有员工自选的风格与名片卡背景，全部恢复跟随企业；上面的企业开关与其它配置不受影响。
          </div>
        </div>
        <div class="self-actions">
          <el-button type="primary" size="small" :loading="selfSaving" :disabled="!selfLoaded" @click="saveSelfStyle">保存</el-button>
          <span v-if="selfDirty" class="self-dirty">有未保存的修改</span>
        </div>
      </div>
    </div>

    <el-card>
      <div class="page-bar">
        <h3>员工管理</h3>
        <div class="bar-right">
          <el-select v-model="statusFilter" placeholder="全部状态" clearable style="width: 110px">
            <el-option label="正常" value="enabled" />
            <el-option label="已停用" value="disabled" />
          </el-select>
          <el-input
            v-model="keyword"
            placeholder="搜索姓名/手机/手机2/职位/座机/昵称/openid"
            clearable
            :prefix-icon="Search"
            style="width: 280px"
          />
          <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
          <el-button :icon="Download" :loading="exporting" @click="exportAll">批量导出</el-button>
          <el-button type="primary" :icon="Plus" @click="openCreate">新增员工</el-button>
        </div>
      </div>

      <!--
        列宽是「算」出来的，不是拍的：固定 width 之和 + min-width 之和 ≈ 1116px，
        需小于后台内容区宽度（约 1170px）。历史上操作列曾设 280px，加上其余列
        合计 1380px 超出容器，fixed="right" 的操作列直接压住「创建时间」列。
        改动列宽时请按同一口径重算，宁紧勿松。操作列现为 260px（预览/编辑/启用
        或停用/重置密码/导出 五个 link 按钮，超窄会折行或挤占创建时间列）。
        微信绑定列由原 openid 全文列（210px）改为状态 + 掩码（150px），再省 60px。
        新增「功能授权」按钮后操作列 280px（六项 link 按钮按两行排，实测够用）：
        从最初 320px 收窄 40px，避免它压住「创建时间」列；其余列合计不变，
        手机列加一键复制后由 120 加到 140px，总宽约 1156px，仍小于 1170px；
        窄屏走卡片布局不展示表格。
      -->
      <el-table v-if="!isPhone" :data="rows" v-loading="loading" border stripe>
        <el-table-column prop="staffId" label="编号" width="62" align="center" />
        <el-table-column prop="name" label="姓名" min-width="90" class-name="cell-nowrap" show-overflow-tooltip />
        <el-table-column prop="title" label="职位" width="96" class-name="cell-nowrap" show-overflow-tooltip />
        <!-- 副号直接并在主号下方（muted 小字）：联系表是「姓名/手机」两列布局，
             再加一列会顶破列宽预算（见上方列宽核算注释），故同行双行展示；
             一键复制按钮 hover 才加深，列宽从 120 加到 140 容纳主号 + 图标。 -->
        <el-table-column label="手机" width="140">
          <template #default="{ row }">
            <ContactCell :phone="row.phone" :secondary="row.phone2" />
          </template>
        </el-table-column>
        <el-table-column label="座机" width="132" v-if="!isPhone" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="landline-cell" :class="{ muted: !row.landline }">{{ row.landline || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="email" label="邮箱" min-width="120" show-overflow-tooltip />
        <el-table-column prop="nickname" label="微信昵称" width="100" v-if="!isPhone" show-overflow-tooltip>
          <template #default="{ row }">
            <span :class="{ muted: !row.nickname }">{{ row.nickname || '—' }}</span>
          </template>
        </el-table-column>
        <!-- 微信绑定：后端只回布尔状态 + 掩码，openid 原文不再出网。
             搜索框仍可按 openid 查——后端的 LIKE 打在库里的明文列上，展示脱敏不影响检索能力。 -->
        <el-table-column prop="wechatBound" label="微信绑定" width="150" v-if="!isPhone">
          <template #default="{ row }">
            <WechatBindingCell :bound="!!row.wechatBound" :masked="row.openid" />
          </template>
        </el-table-column>
        <el-table-column label="头像" width="62" align="center">
          <template #default="{ row }">
            <ImageThumb
              v-if="row.avatar"
              :src="row.avatar"
              :width="36"
              :height="36"
            />
            <span v-else class="muted">—</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="72" align="center">
          <template #default="{ row }">
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light">
              {{ row.status === 'enabled' ? '正常' : '已停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="180" v-if="!isPhone" show-overflow-tooltip>
          <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="280" fixed="right" align="center">
          <template #default="{ row }">
            <el-button type="primary" link @click="preview(row)">预览</el-button>
            <el-button type="primary" link @click="openEdit(row)">编辑</el-button>
            <!-- 功能授权独立于编辑资料：改个手机号不该顺手改掉菜单权限 -->
            <el-button type="primary" link @click="openEntries(row)">功能授权</el-button>
            <el-button
              v-if="row.status === 'disabled'"
              type="success"
              link
              :loading="actingId === row.staffId"
              @click="enable(row)"
              >启用</el-button
            >
            <el-button v-else type="warning" link :loading="actingId === row.staffId" @click="disable(row)"
              >停用</el-button
            >
            <el-button
              type="primary"
              link
              :loading="actingId === row.staffId"
              @click="reset(row)"
              >重置密码</el-button
            >
            <el-button type="info" link @click="exportInfo(row)">导出</el-button>
          </template>
        </el-table-column>
      </el-table>

      <!-- 手机端（<768）卡片列表：复用 rows 与既有操作函数，桌面仍走 el-table。
           卡片只保留核心字段 + 操作，避免窄屏横向滚动。 -->
      <div v-else class="emp-cards" v-loading="loading">
        <div class="emp-card" v-for="row in rows" :key="row.staffId">
          <div class="emp-card-head">
            <ImageThumb v-if="row.avatar" :src="row.avatar" :width="44" :height="44" />
            <div v-else class="emp-avatar ph">—</div>
            <div class="emp-card-id">
              <div class="emp-name">{{ row.name }} <span class="emp-staff">#{{ row.staffId }}</span></div>
              <div class="emp-title">{{ row.title || '未填写职位' }}</div>
            </div>
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light" size="small">
              {{ row.status === 'enabled' ? '正常' : '已停用' }}
            </el-tag>
          </div>
          <div class="emp-card-row"><span class="emp-k">手机</span><span class="emp-v"><ContactCell :phone="row.phone" :allow-dial="isPhone" always /></span></div>
          <div class="emp-card-row" v-if="row.phone2"><span class="emp-k">手机号2</span><span class="emp-v"><ContactCell :phone="row.phone2" :allow-dial="isPhone" always /></span></div>
          <div class="emp-card-row" v-if="row.landline"><span class="emp-k">座机</span><span class="emp-v">{{ row.landline }}</span></div>
          <div class="emp-card-row" v-if="row.email"><span class="emp-k">邮箱</span><span class="emp-v">{{ row.email }}</span></div>
          <div class="emp-card-row">
            <span class="emp-k">微信绑定</span>
            <span class="emp-v"><WechatBindingCell :bound="!!row.wechatBound" :masked="row.openid" compact /></span>
          </div>
          <div class="emp-card-actions">
            <el-button size="small" @click="preview(row)">预览</el-button>
            <el-button size="small" type="primary" @click="openEdit(row)">编辑</el-button>
            <el-button size="small" type="primary" plain @click="openEntries(row)">功能授权</el-button>
            <el-button
              v-if="row.status === 'disabled'"
              size="small"
              type="success"
              :loading="actingId === row.staffId"
              @click="enable(row)"
              >启用</el-button
            >
            <el-button v-else size="small" type="warning" :loading="actingId === row.staffId" @click="disable(row)"
              >停用</el-button
            >
            <el-button
              size="small"
              type="primary"
              plain
              :loading="actingId === row.staffId"
              @click="reset(row)"
              >重置密码</el-button
            >
            <!-- 与桌面操作列同口径：单个员工的个人信息导出（PIPL 查阅复制权协助义务）不能只在桌面提供 -->
            <el-button size="small" type="info" plain @click="exportInfo(row)">导出</el-button>
          </div>
        </div>
      </div>

      <el-pagination
        class="table-pager"
        v-model:current-page="currentPage"
        v-model:page-size="size"
        :total="total"
        :page-sizes="[10, 20, 50]"
        layout="total, sizes, prev, pager, next"
        background
      />
    </el-card>

    <!-- 新增 / 编辑员工（同一表单：新增走创建接口并弹初始密码，编辑直接覆盖资料） -->
    <el-dialog
      v-model="dialogVisible"
      :title="editingId ? '编辑员工' : '新增员工'"
      width="520px"
      class="resp-dialog"
      @closed="resetForm"
    >
      <el-form ref="formRef" :model="form" :rules="rules" label-width="80px">
        <el-form-item label="姓名" prop="name">
          <el-input v-model="form.name" placeholder="必填" />
        </el-form-item>
        <el-form-item label="手机" prop="phone">
          <div class="phone-row">
            <el-input v-model="form.phone" type="tel" placeholder="必填，作为登录账号" />
            <!-- 与小程序端同一套交互：默认只露一个手机号输入框（多数人只有一个号），
                 需要第二个时点右侧「+」展开，避免一上来两栏空框让人以为都要填 -->
            <el-button v-if="!showPhone2" class="add-phone-btn" size="small" round @click="showPhone2 = true">
              <span class="add-plus">+</span> 备用手机号
            </el-button>
          </div>
        </el-form-item>
        <!-- 备用手机号：不设标签（用户 2026-10-20 要求），用输入框占位提示「备用手机号」。
             label 给一个空格占位：el-form-item 无 label 时内容会顶到 x=0，与其它行的输入框错位 -->
        <el-form-item v-if="showPhone2" label=" ">
          <div class="phone-row">
            <el-input v-model="form.phone2" type="tel" placeholder="备用手机号" />
            <el-button class="del-phone-btn" size="small" round @click="removePhone2">移除</el-button>
          </div>
          <p class="field-tip">选填。填写后与「手机」在名片上并列展示；主号仍是登录账号</p>
        </el-form-item>
        <el-form-item label="职位">
          <el-input v-model="form.title" />
        </el-form-item>
        <el-form-item label="座机">
          <el-input v-model="form.landline" type="tel" placeholder="选填，如 021-88888888" />
        </el-form-item>
        <el-form-item label="邮箱">
          <el-input v-model="form.email" type="email" />
        </el-form-item>
        <el-form-item label="头像">
          <UploadField v-model="form.avatar" :multiple="false" accept="image/*" library-type="avatar" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 功能授权：五项小程序菜单入口的按员工开关。独立于编辑资料弹窗——
         授权是权限配置，混在资料保存里容易被当成普通字段误改。 -->
    <el-dialog
      v-model="entriesVisible"
      :title="`功能授权 · ${entriesRow?.name || ''}`"
      width="520px"
      class="resp-dialog"
    >
      <p class="entries-intro">
        控制该员工在小程序「我的」页能看到哪些菜单入口。默认开启「生成海报」「数据统计」，
        「团队成员」「管理员登录」「访客线索」默认关闭、需单独开启。关闭不影响功能本身
        （如名片墙仍可通过扫码访问），只让这一行菜单不出现在员工的「我的」页。
      </p>
      <el-form label-width="120px">
        <el-form-item label="生成海报">
          <el-switch v-model="entriesForm.showPosterEntry" active-text="显示" inactive-text="不显示" />
          <p class="field-tip">开启后该员工在「我的」页能看到「生成海报」入口，可用本人名片合成海报并保存到相册</p>
        </el-form-item>
        <el-form-item label="团队成员">
          <el-switch v-model="entriesForm.showTeamEntry" active-text="显示" inactive-text="不显示" />
          <p class="field-tip">开启后该员工能进入名片墙查看企业全员名片；需同时在「小程序设置 → 内容与展示 → 门户员工名片墙」保持开启，否则入口不显示（避免进入空白名片墙）</p>
        </el-form-item>
        <el-form-item label="访客线索">
          <el-switch v-model="entriesForm.showLeadEntry" active-text="显示" inactive-text="不显示" />
          <p class="field-tip">开启后该员工在「我的」页能看到「访客线索」入口，可查看自己收到的留资。默认不显示</p>
        </el-form-item>
        <el-form-item label="数据统计">
          <el-switch v-model="entriesForm.showStatEntry" active-text="显示" inactive-text="不显示" />
          <p class="field-tip">开启后该员工在「我的」页能看到「数据统计」入口，可查看自己名片的访客与转化数据</p>
        </el-form-item>
        <el-form-item label="管理员登录">
          <el-switch v-model="entriesForm.showAdminEntry" active-text="显示" inactive-text="不显示" />
          <p class="field-tip">开启后该员工的「我的」页显示「企业管理员」入口</p>
        </el-form-item>
      </el-form>
      <!-- 名片样式自助是企业级开关（不是按员工的菜单授权），不放进上面五项里混着配：
           这里只读提示当前企业是否开放，并给一个「去配置」直达员工自助样式面板。 -->
      <p class="entries-self-note">
        名片样式自助（企业级，对全员生效）：
        <span v-if="selfOnCount > 0" class="entries-self-on">
          已开启 — 员工可自选{{ selfStyleEnabled ? '整体风格' : '' }}{{ selfStyleEnabled && selfCardBgEnabled ? '、' : '' }}{{ selfCardBgEnabled ? '名片卡背景' : '' }}
        </span>
        <span v-else>未开启 — 员工统一使用企业配置</span>
        <el-button link type="primary" size="small" class="entries-self-link" @click="openSelfStyleFromEntries">去配置</el-button>
      </p>
      <template #footer>
        <el-button @click="entriesVisible = false">取消</el-button>
        <el-button type="primary" :loading="entriesSaving" @click="submitEntries">保存授权</el-button>
      </template>
    </el-dialog>

    <!-- 名片预览（C2 要求「预览」）：PC 端打不开小程序，用名片摘要 + 小程序码近似。
         小程序码拉取失败（典型：本地开发未配 WX_APPID/WX_APPSECRET）时静默降级——
         api/wechat.ts 走 __silent，这里只把二维码位置换成文字提示，不弹红条。 -->
    <el-dialog v-model="previewVisible" title="名片预览" width="440px" class="resp-dialog">
      <div class="preview-card" v-if="previewRow">
        <div class="preview-head">
          <ImageThumb
            v-if="previewRow.avatar"
            :src="previewRow.avatar"
            :width="56"
            :height="56"
            radius="50%"
          />
          <div class="preview-avatar ph" v-else>—</div>
          <div>
            <div class="preview-name">{{ previewRow.name }}</div>
            <div class="preview-title">{{ previewRow.title || '未填写职位' }} · 编号 {{ previewRow.staffId }}</div>
          </div>
        </div>
        <el-descriptions :column="1" border>
          <!-- 副号与主号同格展示（跟列表列、小程序名片卡一致：不再单列「手机号 2」） -->
          <el-descriptions-item label="手机">
            <div>{{ previewRow.phone }}</div>
            <div v-if="previewRow.phone2" class="sub-phone">{{ previewRow.phone2 }}</div>
          </el-descriptions-item>
          <el-descriptions-item label="座机">{{ previewRow.landline || '—' }}</el-descriptions-item>
          <el-descriptions-item label="邮箱">{{ previewRow.email || '—' }}</el-descriptions-item>
          <el-descriptions-item label="微信昵称">
            <span :class="{ muted: !previewRow.nickname }">{{ previewRow.nickname || '—' }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="微信绑定">
            <WechatBindingCell :bound="!!previewRow.wechatBound" :masked="previewRow.openid" compact />
          </el-descriptions-item>
          <el-descriptions-item label="创建时间">{{ formatDateTime(previewRow.createdAt) }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="previewRow.status === 'enabled' ? 'success' : 'info'" effect="light">
              {{ previewRow.status === 'enabled' ? '正常' : '已停用' }}
            </el-tag>
          </el-descriptions-item>
        </el-descriptions>
        <div class="preview-qr">
          <ImageThumb v-if="previewQr" :src="previewQr" :width="180" :height="180" fit="contain" />
          <span v-else class="muted">小程序码暂不可用（需配置微信凭据）</span>
        </div>
        <p class="tip">扫码，或在微信小程序首页输入编号 {{ previewRow.staffId }}，可查看访客视角的实际效果。</p>
      </div>
      <template #footer>
        <el-button type="primary" @click="previewVisible = false">知道了</el-button>
      </template>
    </el-dialog>

    <!-- 新增员工 / 重置密码的一次性凭据：整段交接文本自动复制，手抄只作兜底 -->
    <el-dialog v-model="pwdVisible" :title="pwdTitle" width="460px" class="resp-dialog">
      <pre class="pwd-share">{{ pwdShare }}</pre>
      <p class="tip">
        {{ pwdAutoCopied ? '账号信息已复制，可直接粘贴发给员工。' : '剪贴板不可用，请手动复制下方内容。' }}
        初始密码仅展示一次，请通知员工登录后尽快修改。
      </p>
      <template #footer>
        <el-button @click="copyAccount">复制账号信息</el-button>
        <el-button type="primary" @click="pwdVisible = false">知道了</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, nextTick, onMounted, watch } from 'vue'
import { Refresh, Plus, Search, Download } from '@element-plus/icons-vue'
import type { FormInstance, FormRules } from 'element-plus'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  listEmployees,
  createEmployee,
  updateEmployee,
  updateEmployeeEntries,
  disableEmployee,
  enableEmployee,
  resetPassword,
  exportEmployee,
  exportEmployees,
} from '@/api/employees'
import { getWxacode } from '@/api/wechat'
import { getHomeLayout, saveHomeLayout, getStaffStyleOverrideCount, resetStaffStyleOverrides } from '@/api/content'
import UploadField from '@/components/UploadField.vue'
import ImageThumb from '@/components/ImageThumb.vue'
import WechatBindingCell from '@/components/WechatBindingCell.vue'
import ContactCell from '@/components/ContactCell.vue'
// 服务端分页：员工数会随运营增长，关键字/页码都交给后端（详见 composables/useServerTable）
import { useServerTable } from '@/composables/useServerTable'
import { useBreakpoint } from '@/composables/useBreakpoint'
import { formatDateTime } from '@/utils/datetime'
import { accountShareText, copyText } from '@/utils/accountShare'

// 状态筛选在闭包里读，loader 签名仍是 useServerTable 约定的 {page,size,keyword}；
// 后端 /api/admin/employees 与导出接口都支持 status，筛完的列表与导出同口径。
const statusFilter = ref('')
const {
  rows,
  keyword,
  currentPage,
  size,
  total,
  loading,
  load,
} = useServerTable(
  (q) => listEmployees({ ...q, ...(statusFilter.value ? { status: statusFilter.value } : {}) }),
  { pageSize: 10 }
)
watch(statusFilter, () => {
  if (currentPage.value !== 1) currentPage.value = 1
  else void load()
})
const actingId = ref<number | null>(null)
const exporting = ref(false)
// 手机端（<768）隐藏次要列，避免表格过宽；平板/桌面保留全部列并横向滚动
const { isPhone } = useBreakpoint()

const dialogVisible = ref(false)
const editingId = ref<number | null>(null)
// 备用手机号输入框是否展开：默认收起，由「手机」行右侧「+ 备用手机号」按钮切换；
// 编辑回填到已有 phone2 时自动展开（见 openEdit），避免「存了值却看不到输入框」
const showPhone2 = ref(false)
const saving = ref(false)
const formRef = ref<FormInstance>()
const form = reactive({
  name: '',
  phone: '',
  phone2: '',
  title: '',
  landline: '',
  email: '',
  avatar: '',
})
const rules: FormRules = {
  name: [{ required: true, message: '请输入姓名', trigger: 'blur' }],
  phone: [{ required: true, message: '请输入手机', trigger: 'blur' }],
}

const pwdVisible = ref(false)
const pwdTitle = ref('新增员工成功')
const pwdAutoCopied = ref(false)
const pwdResult = ref({ staffId: 0, initialPassword: '', name: '', phone: '' })

// 一次性凭据的完整交接文本：编号 + 姓名 + 登录账号 + 初始密码 + 改密提示。
// 与小程序管理员端、开通审核页共用同一口径，运营拿到即可原样转交。
const pwdShare = computed(() => accountShareText(
  pwdResult.value.staffId,
  pwdResult.value.name,
  pwdResult.value.phone,
  pwdResult.value.initialPassword
))

function presentPwd(title: string, staffId: number, password: string, name: string, phone: string) {
  pwdTitle.value = title
  pwdResult.value = { staffId, initialPassword: password, name, phone }
  pwdVisible.value = true
  // 弹窗一出现就复制；失败时弹窗里仍保留完整文本和手动复制按钮。
  void nextTick(() => {
    void copyText(pwdShare.value).then((ok) => {
      pwdAutoCopied.value = ok
      if (ok) ElMessage.success('账号信息已复制，可直接粘贴发给员工')
      else ElMessage.info('剪贴板不可用，请手动复制下方内容')
    })
  })
}

async function copyAccount() {
  pwdAutoCopied.value = await copyText(pwdShare.value)
  if (pwdAutoCopied.value) ElMessage.success('账号信息已复制')
  else ElMessage.info('复制失败，请手动选择下方文字复制')
}

// 名片预览：先开弹窗展示资料（不等二维码），再异步拉小程序码
const previewVisible = ref(false)
const previewRow = ref<any>(null)
const previewQr = ref('')

async function preview(row: any) {
  previewRow.value = row
  previewQr.value = ''
  previewVisible.value = true
  previewQr.value = await getWxacode(row.staffId)
}

function openCreate() {
  resetForm()
  dialogVisible.value = true
}

function openEdit(row: any) {
  editingId.value = row.staffId
  form.name = row.name
  form.phone = row.phone
  form.phone2 = row.phone2 || ''
  showPhone2.value = !!row.phone2
  form.title = row.title
  form.landline = row.landline || ''
  form.email = row.email
  form.avatar = row.avatar
  formRef.value?.clearValidate()
  dialogVisible.value = true
}

// 「移除」备用手机号：收起输入框并清空。
// 必须清空——否则用户会以为「没显示就是没提交」，留下暗数据被一起保存
function removePhone2() {
  showPhone2.value = false
  form.phone2 = ''
}

function resetForm() {
  form.name = ''
  form.phone = ''
  form.phone2 = ''
  showPhone2.value = false
  form.title = ''
  form.landline = ''
  form.email = ''
  form.avatar = ''
  editingId.value = null
  formRef.value?.clearValidate()
}

async function submit() {
  if (!formRef.value) return
  const ok = await formRef.value.validate().catch(() => false)
  if (!ok) return
  saving.value = true
  try {
    if (editingId.value) {
      // 超管编辑即时生效，不经过员工端审核流
      await updateEmployee(editingId.value, { ...form })
      ElMessage.success('已更新')
      dialogVisible.value = false
      await load()
    } else {
      const r = await createEmployee({ ...form })
      presentPwd('新增员工成功', r.staffId, r.initialPassword, form.name, form.phone)
      dialogVisible.value = false
      await load()
    }
  } catch {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

// ---- 功能授权（列表操作列的独立弹窗）----
// 五项默认值两组相反：海报/统计开，团队/管理员登录/访客线索关。老数据缺字段时按这组默认
// 回填，与后端列默认值、小程序端兜底口径一致（不要写成全 false 或全 true）。
const entriesVisible = ref(false)
const entriesSaving = ref(false)
const entriesRow = ref<any>(null)
const entriesForm = reactive({
  showPosterEntry: true,
  showTeamEntry: false,
  showStatEntry: true,
  showAdminEntry: false,
  showLeadEntry: false,
})

function openEntries(row: any) {
  entriesRow.value = row
  entriesForm.showPosterEntry = row.showPosterEntry === undefined ? true : !!row.showPosterEntry
  entriesForm.showTeamEntry = !!row.showTeamEntry
  entriesForm.showStatEntry = row.showStatEntry === undefined ? true : !!row.showStatEntry
  entriesForm.showAdminEntry = !!row.showAdminEntry
  entriesForm.showLeadEntry = !!row.showLeadEntry
  entriesVisible.value = true
}

async function submitEntries() {
  if (!entriesRow.value) return
  entriesSaving.value = true
  try {
    // 五项全传：关掉的项必须显式传 false，后端按地图更新，省略等于保持原值
    await updateEmployeeEntries(entriesRow.value.staffId, {
      showPosterEntry: entriesForm.showPosterEntry,
      showTeamEntry: entriesForm.showTeamEntry,
      showStatEntry: entriesForm.showStatEntry,
      showAdminEntry: entriesForm.showAdminEntry,
      showLeadEntry: entriesForm.showLeadEntry,
    })
    ElMessage.success('已更新功能授权')
    entriesVisible.value = false
    await load()
  } catch {
    /* 拦截器已提示 */
  } finally {
    entriesSaving.value = false
  }
}

async function disable(row: any) {
  const confirmed = await ElMessageBox.confirm(
    `确认停用「${row.name}」？停用后其小程序名片将整页提示已停用。`,
    '提示',
    { type: 'warning' }
  )
    .then(() => true)
    .catch(() => false)
  if (!confirmed) return
  actingId.value = row.staffId
  try {
    await disableEmployee(row.staffId)
    ElMessage.success('已停用')
    await load()
  } catch {
    /* 拦截器已提示 */
  } finally {
    actingId.value = null
  }
}

async function enable(row: any) {
  actingId.value = row.staffId
  try {
    await enableEmployee(row.staffId)
    ElMessage.success('已启用')
    await load()
  } catch {
    /* 拦截器已提示 */
  } finally {
    actingId.value = null
  }
}

async function reset(row: any) {
  const confirmed = await ElMessageBox.confirm(
    `确认重置「${row.name}」的登录密码？重置后该员工旧密码立即失效，需使用新初始密码重新登录。`,
    '提示',
    { type: 'warning' }
  )
    .then(() => true)
    .catch(() => false)
  if (!confirmed) return
  actingId.value = row.staffId
  try {
    const pwd = await resetPassword(row.staffId)
    presentPwd('重置密码成功', row.staffId, pwd, row.name, row.phone)
  } catch {
    /* 拦截器已提示 */
  } finally {
    actingId.value = null
  }
}

// 导出某员工个人信息（PIPL 查阅复制权协助义务）：拉取该员工完整 PII 的 JSON 文件并下载。
async function exportInfo(row: any) {
  actingId.value = row.staffId
  try {
    await exportEmployee(row.staffId)
  } catch {
    /* 拦截器已提示 */
  } finally {
    actingId.value = null
  }
}

// 批量导出本租户员工（CSV）：走独立 fetch 通道（后端回 text/csv，非 JSON 信封）。
// 与列表页同口径——带上当前关键字与状态，导出「当前看到的筛选结果」。
async function exportAll() {
  exporting.value = true
  try {
    await exportEmployees({ keyword: keyword.value, status: statusFilter.value || undefined })
    ElMessage.success('已开始下载员工数据')
  } catch (e: any) {
    ElMessage.error(e?.message || '导出失败')
  } finally {
    exporting.value = false
  }
}

// ---- 员工自助样式（白名单开关）----
// 默认都关 = 企业统一配置（员工端入口隐藏）；后端缺省也是 false，故这里用 === true 回填。
// 首次拉取失败时禁用保存：表单停在默认「关」上，此时提交会把企业已打开的开关关掉，
// 员工端「名片样式」入口会静默消失。
const selfStyleEnabled = ref(false)
const selfCardBgEnabled = ref(false)
const savedSelfStyleEnabled = ref(false)
const savedSelfCardBgEnabled = ref(false)
const selfLoaded = ref(false)
const selfSaving = ref(false)
// 默认收起：这是权限开关，不常用；收起时一行状态条就把「开没开、开了哪几项」说清楚，
// 需要改时点「配置」再展开两个开关。保存成功后自动收起，回到紧凑态。
const selfExpanded = ref(false)
const selfOnCount = computed(
  () => (selfStyleEnabled.value ? 1 : 0) + (selfCardBgEnabled.value ? 1 : 0)
)
// 已自定义名片样式的员工数 + 一键恢复企业默认（后端 /api/admin/staff-style/overrides）
const selfCustomCount = ref(0)
const selfCustomLoaded = ref(false)
const selfResetLoading = ref(false)
const selfSummaryText = computed(() => {
  if (selfOnCount.value === 0) return '未开启 · 员工统一使用企业配置'
  const parts: string[] = []
  if (selfStyleEnabled.value) parts.push('可自选整体风格')
  if (selfCardBgEnabled.value) parts.push('可自选名片卡背景')
  const base = `已开启 ${selfOnCount.value}/2 · ${parts.join('、')}`
  // 有员工自定义过时把人数也写进收起态状态条：管理员一眼能看到「开是开了，有多少人在用」
  return selfCustomCount.value > 0 ? `${base} · ${selfCustomCount.value} 人已自定义` : base
})
async function loadSelfCustomCount() {
  try {
    selfCustomCount.value = await getStaffStyleOverrideCount()
    selfCustomLoaded.value = true
  } catch {
    /* 拦截器已提示；计数显示「—」，重置按钮保持禁用 */
  }
}
async function resetSelfOverrides() {
  if (selfResetLoading.value || !selfCustomLoaded.value || selfCustomCount.value === 0) return
  const confirmed = await ElMessageBox.confirm(
    `确认把 ${selfCustomCount.value} 名员工自选的名片样式全部恢复为企业默认？员工端会回到企业统一配置。`,
    '提示',
    { type: 'warning' }
  )
    .then(() => true)
    .catch(() => false)
  if (!confirmed) return
  selfResetLoading.value = true
  try {
    const cleared = await resetStaffStyleOverrides()
    selfCustomCount.value = 0
    ElMessage.success(`已全部恢复企业默认（清掉 ${cleared} 名员工的自定义）`)
  } catch {
    /* 拦截器已提示 */
  } finally {
    selfResetLoading.value = false
  }
}
// 功能授权弹窗里的「去配置」：关闭弹窗并展开顶部员工自助样式面板
function openSelfStyleFromEntries() {
  entriesVisible.value = false
  selfExpanded.value = true
}
const selfDirty = computed(
  () =>
    selfLoaded.value &&
    (selfStyleEnabled.value !== savedSelfStyleEnabled.value ||
      selfCardBgEnabled.value !== savedSelfCardBgEnabled.value)
)

async function loadSelfStyle() {
  try {
    const d = await getHomeLayout()
    selfStyleEnabled.value = d?.staffStyleEnabled === true
    selfCardBgEnabled.value = d?.staffCardBgEnabled === true
    savedSelfStyleEnabled.value = selfStyleEnabled.value
    savedSelfCardBgEnabled.value = selfCardBgEnabled.value
    selfLoaded.value = true
  } catch {
    /* 拦截器已提示；拉不到时保存按钮保持禁用，不会把开关写回默认关闭 */
  }
}

async function saveSelfStyle() {
  if (!selfLoaded.value) return
  selfSaving.value = true
  try {
    // 只提交这两个字段：后端 PUT 是指针语义，风格 / 背景 / 内容页配置保持原值。
    await saveHomeLayout({
      staffStyleEnabled: selfStyleEnabled.value,
      staffCardBgEnabled: selfCardBgEnabled.value,
    })
    savedSelfStyleEnabled.value = selfStyleEnabled.value
    savedSelfCardBgEnabled.value = selfCardBgEnabled.value
    // 保存成功即收起：状态条已把「已开启几项、哪几项」写清楚，不必继续占着展开区。
    selfExpanded.value = false
    ElMessage.success('已保存员工自助样式设置')
  } catch {
    /* 拦截器已提示 */
  } finally {
    selfSaving.value = false
  }
}

onMounted(() => {
  void load()
  void loadSelfStyle()
  void loadSelfCustomCount()
})
</script>

<style scoped>
/* 员工自助样式：默认收起成一行状态条（权限开关不常用，不占整块版面），展开后才见两个开关 */
.self-style-bar {
  margin-bottom: 16px;
  padding: 10px 16px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 8px;
}
.self-bar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}
.self-bar-info {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}
.self-bar-name {
  font-size: 14px;
  font-weight: 600;
  color: #1f2329;
}
.self-bar-summary {
  font-size: 12px;
  color: #909399;
}
.self-bar-summary.on {
  color: #1a8cff;
}
.self-toggle {
  flex: none;
}
.self-caret {
  margin-left: 2px;
  font-size: 12px;
}
.self-panel {
  margin-top: 10px;
  padding-top: 12px;
  border-top: 1px dashed #ebeef5;
}
.self-intro {
  margin: 0;
  color: #606266;
  font-size: 13px;
  line-height: 1.7;
}
.self-rows {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 12px;
}
.self-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px 14px;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  background: #fafbfc;
}
.self-txt {
  min-width: 0;
}
.self-title {
  font-size: 14px;
  font-weight: 600;
  color: #1f2329;
}
.self-sub {
  margin-top: 2px;
  font-size: 12px;
  color: #8a8f99;
  line-height: 1.5;
}
.self-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 14px;
}
.self-custom {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px dashed #ebeef5;
}
.self-custom-info {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.self-custom-label {
  font-size: 13px;
  color: #606266;
}
.self-custom-count {
  font-size: 13px;
  font-weight: 600;
  color: #909399;
}
.self-custom-count.on {
  color: #1a8cff;
}
.self-custom-hint {
  flex: 0 0 100%;
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.entries-self-note {
  margin: 0;
  padding: 8px 12px;
  background: #f5f7fa;
  border-radius: 4px;
  font-size: 12px;
  color: #606266;
  line-height: 1.7;
}
.entries-self-on {
  color: #1a8cff;
}
.entries-self-link {
  margin-left: 4px;
  vertical-align: baseline;
}
.self-dirty {
  font-size: 12px;
  color: #e6a23c;
}
.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.page-bar h3 {
  margin: 0;
}
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
}
.muted {
  color: #c0c4cc;
}
/* 姓名/职位等短文本列：禁止换行，超出省略并悬浮显示全文（避免被压宽后折行） */
.cell-nowrap {
  white-space: nowrap;
}
.landline-cell {
  white-space: nowrap;
}
/* 副号：主号下方的次要小字，视觉上从属于「手机」列 */
.sub-phone {
  color: #a8abb2;
  font-size: 12px;
  line-height: 1.4;
}
/* 带说明文案的输入项：说明紧跟输入框，避免用户不知道第二个号是干嘛的 */
.field-tip {
  color: #909399;
  font-size: 12px;
  line-height: 1.5;
  margin: 4px 0 0;
}
/* 功能授权弹窗导语：先讲清这四项控制什么、默认口径是什么，再给开关 */
.entries-intro {
  color: #606266;
  font-size: 13px;
  line-height: 1.7;
  margin: 0 0 16px;
  padding: 10px 12px;
  background: #f5f7fa;
  border-radius: 4px;
}
/* 手机号行：输入框 + 右侧「+ 备用手机号」/「移除」按钮同一行 */
.phone-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.phone-row .el-input {
  flex: 1;
  min-width: 0;
}
.add-phone-btn {
  flex-shrink: 0;
  color: #1a8cff;
  border-color: #1a8cff;
}
.add-plus {
  font-size: 15px;
  line-height: 1;
  margin-right: 2px;
}
.del-phone-btn {
  flex-shrink: 0;
  color: #909399;
}
.pwd-share {
  margin: 0;
  padding: 16px;
  border-radius: 8px;
  background: #f7f8fa;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 14px;
  line-height: 1.8;
  white-space: pre-wrap;
  word-break: break-all;
  color: #303133;
  max-height: 320px;
  overflow: auto;
}
.tip {
  color: #909399;
  font-size: 12px;
  margin: 12px 0 0;
}

/* 名片预览弹窗 */
.preview-card .preview-head {
  display: flex;
  align-items: center;
  margin-bottom: 16px;
}
.preview-avatar {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  margin-right: 14px;
  flex-shrink: 0;
}
.preview-avatar.ph {
  background: #f0f0f0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #c0c4cc;
}
.preview-name {
  font-size: 16px;
  font-weight: 600;
}
.preview-title {
  color: #909399;
  font-size: 13px;
  margin-top: 4px;
}
.preview-qr {
  margin-top: 16px;
  text-align: center;
}
.qr-img {
  width: 180px;
  height: 180px;
}

/* ===== 手机端员工卡片列表 ===== */
.emp-cards {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.emp-card {
  border: 1px solid #ebeef5;
  border-radius: 8px;
  padding: 12px 14px;
  background: #fff;
}
.emp-card-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.emp-avatar {
  width: 44px;
  height: 44px;
  border-radius: 6px;
  flex-shrink: 0;
}
.emp-avatar.ph {
  background: #f0f0f0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #c0c4cc;
}
.emp-card-id {
  flex: 1;
  min-width: 0;
}
.emp-name {
  font-size: 15px;
  font-weight: 600;
  color: #303133;
}
.emp-staff {
  font-size: 12px;
  font-weight: 400;
  color: #909399;
}
.emp-title {
  color: #909399;
  font-size: 13px;
  margin-top: 2px;
}
.emp-card-row {
  display: flex;
  font-size: 13px;
  line-height: 1.8;
}
.emp-k {
  width: 48px;
  flex-shrink: 0;
  color: #909399;
}
.emp-v {
  color: #303133;
  word-break: break-all;
}
.emp-card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid #f2f4f7;
}
</style>
