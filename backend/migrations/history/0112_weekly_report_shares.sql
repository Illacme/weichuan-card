-- 0112 周报发起分享次数（第二百零八轮）
-- weekly_reports 快照补一列：区间内员工 share 事件总数（发起分享，按次计）。
-- share 事件含名片转发与海报分享（wx.showShareImageMenu 只回「面板打开」，
-- 微信不回传用户最终选项，分不出发给朋友 / 朋友圈 / 收藏，故合并计数）。
ALTER TABLE weekly_reports
  ADD COLUMN shares INT NOT NULL DEFAULT 0 COMMENT '区间发起分享次数（share 事件数，含名片转发与海报分享）';
