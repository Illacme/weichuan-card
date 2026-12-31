<template>
  <div>
    <el-card>
      <div class="page-bar">
        <h3>企业管理</h3>
        <div class="bar-right">
          <span class="bar-tip">平台超级管理员：开通/停用企业、管理企业管理员</span>
          <el-button :icon="Refresh" :loading="loading" @click="load">刷新</el-button>
          <el-button type="primary" :icon="Plus" :disabled="locked" @click="openCreate"
            >开通企业</el-button
          >
        </div>
      </div>

      <div class="filter-bar">
        <el-select v-model="statusFilter" placeholder="全部状态" clearable class="filter-item">
          <el-option label="运营中" value="enabled" />
          <el-option label="已停用" value="disabled" />
        </el-select>
        <el-select v-model="mpModeFilter" placeholder="全部接入方式" clearable class="filter-item">
          <el-option label="平台版" value="platform" />
          <el-option label="独立版" value="independent" />
        </el-select>
        <el-select v-model="licenseFilter" placeholder="全部授权" clearable class="filter-item">
          <el-option label="未配置" value="none" />
          <el-option label="已过期" value="expired" />
          <el-option label="试用中" value="trial" />
          <el-option label="有效授权" value="active" />
        </el-select>
        <el-select v-model="wxFilter" placeholder="全部微信凭据" clearable class="filter-item">
          <el-option label="已配齐" value="true" />
          <el-option label="未配齐" value="false" />
        </el-select>
        <el-select v-model="packFilter" placeholder="全部行业包" clearable class="filter-item">
          <el-option label="已绑定" value="bound" />
          <el-option label="未绑定" value="unbound" />
          <el-option label="可升级" value="outdated" />
        </el-select>
        <el-input
          v-model="keyword"
          placeholder="搜索企业名称/简称"
          clearable
          :prefix-icon="Search"
          class="filter-kw"
        />
      </div>

      <!-- 独立版企业锁定：整体只读，并说明在哪里能解除 -->
      <el-alert
        v-if="locked"
        type="warning"
        :closable="false"
        show-icon
        title="已开启独立版企业锁定，当前为只读"
        description="不能新建/编辑企业、启停企业或添加企业管理员。如需修改，请到「平台管理 → 系统设置 → 功能开关」关闭 independent_lock。"
        style="margin-bottom: 14px"
      />

      <el-table :data="rows" v-loading="loading" border stripe>
        <el-table-column prop="id" label="编号" width="70" align="center" v-if="!isPhone" />
        <el-table-column prop="name" label="企业名称" min-width="220" show-overflow-tooltip />
        <el-table-column label="简称" min-width="130" show-overflow-tooltip>
          <template #default="{ row }">{{ row.shortName || '微传名片' }}</template>
        </el-table-column>
        <!-- 接入方式（迁移 0087）：这一列决定同一行该显示哪些操作。
             白标码只是登录页品牌、不是小程序入口，收进这里做副文本，不再单占一列。 -->
        <el-table-column label="接入方式" min-width="150">
          <template #default="{ row }">
            <el-tag :type="isIndependent(row) ? 'primary' : 'info'" effect="light" size="small">
              {{ isIndependent(row) ? '独立小程序' : '平台统一版' }}
            </el-tag>
            <div class="mode-subcell">
              <span
                v-if="row.loginCode"
                class="login-code-cell"
                role="button"
                tabindex="0"
                title="点击复制完整登录链接"
                @click="copyLoginLink(row)"
                @keyup.enter="copyLoginLink(row)"
                >{{ row.loginCode }}</span
              >
              <span v-else class="muted">未配置</span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="90" align="center">
          <template #default="{ row }">
            <el-tag :type="row.status === 'enabled' ? 'success' : 'info'" effect="light">
              {{ row.status === 'enabled' ? '运营中' : '已停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="employeeCount" label="员工数" width="90" align="center" v-if="!isPhone" />
        <el-table-column prop="adminCount" label="管理员数" width="100" align="center" v-if="!isPhone" />
        <el-table-column label="小程序" width="110" align="center">
          <template #default="{ row }">
            <el-tooltip :content="wxTip(row)" placement="top">
              <el-tag
                :type="isIndependent(row) ? (row.wxConfigured ? 'success' : 'warning') : 'info'"
                effect="light"
                size="small"
              >
                {{ isIndependent(row) ? (row.wxConfigured ? '已配置' : '未配置') : '平台版' }}
              </el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column label="授权" width="150" align="center">
          <template #default="{ row }">
            <el-tooltip :content="licTip(row)" placement="top">
              <el-tag :type="licTagType(row)" effect="light" size="small">{{ licText(row) }}</el-tag>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column label="存储" width="100" align="center" v-if="!isPhone">
          <template #default="{ row }">{{ fmtBytes(row.storageBytes) }}</template>
        </el-table-column>
        <!-- 手机宽度也保留：这一列带「绑定行业包 / 换包 / 可升级」写操作，不能随次要列一起收掉 -->
        <el-table-column label="行业包" width="240" align="center">
          <template #default="{ row }">
            <el-tooltip
              v-if="row.industryPackCode"
              :content="`${packName(row.industryPackCode)}（${row.industryPackCode}，${row.industryPackVersion || '版本未知'}）`"
              placement="top"
            >
              <el-tag type="success" effect="plain" size="small">
                {{ packName(row.industryPackCode) }}
              </el-tag>
            </el-tooltip>
            <!-- 过时：点击先拉升级预览（将更新 / 冲突保留 / 新增分类），确认后才按当前版本升级 -->
            <el-button
              v-if="row.industryPackOutdated"
              type="warning"
              link
              size="small"
              class="pack-upgrade-link"
              :disabled="locked"
              :loading="upgradingId === row.id"
              @click="confirmUpgradePack(row)"
              >可升级</el-button
            >
            <!-- 已绑定 → 换包；未绑定（存量/手动创建未选包）→ 首次绑包 -->
            <el-button
              v-if="row.industryPackCode"
              type="primary"
              link
              size="small"
              class="pack-action-link"
              :disabled="locked"
              @click="openSwitchPack(row)"
              >换包</el-button
            >
            <template v-else>
              <span class="muted">—</span>
              <el-button
                type="primary"
                link
                size="small"
                class="pack-action-link"
                :disabled="locked"
                @click="openBindPack(row)"
                >绑定行业包</el-button
              >
            </template>
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="180" show-overflow-tooltip v-if="!isPhone">
          <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
        </el-table-column>
        <!-- 操作区（迁移 0087）：主操作只留与接入方式无关的通用动作；
             凭据/版本/存储/白标码按模式收进「更多」，不让平台版企业对着一排用不到的按钮。 -->
        <el-table-column label="操作" width="320" fixed="right" align="center">
          <template #default="{ row }">
            <!-- flex 容器统一定齐：el-dropdown 是 inline-block（baseline 对齐），直接排在
                 el-button（inline-flex / middle）后会偏上，且拿不到按钮间的 margin。 -->
            <div class="row-actions">
            <el-button type="primary" link @click="openAdmins(row)">管理员</el-button>
            <!-- 独立版保留三个直达入口：历史使用习惯 + 凭据是阻塞性配置，不该藏两层菜单。
                 平台版不渲染这些按钮，避免对着一排用不到的配置入口。 -->
            <template v-if="isIndependent(row)">
              <el-button type="primary" link @click="openWX(row)">凭据</el-button>
              <el-button type="primary" link @click="openProfiles(row)">文件存储</el-button>
              <el-button type="primary" link @click="openReleases(row)">版本</el-button>
            </template>
            <el-button type="primary" link :disabled="locked" @click="openEdit(row)">编辑</el-button>
            <el-button type="primary" link @click="openLicense(row)">授权</el-button>
            <el-button
              v-if="row.status === 'enabled'"
              type="warning"
              link
              :disabled="locked"
              :loading="actingId === row.id"
              @click="toggleStatus(row)"
              >停用</el-button
            >
            <el-button
              v-else
              type="success"
              link
              :disabled="locked"
              :loading="actingId === row.id"
              @click="toggleStatus(row)"
              >启用</el-button
            >
            <el-dropdown trigger="click" @command="(cmd: string) => onMore(cmd, row)">
              <el-button type="primary" link>更多▾</el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <template v-if="isIndependent(row)">
                    <el-dropdown-item command="wx">小程序凭据</el-dropdown-item>
                    <el-dropdown-item command="releases">小程序版本</el-dropdown-item>
                  </template>
                  <template v-else>
                    <el-dropdown-item command="platformVersion">查看平台版本</el-dropdown-item>
                    <el-dropdown-item command="upgrade" :disabled="locked"
                      >升级为独立小程序</el-dropdown-item
                    >
                  </template>
                  <el-dropdown-item command="brand">登录品牌（白标码）</el-dropdown-item>
                  <el-dropdown-item command="storage">文件存储（覆盖）</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
            </div>
          </template>
        </el-table-column>
      </el-table>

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

    <!-- 开通企业 -->
    <el-dialog v-model="createVisible" title="开通企业" width="480px" class="resp-dialog" @closed="resetCreate">
      <el-form ref="createFormRef" :model="createForm" :rules="createRules" label-width="110px">
        <el-form-item label="企业名称" prop="name">
          <el-input v-model="createForm.name" placeholder="如：廊坊市XX科技有限公司" clearable />
        </el-form-item>
        <el-form-item label="企业简称">
          <el-input
            v-model="createForm.shortName"
            placeholder="侧边栏品牌名，留空默认微传名片"
            clearable
          />
        </el-form-item>
        <el-form-item label="登录白标码">
          <el-input
            v-model="createForm.loginCode"
            placeholder="选填，如 /langhui"
            clearable
          />
        </el-form-item>
        <el-form-item label="行业包">
          <el-select
            v-model="createForm.industryPackCode"
            placeholder="不选 = 不套用行业包"
            clearable
            style="width: 100%"
            @change="createPreviewOpen = true"
          >
            <el-option
              v-for="p in packs"
              :key="p.code"
              :label="`${p.name}（v${p.version}）`"
              :value="p.code"
              :disabled="p.status !== 'stable'"
            >
              <span>{{ p.name }}（v{{ p.version }}）</span>
              <span v-if="p.status !== 'stable'" class="opt-hint">已退役，不能用于开通</span>
            </el-option>
          </el-select>
          <div class="form-hint">
            选了包就按行业一步到位：外观、分类骨架、板块标题、留资入口与承诺天数一次性套上。分类骨架见下方预览。<strong>失败会整体回滚</strong>，不会留下半套配置。
          </div>
          <!-- 预览：包里的分类是「数组顺序 = 小程序 Tab 顺序」，必须按 sort 展示，
               否则运营以为可以随便调顺序，实际以数组为准。文案/流程/素材与清单同源，
               运营不用打开行业包页也能看清「这一包到底改了什么」 -->
          <div v-if="selectedPack" class="pack-preview">
            <div
              class="preview-toggle"
              role="button"
              tabindex="0"
              :aria-expanded="createPreviewOpen"
              @click="createPreviewOpen = !createPreviewOpen"
              @keydown.enter.prevent="createPreviewOpen = !createPreviewOpen"
              @keydown.space.prevent="createPreviewOpen = !createPreviewOpen"
            >
              <span>包内容预览</span>
              <span class="preview-toggle-hint">{{ createPreviewOpen ? '收起' : '展开' }}</span>
            </div>
            <div v-show="createPreviewOpen" class="preview-detail">
            <div class="preview-row">
              <span class="preview-label">外观</span>
              <span
                v-if="appearanceColor(selectedPack)"
                class="color-swatch"
                :style="{ backgroundColor: appearanceColor(selectedPack) }"
              />
              <span>{{ styleName(selectedPack) }}</span>
              <span class="appearance-color">
                {{ brandColorName(selectedPack) }}{{ strengthText(selectedPack) }}
              </span>
            </div>
            <div class="preview-row">
              <span class="preview-label">板块标题</span>
              <div class="cat-tags">
                <el-tag v-for="t in selectedPackTitles" :key="t.label" size="small" effect="plain">
                  {{ t.label }}：{{ t.value }}
                </el-tag>
              </div>
            </div>
            <div class="preview-row">
              <span class="preview-label">流程</span>
              <span class="preview-val">{{ selectedPackWorkflow }}</span>
            </div>
            <div class="preview-row" v-if="selectedPack.poster">
              <span class="preview-label">海报默认</span>
              <span class="preview-val">{{ packPosterSummary(selectedPack) }}</span>
            </div>
            <div class="preview-row" v-if="selectedPack.assets.iconKeywords.length">
              <span class="preview-label">推荐图标</span>
              <div class="cat-tags">
                <el-tag v-for="k in selectedPack.assets.iconKeywords" :key="k" size="small" effect="plain">
                  {{ k }}
                </el-tag>
              </div>
            </div>
            <div class="preview-row">
              <span class="preview-label">分类</span>
              <div class="cat-tags">
                <el-tag v-for="c in selectedPack.categories" :key="c.sort" size="small" effect="plain">
                  {{ c.name }}
                </el-tag>
              </div>
            </div>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="业绩分类" v-if="!createForm.industryPackCode">
          <el-checkbox v-model="createForm.seedCategories">复制分类模板（经典业绩 8 类）</el-checkbox>
          <div class="form-hint">
            不勾则一个分类都没有，企业管理员得先自建分类才能录案例；模板只带名称，可改名可删。
          </div>
        </el-form-item>
        <el-form-item label="业绩分类" v-else>
          <div class="form-hint">
            分类由所选行业包决定，这里不再单独选择。想自己定分类就不选包。
          </div>
        </el-form-item>
        <el-divider content-position="left">
          <span class="divider-hint">企业管理员（选填，留空稍后添加）</span>
        </el-divider>
        <el-form-item label="管理员用户名" prop="adminUsername">
          <el-input v-model="createForm.adminUsername" placeholder="登录账号" clearable />
        </el-form-item>
        <el-form-item label="管理员密码" prop="adminPassword">
          <el-input v-model="createForm.adminPassword" placeholder="登录密码" clearable />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="creating" @click="submitCreate">开通</el-button>
      </template>
    </el-dialog>

    <!-- 编辑企业（名称 / 简称） -->
    <el-dialog v-model="editVisible" title="编辑企业" width="480px" @closed="resetEdit">
      <el-form ref="editFormRef" :model="editForm" :rules="editRules" label-width="110px">
        <el-form-item label="企业名称" prop="name">
          <el-input v-model="editForm.name" placeholder="如：廊坊市XX科技有限公司" clearable />
        </el-form-item>
        <el-form-item label="企业简称">
          <el-input
            v-model="editForm.shortName"
            placeholder="侧边栏「简称 · 管理后台」品牌名，留空默认「微传名片」"
            clearable
          />
        </el-form-item>
        <el-form-item label="登录白标码">
          <el-input
            v-model="editForm.loginCode"
            placeholder="选填；登录链接形如 /langhui，留空清除"
            clearable
          />
        </el-form-item>
        <el-form-item label="备份存储（本企业）">
          <el-switch
            v-model="editForm.localMirrorEnabled"
            class="mirror-switch"
          />
          <span class="edit-tip">
            开启后，该企业上传到云桶的图片 / 视频会在上传成功后异步回拉一份到备份存储目录。只做备份，不改变出参地址；关闭不影响已备份的副本。需「系统设置 → 备份存储开关」总闸同时开启才会真正生效，只在这里开不会备份。
          </span>
        </el-form-item>
        <div class="edit-tip">
          简称修改后同步后台侧边栏品牌名（留空默认「微传名片」）；公司信息里的简称（仅小程序展示）不受影响，由企业管理员在「公司信息」页维护。登录白标码留空将清除该企业白标，登录页回落全局品牌。
        </div>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="editing" @click="submitEdit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 绑定 / 更换行业包（仅平台超管；未绑 → 首次绑包，已绑 → 换包） -->
    <el-dialog
      v-model="packBindVisible"
      :title="packBindMode === 'bind' ? '绑定行业包' : '更换行业包'"
      width="520px"
      class="resp-dialog"
      @closed="resetPackBind"
    >
      <el-alert
        v-if="packBindMode === 'bind'"
        type="info"
        :closable="false"
        show-icon
        class="pack-bind-tip"
        title="只补默认，不覆盖客户改过的项"
        description="只补默认，不覆盖客户改过的项：当前仍是默认值的字段采用行业包默认；客户改过的字段保留；分类只补包里新增的名称，不删除、不改名、不改动已有分类。失败会整体回滚。"
      />
      <el-alert
        v-else
        type="warning"
        :closable="false"
        show-icon
        class="pack-bind-tip"
        title="换包不删除已有分类与案例"
        description="换包不删除已有分类与案例：客户没改过的项采用新包默认，改过的保留；旧分类与案例全部保留，只补新包新增分类。默认停用旧包独有分类（只关开关不删除，可在「业绩分类」页重新启用），改名/自建与目标包同名分类不动。失败会整体回滚。"
      />
      <el-form label-width="90px">
        <el-form-item label="目标行业包">
          <el-select
            v-model="packBindCode"
            placeholder="选择行业包"
            clearable
            style="width: 100%"
            @change="onSwitchPackChange"
          >
            <el-option
              v-for="p in bindPackOptions"
              :key="p.code"
              :label="`${p.name}（v${p.version}）`"
              :value="p.code"
            />
          </el-select>
          <div class="form-hint">
            {{
              packBindMode === 'bind'
                ? `为「${packBindCompany?.name || ''}」首次绑定行业包，绑定后可在列表看到包与版本`
                : `「${packBindCompany?.name || ''}」当前：${packName(packBindCompany?.industryPackCode || '')}（${packBindCompany?.industryPackCode || ''}，${packBindCompany?.industryPackVersion || '版本未知'}）`
            }}
          </div>
        </el-form-item>
        <el-form-item v-if="packBindMode === 'switch'" label="旧分类">
          <el-checkbox v-model="disableOldPackCategories">
            停用旧包独有分类（不删除，可在「业绩分类」页重新启用）
          </el-checkbox>
        </el-form-item>
      </el-form>
      <div v-if="bindSelectedPack" class="pack-preview">
        <div
          class="preview-toggle"
          role="button"
          tabindex="0"
          :aria-expanded="bindPreviewOpen"
          @click="bindPreviewOpen = !bindPreviewOpen"
          @keydown.enter.prevent="bindPreviewOpen = !bindPreviewOpen"
          @keydown.space.prevent="bindPreviewOpen = !bindPreviewOpen"
        >
          <span>包内容预览</span>
          <span class="preview-toggle-hint">{{ bindPreviewOpen ? '收起' : '展开' }}</span>
        </div>
        <div v-show="bindPreviewOpen" class="preview-detail">
        <div class="preview-row">
          <span class="preview-label">外观</span>
          <span
            v-if="appearanceColor(bindSelectedPack)"
            class="color-swatch"
            :style="{ backgroundColor: appearanceColor(bindSelectedPack) }"
          />
          <span>{{ styleName(bindSelectedPack) }}</span>
          <span class="appearance-color">
            {{ brandColorName(bindSelectedPack) }}{{ strengthText(bindSelectedPack) }}
          </span>
        </div>
        <div class="preview-row">
          <span class="preview-label">板块标题</span>
          <div class="cat-tags">
            <el-tag v-for="t in bindPackTitles" :key="t.label" size="small" effect="plain">
              {{ t.label }}：{{ t.value }}
            </el-tag>
          </div>
        </div>
        <div class="preview-row">
          <span class="preview-label">流程</span>
          <span class="preview-val">{{ bindPackWorkflow }}</span>
        </div>
        <div class="preview-row" v-if="bindSelectedPack.poster">
          <span class="preview-label">海报默认</span>
          <span class="preview-val">{{ packPosterSummary(bindSelectedPack) }}</span>
        </div>
        <div class="preview-row">
          <span class="preview-label">分类</span>
          <div class="cat-tags">
            <el-tag v-for="c in bindSelectedPack.categories" :key="c.sort" size="small" effect="plain">
              {{ c.name }}
            </el-tag>
          </div>
        </div>
        </div>
      </div>

      <!-- 换包预览：客户改过的冲突项可逐项选「保留当前值 / 采用新包默认」，与升级同款。
           预览只读且与换包共用后端计划，看到的清单就是实际会执行的。 -->
      <div v-if="packBindMode === 'switch' && switchPreview" class="switch-conflicts">
        <div class="upgrade-head">
          从 v{{ switchPreview.fromVersion }} 换到 v{{ switchPreview.toVersion }} 的影响：
        </div>
        <div class="upgrade-section">
          <div class="upgrade-title">将更新（客户没改过，采用新包默认）</div>
          <div v-if="switchPreview.applied.length" class="upgrade-list">
            <div v-for="c in switchPreview.applied" :key="c.field" class="upgrade-item">
              <span class="upgrade-label">{{ c.label }}</span>
              <span class="upgrade-from">{{ c.from }}</span>
              <span class="upgrade-arrow">→</span>
              <span class="upgrade-to">{{ c.to }}</span>
            </div>
          </div>
          <div v-else class="upgrade-empty">没有需要更新的项</div>
        </div>
        <div class="upgrade-section">
          <div class="upgrade-title">冲突项（客户已改，默认保留；可逐项采用新包）</div>
          <div v-if="switchPreview.kept.length" class="upgrade-list">
            <div v-for="c in switchPreview.kept" :key="c.field" class="upgrade-item upgrade-conflict">
              <span class="upgrade-label">{{ c.label }}</span>
              <span class="upgrade-kept">当前值「{{ c.from }}」</span>
              <span class="upgrade-muted">新包默认「{{ c.to }}」</span>
              <el-radio-group v-model="switchChoices[c.field]" size="small" class="upgrade-choice">
                <el-radio value="keep">保留当前值</el-radio>
                <el-radio value="adopt">采用新包</el-radio>
              </el-radio-group>
            </div>
          </div>
          <div v-else class="upgrade-empty">没有冲突项</div>
        </div>
        <div v-if="switchPreview.addedCategories.length" class="upgrade-section">
          <div class="upgrade-title">新增分类（将补进企业分类）</div>
          <div class="cat-tags">
            <el-tag v-for="name in switchPreview.addedCategories" :key="name" size="small" effect="plain">
              {{ name }}
            </el-tag>
          </div>
        </div>
        <div v-if="switchPreview.filledCategoryIcons.length" class="upgrade-section">
          <div class="upgrade-title">补默认封面（原封面为空的已有分类，客户已设图不覆盖）</div>
          <div class="cat-tags">
            <el-tag v-for="name in switchPreview.filledCategoryIcons" :key="name" size="small" effect="plain">
              {{ name }}
            </el-tag>
          </div>
        </div>
      </div>
      <div v-else-if="packBindMode === 'switch' && switchPreviewLoading" class="upgrade-empty">
        正在加载换包预览…
      </div>
      <template #footer>
        <el-button @click="packBindVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="packBinding"
          :disabled="locked || !bindSelectedPack"
          @click="submitPackBind"
        >
          {{ packBindMode === 'bind' ? '绑定' : '确认更换' }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 升级行业包：先展示升级预览（将更新 / 冲突项 / 新增分类），确认后才写库。
         预览与升级共用后端同一套计划；冲突项默认保留客户当前值，可逐项选择「采用新版本」。 -->
    <el-dialog
      v-model="upgradeDialogVisible"
      title="升级行业包"
      width="560px"
      class="resp-dialog"
      @closed="resetUpgradeDialog"
    >
      <template v-if="upgradePreview && upgradeCompanyRow">
        <p class="upgrade-head">
          将把「{{ upgradeCompanyRow.name }}」的行业包从 v{{ upgradePreview.fromVersion }} 升级到 v{{
            upgradePreview.toVersion
          }}：
        </p>
        <div class="upgrade-section">
          <div class="upgrade-title">将更新（采用新版本默认值）</div>
          <div v-if="upgradePreview.applied.length" class="upgrade-list">
            <div v-for="c in upgradePreview.applied" :key="c.field" class="upgrade-item">
              <span class="upgrade-label">{{ c.label }}</span>
              <span class="upgrade-from">{{ c.from }}</span>
              <span class="upgrade-arrow">→</span>
              <span class="upgrade-to">{{ c.to }}</span>
            </div>
          </div>
          <div v-else class="upgrade-empty">没有需要更新的项</div>
        </div>
        <div class="upgrade-section">
          <div class="upgrade-title">冲突项（客户已改，默认保留当前值；可逐项选择）</div>
          <div v-if="upgradePreview.kept.length" class="upgrade-list">
            <div v-for="c in upgradePreview.kept" :key="c.field" class="upgrade-item upgrade-conflict">
              <span class="upgrade-label">{{ c.label }}</span>
              <span class="upgrade-kept">当前值「{{ c.from }}」</span>
              <span class="upgrade-muted">新版本默认「{{ c.to }}」</span>
              <el-radio-group v-model="upgradeChoices[c.field]" size="small" class="upgrade-choice">
                <el-radio value="keep">保留当前值</el-radio>
                <el-radio value="adopt">采用新版本</el-radio>
              </el-radio-group>
            </div>
          </div>
          <div v-else class="upgrade-empty">没有冲突项</div>
        </div>
        <div class="upgrade-section">
          <div class="upgrade-title">新增分类（将补进企业分类）</div>
          <div v-if="upgradePreview.addedCategories.length" class="cat-tags">
            <el-tag v-for="name in upgradePreview.addedCategories" :key="name" size="small" effect="plain">
              {{ name }}
            </el-tag>
          </div>
          <div v-else class="upgrade-empty">没有新增分类</div>
        </div>
        <div v-if="upgradePreview.keptCategories.length" class="upgrade-section">
          <div class="upgrade-title">客户删改的分类（不复活）</div>
          <div class="cat-tags">
            <el-tag
              v-for="name in upgradePreview.keptCategories"
              :key="name"
              size="small"
              type="info"
              effect="plain"
            >
              {{ name }}
            </el-tag>
          </div>
        </div>
        <div v-if="upgradePreview.filledCategoryIcons.length" class="upgrade-section">
          <div class="upgrade-title">补默认封面（原封面为空的已有分类，客户已设图不覆盖）</div>
          <div class="cat-tags">
            <el-tag v-for="name in upgradePreview.filledCategoryIcons" :key="name" size="small" effect="plain">
              {{ name }}
            </el-tag>
          </div>
        </div>
        <p class="upgrade-foot">
          冲突项不选时保留客户当前值，选「采用新版本」的项会改成新版本默认值；分类只补新版本新增的，不删除、不改名、不调整已有分类；升级失败会整体回滚，不影响现网。
        </p>
      </template>
      <template #footer>
        <el-button @click="upgradeDialogVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="upgradingId === upgradeCompanyRow?.id"
          :disabled="locked"
          @click="submitUpgradePack"
          >确认升级</el-button
        >
      </template>
    </el-dialog>

    <!-- 企业管理员管理 -->
    <el-dialog v-model="adminsVisible" :title="`管理员管理 - ${currentCompany?.name || ''}`" width="680px">
      <div class="admin-add-bar">
        <el-input v-model="newAdmin.username" placeholder="用户名" style="width: 180px" clearable />
        <el-input v-model="newAdmin.password" placeholder="密码" style="width: 180px" clearable />
        <el-button
          type="primary"
          :icon="Plus"
          :disabled="locked"
          :loading="addingAdmin"
          @click="submitAddAdmin"
          >添加</el-button
        >
      </div>
      <el-table :data="admins" v-loading="adminsLoading" border stripe max-height="360">
        <el-table-column prop="id" label="编号" width="70" align="center" />
        <el-table-column prop="username" label="用户名" min-width="160" show-overflow-tooltip />
        <!-- 微信绑定本来在后台完全看不见（admins.wx_openid 是 json:"-"），
             企业管理员能不能用小程序免密审批，全靠这一列回答。窄弹窗只露状态标签。 -->
        <el-table-column prop="wechatBound" label="微信绑定" width="110" align="center">
          <template #default="{ row }">
            <WechatBindingCell :bound="!!row.wechatBound" :masked="row.wxOpenidMasked" compact />
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="180" show-overflow-tooltip>
          <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
        </el-table-column>
        <!-- 平台超管帮企业管理员重设密码：企业管理员自己改密要原密码，忘了就只能等平台重置 -->
        <el-table-column label="操作" width="100" align="center" fixed="right">
          <template #default="{ row }">
            <el-button
              type="warning"
              link
              :disabled="locked"
              :loading="resettingAdminId === row.id"
              @click="resetAdmin(row)"
              >重置密码</el-button
            >
          </template>
        </el-table-column>
      </el-table>
    </el-dialog>

    <!-- 重置后的初始密码：只出现一次，必须当场转交 -->
    <el-dialog v-model="pwdVisible" title="密码已重置" width="480px" @closed="clearPwd">
      <div class="pwd-tip">
        已将企业名称、管理员账号、初始密码和后台地址复制到剪贴板，可直接粘贴发送给企业管理员。
      </div>
      <pre class="pwd-share">{{ pwdShareText }}</pre>
      <div v-if="pwdAutoCopied" class="pwd-copied">已自动复制，粘贴即可发送</div>
      <div v-else class="pwd-warn">剪贴板不可用，请手动复制上方内容</div>
      <div class="pwd-box">{{ pwdText }}</div>
      <div class="pwd-warn">
        初始密码由服务端生成、随机不可预测，且<b>只在这一次返回里出现</b>——库里只存哈希，谁也读不回来。
        关闭后若没记下，只能再点一次「重置密码」重来（同样会把对方当前会话挤下线）。
      </div>
      <template #footer>
        <el-button @click="copyPwdShare()">重新复制</el-button>
        <el-button type="primary" @click="pwdVisible = false">我已知悉</el-button>
      </template>
    </el-dialog>

    <!-- 租户小程序凭据（企业独立版小程序：一个企业一个 appid） -->
    <el-dialog
      v-model="wxVisible"
      class="wx-cred-dialog"
      :title="`小程序凭据 - ${currentCompany?.name || ''}`"
      width="640px"
      :align-center="true"
      @closed="resetWX"
    >
      <el-alert
        v-if="wxForm.configured"
        type="success"
        :closable="false"
        show-icon
        title="该企业已配置独立小程序"
        description="企业员工登录、生成海报小程序码，用的都是这份凭据。"
        style="margin-bottom: 14px"
      />
      <el-alert
        v-else-if="wxForm.appId"
        type="warning"
        :closable="false"
        show-icon
        title="只填了 AppID，AppSecret 为空，当前仍回落到平台全局小程序"
        description="半份凭据不能用。请在下面补填 AppSecret 后保存；若不再使用这家企业的自有小程序，点下方「清空该企业全部凭据」回落平台统一版。"
        style="margin-bottom: 14px"
      />
      <el-alert
        v-else
        type="warning"
        :closable="false"
        show-icon
        title="未配置，当前回落到平台全局小程序"
        description="不配置也能用，但企业员工的小程序码会指向平台小程序，扫码进的是平台侧页面。企业有自己小程序时请填写下面两项。"
        style="margin-bottom: 14px"
      />
      <!-- label-position=top：字段名放到输入框上方独占一行。「管理员待办模板 ID」这类
           长标签在左置布局里会被 96px 的 label 挤成竖排（截图反馈），顶部对齐后既不换行、
           也不用为最长标签把 label 列撑到 150px 而吃掉输入区。 -->
      <el-form ref="wxFormRef" v-loading="wxLoading" :model="wxForm" :rules="wxRules" label-position="top">
        <div class="wx-section-title">基础凭据</div>
        <el-form-item label="AppID" prop="appId">
          <el-input v-model="wxForm.appId" placeholder="该企业的小程序 AppID，以 wx 开头" clearable />
        </el-form-item>
        <el-form-item label="AppSecret" prop="appSecret">
          <el-input
            v-model="wxForm.appSecret"
            type="password"
            show-password
            :placeholder="wxSecretPlaceholder"
            @input="wxForm.clearAppSecret = false"
          />
          <div v-if="wxForm.configured" class="wx-key-actions">
            <span>{{ wxForm.clearAppSecret ? '保存后将清空 AppSecret' : '留空 = 保持不变' }}</span>
            <el-button link type="danger" size="small" @click="clearSecretField('appSecret')">清空 AppSecret</el-button>
          </div>
        </el-form-item>
        <!-- 上传密钥与 AppSecret 是两把不同的钥匙：AppSecret 换 token 调提审/发布接口，
             上传密钥（private.key）才能把代码传到微信。没配也不影响用「登记版本」走 CI 上传，
             只是后台的「上传代码」按钮会不可用。
             必须是多行 textarea：PEM 私钥有换行，用单行 password 框粘贴会把换行吞成空格，
             存进去后端就解析不了（后端 normalizeKey 兼容这种存量数据，但新配置不该再被破坏）。 -->
        <el-form-item label="上传密钥">
          <el-input
            v-model="wxForm.uploadKey"
            type="textarea"
            :rows="5"
            class="wx-key-textarea"
            :placeholder="wxUploadKeyPlaceholder"
            resize="vertical"
            @input="wxForm.clearUploadKey = false"
          />
          <div v-if="wxForm.uploadKeyConfigured" class="wx-key-actions">
            <span>{{ wxForm.clearUploadKey ? '保存后将清空上传密钥' : '留空 = 保持不变' }}</span>
            <el-button link type="danger" size="small" @click="clearSecretField('uploadKey')">清空上传密钥</el-button>
          </div>
        </el-form-item>
        <div v-if="wxForm.configured" class="wx-clear-all">
          <el-button link type="danger" size="small" @click="clearAllWXCredentials">清空该企业全部凭据，回落平台统一版</el-button>
        </div>
        <div class="wx-section-title">订阅消息（三套场景各自独立）</div>
        <p class="wx-section-hint">审核结果通知发给提交申请的员工，管理员待办提醒发给企业管理员，新线索提醒发给名片主人（员工）。三者收件人、跳转页、一次性订阅配额都不同，不能共用。仅企业独立版小程序需要：模板与 AppID 绑定，须配在本企业自己账号下（用平台模板会因 AppID 不符被拒）；平台模式全部留空，走系统设置 → 订阅消息里的全局模板。</p>
        <!-- 审核结果订阅通知模板：仅企业独立版小程序需要。模板与 AppID 绑定，
             必须配在「本企业自己账号」下，用平台的模板会因 AppID 不符被拒。
             平台模式（本企业无独立 AppID）留空即可，走系统设置里的全局模板。 -->
        <el-form-item label="审核结果通知 · 模板 ID">
          <el-input
            v-model="wxForm.subscribeTmplId"
            placeholder="发给提交申请的员工；填本企业账号下的模板 ID，平台模式留空"
            clearable
          />
        </el-form-item>
        <el-form-item label="审核结果通知 · 字段顺序">
          <el-input
            v-model="wxForm.subscribeTmplFields"
            placeholder="照抄模板详情里的字段名，逗号分隔；如 thing5,phrase1,thing4（顺序=审核事项/审核结果/备注，第二项须为 ≤5 字短语）；留空用默认"
            clearable
          />
        </el-form-item>
        <!-- 管理员待办提醒模板：收件人是企业管理员、点开进工作台，与员工审核结果不是一回事。
             微信一次性订阅按模板计配额，不能共用审核模板；独立版仍必须配本企业账号下的模板。 -->
        <el-form-item label="管理员待办提醒 · 模板 ID">
          <el-input
            v-model="wxForm.adminTodoTmplId"
            placeholder="发给企业管理员；填本企业账号下的待办模板 ID，平台模式留空"
            clearable
          />
        </el-form-item>
        <el-form-item label="管理员待办提醒 · 字段顺序">
          <el-input
            v-model="wxForm.adminTodoTmplFields"
            placeholder="模板字段名，逗号分隔（顺序=待办事项/待办内容/备注）；留空用默认"
            clearable
          />
        </el-form-item>
        <!-- 新线索提醒模板：收件人是名片主人本人、点开进员工线索页，与前两套都不同。
             微信一次性订阅按模板计配额，不能共用；独立版仍必须配本企业账号下的模板。 -->
        <el-form-item label="新线索提醒 · 模板 ID">
          <el-input
            v-model="wxForm.leadNotifyTmplId"
            placeholder="发给名片主人（员工）；填本企业账号下的留言模板 ID，平台模式留空"
            clearable
          />
        </el-form-item>
        <el-form-item label="新线索提醒 · 字段顺序">
          <el-input
            v-model="wxForm.leadNotifyTmplFields"
            placeholder="模板字段名，逗号分隔（顺序=留言标题/留言内容/温馨提示）；留空用默认"
            clearable
          />
        </el-form-item>
        <div class="wx-section-title">代码上传（后台代传时可选）</div>
        <p class="wx-section-hint">每家客户的小程序是独立发布的，品牌名编译期写进源码，所以各用一份源码目录。留空则使用系统设置里的全局「小程序源码目录」（MP_SOURCE_DIR）。</p>
        <el-form-item label="该企业小程序源码目录">
          <el-input v-model="wxForm.sourceDir" placeholder="源码目录：服务器上含 project.config.json 的路径，如 /www/wwwroot/.../miniprogram-langhui；留空用全局" clearable />
        </el-form-item>
        <div class="wx-section-title">平台代发</div>
        <el-form-item label="允许平台代发小程序版本">
          <el-switch v-model="wxForm.releaseEnabled" />
          <p class="wx-switch-tip">
            开启时，平台可代这家企业提交审核 / 发布 / 撤回小程序版本；关闭后这些操作一律被拒，企业需自己登微信公众平台处理。
          </p>
        </el-form-item>
        <div class="wx-tip">
          <p><b>密钥留空 = 保持不变</b>：AppSecret 与上传密钥都不回读明文，输入框显示空白只是「没改」，不会清掉已存的值。</p>
          <p>需要删除某一项时，点该输入框下方的「清空」按钮；保存前会再确认一次。只改一项不会影响另一项。</p>
          <p>凭据从小程序公众平台 → 开发管理 → 开发设置里获取，需与后台配置的「小程序业务域名」一致。</p>
          <p>上传密钥只给后台的「上传代码」用；清空后上传将改用平台全局配置的那把（系统设置 → 小程序代码上传密钥）。</p>
        </div>
      </el-form>
      <template #footer>
        <el-button @click="wxVisible = false">取消</el-button>
        <el-button type="primary" :loading="savingWX" @click="submitWX">保存</el-button>
      </template>
    </el-dialog>

    <!-- 小程序版本发布（代租户上传代码 / 提审 / 发布 / 撤回） -->
    <MPReleaseDialog v-model="releasesVisible" :company="releasesCompany" />

    <!-- 授权与存储配额：试用转正 / 延期 / 改席位 / 单独放大存储上限 -->
    <el-dialog
      v-model="licVisible"
      :title="`授权与配额 - ${licCompany?.name || ''}`"
      width="560px"
      @closed="resetLicense"
    >
      <div v-loading="licLoading">
        <el-alert
          v-if="licInfo && !licInfo.exists"
          type="info"
          :closable="false"
          show-icon
          title="该企业尚未配置授权（不受席位与到期限制）"
          description="存量企业升级后都是这个状态。新开通的企业会自动拿到试用授权；要约束它，请在下面显式填写后保存。"
          style="margin-bottom: 14px"
        />
        <el-alert
          v-else-if="licInfo && licInfo.expired"
          type="error"
          :closable="false"
          show-icon
          title="授权已过期：该企业后台已降级为只读"
          description="员工与管理员仍能登录查看，但所有写操作会被拒绝。续费后把到期日改到未来再保存即可恢复。"
          style="margin-bottom: 14px"
        />
        <el-alert
          v-else-if="licInfo && licInfo.edition === 'trial'"
          type="warning"
          :closable="false"
          show-icon
          :title="`试用授权（${licInfo.trial.days} 天 · ${licInfo.trial.seats} 席）`"
          :description="`当前已建 ${licInfo.employeeCount} 个员工；到期日 ${licInfo.expiresAt || '未设置'}。到期后自动降级只读，续费后把到期日改到未来保存即可恢复。`"
          style="margin-bottom: 14px"
        />

        <el-form label-width="110px">
          <el-form-item label="版本标识">
            <el-select v-model="licForm.edition" style="width: 100%">
              <el-option label="试用" value="trial" />
              <el-option label="正式（付费）" value="platform" />
              <el-option label="独立部署" value="private" />
              <el-option label="未设置（不影响强制）" value="" />
            </el-select>
          </el-form-item>
          <el-form-item label="员工席位">
            <el-input-number v-model="licForm.seats" :min="0" :max="100000" :step="1" />
            <span class="lic-hint">0 = 不限制（含审批开通的申请）</span>
          </el-form-item>
          <el-form-item label="到期日">
            <el-date-picker
              v-model="licForm.expiresAt"
              type="date"
              value-format="YYYY-MM-DD"
              placeholder="留空 = 不过期"
              style="width: 100%"
            />
          </el-form-item>
          <el-form-item label="功能开关">
            <el-input v-model="licForm.features" placeholder="逗号分隔（如 mp_release）；留空 = 全部开通" />
          </el-form-item>
          <el-divider content-position="left">
            <span class="lic-hint">存储配额</span>
          </el-divider>
          <el-form-item label="存储上限">
            <el-input-number v-model="licForm.quotaMb" :min="0" :max="1048576" :step="100" :disabled="!storage.platformQuotaApplies" />
            <span class="lic-hint">
              <template v-if="storage.platformQuotaApplies">
                MB；0 = 跟随全局（{{ storage.quotaGlobal > 0 ? `${storage.quotaGlobal} MB` : '当前不限' }}）。
                本企业已用 {{ fmtBytes(storage.bytes) }}，统计自本功能启用起累计，不含历史文件。
              </template>
              <template v-else>
                该企业使用自有存储，平台配额不限制其上传（仅计量展示，已用 {{ fmtBytes(storage.bytes) }}）；此项不可设置。
              </template>
            </span>
          </el-form-item>
        </el-form>
      </div>
      <template #footer>
        <el-button @click="licVisible = false">取消</el-button>
        <el-button type="primary" :loading="licSaving" @click="submitLicense">保存</el-button>
      </template>
    </el-dialog>

    <!-- 文件存储：平台统一维护的多套配置（可切换、凭据不回显、即时生效、可迁移）。
         它也是 cmd/nginx-snippets 生成 /uploads/t/<cid>/ 回源段的唯一数据源，
         所以「客户自己的桶」与「接入层回源」是同一份配置，不再有两个入口。 -->
    <el-dialog v-model="profileVisible" :title="`文件存储 · ${profileCompany?.name || ''}`" width="520px">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        class="profile-dialog-alert"
        title="选择本企业使用哪一套文件存储"
        description="保存后新上传立即生效，历史对象不会自动搬迁。不选则继承「存储与分发 → 绑定关系」里的全局默认。"
      />
      <el-form label-width="110px" size="small">
        <el-form-item label="文件存储">
          <el-select v-model="profileStorageId" placeholder="继承全局默认" clearable style="width: 100%">
            <el-option v-for="p in profileOptions.storages" :key="p.id" :label="p.name" :value="p.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="CDN 分发">
          <el-select v-model="profileDeliveryId" placeholder="不启用 CDN" clearable style="width: 100%">
            <el-option v-for="p in profileOptions.deliveries" :key="p.id" :label="p.name" :value="p.id" />
          </el-select>
        </el-form-item>
      </el-form>
      <div class="profile-dialog-note">
        当前：{{ profileHasBinding ? '本企业单独绑定' : '继承全局默认' }}
      </div>
      <template #footer>
        <el-button @click="profileVisible = false">取消</el-button>
        <el-button :disabled="!profileHasBinding" @click="resetProfiles">恢复继承</el-button>
        <el-button type="primary" :loading="profileSaving" @click="saveProfiles">保存</el-button>
      </template>
    </el-dialog>

    <!-- 保存绑定后要刷新列表：这家的存储口径变了，
         平台配额是否适用与用量展示都会跟着变，不刷新会看到旧结论。 -->
  </div>
</template>

<script setup lang="ts">
const { isPhone } = useBreakpoint()
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { Plus, Refresh, Search } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import {
  createCompany,
  createCompanyAdmin,
  getCompanyLicense,
  getCompanyWXApp,
  getStorageUsage,
  listCompanies,
  listCompanyAdmins,
  resetCompanyAdminPassword,
  saveCompanyLicense,
  saveCompanyWXApp,
  saveStorageQuota,
  setCompanyMPMode,
  setCompanyStatus,
  updateCompany,
  type CompanyItem,
  type CompanyLicense,
} from '@/api/tenants'
import {
  bindCompanyIndustryPack,
  listIndustryPacks,
  previewCompanyIndustryPack,
  previewCompanyPackSwitch,
  switchCompanyIndustryPack,
  upgradeCompanyIndustryPack,
  type IndustryPack,
  type IndustryPackApplyResult,
  type IndustryPackUpgradePreview,
} from '@/api/industryPacks'
import {
  listStorageProfiles, listDeliveryProfiles, listStorageBindings,
  saveCompanyBinding, resetCompanyBinding,
} from '@/api/storageProfiles'
import MPReleaseDialog from '@/components/MPReleaseDialog.vue'
import WechatBindingCell from '@/components/WechatBindingCell.vue'
import { formatDateTime } from '@/utils/datetime'
import { useAuthStore } from '@/store/auth'
import { useBreakpoint } from '@/composables/useBreakpoint'
// 服务端分页：租户数会随业务增长，关键字（名称/简称）也交给后端匹配
import { useServerTable } from '@/composables/useServerTable'

const auth = useAuthStore()
// 独立版企业锁定（后台「系统设置 → independent_lock」）：企业管理页整体只读。
// 写按钮已 disabled，这里再加一道入口守卫——防止快捷键 / 残留弹窗绕过界面禁用。
// 后端 writeLocked 才是最终防线，前端只是避免「点了才报错」。
const locked = computed(() => auth.independentLock)

// 复合筛选在闭包里读，loader 签名仍是 useServerTable 约定的 {page,size,keyword}；
// 后端对派生筛选（授权/微信凭据/可升级）先算全集再分页，total 与页码都按筛后结果算。
const statusFilter = ref('')
const mpModeFilter = ref('')
const licenseFilter = ref('')
const wxFilter = ref('')
const packFilter = ref('')
const { rows, keyword, currentPage, size, total, loading, load } = useServerTable((q) => {
  const { keyword: kw, ...rest } = q
  return listCompanies({
    ...rest,
    ...(kw ? { keyword: kw } : {}),
    ...(statusFilter.value ? { status: statusFilter.value } : {}),
    ...(mpModeFilter.value ? { mpMode: mpModeFilter.value } : {}),
    ...(licenseFilter.value ? { license: licenseFilter.value } : {}),
    ...(wxFilter.value ? { wxConfigured: wxFilter.value } : {}),
    ...(packFilter.value ? { pack: packFilter.value } : {}),
  })
})
// 切到非第 1 页时靠 watcher 回第 1 页触发一次加载，避免重复请求
watch([statusFilter, mpModeFilter, licenseFilter, wxFilter, packFilter], () => {
  if (currentPage.value !== 1) currentPage.value = 1
  else void load()
})
const actingId = ref<number | null>(null)

// ===== 小程序接入方式（迁移 0087）=====
// 只有明确 independent 才按独立版展示；空串/未知一律按平台统一版处理，
// 与后端 companyMPMode「不认识就不拦」的口径一致。
function isIndependent(row: any): boolean {
  return row?.mpMode === 'independent'
}

function onMore(cmd: string, row: any) {
  if (cmd === 'wx') return openWX(row)
  if (cmd === 'releases') return openReleases(row)
  if (cmd === 'brand') return openEdit(row)
  if (cmd === 'storage') return openProfiles(row)
  if (cmd === 'platformVersion') {
    ElMessage.info('该企业走平台统一版：小程序版本由平台统一发布，请在「系统设置 → 平台小程序版本」查看')
    return
  }
  if (cmd === 'upgrade') return upgradeToIndependent(row)
}

// 平台版 → 独立版是显式业务动作，不做「填了 AppID 就偷偷切模式」。
// 这里先切模式，再打开凭据弹窗让运营一次性补齐 AppID/Secret、上传密钥、
// 三类订阅模板和源码目录——凭据弹窗本身就是那一步的配置向导。
async function upgradeToIndependent(row: any) {
  try {
    await ElMessageBox.confirm(
      `将「${row.name}」升级为独立小程序？升级后该企业需要自己的 AppID、上传密钥、订阅模板与源码目录，才不会影响名片码生成。`,
      '升级为独立小程序',
      { type: 'warning', confirmButtonText: '确认升级', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  try {
    // 走统一请求层：code != 0 时拦截器已弹后端 msg 并 reject，不会有 resp.data.code 分支
    await setCompanyMPMode(row.id, 'independent')
    ElMessage.success('已切换为独立小程序，请补齐凭据与配置')
    row.mpMode = 'independent'
    await load()
    openWX(row)
  } catch {
    // 拦截器已提示后端原因，页面不叠第二条「升级失败」
  }
}

// 列表里「行业包」列要按 code 显示中文名，所以进页面就拉一次包清单，
// 不能等点开「开通企业」弹窗才加载——否则列表只能回落显示 code（slug）。
onMounted(() => {
  void loadPacks()
  void load()
})

// ===== 开通企业 =====
const createVisible = ref(false)
const creating = ref(false)
const createFormRef = ref<FormInstance>()
// 预览折叠：选包后默认展开让人看清包改了什么；收起只为压缩弹窗高度。
// 两个弹窗各自独立；换包 / 关窗重开都复位为展开，避免上一包的收起态带到下一包。
const createPreviewOpen = ref(true)
const bindPreviewOpen = ref(true)

const createForm = reactive({
  name: '',
  shortName: '',
  loginCode: '',
  adminUsername: '',
  adminPassword: '',
  // 默认勾选：新企业业绩页是空的、小程序业绩 Tab 也渲染不出来，得先有分类才能录案例。
  // 分类骨架（可改名可删），不是别人的业务数据——真正一个都不要的客户取消即可。
  seedCategories: true,
  // 行业包：空串 = 不选，走内置八类模板。选了包时 seedCategories 不生效（包自带分类），
  // 所以下面用 v-if 直接把那个勾选框收起来——留一个「勾了但没用」的控件比不显示更糟。
  industryPackCode: '',
})

// 可选行业包清单（平台超管才能读；企业管理员进不了这个页面）
const packs = ref<IndustryPack[]>([])
const selectedPack = computed(() => packs.value.find((p) => p.code === createForm.industryPackCode))
// 行业包升级中（防连点）：只锁当前行按钮，成功后重新拉列表让「可升级」消失
const upgradingId = ref<number | null>(null)
// 升级预览弹窗：先拉只读预览（将更新 / 冲突项 / 新增分类），运营确认后才写库
const upgradeDialogVisible = ref(false)
const upgradeCompanyRow = ref<any>(null)
const upgradePreview = ref<IndustryPackUpgradePreview | null>(null)
// 冲突项逐项选择：field → 'keep'（默认，保留客户当前值）| 'adopt'（采用新版本默认）
const upgradeChoices = ref<Record<string, 'keep' | 'adopt'>>({})
// ===== 绑定 / 更换行业包 =====
// 未绑定企业首次绑包、已绑定企业换包共用同一个弹窗；两者都只改客户没动过的项，
// 失败整体回滚。换包额外强调「不删旧分类与案例」，避免运营以为换包会清空业绩。
const packBindVisible = ref(false)
const packBindMode = ref<'bind' | 'switch'>('bind')
const packBindCompany = ref<any>(null)
const packBindCode = ref('')
// 换包默认停用旧包独有分类（只改 enabled，不删分类与案例，企业管理员可重新启用）
const disableOldPackCategories = ref(true)
const packBinding = ref(false)
// 换包预览：选好目标包后拉只读预览，展示客户改过的冲突项；逐项决定保留 / 采用新包默认。
const switchPreview = ref<IndustryPackUpgradePreview | null>(null)
const switchPreviewLoading = ref(false)
const switchChoices = ref<Record<string, 'keep' | 'adopt'>>({})
// 只能绑定/换到 stable 包；换包时排除当前已绑定的那个（同包要走升级接口）
const bindPackOptions = computed(() =>
  packs.value.filter(
    (p) =>
      p.status === 'stable' &&
      (packBindMode.value === 'bind' || p.code !== packBindCompany.value?.industryPackCode)
  )
)
const bindSelectedPack = computed(() => packs.value.find((p) => p.code === packBindCode.value))
// 外观展示名 / 色块 / 浓度由后端 mptemplate 清单下发，前端只回落、不另抄一份名称色值表。
// 与平台「行业包」列表页同口径，避免同一个包在开通/绑包预览里显示裸 id。
function styleName(p?: IndustryPack): string {
  return p?.styleName || p?.styleId || ''
}
function brandColorName(p?: IndustryPack): string {
  return p?.brandColorName || (p?.brandColorId ? p.brandColorId : '默认色')
}
function appearanceColor(p?: IndustryPack): string {
  return p?.primaryColor || ''
}
function strengthText(p?: IndustryPack): string {
  return typeof p?.bgGradientStrength === 'number' ? ` · ${p.bgGradientStrength}%` : ''
}
// 预览用的板块标题：空（null / 空串）= 端上沿用写死的默认名，与行业包页同一口径。
function packTitlesOf(p?: IndustryPack) {
  if (!p) return []
  return [
    { label: '简介', value: p.content.introTitle || '公司简介（默认）' },
    { label: '业绩', value: p.content.achievementTitle || '经典业绩（默认）' },
    { label: '服务', value: p.content.serviceTitle || '业务服务（默认）' },
    { label: '留资', value: p.content.leadEntryTitle || '留下联系方式（默认）' },
  ]
}
// 预览用的流程开关：null = 不设定（沿用建企业缺省）。
function packWorkflowOf(p?: IndustryPack) {
  if (!p) return ''
  const w = p.workflow
  const show =
    w.showLeadEntry === null ? '留资入口：默认（显示）' : w.showLeadEntry ? '留资入口：显示' : '留资入口：隐藏'
  const days =
    w.leadPromiseDays === null
      ? '承诺联系：默认（不承诺）'
      : w.leadPromiseDays === 0
        ? '承诺联系：不承诺天数'
        : `承诺联系：${w.leadPromiseDays} 天内`
  return `${show} · ${days}`
}
// 预览用的海报默认值摘要：只读展示四项企业级默认与文案条数。
function packPosterSummary(p?: IndustryPack): string {
  const poster = p?.poster
  if (!poster) return ''
  const parts = [`版式 ${poster.templateName}`, `字体 ${poster.posterFontName}`]
  if (poster.customText) parts.push(`标语「${poster.customText}」`)
  const n = poster.copywriting?.length || 0
  if (n) parts.push(`${n} 条朋友圈文案`)
  return parts.join(' · ')
}
const selectedPackTitles = computed(() => packTitlesOf(selectedPack.value))
const selectedPackWorkflow = computed(() => packWorkflowOf(selectedPack.value))
const bindPackTitles = computed(() => packTitlesOf(bindSelectedPack.value))
const bindPackWorkflow = computed(() => packWorkflowOf(bindSelectedPack.value))

async function loadPacks() {
  try {
    const res = await listIndustryPacks()
    packs.value = res.data ?? []
  } catch {
    // 清单读不到不影响开通：不选包照样能建企业，所以这里不打断流程，只是没有可选项
    packs.value = []
  }
}

const createRules: FormRules = {
  name: [{ required: true, message: '请输入企业名称', trigger: 'blur' }],
}

function openCreate() {
  if (locked.value) return
  createVisible.value = true
  if (!packs.value.length) void loadPacks()
}

function resetCreate() {
  createForm.name = ''
  createForm.shortName = ''
  createForm.loginCode = ''
  createForm.adminUsername = ''
  createForm.adminPassword = ''
  createForm.seedCategories = true
  createForm.industryPackCode = ''
  createPreviewOpen.value = true
  createFormRef.value?.clearValidate()
}

async function submitCreate() {
  if (!createFormRef.value) return
  const ok = await createFormRef.value.validate().catch(() => false)
  if (!ok) return
  // 与后端 companies.go 的「管理员账号与密码需同时填写」和 bcrypt 72 字节上限对齐，
  // 端上先拦，避免白跑一次请求或建出一个永远登不上的账号。
  const adminUser = (createForm.adminUsername || '').trim()
  const adminPass = createForm.adminPassword || ''
  if ((adminUser === '') !== (adminPass === '')) {
    ElMessage.warning('管理员账号与密码需同时填写')
    return
  }
  if (adminPass && new TextEncoder().encode(adminPass).length > 72) {
    ElMessage.warning('管理员密码过长（最多 72 字节），请缩短')
    return
  }
  creating.value = true
  try {
    await createCompany({
      name: createForm.name,
      shortName: createForm.shortName || undefined,
      loginCode: createForm.loginCode.trim() || undefined,
      adminUsername: adminUser || undefined,
      adminPassword: adminPass || undefined,
      seedCategories: createForm.seedCategories,
      // 不选包时不传这个字段（空串也行，但显式 undefined 更清楚：
      // 老后端不认识该字段时会忽略，不会因为多了个空串而报错）
      industryPackCode: createForm.industryPackCode || undefined,
    })
    ElMessage.success('企业已开通')
    createVisible.value = false
    await load()
  } catch {
    // 拦截器已提示（如用户名已存在）
  } finally {
    creating.value = false
  }
}

// ===== 编辑企业（名称 / 简称） =====
const editVisible = ref(false)
const editing = ref(false)
const editFormRef = ref<FormInstance>()
const editForm = reactive({ id: 0, name: '', shortName: '', loginCode: '', localMirrorEnabled: false })

const editRules: FormRules = {
  name: [{ required: true, message: '请输入企业名称', trigger: 'blur' }],
}

function openEdit(row: any) {
  if (locked.value) return
  editForm.id = row.id
  editForm.name = row.name
  editForm.shortName = row.shortName || ''
  editForm.loginCode = row.loginCode || ''
  editForm.localMirrorEnabled = !!row.localMirrorEnabled
  editVisible.value = true
}

function resetEdit() {
  editForm.id = 0
  editForm.name = ''
  editForm.shortName = ''
  editForm.loginCode = ''
  editForm.localMirrorEnabled = false
  editFormRef.value?.clearValidate()
}

async function submitEdit() {
  if (!editFormRef.value) return
  const ok = await editFormRef.value.validate().catch(() => false)
  if (!ok) return
  editing.value = true
  try {
    await updateCompany(editForm.id, {
      name: editForm.name,
      shortName: editForm.shortName,
      loginCode: editForm.loginCode.trim(),
      localMirrorEnabled: editForm.localMirrorEnabled,
    })
    ElMessage.success('已保存')
    editVisible.value = false
    await load()
  } catch {
    // 拦截器已提示
  } finally {
    editing.value = false
  }
}

// ===== 停用 / 启用 =====
async function toggleStatus(row: any) {
  if (locked.value) return
  const disabling = row.status === 'enabled'
  try {
    await ElMessageBox.confirm(
      disabling
        ? `停用后该企业的管理员与员工将不能登录，确定停用「${row.name}」？`
        : `确定恢复启用「${row.name}」？`,
      '确认操作',
      { type: 'warning' }
    )
  } catch {
    return // 用户取消
  }
  actingId.value = row.id
  try {
    await setCompanyStatus(row.id, disabling ? 'disabled' : 'enabled')
    ElMessage.success(disabling ? '已停用' : '已启用')
    await load()
  } catch {
    // 拦截器已提示
  } finally {
    actingId.value = null
  }
}

// ===== 企业管理员管理 =====
const adminsVisible = ref(false)
const adminsLoading = ref(false)
const addingAdmin = ref(false)
const resettingAdminId = ref<number | null>(null)
// 重置后回显的初始密码：只在本次响应里出现一次，用一个独立弹窗兜住，
// 既方便超管复制转交，也把「关掉就看不到了」这件事写在当场。
const pwdVisible = ref(false)
const pwdText = ref('')
const pwdAdmin = ref('')
const pwdCompany = ref('')
const pwdLoginUrl = ref('')
const pwdAutoCopied = ref(false)
const currentCompany = ref<CompanyItem | null>(null)
const admins = ref<any[]>([])
const newAdmin = reactive({ username: '', password: '' })

// 后台入口：白标码是根路径 /<code>，拼成完整链接让客户直接用；
// 没配白标码时回落默认登录页，不能拼出空码短链（如 /undefined 或 //）。
function loginUrlFor(code?: string): string {
  return code
    ? `${window.location.origin}/${encodeURIComponent(code)}`
    : `${window.location.origin}/login`
}

// 一次性初始密码的完整交接文本：企业名 + 管理员账号 + 密码 + 带白标码的后台地址。
// 超管拿到后要原样转交，少任何一项对方都得来回问；弹窗打开即尝试复制。
const pwdShareText = computed(() => [
  '微传名片管理员账号',
  `企业名称：${pwdCompany.value || '（未获取）'}`,
  `后台地址：${pwdLoginUrl.value || '（未获取）'}`,
  `管理员账号：${pwdAdmin.value || ''}`,
  `管理员密码：${pwdText.value || ''}`,
  '',
  '请登录后尽快修改初始密码。',
].join('\n'))

async function copyPwdShare(notify = true) {
  const text = pwdShareText.value
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      pwdAutoCopied.value = true
      if (notify) ElMessage.success('已复制企业名称、管理员账号、初始密码和后台地址')
      return
    } catch {
      // 权限被拒 / 非安全上下文：落到下面的手动复制提示
    }
  }
  pwdAutoCopied.value = false
  if (notify) ElMessage.info('剪贴板不可用，请手动复制下方内容')
}

function clearPwd() {
  pwdText.value = ''
  pwdAdmin.value = ''
  pwdCompany.value = ''
  pwdLoginUrl.value = ''
  pwdAutoCopied.value = false
}

async function openAdmins(row: any) {
  currentCompany.value = row
  adminsVisible.value = true
  newAdmin.username = ''
  newAdmin.password = ''
  await reloadAdmins()
}

async function reloadAdmins() {
  if (!currentCompany.value) return
  adminsLoading.value = true
  try {
    const resp = await listCompanyAdmins(currentCompany.value.id)
    admins.value = resp.data || []
  } catch {
    // 拦截器已提示
  } finally {
    adminsLoading.value = false
  }
}

async function submitAddAdmin() {
  if (locked.value) return
  if (!currentCompany.value) return
  if (!newAdmin.username || !newAdmin.password) {
    ElMessage.warning('请输入用户名与密码')
    return
  }
  addingAdmin.value = true
  try {
    await createCompanyAdmin(currentCompany.value.id, newAdmin.username, newAdmin.password)
    ElMessage.success('管理员已添加')
    newAdmin.username = ''
    newAdmin.password = ''
    await reloadAdmins()
    await load()
  } catch {
    // 拦截器已提示（如用户名已存在）
  } finally {
    addingAdmin.value = false
  }
}

// 重置企业管理员密码：生成新密码 → 回显给平台超管（线下转交）。
// 必须二次确认：重置会让该管理员当前所有会话立即失效（后端自增安全戳），
// 对方正在后台操作会被无声踢下线——这种后果要在点之前说清楚。
async function resetAdmin(row: any) {
  if (locked.value) return
  if (!currentCompany.value) return
  try {
    await ElMessageBox.confirm(
      `确定重置企业管理员「${row.username}」的密码？重置后需使用新密码登录，其当前所有会话会立即失效。`,
      '确认重置密码',
      { type: 'warning' }
    )
  } catch {
    return // 用户取消
  }
  resettingAdminId.value = row.id
  try {
    const pwd = await resetCompanyAdminPassword(currentCompany.value.id, row.id)
    pwdCompany.value = currentCompany.value.name || currentCompany.value.shortName || ''
    pwdAdmin.value = row.username
    pwdText.value = pwd || ''
    pwdLoginUrl.value = loginUrlFor(currentCompany.value.loginCode)
    pwdVisible.value = true
    // 弹窗一出现就复制整段交接信息；剪贴板不可用时弹窗内仍可手动复制。
    void nextTick(() => copyPwdShare())
  } catch {
    // 拦截器已提示（如管理员不存在）
  } finally {
    resettingAdminId.value = null
  }
}

// ===== 租户小程序凭据（平台超管代填）=====
// 与「企业管理员管理」不同，这里**不受** independentLock 禁用：那是「独立版部署」
// 的只读开关，而凭据是阻塞性配置——真锁住了反而让独立版用户永远配不上小程序。
// 后端 RegisterCompanyWXApp 的 PUT 同样不走 writeLocked，两侧保持一致。
const wxVisible = ref(false)
const savingWX = ref(false)
const wxLoading = ref(false)
const wxFormRef = ref<FormInstance>()
const wxForm = reactive({
  id: 0,
  appId: '',
  appSecret: '',
  // 密钥不可回读：框里空着只是「没改」。只有用户点了「清空」才打这个标记，
  // 提交时才会把空串带进 payload；否则该字段整个省略，后端保持原值。
  clearAppSecret: false,
  uploadKey: '',
  clearUploadKey: false,
  uploadKeyConfigured: false,
  configured: false,
  releaseEnabled: true,
  // 审核结果订阅通知模板（仅企业独立版小程序需要，与 AppID 绑定）
  subscribeTmplId: '',
  subscribeTmplConfigured: false,
  subscribeTmplFields: '',
  // 管理员待办订阅模板（与审核模板分开，避免一次性订阅配额和语义串台）
  adminTodoTmplId: '',
  adminTodoTmplFields: '',
  // 新线索提醒订阅模板（收件人是员工本人，与前两套分开）
  leadNotifyTmplId: '',
  leadNotifyTmplFields: '',
  // 该企业专属小程序源码目录（客户专属发布：一份源码一个品牌）
  sourceDir: '',
})

const wxRules: FormRules = {
  appId: [
    { required: true, message: '请输入该企业的小程序 AppID', trigger: 'blur' },
    {
      validator: (_r: any, v: string, cb: any) => {
        // 只卡明显写错的（粘错成空格 / 少字符），其余交给微信侧当裁判：
        // 这里拦太严会让「换了个新形态 appid」时后台先拒一次
        if (!v || v.startsWith('wx')) cb()
        else cb(new Error('AppID 应以 wx 开头'))
      },
      trigger: 'blur',
    },
  ],
}

// 密钥不可回读：打开弹窗时框是空的，那只是「没改」而不是「清空」。
// 是否清空只看用户有没有点下方的「清空」按钮，见 api/tenants.ts 的说明。
const wxSecretPlaceholder = computed(() => {
  if (wxForm.configured) return '已配置。留空=保持不变；如需删除请点下方「清空 AppSecret」'
  if (wxForm.appId) return 'AppSecret 为空，请补填（半份凭据无法使用）'
  return '该企业的小程序 AppSecret'
})

// 上传密钥同口径：留空=保持不变；清空的是「这家企业自己那把」，之后上传改用平台全局那把
const wxUploadKeyPlaceholder = computed(() =>
  wxForm.uploadKeyConfigured
    ? '已配置。留空=保持不变；如需删除请点下方「清空上传密钥」'
    : '该企业的小程序代码上传密钥（private.key 文件全文）'
)

// 表格列 tooltip：未配置时说明后果 + 指路，已配置时说明生效范围
function wxTip(row: any) {
  if (!isIndependent(row)) {
    return '该企业走平台统一版：员工从平台小程序进入，企业身份由扫码/分享参数识别，无需单独凭据'
  }
  return row.wxConfigured
    ? '该企业员工登录与海报小程序码，均使用此独立小程序'
    : '已切独立小程序但凭据未配齐（会回落平台全局小程序）；请在「更多 → 小程序凭据」补齐 AppID 与 AppSecret'
}

// 文件存储选择：平台超管代企业从多套配置里选一套。
const profileVisible = ref(false)
const profileCompany = ref<any>(null)
const profileOptions = ref<{ storages: { id: number; name: string }[]; deliveries: { id: number; name: string }[] }>({
  storages: [],
  deliveries: [],
})
const profileStorageId = ref<number | undefined>(undefined)
const profileDeliveryId = ref<number | undefined>(undefined)
const profileHasBinding = ref(false)
const profileSaving = ref(false)

async function openProfiles(row: any) {
  profileCompany.value = row
  profileVisible.value = true
  const [ss, ds, bindings] = await Promise.all([
    listStorageProfiles(), listDeliveryProfiles(), listStorageBindings(),
  ])
  profileOptions.value = {
    storages: ss.map((p) => ({ id: p.id, name: p.name })),
    deliveries: ds.map((p) => ({ id: p.id, name: p.name })),
  }
  const own = (bindings.companies || []).find((b: any) => b.tenantId === row.id)
  profileHasBinding.value = !!own
  profileStorageId.value = own?.storageProfileId
  profileDeliveryId.value = own?.deliveryProfileId || undefined
}

async function saveProfiles() {
  if (!profileCompany.value) return
  if (!profileStorageId.value) {
    ElMessage.warning('请选择文件存储；要继承全局默认请点「恢复继承」')
    return
  }
  profileSaving.value = true
  try {
    await saveCompanyBinding(profileCompany.value.id, profileStorageId.value, profileDeliveryId.value || 0)
    ElMessage.success('已保存，新上传立即生效')
    profileVisible.value = false
  } finally {
    profileSaving.value = false
  }
}

async function resetProfiles() {
  if (!profileCompany.value || profileSaving.value) return
  try {
    await ElMessageBox.confirm(
      `确定让「${profileCompany.value.name || profileCompany.value.shortName || profileCompany.value.id}」恢复继承全局文件存储吗？该企业的单独绑定与回滚游标会被删除，新上传立即按全局默认落盘。`,
      '确认恢复继承',
      { type: 'warning', confirmButtonText: '恢复继承' },
    )
  } catch {
    return // 用户取消
  }
  profileSaving.value = true
  try {
    await resetCompanyBinding(profileCompany.value.id)
    ElMessage.success('已恢复继承全局默认')
    profileVisible.value = false
  } finally {
    profileSaving.value = false
  }
}

async function openWX(row: any) {
  currentCompany.value = row
  wxForm.id = row.id
  wxForm.appId = ''
  wxForm.appSecret = ''
  wxForm.clearAppSecret = false
  wxForm.uploadKey = ''
  wxForm.clearUploadKey = false
  wxForm.uploadKeyConfigured = false
  wxForm.configured = false
  // 没配过凭据的企业也没有「关代发」一说（走平台全局小程序），缺省允许
  wxForm.releaseEnabled = true
  // 订阅模板：没配过时回落平台全局那一份（系统设置 → 订阅消息）
  wxForm.subscribeTmplId = ''
  wxForm.subscribeTmplConfigured = false
  wxForm.subscribeTmplFields = ''
  wxForm.adminTodoTmplId = ''
  wxForm.adminTodoTmplFields = ''
  wxForm.leadNotifyTmplId = ''
  wxForm.leadNotifyTmplFields = ''
  wxForm.sourceDir = ''
  wxVisible.value = true
  wxLoading.value = true
  try {
    const resp = await getCompanyWXApp(row.id)
    wxForm.appId = resp.data?.appId || ''
    wxForm.configured = !!resp.data?.configured
    wxForm.releaseEnabled = resp.data?.releaseEnabled !== false
    // 上传密钥只回「配没配」，不回内容；这里要的是「留空保存会不会清掉已有配置」
    wxForm.uploadKeyConfigured = !!resp.data?.uploadKeyConfigured
    // 订阅模板回明文（非密钥）：填进输入框，留空保存即清空
    wxForm.subscribeTmplId = resp.data?.subscribeTmplId || ''
    wxForm.subscribeTmplConfigured = !!resp.data?.subscribeTmplConfigured
    wxForm.subscribeTmplFields = resp.data?.subscribeTmplFields || ''
    wxForm.adminTodoTmplId = resp.data?.adminTodoTmplId || ''
    wxForm.adminTodoTmplFields = resp.data?.adminTodoTmplFields || ''
    wxForm.leadNotifyTmplId = resp.data?.leadNotifyTmplId || ''
    wxForm.leadNotifyTmplFields = resp.data?.leadNotifyTmplFields || ''
    // 源码目录回明文（非密钥）：空 = 用全局 MP_SOURCE_DIR
    wxForm.sourceDir = resp.data?.sourceDir || ''
  } catch {
    // 拦截器已提示；保持空表单，用户仍可手工填写
  } finally {
    wxLoading.value = false
  }
}

function resetWX() {
  wxForm.id = 0
  wxForm.appId = ''
  wxForm.appSecret = ''
  wxForm.clearAppSecret = false
  wxForm.uploadKey = ''
  wxForm.clearUploadKey = false
  wxForm.uploadKeyConfigured = false
  wxForm.configured = false
  wxForm.releaseEnabled = true
  wxForm.subscribeTmplId = ''
  wxForm.subscribeTmplConfigured = false
  wxForm.subscribeTmplFields = ''
  wxForm.adminTodoTmplId = ''
  wxForm.adminTodoTmplFields = ''
  wxForm.leadNotifyTmplId = ''
  wxForm.leadNotifyTmplFields = ''
  wxForm.sourceDir = ''
  wxFormRef.value?.clearValidate()
}

// 显式清空某一把密钥：框置空并打标记，提交时才会带空串。
// 光是输入框碰巧为空（比如刚打开弹窗）不算清空——这正是用户反馈的误操作根源。
function clearSecretField(field: 'appSecret' | 'uploadKey') {
  wxForm[field] = ''
  if (field === 'appSecret') wxForm.clearAppSecret = true
  else wxForm.clearUploadKey = true
}

// 清空整份企业凭据：AppID 留空，后端会连 AppID + 两把密钥一起清掉，回落平台统一版。
async function clearAllWXCredentials() {
  try {
    await ElMessageBox.confirm(
      '将清空该企业的 AppID、AppSecret 与上传密钥，该企业回落平台统一版。密钥无法回读，之后需去微信公众平台重新复制。确定清空？',
      '清空企业凭据',
      { type: 'warning', confirmButtonText: '清空凭据' }
    )
  } catch {
    return
  }
  savingWX.value = true
  try {
    await saveCompanyWXApp(wxForm.id, { appId: '', appSecret: '', uploadKey: '' })
    ElMessage.success('已清空，该企业回落平台统一版')
    wxVisible.value = false
    await load()
  } catch {
    // 拦截器已提示
  } finally {
    savingWX.value = false
  }
}

async function submitWX() {
  if (!wxFormRef.value) return
  const ok = await wxFormRef.value.validate().catch(() => false)
  if (!ok) return
  // 只有用户显式点了「清空」才弹确认。输入框空白只是「没改」，不再打扰。
  const clearing: string[] = []
  if (wxForm.clearAppSecret) clearing.push('AppSecret')
  if (wxForm.clearUploadKey) clearing.push('上传密钥')
  if (clearing.length > 0) {
    try {
      await ElMessageBox.confirm(
        `以下密钥将被清空：${clearing.join('、')}。清空后不可回读，需去微信公众平台重新复制。确定保存？`,
        '确认清空密钥',
        { type: 'warning', confirmButtonText: '确认清空并保存' }
      )
    } catch {
      return // 用户取消
    }
  }
  savingWX.value = true
  try {
    const payload: Parameters<typeof saveCompanyWXApp>[1] = {
      appId: wxForm.appId.trim(),
      releaseEnabled: wxForm.releaseEnabled,
      // 以下都是明文回传、打开弹窗会回填的字段：用户没动就带原值，留空就是主动清空
      subscribeTmplId: wxForm.subscribeTmplId.trim(),
      subscribeTmplFields: wxForm.subscribeTmplFields.trim(),
      adminTodoTmplId: wxForm.adminTodoTmplId.trim(),
      adminTodoTmplFields: wxForm.adminTodoTmplFields.trim(),
      leadNotifyTmplId: wxForm.leadNotifyTmplId.trim(),
      leadNotifyTmplFields: wxForm.leadNotifyTmplFields.trim(),
      sourceDir: wxForm.sourceDir.trim(),
    }
    // 两把密钥只在「输入了新值」或「显式点了清空」时才出现在 payload 里。
    // 字段整个省略 = 后端保持原值，这是本次改造的核心。
    const secret = wxForm.appSecret.trim()
    if (secret) payload.appSecret = secret
    else if (wxForm.clearAppSecret) payload.appSecret = ''
    const key = wxForm.uploadKey.trim()
    if (key) payload.uploadKey = key
    else if (wxForm.clearUploadKey) payload.uploadKey = ''
    await saveCompanyWXApp(wxForm.id, payload)
    const clearedLabels = [wxForm.clearAppSecret && 'AppSecret', wxForm.clearUploadKey && '上传密钥'].filter(Boolean)
    ElMessage.success(clearedLabels.length ? `已清空${clearedLabels.join('、')}` : '凭据已保存')
    wxVisible.value = false
    await load()
  } catch {
    // 拦截器已提示
  } finally {
    savingWX.value = false
  }
}

// ===== 小程序版本发布 =====
// 「版本」入口：打开某企业的版本发布弹窗。只读列表不受 independentLock 影响
// （查看历史版本不该被锁住），写动作由弹窗内的按钮各自判断后端返回。
const releasesVisible = ref(false)
const releasesCompany = ref<CompanyItem | null>(null)

function openReleases(row: any) {
  releasesCompany.value = row
  releasesVisible.value = true
}

// ===== 授权与存储配额（B4 试用转正 / B3 单租户存储上限）=====
// 这里把两件事放在同一个弹窗，是因为它们在运营动作上是连在一起的：
// 客户续费时「延期 + 顺带给够存储」是一句话的事，拆成两个弹窗反而要来回找入口。
// 但保存时仍是两个独立接口（授权 / 配额），没有跨表事务的假象——见 submitLicense。
const licVisible = ref(false)
const licLoading = ref(false)
const licSaving = ref(false)
const licCompany = ref<CompanyItem | null>(null)
const licInfo = ref<CompanyLicense | null>(null)
// 用量只用于展示（"当前已用 X"），配额本身以 licForm.quotaMb 为准；
// quotaGlobal 是全局兜底值，用来解释"跟随全局"到底跟到多少
const storage = reactive({
  bytes: 0,
  files: 0,
  quotaMb: 0,
  quotaGlobal: 0,
  humanBytes: '0 B',
  percent: 0,
  // 平台配额是否适用于该企业：false = 该企业已切到自有存储，平台配额不限制其上传
  // （仅计量展示）。后端缺省按 true 处理，旧后端不回这个字段时前端也保持原行为。
  platformQuotaApplies: true,
  // 用量接口是否成功拿到过值。**这决定保存时敢不敢提交配额**：
  // 拉取失败时 licForm.quotaMb 还是 0，若照旧提交就等于把客户已设的上限
  // 悄悄改回「跟随全局」——一次接口抖动导致的行为变更，事后无从解释。
  loaded: false,
})
const licForm = reactive({ edition: '', seats: 0, expiresAt: '', features: '', quotaMb: 0 })

function resetLicense() {
  licCompany.value = null
  licInfo.value = null
  licForm.edition = ''
  licForm.seats = 0
  licForm.expiresAt = ''
  licForm.features = ''
  licForm.quotaMb = 0
  storage.bytes = 0
  storage.files = 0
  storage.quotaMb = 0
  storage.quotaGlobal = 0
  storage.humanBytes = '0 B'
  storage.percent = 0
  storage.platformQuotaApplies = true
  storage.loaded = false
}

// 列表行已带授权摘要（licenseEdition / licenseSeats / licenseExpiresAt），
// 先用它填表单：弹窗不会空白一闪，接口慢的时候也能直接看到当前值。
async function openLicense(row: any) {
  licCompany.value = row
  licInfo.value = null
  licForm.edition = row.licenseEdition || ''
  licForm.seats = row.licenseSeats || 0
  licForm.expiresAt = row.licenseExpiresAt || ''
  licForm.features = ''
  licForm.quotaMb = 0
  storage.bytes = row.storageBytes || 0
  storage.files = 0
  storage.quotaMb = 0
  storage.quotaGlobal = 0
  storage.humanBytes = fmtBytes(row.storageBytes)
  storage.percent = 0
  storage.platformQuotaApplies = true
  storage.loaded = false
  licVisible.value = true
  await reloadLicense(row.id)
}

// 两个接口一起拉，但**分开落地**：任一失败不该把另一份也丢掉。
// （用 Promise.all 会因为配额接口抖动而让授权区显示"未配置"——那是误导，
// 运营可能据此以为客户没有授权，直接给人转正。）
async function reloadLicense(id: number) {
  licLoading.value = true
  try {
    const [licRes, stRes] = await Promise.allSettled([getCompanyLicense(id), getStorageUsage(id)])
    if (licRes.status === 'fulfilled' && licRes.value.data) {
      const d = licRes.value.data
      licInfo.value = d
      licForm.edition = d.edition || ''
      licForm.seats = d.seats || 0
      licForm.expiresAt = d.expiresAt || ''
      licForm.features = d.features || ''
    }
    if (stRes.status === 'fulfilled' && stRes.value.data) {
      const s = stRes.value.data
      storage.bytes = s.bytes || 0
      storage.files = s.files || 0
      storage.quotaMb = s.quotaMb || 0
      storage.quotaGlobal = s.quotaGlobal || 0
      storage.humanBytes = s.humanBytes || fmtBytes(s.bytes)
      storage.percent = s.percent || 0
      storage.platformQuotaApplies = s.platformQuotaApplies !== false
      storage.loaded = true
      // 覆盖值（0 = 跟随全局）才是这一栏该显示的东西：显示生效上限会让运营
      // 误以为该企业已经单独设过配额，改全局时以为没生效。
      licForm.quotaMb = s.quotaMb || 0
    }
  } finally {
    licLoading.value = false
  }
}

async function submitLicense() {
  if (!licCompany.value) return
  if (locked.value) {
    ElMessage.warning('已开启独立版企业锁定，当前为只读')
    return
  }
  // 到期填在过去 = 保存后立刻降级只读。这种"点一下就把客户停服"的操作必须二次确认，
  // 而且要说清后果（不是"确定保存吗"这种废话式确认）。
  const past = licForm.expiresAt && licForm.expiresAt < todayStr()
  if (past) {
    try {
      await ElMessageBox.confirm(
        `到期日 ${licForm.expiresAt} 已经过去，保存后「${licCompany.value.name}」会立刻降级为只读（能登录看，不能改）。确定保存？`,
        '到期日已过去',
        { type: 'warning', confirmButtonText: '仍然保存' }
      )
    } catch {
      return // 用户取消
    }
  }
  licSaving.value = true
  try {
    // 两个接口顺序发，任一失败都会停在错误上并保留弹窗：用户重试时前一个
    // 请求是幂等的（全量覆盖），不会产生"改了一半"的脏数据。
    await saveCompanyLicense(licCompany.value.id, {
      edition: licForm.edition,
      seats: licForm.seats,
      expiresAt: licForm.expiresAt,
      features: licForm.features,
    })
    // 两种情况下都不提交配额：
    // ① 用量没取到：那时 licForm.quotaMb 还是初值 0，提交等于把客户已设的上限
    //    悄悄改回「跟随全局」，一次接口抖动造成的行为变更事后无从解释；
    // ② 企业已切自有桶：界面明确写了「此项不可设置」并禁用了输入框，此时再 PUT
    //    只会写一条永远不生效的 quota_mb、留一条审计，和界面自相矛盾。
    const quotaEditable = storage.loaded && storage.platformQuotaApplies
    if (quotaEditable) {
      await saveStorageQuota(licCompany.value.id, licForm.quotaMb)
    } else if (!storage.loaded) {
      // 自有桶是正常状态，不是「用量拉取失败」，别弹这条误导性警告
      ElMessage.warning('未取到存储用量，本次只保存授权，存储配额未改动')
    }
    ElMessage.success(quotaEditable ? '授权与配额已保存' : '授权已保存')
    licVisible.value = false
    await load()
  } catch {
    // 拦截器已提示
  } finally {
    licSaving.value = false
  }
}

// 表格「授权」列的三种状态：未配置（不限制）/ 已过期（只读）/ 试用中
// packName 把包 code 映射成可读名。清单加载失败时回落 code 本身——
// 显示一串 slug 也比显示空白强：运营至少能拿去搜。
function packName(code: string): string {
  return packs.value.find((p) => p.code === code)?.name || code
}

// 升级行业包第一步：拉升级预览并打开确认弹窗（只读，不改任何数据）。
// 不做自动升级，也不因部署新版本改客户数据；预览不通过（缺快照 / 授权不足 /
// 已是当前版本）时接口层已提示原因，不打开弹窗。
async function confirmUpgradePack(row: any) {
  if (locked.value || upgradingId.value !== null) return
  upgradingId.value = row.id
  try {
    const res = await previewCompanyIndustryPack(row.id)
    if (!res.data) return
    upgradeCompanyRow.value = row
    upgradePreview.value = res.data
    // 冲突项默认全部保留客户当前值，必须由运营逐项显式改成「采用新版本」
    upgradeChoices.value = Object.fromEntries(res.data.kept.map((k) => [k.field, 'keep']))
    upgradeDialogVisible.value = true
  } catch {
    // 拦截器已提示（如缺少基线快照 / 授权不足 / 已是当前版本）
  } finally {
    upgradingId.value = null
  }
}

function resetUpgradeDialog() {
  upgradeCompanyRow.value = null
  upgradePreview.value = null
  upgradeChoices.value = {}
}

// 升级行业包第二步：确认后真正写库。服务端只改客户没动过的项，客户改过的默认保留；
// upgradeChoices 里选「采用新版本」的冲突项作为 adoptFields 一并提交；失败整体回滚。
async function submitUpgradePack() {
  const row = upgradeCompanyRow.value
  if (locked.value || upgradingId.value !== null || !row) return
  const adoptFields = Object.entries(upgradeChoices.value)
    .filter(([, v]) => v === 'adopt')
    .map(([field]) => field)
  upgradingId.value = row.id
  try {
    const res = await upgradeCompanyIndustryPack(row.id, adoptFields)
    const d = res.data
    const parts: string[] = []
    if (d?.applied.length) parts.push(`更新 ${d.applied.length} 项`)
    if (d?.addedCategories.length) parts.push(`新增分类 ${d.addedCategories.length} 个`)
    if (d?.filledCategoryIcons.length) parts.push(`补默认封面 ${d.filledCategoryIcons.length} 个`)
    if (d?.kept.length) parts.push(`保留客户已改 ${d.kept.length} 项`)
    if (d?.keptCategories.length) parts.push(`保留客户删改分类 ${d.keptCategories.length} 个`)
    ElMessage.success(`行业包已升级${d?.toVersion ? `到 v${d.toVersion}` : ''}${parts.length ? '：' + parts.join('，') : ''}`)
    upgradeDialogVisible.value = false
    await load()
  } catch {
    // 拦截器已提示（如缺少基线快照 / 授权不足 / 已是当前版本）
  } finally {
    upgradingId.value = null
  }
}

// 应用结果文案：按计数拼「更新 / 新增分类 / 保留客户已改 / 保留客户删改分类」。
function packApplySummary(d: IndustryPackApplyResult | undefined, includeKeptCategories: boolean): string {
  const parts: string[] = []
  if (d?.applied.length) parts.push(`更新 ${d.applied.length} 项`)
  if (d?.addedCategories.length) parts.push(`新增分类 ${d.addedCategories.length} 个`)
  if (d?.filledCategoryIcons.length) parts.push(`补默认封面 ${d.filledCategoryIcons.length} 个`)
  if (d?.kept.length) parts.push(`保留客户已改 ${d.kept.length} 项`)
  if (includeKeptCategories && d?.keptCategories.length) {
    parts.push(`保留客户删改分类 ${d.keptCategories.length} 个`)
  }
  if (includeKeptCategories && d?.disabledCategories?.length) {
    parts.push(`停用旧分类 ${d.disabledCategories.length} 个`)
  }
  return parts.length ? '：' + parts.join('，') : ''
}

// 打开「绑定行业包」（未绑定企业）或「更换行业包」（已绑定企业）弹窗。
// 都只改客户没动过的项，失败整体回滚；换包不删除已有分类与案例。
function openPackBind(row: any, mode: 'bind' | 'switch') {
  if (locked.value) return
  packBindMode.value = mode
  packBindCompany.value = row
  packBindCode.value = ''
  disableOldPackCategories.value = true
  switchPreview.value = null
  switchChoices.value = {}
  packBindVisible.value = true
  if (!packs.value.length) void loadPacks()
}
function openBindPack(row: any) {
  openPackBind(row, 'bind')
}
function openSwitchPack(row: any) {
  openPackBind(row, 'switch')
}
function resetPackBind() {
  packBindCode.value = ''
  bindPreviewOpen.value = true
  disableOldPackCategories.value = true
  packBindCompany.value = null
  packBindMode.value = 'bind'
  switchPreview.value = null
  switchChoices.value = {}
}
// 换包：选好目标包后拉只读预览，展示客户改过的冲突项。预览与换包共用后端计划，
// 所以这里看到的「将更新 / 冲突项」与实际执行一致；冲突项默认保留客户当前值。
async function onSwitchPackChange() {
  bindPreviewOpen.value = true // 换目标包恢复展开，不沿用上一包的收起态
  switchPreview.value = null
  switchChoices.value = {}
  if (packBindMode.value !== 'switch' || !packBindCode.value || !packBindCompany.value) return
  switchPreviewLoading.value = true
  try {
    const res = await previewCompanyPackSwitch(packBindCompany.value.id, packBindCode.value)
    if (!res.data) return
    switchPreview.value = res.data
    switchChoices.value = Object.fromEntries(res.data.kept.map((k) => [k.field, 'keep']))
  } catch {
    // 拦截器已提示（如目标包不存在 / 缺基线快照）
  } finally {
    switchPreviewLoading.value = false
  }
}
async function submitPackBind() {
  const row = packBindCompany.value
  const code = packBindCode.value
  if (locked.value || packBinding.value || !row || !code) return
  const target = packs.value.find((p) => p.code === code)
  const mode = packBindMode.value
  packBinding.value = true
  try {
    const adoptFields = Object.entries(switchChoices.value)
      .filter(([, choice]) => choice === 'adopt')
      .map(([field]) => field)
    const res =
      mode === 'bind'
        ? await bindCompanyIndustryPack(row.id, code)
        : await switchCompanyIndustryPack(row.id, code, disableOldPackCategories.value, adoptFields)
    const d = res.data
    const name = target?.name || code
    const prefix =
      mode === 'bind'
        ? `行业包已绑定为「${name}」v${d?.toVersion || target?.version || ''}`
        : `行业包已更换为「${name}」v${d?.toVersion || target?.version || ''}`
    ElMessage.success(prefix + packApplySummary(d, mode === 'switch'))
    packBindVisible.value = false
    await load()
  } catch {
    // 拦截器已提示（如缺基线快照 / 目标包不存在 / 已绑定等）
  } finally {
    packBinding.value = false
  }
}

// 白标码的完整登录链接：根路径 /<code>（如 /langhui）只能改变登录页标题品牌，
// 给客户管理员发这一个链接即可（拼完整 URL 免得运营手工拼域名）。
// 白标码文字本身就是入口——点一下即复制，不另占一列操作按钮的宽度。
// 剪贴板权限不可用（非 HTTPS / 被拒）时把链接直接展示出来供手动复制。
async function copyLoginLink(row: any) {
  const url = loginUrlFor(row.loginCode)
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(url)
      ElMessage.success('登录链接已复制')
      return
    } catch {
      // 权限被拒等情况走下面的手动复制提示
    }
  }
  ElMessage.info(`请手动复制登录链接：${url}`)
}

function licText(row: any): string {
  if (!row.licenseExists) return '未配置'
  if (row.licenseExpired) return '已过期'
  if (row.licenseEdition === 'trial') return '试用中'
  if (row.licenseEdition === 'platform') return '正式'
  if (row.licenseEdition === 'private') return '独立版'
  return '已授权'
}

function licTagType(row: any): 'success' | 'info' | 'warning' | 'danger' {
  if (!row.licenseExists) return 'info'
  if (row.licenseExpired) return 'danger'
  if (row.licenseEdition === 'trial') return 'warning'
  return 'success'
}

function licTip(row: any): string {
  if (!row.licenseExists) return '未配置授权 = 不受席位与到期限制（存量企业升级后就是这个状态）；点「授权」可显式约束'
  const seats = row.licenseSeats > 0 ? `${row.licenseSeats} 个席位` : '不限席位'
  const exp = row.licenseExpiresAt ? `${row.licenseExpiresAt} 到期` : '不过期'
  if (row.licenseExpired) return `授权已于 ${row.licenseExpiresAt} 过期，该企业后台已降级为只读；改到期日到未来再保存即可恢复`
  return `${seats}，${exp}；当前 ${row.employeeCount} 个员工`
}

// 字节数说成人话。单位口径**必须与后端 humanMB 一致**（<1GB 用 MB 一位小数、
// 否则 GB 两位小数）：同一份用量在两个位置显示成「614.4 KB」和「0.6 MB」，
// 运营会以为是两个数。0 是唯一例外——"还没传过"写 0 B 比 0.0 MB 直观。
function fmtBytes(n?: number): string {
  const v = Number(n || 0)
  if (!Number.isFinite(v) || v <= 0) return '0 B'
  const mb = v / (1024 * 1024)
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}

// 本地日期 YYYY-MM-DD（不能用 toISOString：那是 UTC，东八区下午会算成"昨天"）
function todayStr(): string {
  const d = new Date()
  const m = `${d.getMonth() + 1}`.padStart(2, '0')
  const day = `${d.getDate()}`.padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}
</script>

<style scoped>
.opt-hint {
  float: right;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  margin-left: 12px;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.muted {
  color: var(--el-text-color-secondary);
}
.pack-preview {
  margin-top: 8px;
  padding: 8px 10px;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
  width: 100%;
}
.switch-conflicts {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--el-border-color-lighter);
}
.preview-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
  line-height: 1.8;
}
.preview-label {
  color: var(--el-text-color-secondary);
  min-width: 56px;
}
.preview-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  padding: 2px 0 4px;
  user-select: none;
}
.preview-toggle:hover {
  color: var(--el-color-primary);
}
.preview-toggle:focus-visible {
  outline: 1px solid var(--el-color-primary);
  outline-offset: 2px;
}
.preview-toggle-hint {
  color: var(--el-color-primary);
}
.preview-muted {
  color: var(--el-text-color-secondary);
}
.color-swatch {
  width: 14px;
  height: 14px;
  flex: 0 0 14px;
  border-radius: 4px;
  border: 1px solid var(--el-border-color);
}
.appearance-color {
  color: var(--el-text-color-secondary);
}
.cat-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.page-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.page-bar h3 {
  margin: 0;
  font-size: 16px;
}
.bar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.bar-tip {
  font-size: 12px;
  color: #909399;
  margin-right: 4px;
}
.filter-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}
.filter-item {
  width: 140px;
}
.filter-kw {
  width: 200px;
}
@media (max-width: 767px) {
  .filter-item,
  .filter-kw {
    flex: 1 1 100%;
  }
}
.divider-hint {
  font-size: 12px;
  color: #909399;
}
/* 勾选项下方的说明：必须放在 el-form-item 里单独一行，否则会跟 checkbox 挤在同一行。
   width:100% 是必需的——el-form-item__content 是 flex 容器，不给满宽说明就贴着勾选框。 */
.form-hint {
  width: 100%;
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
  margin-top: 2px;
}
.edit-tip {
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
  padding: 0 4px;
}
.admin-add-bar {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}
/* 初始密码回显：等宽 + 居中放大，为的是「一眼抄对」——8 位随机串里
   l/1、0/O 这类字形在比例字体下极容易看错，抄错就要再重置一次。
   user-select:all 让点一下就整串选中，不用小心翼翼拖着选。 */
.pwd-tip {
  font-size: 13px;
  color: #606266;
  line-height: 1.7;
  margin-bottom: 10px;
}
.pwd-share {
  margin: 0 0 10px;
  padding: 12px 14px;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  background: #f8f9fb;
  font-size: 13px;
  line-height: 1.7;
  color: #303133;
  white-space: pre-wrap;
  user-select: all;
}

.pwd-copied {
  margin-bottom: 10px;
  font-size: 12px;
  color: #2f9e5f;
}

.pwd-box {
  font-family: monospace;
  font-size: 20px;
  letter-spacing: 3px;
  text-align: center;
  padding: 14px;
  background: #f5f7fa;
  border: 1px solid #dcdfe6;
  border-radius: 4px;
  color: #409eff;
  user-select: all;
}
.pwd-warn {
  font-size: 12px;
  color: #909399;
  line-height: 1.7;
  margin-top: 10px;
}
.pwd-warn b {
  color: #e6a23c;
}
.wx-tip {
  font-size: 12px;
  color: #909399;
  line-height: 1.7;
  padding: 0 4px 4px;
}
.wx-tip p {
  margin: 0 0 4px;
}
.wx-tip b {
  color: #e6a23c;
}
.wx-switch-tip {
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
/* 授权/配额表单里的单位与口径说明：跟在控件右边，不能换行挤掉控件 */
.lic-hint {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
  margin-left: 10px;
}
.mode-subcell {
  margin-top: 3px;
  line-height: 1.3;
}
.login-code-cell {
  font-family: monospace;
  font-size: 12px;
  color: #409eff;
  cursor: pointer;
}
.login-code-cell:hover {
  text-decoration: underline;
}
.pack-upgrade-link,
.pack-action-link {
  margin-left: 6px;
}
.pack-bind-tip {
  margin-bottom: 14px;
}
/* 升级预览弹窗：分「将更新 / 冲突项 / 新增分类」三段展示 */
.upgrade-head {
  margin: 0 0 12px;
  font-size: 14px;
}
.upgrade-section {
  margin-bottom: 12px;
}
.upgrade-title {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
  margin-bottom: 6px;
}
.upgrade-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.upgrade-item {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  font-size: 13px;
  line-height: 20px;
}
.upgrade-conflict {
  align-items: center;
}
.upgrade-choice {
  margin-left: auto;
}
.upgrade-label {
  color: #606266;
  min-width: 84px;
}
.upgrade-from {
  color: #909399;
}
.upgrade-arrow {
  color: #c0c4cc;
}
.upgrade-to {
  color: #303133;
  font-weight: 500;
}
.upgrade-kept {
  color: #b88230;
}
.upgrade-muted {
  color: #909399;
  font-size: 12px;
}
.upgrade-empty {
  font-size: 13px;
  color: #909399;
  padding: 2px 0;
}
.upgrade-foot {
  margin: 4px 0 0;
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.muted {
  color: #c0c4cc;
}
.profile-dialog-alert { margin-bottom: 14px; }
.profile-dialog-note { font-size: 12px; color: #909399; padding-left: 110px; }

/* 操作列统一光学对齐：el-button 是 inline-flex、el-dropdown 外壳是 inline-block，
   混排时 dropdown 会贴着文字基线偏上，且 el-button + el-button 的 margin 对它不生效，
   于是「更多」既偏高又贴得太近。用 flex 容器居中 + 统一 gap 一次解决。 */
.row-actions {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  white-space: nowrap;
}
/* flex gap 已负责列间距，清掉 Element Plus 给相邻按钮加的 margin-left，避免双重间距 */
.row-actions :deep(.el-button + .el-button),
.row-actions :deep(.el-button + .el-dropdown),
.row-actions :deep(.el-dropdown + .el-button) {
  margin-left: 0;
}
</style>

<!-- 非 scoped：凭据弹窗（el-dialog 默认 teleport 到 body，scoped 选择器够不到）
     ① 高度封顶 + body 内部滚动：底部「取消 / 保存」按钮始终可见、不被挤出屏幕；
     ② align-center 已让弹窗在视口垂直居中，这里不再用 margin-top 顶到视口上沿；
     ③ label-position=top 后 label 独占一行，输入控件占满整行宽度。
     class 在 el-dialog 上可能落到 .el-overlay 也可能落到 .el-dialog 本体，两种情形都匹配。 -->
<style>
.wx-cred-dialog.el-dialog,
.wx-cred-dialog .el-dialog {
  display: flex;
  flex-direction: column;
  /* 垂直居中：align-center 给 .el-overlay 加了居中布局；这里把弹窗自身的外边距
     交给它计算，去掉 Element Plus 默认的 margin-top: 15vh（顶到视口上沿）。 */
  margin: auto !important;
  max-height: 86vh;
}
.wx-cred-dialog .el-dialog__body {
  overflow-y: auto;
  flex: 1 1 auto;
  padding-top: 8px;
}
/* 分节：三段凭据各有主题，用细分隔线 + 小标题切分，避免九个字段糊成一长条。
   注意不是 el-divider 组件：那是数据卡片里用的，这里只是静态说明标题。 */
.wx-cred-dialog .wx-section-title {
  font-size: 13px;
  font-weight: 600;
  color: #303133;
  margin: 4px 0 12px;
  padding-left: 9px;
  border-left: 3px solid #409eff;
  line-height: 18px;
}
.wx-cred-dialog .wx-section-title:not(:first-child) {
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px solid #ebeef5;
}
.wx-cred-dialog .wx-section-hint {
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
  margin: -4px 0 12px;
}
/* label 顶部对齐后，每项的输入控件占满整行；el-form-item 底距统一收口 */
.wx-cred-dialog .el-form .el-form-item {
  margin-bottom: 16px;
}
/* 代码上传密钥是多行 PEM：等宽字体便于辨认换行与 base64，
   textarea 内的换行必须原样保留，绝不能被单行输入框吞成空格。 */
.wx-cred-dialog .wx-key-textarea textarea,
.wx-cred-dialog textarea.wx-key-textarea {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
}
/* 平台代发开关的说明改为独立一行的小字（原来是 inline span 挤在开关右侧），
   放在开关下方读起来更顺 */
.wx-cred-dialog .el-form-item .wx-switch-tip {
  display: block;
  margin: 6px 0 0;
}
/* 密钥框下方的提示行：删除意图做成显式按钮，留空一律=保持不变。
   右侧按钮只在「该项已配置」时出现，没配过的字段没必要显示「清空」。 */
.wx-cred-dialog .wx-key-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 6px;
  font-size: 12px;
  color: #909399;
}
.wx-cred-dialog .wx-key-actions span {
  flex: 1;
}
/* 「清空整份凭据」与「只清一把密钥」是两个不同动作，单独一行右对齐区分。 */
.wx-cred-dialog .wx-clear-all {
  margin: -2px 0 4px;
  text-align: right;
}
</style>
