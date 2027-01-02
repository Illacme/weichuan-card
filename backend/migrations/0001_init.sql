-- 纯净终态 schema：由 scripts/gen_migrations_clean_schema.py 从 history/ 推演生成。
-- 全新初始化安装用本文件建表；数据由安装向导与内置档案 ensure 写入。
-- 升级安装走 migrations/history/ 的增量脚本，按 schema_migrations 记账。
-- DO NOT EDIT：改 schema 请改 history/ 后重跑生成脚本。

CREATE TABLE IF NOT EXISTS employees (
  staff_id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name     VARCHAR(512) NOT NULL DEFAULT '',
  title         VARCHAR(64)  NOT NULL DEFAULT '',
  avatar        VARCHAR(255) NOT NULL DEFAULT '',
  phone    VARCHAR(512) NOT NULL DEFAULT '',
  email    VARCHAR(512) NOT NULL DEFAULT '',
  password_hash VARCHAR(255) NOT NULL DEFAULT '',
  status        VARCHAR(16)  NOT NULL DEFAULT 'enabled',
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  token_version INT NOT NULL DEFAULT 0,
  landline VARCHAR(32) NOT NULL DEFAULT '',
  openid VARCHAR(64) NOT NULL DEFAULT '',
  nickname VARCHAR(512) NOT NULL DEFAULT '',
  company_id BIGINT NOT NULL DEFAULT 1,
  INDEX idx_employee_company (company_id),
  phone2   VARCHAR(512) NOT NULL DEFAULT '',
  name_bidx     VARCHAR(64) NOT NULL DEFAULT '',
  phone_bidx    VARCHAR(64) NOT NULL DEFAULT '',
  phone2_bidx   VARCHAR(64) NOT NULL DEFAULT '',
  email_bidx    VARCHAR(64) NOT NULL DEFAULT '',
  nickname_bidx VARCHAR(64) NOT NULL DEFAULT '',
  INDEX idx_emp_name_bidx (name_bidx, company_id),
  INDEX idx_emp_phone_bidx (phone_bidx, company_id),
  INDEX idx_emp_phone2_bidx (phone2_bidx, company_id),
  INDEX idx_emp_email_bidx (email_bidx, company_id),
  INDEX idx_emp_nickname_bidx (nickname_bidx, company_id),
  show_team_entry TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '小程序「我的」页是否显示「团队成员」入口（名片墙），默认不显示',
  show_poster_entry TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '小程序「我的」页是否显示「生成海报」入口，默认显示',
  show_stat_entry TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '小程序「我的」页是否显示「数据统计」入口，默认显示',
  show_admin_entry TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '小程序「我的」页是否显示「管理员登录」入口，默认不显示',
  lead_notify TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否明确同意接收新访客线索提醒（0=不发，1=按一次性订阅发送）',
  show_lead_entry TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否显示员工「我的」页访客线索入口：1=显示，0=隐藏（缺省）',
  open_app_id VARCHAR(64) NOT NULL DEFAULT '' COMMENT 'openid 所属小程序 AppID，空=老数据按企业口径处理',
  INDEX idx_emp_open_app_id (open_app_id),
  lead_notify_failed_at DATETIME NULL
  COMMENT '新线索提醒最近一次未送达（43101）的时间（0099，补充授权后清除）',
  wecom_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '企业微信自建应用成员 userid（定向提醒用，0103）',
  dingtalk_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '钉钉通讯录成员 userid（定向提醒用，与 wecom_userid 独立，0104）',
  directed_notify TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否接收企微 / 钉钉定向提醒（本人可关闭，0106）',
  feishu_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '飞书通讯录成员 user_id（定向提醒用，与 wecom_userid / dingtalk_userid 独立，0107）'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS company_infos (
  id        BIGINT PRIMARY KEY AUTO_INCREMENT,
  full_name VARCHAR(128) NOT NULL DEFAULT '',
  address   VARCHAR(255) NOT NULL DEFAULT '',
  tel       VARCHAR(32)  NOT NULL DEFAULT '',
  logo      VARCHAR(255) NOT NULL DEFAULT '',
  short_name VARCHAR(64) NOT NULL DEFAULT '',
  company_id BIGINT NOT NULL DEFAULT 1,
  UNIQUE INDEX uk_company_info_company (company_id),
  mp_entry_mode VARCHAR(16) NOT NULL DEFAULT 'portal'
  COMMENT '小程序裸启动落地页：portal=企业门户页 / staff=指定员工名片',
  mp_entry_staff_id BIGINT NOT NULL DEFAULT 0 COMMENT 'mode=staff 时的员工 staff_id；0 表示未指定（回落名片墙）',
  company_name_scale VARCHAR(16) NOT NULL DEFAULT 'large' COMMENT '首页公司名展示档位 large/medium/small/hidden',
  mp_org_tagline VARCHAR(80) NOT NULL DEFAULT ''
  COMMENT '独立版我的页企业门面副标题，空=默认文案（0113）',
  portal_industry VARCHAR(20) NOT NULL DEFAULT ''
    COMMENT '平台门户卡片·行业标签（0117），空串=不展示',
  portal_tagline VARCHAR(40) NOT NULL DEFAULT ''
    COMMENT '平台门户卡片·一句话简介（0117），空串=不展示',
  portal_address VARCHAR(40) NOT NULL DEFAULT ''
    COMMENT '平台门户卡片·区域/地址（0117），空串=不展示'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS company_profiles (
  id               BIGINT PRIMARY KEY AUTO_INCREMENT,
  intro_text       TEXT,
  video_source       VARCHAR(16)   NOT NULL DEFAULT '',
  video_channel_id VARCHAR(64)  NOT NULL DEFAULT '',
  video_feed_id      VARCHAR(128)  NOT NULL DEFAULT '',
  video_feed_token VARCHAR(512) NOT NULL DEFAULT '',
  video_vid          VARCHAR(64)   NOT NULL DEFAULT '',
  video_url          VARCHAR(512)  NOT NULL DEFAULT '',
  video_backup_url VARCHAR(512) NOT NULL DEFAULT '',
  video_fallback_url TINYINT(1)    NOT NULL DEFAULT 0,
  video_autoplay TINYINT(1) NOT NULL DEFAULT 0,
  backup_mp4_url   VARCHAR(512) NOT NULL DEFAULT '',
  cover            VARCHAR(512) NOT NULL DEFAULT '',
  company_id BIGINT NOT NULL DEFAULT 1,
  UNIQUE INDEX uk_company_profile_company (company_id),
  intro_font_scale VARCHAR(16) NOT NULL DEFAULT 'large' COMMENT '简介文字字号 large=28rpx/medium=26rpx/small=24rpx',
  video_channel_play_mode VARCHAR(16) NOT NULL DEFAULT 'embed' COMMENT '视频号播放方式 embed=内嵌/redirect=跳转打开'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS achievement_categories (
  id        BIGINT PRIMARY KEY AUTO_INCREMENT,
  name      VARCHAR(64) NOT NULL DEFAULT '',
  icon      VARCHAR(512) NOT NULL DEFAULT '',
  sort      INT NOT NULL DEFAULT 0,
  is_locked TINYINT(1) NOT NULL DEFAULT 0,
  deleted_at DATETIME NULL,
  company_id BIGINT NOT NULL DEFAULT 1,
  INDEX idx_category_company (company_id),
  enabled TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '分类是否对外启用：1=启用（缺省），0=整组隐藏（首页分类墙、更多案例分类条、案例列表与详情均不可见）'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS project_cases (
  id               BIGINT PRIMARY KEY AUTO_INCREMENT,
  category_id      BIGINT NOT NULL DEFAULT 0,
  name             VARCHAR(128) NOT NULL DEFAULT '',
  summary          VARCHAR(512) NOT NULL DEFAULT '',
  detail MEDIUMTEXT,
  cover            VARCHAR(512) NOT NULL DEFAULT '',
  album            JSON,
  is_home_featured TINYINT(1) NOT NULL DEFAULT 0,
  enabled          TINYINT(1) NOT NULL DEFAULT 1,
  sort             INT NOT NULL DEFAULT 0,
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_cat (category_id),
  KEY idx_featured (is_home_featured, enabled),
  deleted_at DATETIME NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  company_id BIGINT NOT NULL DEFAULT 1,
  INDEX idx_project_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS biz_services (
  id        BIGINT PRIMARY KEY AUTO_INCREMENT,
  title     VARCHAR(128) NOT NULL DEFAULT '',
  content MEDIUMTEXT,
  sort      INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  company_id BIGINT NOT NULL DEFAULT 1,
  INDEX idx_service_company (company_id),
  icon VARCHAR(512) NOT NULL DEFAULT ''
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS home_layouts (
  id        BIGINT PRIMARY KEY AUTO_INCREMENT,
  order_col JSON,
  company_id BIGINT NOT NULL DEFAULT 1,
  UNIQUE INDEX uk_home_layout_company (company_id),
  bg_image VARCHAR(512) NOT NULL DEFAULT '',
  bg_mask INT NOT NULL DEFAULT 0,
  project_time_mode VARCHAR(16) NOT NULL DEFAULT 'date' COMMENT '项目案例详情页时间显示：hidden/date/minute',
  service_time_mode VARCHAR(16) NOT NULL DEFAULT 'date' COMMENT '业务服务详情页时间显示：hidden/date/minute',
  style_id VARCHAR(32) NOT NULL DEFAULT 'default' COMMENT '整体风格（布局族）：default/ink/warm/teal',
  brand_color_id VARCHAR(32) DEFAULT NULL COMMENT '品牌色系（颜色层），NULL=用风格默认色；P1 仅 default 下挂 brand-*',
  bg_gradient_strength INT NOT NULL DEFAULT 100 COMMENT '首页顶部品牌主色浓度 0~100，100=原色',
  category_limit INT NOT NULL DEFAULT 20 COMMENT '首页业绩分类最多显示数量 0~20，0=隐藏分类网格',
  featured_count INT NOT NULL DEFAULT 3 COMMENT '首页精选案例默认呈现数量 0~3，0=不显示，不足按实际',
  featured_effect VARCHAR(16) NOT NULL DEFAULT 'static' COMMENT '精选案例循环效果 static/fade/scroll/flip',
  show_category_name TINYINT(1) NOT NULL DEFAULT 0 COMMENT '业绩分类封面图下方是否显示名称，默认0=图内已有名称不重复',
  show_service_name TINYINT(1) NOT NULL DEFAULT 0 COMMENT '业务服务封面图下方是否显示名称，默认0=图内已有名称不重复',
  logo_size VARCHAR(16) NOT NULL DEFAULT 'medium' COMMENT '名片卡 LOGO 尺寸档 small/medium/large',
  logo_align VARCHAR(16) NOT NULL DEFAULT 'center' COMMENT '名片卡 LOGO 水平对齐 left/center/right',
  show_featured_name TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '精选案例封面图下方是否显示名称，默认0=图内已有名称不重复',
  featured_ratio VARCHAR(16) NOT NULL DEFAULT 'none'
  COMMENT '精选案例封面裁切比例：none/16:9/4:3/2:1/1:1，默认 none 不裁切',
  config_version BIGINT NOT NULL DEFAULT 1
  COMMENT '小程序展示配置版本号；保存时递增，端上检测变化后自动刷新',
  show_lead_entry TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片页是否展示访客留资入口，默认1=显示',
  lead_promise_days INT NOT NULL DEFAULT 0
  COMMENT '留资成功页对外联系承诺天数，0=不承诺只说尽快',
  cover_name_align VARCHAR(16) NOT NULL DEFAULT 'default'
  COMMENT '封面图名称对齐档：default=跟随风格,left/center/right',
  cover_name_font VARCHAR(16) NOT NULL DEFAULT 'default'
  COMMENT '封面图名称字体档：default=系统字体,serif=宋体,sans=黑体,yahei=雅黑,kai=楷体,fangsong=仿宋',
  cover_name_weight VARCHAR(16) NOT NULL DEFAULT 'default'
  COMMENT '封面图名称字重档：default=跟随风格,bold=加粗,normal=常规',
  cover_name_style VARCHAR(16) NOT NULL DEFAULT 'default'
  COMMENT '封面图名称倾斜档：default=跟随风格,italic=斜体,normal=常规',
  cover_name_size VARCHAR(16) NOT NULL DEFAULT 'medium'
  COMMENT '封面图名称字号档：large=大,medium=中（保持原字号）,small=小',
  feat_dot_style VARCHAR(16) NOT NULL DEFAULT 'bar'
  COMMENT '精选案例分页指示条形态：bar=当前页拉长成条（缺省）,dot=等大圆点,number=数字',
  feat_dot_color VARCHAR(16) NOT NULL DEFAULT 'theme'
  COMMENT '精选案例分页指示条配色：theme=跟随主题主色（缺省）,amber=琥珀金,darkGray=深灰,lightGray=浅灰,capsule=深色胶囊',
  feat_dot_size VARCHAR(16) NOT NULL DEFAULT 'medium'
  COMMENT '精选案例分页指示条尺寸：small=小,medium=中（缺省，保持原尺寸）,large=大',
  feat_dot_align VARCHAR(16) NOT NULL DEFAULT 'center'
  COMMENT '精选案例分页指示条对齐：left=左,center=中（缺省）,right=右',
  show_intro_title TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否显示公司简介模块标题：1=显示（缺省），0=隐藏',
  show_achievement_title TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否显示经典业绩模块标题：1=显示（缺省），0=隐藏',
  show_service_title TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否显示业务服务模块标题：1=显示（缺省），0=隐藏',
  intro_title VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '公司简介模块自定义标题，空串=用默认名「公司简介」',
  achievement_title VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '经典业绩模块自定义标题，空串=用默认名「经典业绩」',
  service_title VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '业务服务模块自定义标题，空串=用默认名「业务服务」',
  show_company_name_on_card TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡内是否显示公司全称：1=显示（缺省），0=隐藏',
  show_case_button TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡「查看案例」入口：1=显示（缺省），0=隐藏',
  show_profile_block TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '公司简介整块（视频或封面 + 公司名 + 简介）：1=显示（缺省），0=整块移除',
  show_service_block TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '业务服务整块：1=显示（缺省），0=整块移除',
  show_more_cases TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '经典业绩标题右侧「更多案例」入口：1=显示（缺省），0=隐藏',
  show_contact_phone TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡手机号（含副号）行：1=显示（缺省），0=隐藏',
  show_contact_landline TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡座机行（员工座机缺省回落公司电话）：1=显示（缺省），0=隐藏',
  show_contact_email TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡邮箱行：1=显示（缺省），0=隐藏',
  show_contact_address TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片卡公司地址行：1=显示（缺省），0=隐藏',
  intro_clamp INT NOT NULL DEFAULT 0
  COMMENT '公司简介最多显示行数 0~8，0=不截断（缺省），超出折叠为「展开」',
  lead_entry_title VARCHAR(32) NOT NULL DEFAULT ''
  COMMENT '名片页留资入口标题，空串=用默认名「留下联系方式」',
  layout_variants TEXT NOT NULL DEFAULT ('')
  COMMENT '模块变体组合 JSON，空串=沿用 style_id 兼容版式零突变，第2期开放写入',
  show_card_code_entry TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片首页是否允许点员工头像 / 企业 Logo（无 Logo 用企业简称）弹出对应小程序码：1=开启（缺省），0=关闭',
  card_code_badge_style VARCHAR(16) NOT NULL DEFAULT 'corner'
  COMMENT '小程序码入口标识样式（show_card_code_entry=1 时生效）：corner=主题色扫码角标（缺省）、dot=极简圆点、pill=码字小药丸、none=不显示标识',
  code_modal_style VARCHAR(16) NOT NULL DEFAULT 'classic'
  COMMENT '小程序码弹层背景：classic=纯白卡片浅主题码衬底（缺省）、brand=主题浅渐变、frost=磨砂浅卡片、ink=深墨蓝卡片（码区恒为纯白安全区）',
  featured_swipe_enabled TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '精选案例手势左右滑动翻页开关：1=开启（缺省，多页轮播时可直接滑动），0=关闭（仅自动轮播与指示条翻页）',
  show_team_wall TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '门户员工名片墙开关（0115 起新企业默认关闭）：1=显示（企业门户页与 /api/team 对匿名访客展示员工名单），0=隐藏（仅展示企业门面信息）',
  card_bg_image VARCHAR(512) NOT NULL DEFAULT ''
  COMMENT '名片卡背景图：空串=无背景（白底卡片）；内置素材 /api/assets/file/cardbgs/xxx.jpg 或上传后的资源引用',
  card_bg_mask INT NOT NULL DEFAULT 40
  COMMENT '名片卡背景遮罩浓度 0~100：背景图上叠黑色蒙层保证卡上白字可读，缺省 40',
  share_cover VARCHAR(512) NOT NULL DEFAULT ''
  COMMENT '分享封面图：空串=微信默认截屏；内置素材 /api/assets/file/... 或上传后的资源引用',
  share_title_template VARCHAR(60) NOT NULL DEFAULT ''
  COMMENT '转发标题模板（0116）：占位符 {{name}} 姓名 / {{title}} 职位 / {{company}} 企业简称（无简称回落全称）；空串=端上使用内置默认模板「{{name}} · {{title}} | {{company}}」',
  staff_style_enabled TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否允许员工在员工端自选整体风格（品牌配色仍跟随企业），缺省 0',
  staff_card_bg_enabled TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否允许员工在员工端自选名片卡背景与遮罩，缺省 0',
  show_poster_card TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '名片首页是否显示生成名片海报卡片，默认1=显示（0108）',
  portal_lead_target VARCHAR(16) NOT NULL DEFAULT 'admin' COMMENT '门户页访客留资承接方：admin=企业管理员，staff=指定员工',
  portal_lead_staff_id BIGINT NOT NULL DEFAULT 0 COMMENT '门户页指定承接员工编号（portal_lead_target=staff 时生效，0=未指定）',
  portal_hero VARCHAR(500) NOT NULL DEFAULT '' COMMENT '门户页顶部头图资源引用（空=沿用默认顶部样式）',
  portal_hero_mask INT NOT NULL DEFAULT 40 COMMENT '门户页头图遮罩浓度 0~80',
  portal_headline VARCHAR(40) NOT NULL DEFAULT '' COMMENT '门户页一句话介绍（空=不展示）',
  portal_show_contact TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示联系电话与企业地址',
  portal_show_intro TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示企业视频与简介',
  portal_show_honors TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示资质荣誉',
  portal_show_showcase TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示精选案例与服务',
  portal_order VARCHAR(128) NOT NULL DEFAULT '' COMMENT '门户页中间板块顺序 JSON 数组；空串=默认（intro→honors→projects→services→staff→categories）',
  portal_show_projects TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示精选案例，默认 1',
  portal_show_services TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示业务服务，默认 1',
  portal_show_tel TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示联系电话，默认 1',
  portal_show_address TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示企业地址，默认 1',
  portal_show_honors_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示资质荣誉标题，默认 1',
  portal_honors_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页资质荣誉自定义标题，空串=默认名',
  portal_show_projects_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示精选案例标题，默认 1',
  portal_projects_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页精选案例自定义标题，空串=默认名',
  portal_show_services_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示业务服务标题，默认 1',
  portal_services_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页业务服务自定义标题，空串=默认名',
  portal_show_staff_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示员工名片墙标题，默认 1',
  portal_staff_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页员工名片墙自定义标题，空串=默认名',
  portal_show_project_categories TINYINT(1) NOT NULL DEFAULT 0 COMMENT '门户页精选案例白卡内是否展示业绩分类胶囊，默认 0',
  portal_show_categories TINYINT(1) NOT NULL DEFAULT 0 COMMENT '门户页是否展示独立业绩分类导航，默认 0',
  portal_show_categories_title TINYINT(1) NOT NULL DEFAULT 1 COMMENT '门户页是否展示业绩分类导航标题，默认 1',
  portal_categories_title VARCHAR(32) NOT NULL DEFAULT '' COMMENT '门户页业绩分类导航自定义标题，空串=默认名'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS stat_events (
  id         BIGINT PRIMARY KEY AUTO_INCREMENT,
  staff_id   BIGINT NOT NULL DEFAULT 0,
  event_type VARCHAR(16) NOT NULL DEFAULT '',
  target_id BIGINT NOT NULL DEFAULT 0,
  source VARCHAR(16) NOT NULL DEFAULT '',
  visitor_bid VARCHAR(64) NOT NULL,
  session_id VARCHAR(64) NOT NULL,
  stat_date  DATE NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_staff_date (staff_id, stat_date),
  KEY idx_event (event_type),
  INDEX idx_event_target (event_type, target_id),
  INDEX idx_event_source (event_type, source),
  INDEX idx_stat_visitor (visitor_bid, stat_date),
  INDEX idx_stat_session (session_id, event_type),
  company_id BIGINT NOT NULL DEFAULT 0
  COMMENT '事件归属企业：员工事件=员工所属企业；企业名片页视频播放（staff_id=0）=企业码对应企业',
  INDEX idx_stat_events_company_date (company_id, stat_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS admins (
  id            BIGINT PRIMARY KEY AUTO_INCREMENT,
  username      VARCHAR(64) NOT NULL DEFAULT '',
  password_hash VARCHAR(255) NOT NULL DEFAULT '',
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_username (username),
  token_version INT NOT NULL DEFAULT 0,
  wx_openid VARCHAR(64) NOT NULL DEFAULT '' COMMENT '微信 openid（小程序管理员免密登录，空=未绑定）',
  company_id BIGINT NOT NULL DEFAULT 0,
  INDEX idx_admin_company (company_id),
  INDEX idx_admins_wx_openid (wx_openid),
  todo_subscribe TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否在小程序里同意过管理员待办提醒（0=不发，1=按一次性订阅发送）',
  wx_app_id VARCHAR(64) NOT NULL DEFAULT '' COMMENT 'wx_openid 所属小程序 AppID，空=老数据按企业口径处理',
  INDEX idx_admins_wx_app_id (wx_app_id),
  lead_seen_at DATETIME NULL
  COMMENT '上次查看访客线索的时间水位（0098，未读红点口径）',
  todo_notify_failed_at DATETIME NULL
  COMMENT '待办提醒最近一次未送达（43101）的时间（0099，补充授权后清除）',
  wecom_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '企业微信自建应用成员 userid（定向提醒用，0103）',
  dingtalk_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '钉钉通讯录成员 userid（定向提醒用，与 wecom_userid 独立，0104）',
  directed_notify TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否接收企微 / 钉钉定向提醒（本人可关闭，0106）',
  feishu_userid VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '飞书通讯录成员 user_id（定向提醒用，与 wecom_userid / dingtalk_userid 独立，0107）'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS open_applies (
  id            BIGINT PRIMARY KEY AUTO_INCREMENT,
  name     VARCHAR(512) NOT NULL DEFAULT '',
  phone    VARCHAR(512) NOT NULL DEFAULT '',
  email    VARCHAR(512) NOT NULL DEFAULT '',
  title         VARCHAR(64)  NOT NULL DEFAULT '',
  avatar        VARCHAR(255) NOT NULL DEFAULT '',
  status        VARCHAR(16)  NOT NULL DEFAULT 'pending',
  reject_reason VARCHAR(255) NOT NULL DEFAULT '',
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_status (status),
  landline VARCHAR(32) NOT NULL DEFAULT '',
  openid VARCHAR(64) NOT NULL DEFAULT '',
  nickname VARCHAR(512) NOT NULL DEFAULT '',
  company_id BIGINT NOT NULL DEFAULT 1,
  INDEX idx_open_apply_company (company_id),
  phone2   VARCHAR(512) NOT NULL DEFAULT '',
  name_bidx     VARCHAR(64) NOT NULL DEFAULT '',
  phone_bidx    VARCHAR(64) NOT NULL DEFAULT '',
  phone2_bidx   VARCHAR(64) NOT NULL DEFAULT '',
  email_bidx    VARCHAR(64) NOT NULL DEFAULT '',
  nickname_bidx VARCHAR(64) NOT NULL DEFAULT '',
  INDEX idx_open_apply_name_bidx (name_bidx, company_id),
  INDEX idx_open_apply_phone_bidx (phone_bidx, company_id),
  INDEX idx_open_apply_phone2_bidx (phone2_bidx, company_id),
  INDEX idx_open_apply_email_bidx (email_bidx, company_id),
  INDEX idx_open_apply_nickname_bidx (nickname_bidx, company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS card_modify_applies (
  id            BIGINT PRIMARY KEY AUTO_INCREMENT,
  staff_id      BIGINT NOT NULL DEFAULT 0,
  snapshot LONGTEXT,
  status        VARCHAR(16) NOT NULL DEFAULT 'pending',
  reject_reason VARCHAR(255) NOT NULL DEFAULT '',
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_staff (staff_id),
  KEY idx_status (status),
  company_id BIGINT NOT NULL DEFAULT 1,
  INDEX idx_modify_apply_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS revoked_sessions (
  sid        VARCHAR(64) NOT NULL,
  user_type  VARCHAR(16) NOT NULL DEFAULT '',
  user_id    BIGINT      NOT NULL DEFAULT 0,
  expires_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (sid),
  KEY idx_revoked_sessions_expires_at (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS company (
  id         BIGINT PRIMARY KEY AUTO_INCREMENT,
  name       VARCHAR(128) NOT NULL DEFAULT '',
  status     VARCHAR(16)  NOT NULL DEFAULT 'enabled',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  short_name VARCHAR(64) NOT NULL DEFAULT '',
  login_code VARCHAR(64) NULL COMMENT '登录页白标码（登录页根路径 /<白标码>），仅精确匹配',
  local_mirror_enabled TINYINT(1) NOT NULL DEFAULT 0 COMMENT '该企业是否开启对象本地镜像备份（0=关闭，1=开启）',
  industry_pack_code VARCHAR(64) NOT NULL DEFAULT ''
  COMMENT '开通企业时选用的行业包 code（空=未绑定：存量企业或手动创建未选包）。仅记账，运行时读各业务表的实际行',
  industry_pack_version VARCHAR(16) NOT NULL DEFAULT ''
  COMMENT '当初应用的包版本，如 1.0.0（空=未绑定）。用于升级时与当前版本比对做 diff',
  industry_pack_applied_at DATETIME NULL
  COMMENT '最近一次应用行业包的时间（NULL=从未应用）。用于判断某项配置是否由本次开通带出',
  industry_pack_snapshot TEXT NULL
  COMMENT '上次成功应用行业包时的基线快照 JSON（NULL=无基线，如存量绑定）。升级时与现网行比较，客户改过的项不覆盖',
  mp_mode VARCHAR(16) NOT NULL DEFAULT 'platform'
  COMMENT '小程序接入方式：platform=平台统一版 / independent=企业自有小程序'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS sys_setting (
  id          BIGINT       NOT NULL AUTO_INCREMENT,
  `key`       VARCHAR(64)  NOT NULL,
  `group`     VARCHAR(32)  NOT NULL DEFAULT '',
  value       TEXT,
  type        VARCHAR(16)  NOT NULL DEFAULT 'string',
  description TEXT,
  PRIMARY KEY (id),
  UNIQUE KEY uk_setting_key (`key`),
  KEY idx_setting_group (`group`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGINT       NOT NULL AUTO_INCREMENT,
  actor_type  VARCHAR(16)  NOT NULL DEFAULT '',
  -- admin / employee / anonymous
  actor_id    BIGINT       NOT NULL DEFAULT 0,
  actor_name  VARCHAR(64)  NOT NULL DEFAULT '',
  -- 冗余用户名：账号删除后仍可追溯
  company_id  BIGINT       NOT NULL DEFAULT 0,
  -- 操作者所属租户（0=平台）
  action      VARCHAR(32)  NOT NULL DEFAULT '',
  -- setting.update / admin.reset_password ...
  target_type VARCHAR(32)  NOT NULL DEFAULT '',
  -- setting / admin / company / employee ...
  target_id   VARCHAR(64)  NOT NULL DEFAULT '',
  detail      TEXT,
  -- JSON 变更摘要（敏感值脱敏）
  ip          VARCHAR(64)  NOT NULL DEFAULT '',
  result      VARCHAR(16)  NOT NULL DEFAULT '',
  -- success / fail
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_audit_created (created_at),
  KEY idx_audit_action (action),
  KEY idx_audit_actor (actor_type, actor_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS rate_limit_hits (
  bucket_key   VARCHAR(191) NOT NULL COMMENT '分桶键，如 login:1.2.3.4',
  window_start BIGINT       NOT NULL COMMENT '窗口起始 Unix 秒（对齐到窗口边界）',
  hits         INT          NOT NULL DEFAULT 0 COMMENT '该窗口内累计次数',
  PRIMARY KEY (bucket_key, window_start)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='限流计数（多副本共享，按窗口聚合）';

CREATE TABLE IF NOT EXISTS poster_prefs (
  id          BIGINT       NOT NULL AUTO_INCREMENT,
  staff_id    BIGINT       NOT NULL COMMENT '员工编号（employee.staff_id）',
  company_id  BIGINT       NOT NULL DEFAULT 0 COMMENT '租户冗余，便于按企业清理',
  bg_id       VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '当前背景：空=白底 / poster-*=内置 / c-*=自定义',
  backgrounds TEXT         NULL COMMENT '自定义背景 JSON 数组 [{id,name,file}]',
  layout      TEXT         NULL COMMENT '版式 JSON（模板/显隐/配色/位移/头像大小）',
  created_at  DATETIME     NULL,
  updated_at  DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_poster_prefs_staff (staff_id),
  KEY idx_poster_prefs_company (company_id),
  follow_daily TINYINT(1) NOT NULL DEFAULT 1
  COMMENT '是否跟随当日海报：1=每天自动换风格（默认），0=沿用手选背景',
  follow_company TINYINT(1) NOT NULL DEFAULT 0
  COMMENT '是否跟随企业海报模板：1=跟随（版式/配色/元素/尺寸用企业模板），0=员工自定义，缺省 0'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='员工海报个性化设置（自定义背景 + 版式）';

CREATE TABLE IF NOT EXISTS company_wx_app (
  id         BIGINT       NOT NULL AUTO_INCREMENT,
  company_id BIGINT       NOT NULL COMMENT '租户（company.id）',
  app_id     VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '小程序 AppID（wx 开头）',
  app_secret VARCHAR(128) NOT NULL DEFAULT '' COMMENT '小程序 AppSecret',
  created_at DATETIME     NULL,
  updated_at DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_company_wx_app_company (company_id),
  release_enabled TINYINT(1) NOT NULL DEFAULT 1
        COMMENT '是否允许平台代发小程序版本（0=拒绝一切提审/发布/撤回）',
  upload_key VARCHAR(2048) NOT NULL DEFAULT '' COMMENT '小程序代码上传密钥（private.key 原文，只写不读）',
  subscribe_tmpl_id VARCHAR(128) NOT NULL DEFAULT '' COMMENT '审核结果通知订阅模板 ID（仅企业独立版小程序用，与 AppID 绑定）',
  subscribe_tmpl_fields VARCHAR(128) NOT NULL DEFAULT '' COMMENT '订阅模板字段名，逗号分隔，顺序=事项/结果/备注',
  admin_todo_tmpl_id VARCHAR(128) NOT NULL DEFAULT ''
  COMMENT '管理员待办提醒订阅模板 ID（仅企业独立版小程序用，与 AppID 绑定）',
  admin_todo_tmpl_fields VARCHAR(128) NOT NULL DEFAULT ''
  COMMENT '管理员待办提醒模板字段名，逗号分隔，顺序=事项/摘要/备注',
  lead_notify_tmpl_id VARCHAR(128) NOT NULL DEFAULT ''
  COMMENT '名片主人新线索提醒订阅模板 ID（仅企业独立版小程序用，与 AppID 绑定）',
  lead_notify_tmpl_fields VARCHAR(128) NOT NULL DEFAULT ''
  COMMENT '新线索提醒模板字段名，逗号分隔，顺序=事项/摘要/备注',
  source_dir VARCHAR(512) NOT NULL DEFAULT ''
  COMMENT '该企业专属小程序源码目录（含 project.config.json）；空=回落全局 MP_SOURCE_DIR'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='租户小程序凭据（按企业隔离，一个企业一个小程序）';

CREATE TABLE IF NOT EXISTS mp_release (
  id           BIGINT       NOT NULL AUTO_INCREMENT,
  company_id   BIGINT       NOT NULL DEFAULT 0 COMMENT '租户（company.id）；0 = 平台自有小程序',
  app_id       VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '本次发布打到哪个小程序',
  user_version VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '微信侧代码版本号（CI 上传时自定义）',
  user_desc    VARCHAR(255) NOT NULL DEFAULT '' COMMENT '版本说明',
  status       VARCHAR(32)  NOT NULL DEFAULT 'draft' COMMENT '状态机当前态，见 model/mp_release.go',
  audit_id     BIGINT       NOT NULL DEFAULT 0 COMMENT '微信审核单 id（提审返回）；未提审为 0',
  audit_reason VARCHAR(500) NOT NULL DEFAULT '' COMMENT '驳回/延后原因（微信原文）',
  source       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '登记来源：ci / manual',
  operator_id  BIGINT       NOT NULL DEFAULT 0 COMMENT '最后一步操作人（admin.id）',
  submitted_at DATETIME     NULL COMMENT '提审时间',
  released_at  DATETIME     NULL COMMENT '上线时间',
  created_at   DATETIME     NULL,
  updated_at   DATETIME     NULL,
  PRIMARY KEY (id),
  KEY idx_mp_release_company_status (company_id, status),
  KEY idx_mp_release_app_version (app_id, user_version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='小程序版本发布记录（平台代租户上传/提审/发布）';

CREATE TABLE IF NOT EXISTS media_check (
  id          BIGINT       NOT NULL AUTO_INCREMENT,
  company_id  BIGINT       NOT NULL DEFAULT 0 COMMENT '租户（company.id）；0 = 平台',
  url         VARCHAR(1024) NOT NULL DEFAULT '' COMMENT '送检时提交给微信的绝对地址',
  object_key  VARCHAR(512) NOT NULL DEFAULT '' COMMENT '存储对象键，下架时用它覆盖占位图',
  media_type  INT          NOT NULL DEFAULT 2 COMMENT '1 音频 / 2 图片',
  scene       INT          NOT NULL DEFAULT 1 COMMENT '内容安全场景值，1 = 资料',
  openid      VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '提交人 openid（只写不读）',
  source      VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '上传来源：employee / admin / apply',
  trace_id    VARCHAR(128) NOT NULL DEFAULT '' COMMENT '微信侧追踪号（回调对账凭据）',
  status      VARCHAR(16)  NOT NULL DEFAULT 'pending' COMMENT 'pending/pass/review/risky/failed/skipped',
  suggest     VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '微信原始 suggest',
  label       INT          NOT NULL DEFAULT 0 COMMENT '违规标签',
  raw         TEXT         NULL COMMENT '微信回调 result/detail 原文（申诉证据）',
  note        VARCHAR(500) NOT NULL DEFAULT '' COMMENT '跳过/失败原因',
  action      VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '处置动作：空 / takedown',
  handled_at  DATETIME     NULL COMMENT '处置时间',
  handler_id  BIGINT       NOT NULL DEFAULT 0 COMMENT '操作人（admin.id）',
  created_at  DATETIME     NULL,
  updated_at  DATETIME     NULL,
  PRIMARY KEY (id),
  KEY idx_media_check_trace (trace_id),
  KEY idx_media_check_status (status),
  KEY idx_media_check_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='图片/音视频内容安全检测记录（异步送检 → 消息推送回调 → 后台下架）';

CREATE TABLE IF NOT EXISTS tenant_license (
  id         BIGINT      NOT NULL AUTO_INCREMENT,
  company_id BIGINT      NOT NULL COMMENT '租户（company.id），唯一',
  edition    VARCHAR(32) NOT NULL DEFAULT '' COMMENT '版本标识：private | platform | trial（业务展示用）',
  seats      INT         NOT NULL DEFAULT 0 COMMENT '员工席位上限；0 = 不限制',
  expires_at DATETIME    NULL COMMENT '到期时间；NULL/零值 = 不过期',
  features   VARCHAR(512) NOT NULL DEFAULT '' COMMENT '功能开关，逗号分隔；空 = 全部开通',
  created_at DATETIME    NULL,
  updated_at DATETIME    NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_tenant_license_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='多租户授权（按企业配置席位 / 到期 / 功能开关）';

CREATE TABLE IF NOT EXISTS storage_usage (
  company_id BIGINT   NOT NULL COMMENT '租户（company.id），一个企业一行',
  bytes      BIGINT   NOT NULL DEFAULT 0 COMMENT '累计上传字节数（按上传文件大小计）',
  files      BIGINT   NOT NULL DEFAULT 0 COMMENT '累计上传文件数',
  quota_mb   BIGINT   NOT NULL DEFAULT 0 COMMENT '本租户配额覆盖（MB）；0 = 跟随全局 storage_quota_mb',
  updated_at DATETIME NULL,
  PRIMARY KEY (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='按租户累计的存储用量（配额检查用）';

CREATE TABLE IF NOT EXISTS storage_backfill_refs (
  id           BIGINT       NOT NULL AUTO_INCREMENT,
  plan_hash    VARCHAR(64)  NOT NULL COMMENT '计划文件字节的 sha256，标识一次搬迁',
  ref_id       VARCHAR(64)  NOT NULL COMMENT '引用身份的 sha256：表 + 主键 + 列 + 数组下标',
  table_name   VARCHAR(64)  NOT NULL COMMENT '给人看的溯源信息，不用于拼 SQL',
  pk_col       VARCHAR(64)  NOT NULL,
  pk_value     BIGINT       NOT NULL,
  ref_col      VARCHAR(64)  NOT NULL,
  array_index  INT          NOT NULL DEFAULT -1 COMMENT '-1 = 单值列，>=0 = JSON 数组下标',
  old_value    TEXT         NOT NULL COMMENT '改库前的原值，回滚依据',
  new_value    VARCHAR(512) NOT NULL COMMENT '改库后的对象键',
  company_id   BIGINT       NOT NULL,
  status       VARCHAR(16)  NOT NULL DEFAULT 'applied' COMMENT 'applied / rolled_back',
  created_at   DATETIME     NULL,
  updated_at   DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_backfill_refs_plan_ref (plan_hash, ref_id),
  KEY idx_backfill_refs_plan_status (plan_hash, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='存量资源引用搬迁台账（P3）';

CREATE TABLE IF NOT EXISTS storage_profiles (
  id              BIGINT       NOT NULL AUTO_INCREMENT,
  name            VARCHAR(64)  NOT NULL COMMENT '档案名，展示用，唯一',
  driver          VARCHAR(16)  NOT NULL DEFAULT 'local' COMMENT 'local / minio / oss / s3',
  endpoint        VARCHAR(255) NOT NULL DEFAULT '' COMMENT 'host[:port]，不带 scheme',
  bucket          VARCHAR(128) NOT NULL DEFAULT '',
  region          VARCHAR(64)  NOT NULL DEFAULT '',
  base_url        VARCHAR(255) NOT NULL DEFAULT '' COMMENT '上传返回基址，恒为平台统一入口',
  host_header     VARCHAR(255) NOT NULL DEFAULT '' COMMENT 'virtual-hosted-style 的 Host / TLS SNI',
  use_ssl         TINYINT(1)   NOT NULL DEFAULT 1 COMMENT 'S3/OSS 构造与自检是否走 HTTPS',
  local_dir       VARCHAR(512) NOT NULL DEFAULT '' COMMENT 'local 驱动的独立根目录，留空用平台 uploads',
  access_key      VARCHAR(512) NOT NULL DEFAULT '' COMMENT 'AccessKey 明文，回显掩码',
  secret_key      VARCHAR(1024) NOT NULL DEFAULT '' COMMENT 'SecretKey 明文，回显掩码且不回传',
  public_read     TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '是否公开读；第一阶段只支持公开读桶',
  status          VARCHAR(16)  NOT NULL DEFAULT 'unknown' COMMENT 'unknown / ok / error',
  last_probe_at   DATETIME     NULL,
  last_error      VARCHAR(512) NOT NULL DEFAULT '' COMMENT '脱敏后的探测错误摘要',
  version         BIGINT       NOT NULL DEFAULT 1 COMMENT '每次保存递增，作为运行时缓存失效版本',
  builtin         TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '内置 local 档案，不可删除',
  created_at      DATETIME     NULL,
  updated_at      DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_storage_profiles_name (name),
  purpose VARCHAR(24) NOT NULL DEFAULT '' COMMENT '内置用途：platform_primary / tenant_fallback / platform_mirror；空=普通档案'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='存储档案：连接信息与凭据，供多套配置复用';

CREATE TABLE IF NOT EXISTS delivery_profiles (
  id              BIGINT       NOT NULL AUTO_INCREMENT,
  name            VARCHAR(64)  NOT NULL COMMENT '分发档案名，唯一',
  provider        VARCHAR(24)  NOT NULL DEFAULT 'none' COMMENT 'none / aliyun / tencent / qiniu / cloudflare / cloudfront / custom',
  domain          VARCHAR(255) NOT NULL DEFAULT '' COMMENT '公开访问域名（含 scheme），只影响出参 URL',
  access_key      VARCHAR(512) NOT NULL DEFAULT '' COMMENT 'CDN 刷新凭据，明文；回显掩码',
  secret_key      VARCHAR(1024) NOT NULL DEFAULT '' COMMENT 'CDN 刷新密钥，明文；不回传',
  endpoint        VARCHAR(255) NOT NULL DEFAULT '' COMMENT '刷新接口端点，留空按厂商默认',
  resource_id     VARCHAR(128) NOT NULL DEFAULT '' COMMENT 'Cloudflare Zone ID / CloudFront Distribution ID',
  status          VARCHAR(16)  NOT NULL DEFAULT 'unknown',
  last_probe_at   DATETIME     NULL,
  last_error      VARCHAR(512) NOT NULL DEFAULT '',
  version         BIGINT       NOT NULL DEFAULT 1,
  created_at      DATETIME     NULL,
  updated_at      DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_delivery_profiles_name (name),
  builtin TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否内置档案（启动时 ensure，不可删除、不可绑定给企业）',
  purpose VARCHAR(24) NOT NULL DEFAULT '' COMMENT '内置用途：platform_primary；空=普通档案'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='分发档案：CDN 域名与刷新凭据，独立于存储档案';

CREATE TABLE IF NOT EXISTS storage_bindings (
  id                   BIGINT      NOT NULL AUTO_INCREMENT,
  tenant_id            BIGINT      NOT NULL COMMENT '0=全局默认；>0=企业 ID',
  storage_profile_id   BIGINT      NOT NULL,
  delivery_profile_id  BIGINT      NOT NULL DEFAULT 0 COMMENT '0=不启用 CDN，直接用存储基址',
  version              BIGINT      NOT NULL DEFAULT 1 COMMENT '每次绑定变更递增，触发运行时缓存失效',
  updated_by           VARCHAR(64) NOT NULL DEFAULT '',
  created_at           DATETIME    NULL,
  updated_at           DATETIME    NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_storage_bindings_tenant (tenant_id),
  previous_storage_profile_id BIGINT NOT NULL DEFAULT 0 COMMENT '切换前的存储档案ID，0=此绑定从未切换过',
  previous_delivery_profile_id BIGINT NOT NULL DEFAULT 0 COMMENT '切换前的分发档案ID，0=切换前未启用分发'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='存储与分发绑定：全局默认 + 企业覆盖，企业无行即继承';

CREATE TABLE IF NOT EXISTS storage_migration_jobs (
  id                   BIGINT      NOT NULL AUTO_INCREMENT,
  tenant_id            BIGINT      NOT NULL DEFAULT 0 COMMENT '0=全部租户；>0=单企业',
  source_profile_id    BIGINT      NOT NULL,
  target_profile_id    BIGINT      NOT NULL,
  status               VARCHAR(16) NOT NULL DEFAULT 'created' COMMENT 'created/running/done/failed/canceled',
  total                BIGINT      NOT NULL DEFAULT 0,
  done                 BIGINT      NOT NULL DEFAULT 0,
  failed               BIGINT      NOT NULL DEFAULT 0,
  last_key             VARCHAR(512) NOT NULL DEFAULT '' COMMENT '断点续跑位点',
  dry_run              TINYINT(1)  NOT NULL DEFAULT 0,
  auto_switch          TINYINT(1)  NOT NULL DEFAULT 0 COMMENT '完成后是否自动把绑定切到目标档案',
  created_by           VARCHAR(64) NOT NULL DEFAULT '',
  error                VARCHAR(512) NOT NULL DEFAULT '',
  created_at           DATETIME    NULL,
  updated_at           DATETIME    NULL,
  finished_at          DATETIME    NULL,
  PRIMARY KEY (id),
  KEY idx_storage_migration_jobs_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='一键迁移任务：对象从源档案复制到目标档案';

CREATE TABLE IF NOT EXISTS storage_migration_errors (
  id         BIGINT      NOT NULL AUTO_INCREMENT,
  job_id     BIGINT      NOT NULL,
  object_key VARCHAR(512) NOT NULL,
  error      VARCHAR(512) NOT NULL DEFAULT '',
  created_at DATETIME    NULL,
  PRIMARY KEY (id),
  KEY idx_storage_migration_errors_job (job_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='迁移失败对象清单，可导出逐个重试';

CREATE TABLE IF NOT EXISTS leads (
  id              BIGINT       NOT NULL AUTO_INCREMENT,
  company_id      BIGINT       NOT NULL COMMENT '线索归属租户，取自员工所属企业',
  staff_id        BIGINT       NOT NULL COMMENT '访客当时查看的员工编号',
  visitor_bid     VARCHAR(64)  NOT NULL COMMENT '匿名访客盲索引，与 stat_events 同口径',
  session_id      VARCHAR(64)  NOT NULL COMMENT '一次冷启动的会话标识',
  source          VARCHAR(16)  NOT NULL DEFAULT 'unknown' COMMENT '流量来源，仅统计维度',
  status          VARCHAR(16)  NOT NULL DEFAULT 'new' COMMENT 'new/following/won/lost',
  owner_admin_id  BIGINT       NOT NULL DEFAULT 0 COMMENT '跟进负责人；0=未分配',
  revoke_bidx     VARCHAR(64)  NOT NULL COMMENT '撤回凭据盲索引，原文只下发一次',
  name            VARCHAR(512) NOT NULL COMMENT '姓名密文',
  phone           VARCHAR(512) NOT NULL COMMENT '手机号密文',
  need            TEXT         NOT NULL COMMENT '需求描述密文',
  company         VARCHAR(512) NOT NULL COMMENT '来访单位密文，可为空串',
  note            TEXT         NOT NULL COMMENT '跟进备注密文，可为空串',
  name_bidx       VARCHAR(64)  NOT NULL COMMENT '姓名盲索引，精确检索',
  phone_bidx      VARCHAR(64)  NOT NULL COMMENT '手机号盲索引，精确检索',
  created_at      DATETIME     NULL,
  updated_at      DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_leads_revoke (revoke_bidx),
  KEY idx_leads_company_status (company_id, status),
  KEY idx_leads_staff (staff_id),
  KEY idx_leads_visitor (visitor_bid),
  KEY idx_leads_name_bidx (name_bidx),
  KEY idx_leads_phone_bidx (phone_bidx),
  KEY idx_leads_created (created_at),
  sla_notified_at DATETIME NULL
  COMMENT 'SLA 超时通知已发送的时间；NULL = 尚未通知过',
  last_follow_at DATETIME NULL
  COMMENT '最近一次跟进时间（0101，由新增跟进记录同步刷新）',
  next_follow_at DATETIME NULL
  COMMENT '约定的下次跟进时间（0101；NULL = 未约定，期 B 到点提醒扫描列）',
  INDEX idx_leads_next_follow (next_follow_at),
  next_follow_notified_at DATETIME NULL
  COMMENT '到点跟进提醒最近一次已发送时间（0102，重设 next_follow_at 时清空）'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='访客留资线索：PII 加密落库，可凭 token 撤回删除';

CREATE TABLE IF NOT EXISTS company_field_defs (
  id         BIGINT       NOT NULL AUTO_INCREMENT,
  company_id BIGINT       NOT NULL COMMENT '字段归属租户',
  field_key  VARCHAR(48)  NOT NULL COMMENT '租户内唯一标识，包按它幂等补字段',
  label      VARCHAR(32)  NOT NULL COMMENT '后台与名片上展示的字段名',
  field_type VARCHAR(16)  NOT NULL COMMENT 'text/single_select/multi_select/date/number',
  scope      VARCHAR(16)  NOT NULL COMMENT 'company=企业字段 employee=员工字段',
  options    TEXT         NULL COMMENT '选项 JSON 数组，非选项类型恒为 []',
  sort       INT          NOT NULL DEFAULT 0 COMMENT '展示顺序，小的在前',
  created_at DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_cfd_company_key (company_id, field_key),
  KEY idx_cfd_company_scope (company_id, scope, sort)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业自定义字段定义：包只提供默认值，运行期以本表为准';

CREATE TABLE IF NOT EXISTS company_field_values (
  id         BIGINT NOT NULL AUTO_INCREMENT,
  company_id BIGINT NOT NULL COMMENT '字段值归属租户',
  field_id   BIGINT NOT NULL COMMENT '指向 company_field_defs.id',
  value      TEXT   NOT NULL COMMENT '按字段类型归一化后的纯文本值',
  PRIMARY KEY (id),
  UNIQUE KEY uk_cfv_company_field (company_id, field_id),
  KEY idx_cfv_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业级字段值：一家企业一个字段一行';

CREATE TABLE IF NOT EXISTS employee_field_values (
  id         BIGINT NOT NULL AUTO_INCREMENT,
  company_id BIGINT NOT NULL COMMENT '字段值归属租户，与员工归属一致',
  staff_id   BIGINT NOT NULL COMMENT '员工编号',
  field_id   BIGINT NOT NULL COMMENT '指向 company_field_defs.id',
  value      TEXT   NOT NULL COMMENT '按字段类型归一化后的纯文本值',
  PRIMARY KEY (id),
  UNIQUE KEY uk_efv_staff_field (staff_id, field_id),
  KEY idx_efv_company (company_id),
  KEY idx_efv_staff (staff_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='员工级字段值：一个员工一个字段一行';

CREATE TABLE IF NOT EXISTS industry_pack_settings (
  code       VARCHAR(64) NOT NULL COMMENT '行业包 code，与编译内置清单一一对应',
  enabled    TINYINT(1) NOT NULL COMMENT '运行时是否允许新开通 / 绑定 / 换包 / 升级',
  updated_at DATETIME NULL COMMENT '最近一次启用或停用的时间',
  updated_by BIGINT NOT NULL DEFAULT 0 COMMENT '操作管理员 staff_id，系统操作为 0',
  PRIMARY KEY (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='行业包运行时启用状态覆盖，未配置行表示跟随编译清单的 status';

CREATE TABLE IF NOT EXISTS company_register_applies (
  id              BIGINT       NOT NULL AUTO_INCREMENT,
  company_name    VARCHAR(255) NOT NULL DEFAULT '' COMMENT '申请注册的企业全称',
  short_name      VARCHAR(128) NOT NULL DEFAULT '' COMMENT '企业简称',
  admin_username  VARCHAR(128) NOT NULL DEFAULT '' COMMENT '申请自设的管理员账号（全局唯一）',
  password_hash   VARCHAR(255) NOT NULL DEFAULT '' COMMENT '管理员密码 bcrypt 哈希，明文不落库',
  openid          VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '提交者微信 openid，用于回发审核结果通知',
  contact_name    VARCHAR(512) NOT NULL DEFAULT '' COMMENT '联系人姓名密文',
  phone           VARCHAR(512) NOT NULL DEFAULT '' COMMENT '联系人手机号密文',
  contact_name_bidx VARCHAR(64) NOT NULL DEFAULT '' COMMENT '联系人姓名盲索引',
  phone_bidx      VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '联系人手机号盲索引，供查重',
  status          VARCHAR(16)  NOT NULL DEFAULT 'pending' COMMENT 'pending/approved/rejected',
  reject_reason   VARCHAR(255) NOT NULL DEFAULT '' COMMENT '驳回理由',
  company_id      BIGINT       NOT NULL DEFAULT 0 COMMENT '开通后落成的企业 id，0=未开通',
  created_at      DATETIME     NULL,
  PRIMARY KEY (id),
  KEY idx_cra_status (status),
  KEY idx_cra_phone_bidx (phone_bidx),
  KEY idx_cra_username (admin_username),
  KEY idx_cra_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='平台小程序访客自助注册企业申请';

CREATE TABLE IF NOT EXISTS staff_style_overrides (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  company_id     BIGINT       NOT NULL DEFAULT 0 COMMENT '员工归属企业 id',
  staff_id       BIGINT       NOT NULL DEFAULT 0 COMMENT '员工 id（一个员工一行）',
  style_id       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '员工自选整体风格：空=跟随企业',
  card_bg_mode   VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '名片卡背景覆盖：空=跟随企业 / none=无背景 / image=用内置素材',
  card_bg_image  VARCHAR(512) NOT NULL DEFAULT '' COMMENT '员工选的内置名片卡背景（/api/assets/file/cardbgs/xxx.jpg）',
  card_bg_mask   INT          NOT NULL DEFAULT 40 COMMENT '员工选的背景遮罩浓度 0~100',
  updated_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_staff_style_staff (staff_id),
  KEY idx_staff_style_company (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='员工对名片样式的有限自助覆盖（0096）';

CREATE TABLE IF NOT EXISTS poster_templates (
  id          BIGINT      NOT NULL AUTO_INCREMENT,
  company_id  BIGINT      NOT NULL DEFAULT 0 COMMENT '企业 id（一家企业一行）',
  layout      TEXT        NULL COMMENT '企业海报版式 JSON（白名单归一后写入）',
  updated_at  DATETIME    NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_poster_template_company (company_id),
  copywriting TEXT NULL COMMENT '朋友圈文案模板 JSON 数组（0109），空=使用系统通用模板'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业级海报模板（0097）';

CREATE TABLE IF NOT EXISTS company_wecom_bots (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  company_id     BIGINT       NOT NULL DEFAULT 0 COMMENT '企业 id（一家企业一行）',
  webhook_enc    TEXT         NOT NULL COMMENT '企业微信群机器人 webhook 地址（pii.Encrypt 密文）',
  enabled        TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '是否启用：1=启用，0=停用（保留配置不发消息）',
  last_ok_at     DATETIME     NULL COMMENT '最近一次发送成功时间',
  last_error     VARCHAR(255) NOT NULL DEFAULT '' COMMENT '最近一次发送失败的友好提示（不含 webhook）',
  last_error_at  DATETIME     NULL COMMENT '最近一次发送失败时间',
  created_at     DATETIME     NULL,
  updated_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_company_wecom_bot (company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业微信群机器人通知配置（0100）';

CREATE TABLE IF NOT EXISTS lead_follows (
  id              BIGINT       NOT NULL AUTO_INCREMENT,
  company_id      BIGINT       NOT NULL DEFAULT 0 COMMENT '企业 id（租户隔离）',
  lead_id         BIGINT       NOT NULL COMMENT '所属线索 id',
  actor_type      VARCHAR(16)  NOT NULL DEFAULT 'admin' COMMENT '跟进人类型：admin / employee',
  actor_id        BIGINT       NOT NULL DEFAULT 0 COMMENT '管理员 id 或员工 staff_id',
  actor_name      VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '跟进人姓名快照（账号改名后仍可追溯）',
  channel         VARCHAR(16)  NOT NULL DEFAULT 'phone' COMMENT '联系渠道：phone/wechat/visit/other',
  status_after    VARCHAR(16)  NOT NULL DEFAULT '' COMMENT '本次跟进后线索状态（new/following/won/lost）',
  content         TEXT         NOT NULL COMMENT '跟进内容密文（pii.Encrypt）',
  next_follow_at  DATETIME     NULL COMMENT '约定的下次跟进时间；NULL = 未约定',
  created_at      DATETIME     NULL,
  PRIMARY KEY (id),
  KEY idx_lead_follows_lead (company_id, lead_id),
  KEY idx_lead_follows_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='线索跟进记录时间线（0101）';

CREATE TABLE IF NOT EXISTS company_wecom_apps (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  company_id     BIGINT       NOT NULL DEFAULT 0 COMMENT '企业 id（一家企业一行）',
  corp_id        VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '企业微信 CorpID',
  agent_id       VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '自建应用 AgentID（数字串）',
  secret_enc     TEXT         NOT NULL COMMENT '自建应用 Secret（pii.Encrypt 密文）',
  enabled        TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '是否启用：1=启用，0=停用（保留配置不发消息）',
  last_ok_at     DATETIME     NULL COMMENT '最近一次发送成功时间',
  last_error     VARCHAR(255) NOT NULL DEFAULT '' COMMENT '最近一次发送失败的友好提示（不含 secret）',
  last_error_at  DATETIME     NULL COMMENT '最近一次发送失败时间',
  created_at     DATETIME     NULL,
  updated_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_company_wecom_app (company_id),
  provider VARCHAR(16) NOT NULL DEFAULT 'wecom'
  COMMENT '定向提醒厂商：wecom=企业微信自建应用，dingtalk=钉钉企业内部应用（0104）'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业微信自建应用定向提醒配置（0103）';

CREATE TABLE IF NOT EXISTS notify_delivery_states (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  company_id     BIGINT       NOT NULL DEFAULT 0 COMMENT '企业 id（0=平台超管通道）',
  channel        VARCHAR(24)  NOT NULL DEFAULT '' COMMENT '通道：bot=群机器人，directed_app=企微/钉钉定向提醒，wx_subscribe=微信一次性订阅',
  last_ok_at     DATETIME     NULL COMMENT '最近一次发送成功时间',
  last_error     VARCHAR(255) NOT NULL DEFAULT '' COMMENT '最近一次发送失败原因（不含 PII 与凭据）',
  last_error_at  DATETIME     NULL COMMENT '最近一次发送失败时间',
  fail_count     INT          NOT NULL DEFAULT 0 COMMENT '连续失败次数（成功时清零）',
  last_subject   VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '最近一次失败的事项标题（固定文案，不含访客 PII）',
  created_at     DATETIME     NULL,
  updated_at     DATETIME     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_notify_delivery_company_channel (company_id, channel)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='通知通道投递状态（统一失败可见性，0105）';

CREATE TABLE IF NOT EXISTS weekly_reports (
  id            BIGINT      NOT NULL AUTO_INCREMENT,
  company_id    BIGINT      NOT NULL DEFAULT 0 COMMENT '企业 id（0=平台整体周报）',
  period        VARCHAR(16) NOT NULL DEFAULT '' COMMENT '周期键：报告覆盖的上周一日期 YYYY-MM-DD',
  period_start  VARCHAR(10) NOT NULL DEFAULT '' COMMENT '报告区间起（周一）YYYY-MM-DD',
  period_end    VARCHAR(10) NOT NULL DEFAULT '' COMMENT '报告区间止（下周一，不含）YYYY-MM-DD',
  visitors      INT         NOT NULL DEFAULT 0 COMMENT '区间独立访客数',
  leads         INT         NOT NULL DEFAULT 0 COMMENT '区间新增线索数',
  contacted     INT         NOT NULL DEFAULT 0 COMMENT '区间新增线索中已跟进数',
  won           INT         NOT NULL DEFAULT 0 COMMENT '区间新增线索中已成交数',
  lost          INT         NOT NULL DEFAULT 0 COMMENT '区间新增线索中已放弃数',
  sent_at       DATETIME    NULL COMMENT '发送触发时间',
  created_at    DATETIME    NULL,
  updated_at    DATETIME    NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uniq_weekly_report_company_period (company_id, period),
  poster_saves INT NOT NULL DEFAULT 0 COMMENT '区间海报保存次数（poster_save 事件数）',
  poster_users INT NOT NULL DEFAULT 0 COMMENT '区间保存过海报的去重员工数',
  shares INT NOT NULL DEFAULT 0 COMMENT '区间发起分享次数（share 事件数，含名片转发与海报分享）'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='每周经营周报快照与去重（C2，0110）';

CREATE TABLE IF NOT EXISTS company_honors (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id BIGINT NOT NULL COMMENT '所属企业 ID（与 companies.id 同口径）',
  name VARCHAR(60) NOT NULL DEFAULT '' COMMENT '资质 / 荣誉名称',
  issuer VARCHAR(60) NOT NULL DEFAULT '' COMMENT '颁发机构 / 评定单位',
  issued_at VARCHAR(20) NOT NULL DEFAULT '' COMMENT '获得时间（自由文本，如 2024 / 2024-06；空=不展示）',
  certificate VARCHAR(500) NOT NULL DEFAULT '' COMMENT '证书图片资源引用（空=文字徽章卡）',
  sort INT NOT NULL DEFAULT 0 COMMENT '展示顺序，升序',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at DATETIME NULL DEFAULT NULL,
  INDEX idx_company_honors_company (company_id),
  INDEX idx_company_honors_deleted (deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='企业资质荣誉（独立证书墙，与业绩分类解耦）';
