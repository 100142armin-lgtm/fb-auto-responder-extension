/**
 * FB & YT 私信留言助手 - 本地存储封装 (v1.8.0)
 */

const DEFAULT_SETTINGS = {
  isRunning: false,
  isPaused: false,
  dmCooldownHours: 24, // 私信专属 24 小时冷却
  dmIntervalSeconds: 10, // 连续发私信的时间间隔
  notificationCheckInterval: 15, // 空闲自动刷新间隔（秒，默认15秒）
  enableTimeWindowFilter: false, // 是否开启时效过滤 (方案二：仅回复最近X分钟内留言)
  maxCommentAgeMinutes: 15, // 时效过滤最大分钟数 (默认15分钟)
  emergencyBrakeEnabled: true,
  emergencyBrakeReason: "",
  enableCommentsManagerMode: true, // 专业面板【评论管理工具】全主页集中监控 (唯一首选引擎)
  enableTargetUrlsMode: false,
  statusMessage: "系统就绪，等待启动任务...",
  taskSessionId: 0,
  stats: {
    totalProcessed: 0,
    totalDmSent: 0,
    totalErrors: 0
  },

  // ── YouTube Studio 独立运行配置与状态 ──
  ytIsRunning: false,
  ytIsPaused: false,
  ytCooldownHours: 24, // 同用户 24 小时冷却
  ytReplyIntervalSeconds: 20, // 连续公开回复防吞评间隔（秒，建议 15~30）
  ytIdleRefreshSeconds: 20, // 空闲自动刷新间隔（秒）
  ytAutoHeart: false, // 可选开关：回复时顺便点红心 ❤️（默认关闭，降低风控）
  ytEnableTimeWindowFilter: false, // false = 不限时间（新老兼顾，含历史留言）；true = 按时间窗口过滤
  ytTimeWindowValue: 7, // 时效过滤数值
  ytTimeWindowUnit: "days", // 时效过滤单位: minutes | hours | days
  ytMaxCommentAgeMinutes: 10080, // 兼容旧字段 (7天)
  ytMaxScrollPages: 10, // 单轮巡检最多向下自动滚动加载的历史页数
  ytEmergencyBrakeReason: "",
  ytStatusMessage: "YouTube 引擎就绪，等待启动...",
  ytTaskSessionId: 0,
  ytStats: {
    totalProcessed: 0,
    totalReplied: 0,
    totalErrors: 0
  }
};

const DEFAULT_RULES = [
  {
    id: "default_rule_1",
    name: "通用关键词触发",
    platform: "facebook",
    matchType: "contains",
    keywords: ["Amen", "Amém", "领用", "资料", "价格", "想了解"],
    dmTemplates: [
      "Hi {userName}，非常感谢您的留言！这是您需要的专属资料链接，请查收：https://example.com/info",
      "你好 {userName}！已收到您的需求，小帮手已将详细内容发到您的私信中咯~"
    ]
  }
];

const StorageUtil = {
  async getSettings() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['settings'], (res) => {
        const data = { ...DEFAULT_SETTINGS, ...(res.settings || {}) };
        // 强制确保始终运行模式 A
        data.enableCommentsManagerMode = true;
        data.enableTargetUrlsMode = false;
        resolve(data);
      });
    });
  },

  async saveSettings(newSettings) {
    const current = await this.getSettings();
    const updated = { ...current, ...newSettings, enableCommentsManagerMode: true, enableTargetUrlsMode: false };
    return new Promise((resolve) => {
      chrome.storage.local.set({ settings: updated }, () => resolve(updated));
    });
  },

  async getRules() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['rules'], (res) => {
        const list = res.rules || DEFAULT_RULES;
        // 兼容历史规则：未指定 platform 时默认归为 'facebook'，避免私信话术误发到 YouTube 公开评论
        resolve(list.map(r => ({ platform: 'facebook', ...r })));
      });
    });
  },

  async saveRules(rules) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ rules }, () => resolve(rules));
    });
  },

  async getUserHistory() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['userHistory'], (res) => {
        resolve(res.userHistory || {});
      });
    });
  },

  /**
   * 记录某个用户的触达记录
   */
  async recordUserTouch(userKey, record) {
    const history = await this.getUserHistory();
    const current = history[userKey] || {};

    history[userKey] = {
      ...current,
      ...record,
      lastTriggerTime: Date.now(),
      lastDmTime: record.dmSentSuccess ? Date.now() : (current.lastDmTime || 0)
    };

    return new Promise((resolve) => {
      chrome.storage.local.set({ userHistory: history }, () => resolve(history));
    });
  },

  async clearUserHistory() {
    return new Promise((resolve) => {
      chrome.storage.local.set({ userHistory: {}, processedComments: [], ytUserHistory: {}, ytProcessedComments: [] }, () => resolve({}));
    });
  },

  // ── YouTube 独立用户触达与已处理留言去重存储 ──
  async getYtUserHistory() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['ytUserHistory'], (res) => {
        resolve(res.ytUserHistory || {});
      });
    });
  },

  async recordYtUserTouch(userKey, record) {
    const history = await this.getYtUserHistory();
    const current = history[userKey] || {};
    history[userKey] = {
      ...current,
      ...record,
      lastTriggerTime: Date.now(),
      lastReplyTime: record.replySentSuccess ? Date.now() : (current.lastReplyTime || 0)
    };
    return new Promise((resolve) => {
      chrome.storage.local.set({ ytUserHistory: history }, () => resolve(history));
    });
  },

  async getYtProcessedComments() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['ytProcessedComments'], (res) => {
        resolve(res.ytProcessedComments || []);
      });
    });
  },

  async markYtCommentProcessed(commentId) {
    const list = await this.getYtProcessedComments();
    if (!list.includes(commentId)) {
      list.push(commentId);
      if (list.length > 5000) list.shift();
      return new Promise((resolve) => {
        chrome.storage.local.set({ ytProcessedComments: list }, () => resolve(list));
      });
    }
  },

  /**
   * 私信专属 24 小时冷却检测
   */
  async isUserInDmCooldown(userKey, dmCooldownHours) {
    if (dmCooldownHours <= 0) return false; // 0 小时代表测试模式禁用冷却

    const history = await this.getUserHistory();
    const userRec = history[userKey];
    if (!userRec || !userRec.lastDmTime) return false;

    const elapsedMs = Date.now() - userRec.lastDmTime;
    const cooldownMs = dmCooldownHours * 60 * 60 * 1000;
    return elapsedMs < cooldownMs;
  },

  async getProcessedComments() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['processedComments'], (res) => {
        resolve(res.processedComments || []);
      });
    });
  },

  async markCommentProcessed(commentId) {
    const list = await this.getProcessedComments();
    if (!list.includes(commentId)) {
      list.push(commentId);
      if (list.length > 5000) list.shift();
      return new Promise((resolve) => {
        chrome.storage.local.set({ processedComments: list }, () => resolve(list));
      });
    }
  },

  async getLogs() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['logs'], (res) => {
        resolve(res.logs || []);
      });
    });
  },

  async addLog(logEntry) {
    const logs = await this.getLogs();
    const now = new Date();
    const timeStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`;

    const item = {
      id: "log_" + Date.now() + "_" + Math.floor(Math.random()*1000),
      timestamp: timeStr,
      platform: logEntry.platform || "facebook",
      userName: logEntry.userName || "未知用户",
      postUrl: logEntry.postUrl || "",
      profileLink: logEntry.profileLink || "",
      commentText: logEntry.commentText || "",
      matchedKeyword: logEntry.matchedKeyword || "-",
      dmStatus: logEntry.dmStatus || "未发送",
      level: logEntry.level || "info"
    };

    logs.unshift(item);
    if (logs.length > 1000) logs.pop();

    return new Promise((resolve) => {
      chrome.storage.local.set({ logs }, () => resolve(item));
    });
  },

  async clearLogs() {
    return new Promise((resolve) => {
      chrome.storage.local.set({ logs: [] }, () => resolve([]));
    });
  },

  async getGoogleSheets() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['googleSheets'], (res) => {
        const list = res.googleSheets || [];
        resolve(list.map(s => ({ platform: 'all', ...s })));
      });
    });
  },

  async saveGoogleSheets(googleSheets) {
    return new Promise((resolve) => {
      chrome.storage.local.set({ googleSheets }, () => resolve(googleSheets));
    });
  },

  /**
   * 从 Google 表格链接或纯 ID 中提取 spreadsheetId
   */
  extractSpreadsheetId(input) {
    if (!input || typeof input !== 'string') return '';
    const trimmed = input.trim();
    const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (urlMatch) return urlMatch[1];
    if (/^[a-zA-Z0-9-_]{20,}$/.test(trimmed)) return trimmed;
    return '';
  },

  async getGoogleAuth() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['googleAuth'], (res) => {
        resolve(res.googleAuth || {
          clientId: "",
          clientSecret: "",
          projectId: "",
          clientType: "",
          redirectUris: [],
          accessToken: "",
          refreshToken: "",
          expiresAt: 0,
          email: ""
        });
      });
    });
  },

  async saveGoogleAuth(partialAuth) {
    const current = await this.getGoogleAuth();
    const updated = { ...current, ...partialAuth };
    return new Promise((resolve) => {
      chrome.storage.local.set({ googleAuth: updated }, () => resolve(updated));
    });
  },

  async clearGoogleAuthTokens() {
    return this.saveGoogleAuth({
      accessToken: "",
      refreshToken: "",
      expiresAt: 0,
      email: ""
    });
  },

  async clearGoogleAuth() {
    const empty = {
      clientId: "",
      clientSecret: "",
      projectId: "",
      clientType: "",
      redirectUris: [],
      accessToken: "",
      refreshToken: "",
      expiresAt: 0,
      email: ""
    };
    return new Promise((resolve) => {
      chrome.storage.local.set({ googleAuth: empty }, () => resolve(empty));
    });
  }
};

// 兼容 Service Worker (无 window) 与 content script / popup (有 window) 两种环境
if (typeof globalThis !== 'undefined') {
  globalThis.StorageUtil = StorageUtil;
}
if (typeof window !== 'undefined') {
  window.StorageUtil = StorageUtil;
}
