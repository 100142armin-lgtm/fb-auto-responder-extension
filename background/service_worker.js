/**
 * FB & YT 私信留言助手 - Background Service Worker v1.8.0
 * 双平台单标签稳定架构：支持 Facebook 评论管理工具 & YouTube Studio 集中监控与 Google Sheets API 直连
 */

importScripts('../utils/storage.js');

async function getWorkerState() {
  return new Promise(resolve => {
    chrome.storage.local.get(['workerState'], (res) => {
      resolve(res.workerState || { workerTabId: null });
    });
  });
}

async function setWorkerState(newState) {
  const current = await getWorkerState();
  const updated = { ...current, ...newState };
  return new Promise(resolve => {
    chrome.storage.local.set({ workerState: updated }, () => resolve(updated));
  });
}

async function getYtWorkerState() {
  return new Promise(resolve => {
    chrome.storage.local.get(['ytWorkerState'], (res) => {
      resolve(res.ytWorkerState || { workerTabId: null });
    });
  });
}

async function setYtWorkerState(newState) {
  const current = await getYtWorkerState();
  const updated = { ...current, ...newState };
  return new Promise(resolve => {
    chrome.storage.local.set({ ytWorkerState: updated }, () => resolve(updated));
  });
}

console.log("FB & YT Auto-Responder Service Worker v8.0.0 Initialized (Google OAuth 2.0 + Sheets API v4).");

function isValidSpreadsheetId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9-_]{20,}$/.test(id.trim());
}

// ── 监听来自 Popup 与 Content Script 的指令 ──────────────────────────────
chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  // 安全校验 1：确保消息仅来自本扩展
  if (sender.id !== chrome.runtime.id) {
    return false;
  }

  // 安全校验 2：管控指令 (启动/停止/测试/打开面板/授权) 仅允许来自内部扩展页面 (Popup 或标签页中的 Dashboard)，禁止网页 Content Script 越权调用
  const extPrefix = `chrome-extension://${chrome.runtime.id}/`;
  const isInternalPage = !sender.tab || (typeof sender.url === 'string' && sender.url.startsWith(extPrefix));
  const senderUrl = sender.tab && sender.tab.url ? sender.tab.url : '';
  const isFromFbTab = (() => {
    try {
      const u = new URL(senderUrl);
      return u.protocol === 'https:' && (u.hostname === 'facebook.com' || u.hostname.endsWith('.facebook.com'));
    } catch (e) { return false; }
  })();
  const isFromYtTab = (() => {
    try {
      const u = new URL(senderUrl);
      return u.protocol === 'https:' && u.hostname === 'studio.youtube.com';
    } catch (e) { return false; }
  })();

  if (req.action === "START_MONITOR") {
    if (!isInternalPage) return false;
    startMonitoring();
    sendResponse({ status: "STARTED" });
  } else if (req.action === "PAUSE_MONITOR") {
    if (!isInternalPage) return false;
    stopMonitoring(true);
    sendResponse({ status: "PAUSED" });
  } else if (req.action === "STOP_MONITOR") {
    if (!isInternalPage) return false;
    stopMonitoring(false);
    sendResponse({ status: "STOPPED" });
  } else if (req.action === "TRIGGER_EMERGENCY_BRAKE") {
    if (!isInternalPage && !isFromFbTab) return false;
    triggerEmergencyBrake(typeof req.reason === 'string' ? req.reason.slice(0, 300) : '');
    sendResponse({ status: "BRAKED" });
  } else if (req.action === "PAGE_FINISHED") {
    if (!isInternalPage && !isFromFbTab) return false;
    // Content Script 报告当前批次已处理完毕，按设定间隔调度下一次巡检
    console.log("收到 PAGE_FINISHED，准备调度下一次巡检");
    scheduleNextUrl();
    sendResponse({ status: "ACK" });
  } else if (req.action === "SYNC_GOOGLE_SHEETS") {
    if ((!isInternalPage && !isFromFbTab && !isFromYtTab) || !Array.isArray(req.payload)) {
      sendResponse({ success: false, error: "Invalid sender or payload" });
      return false;
    }
    const sourcePlatform = (req.platform === 'youtube' || req.platform === 'facebook')
      ? req.platform
      : (isFromYtTab ? 'youtube' : (isFromFbTab ? 'facebook' : 'all'));
    syncToGoogleSheets(req.payload, sourcePlatform).then(res => {
      sendResponse(res);
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true; // 异步响应
  } else if (req.action === "OPEN_COMMENTS_MANAGER") {
    if (!isInternalPage) return false;
    const cmUrl = "https://www.facebook.com/professional_dashboard/engagement/comments_manager/";
    chrome.tabs.create({ url: cmUrl, active: true }, (tab) => {
      chrome.tabs.update(tab.id, { autoDiscardable: false });
      setWorkerState({ workerTabId: tab.id });
    });
    sendResponse({ status: "OPENED" });
    return true;
  } else if (req.action === "TEST_GOOGLE_SHEET") {
    if (!isInternalPage) return false;
    testGoogleSheetConnection(req.spreadsheetId, req.sheetName).then(res => {
      sendResponse(res);
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true; // 异步响应
  } else if (req.action === "GOOGLE_START_OAUTH") {
    if (!isInternalPage) return false;
    startGoogleOAuthFlow().then(res => {
      sendResponse(res);
    }).catch(err => {
      sendResponse({ success: false, error: err.message });
    });
    return true; // 异步响应
  } else if (req.action === "GOOGLE_LOGOUT_OAUTH") {
    if (!isInternalPage) return false;
    (async () => {
      try {
        const auth = await StorageUtil.getGoogleAuth();
        const tokenToRevoke = auth.refreshToken || auth.accessToken;
        if (tokenToRevoke) {
          await fetch("https://oauth2.googleapis.com/revoke", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: tokenToRevoke }).toString()
          }).catch(() => {});
        }
        await StorageUtil.clearGoogleAuthTokens();
        chrome.storage.local.remove(['pendingManualOAuth']);
        sendResponse({ success: true });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  } else if (req.action === "YT_START_MONITOR") {
    if (!isInternalPage) return false;
    startYtMonitoring();
    sendResponse({ status: "STARTED" });
  } else if (req.action === "YT_PAUSE_MONITOR") {
    if (!isInternalPage) return false;
    stopYtMonitoring(true);
    sendResponse({ status: "PAUSED" });
  } else if (req.action === "YT_STOP_MONITOR") {
    if (!isInternalPage) return false;
    stopYtMonitoring(false);
    sendResponse({ status: "STOPPED" });
  } else if (req.action === "YT_TRIGGER_EMERGENCY_BRAKE") {
    if (!isInternalPage && !isFromYtTab) return false;
    triggerYtEmergencyBrake(typeof req.reason === 'string' ? req.reason.slice(0, 300) : '');
    sendResponse({ status: "BRAKED" });
  } else if (req.action === "YT_PAGE_FINISHED") {
    if (!isInternalPage && !isFromYtTab) return false;
    scheduleYtNextPoll();
    sendResponse({ status: "ACK" });
  } else if (req.action === "OPEN_YT_STUDIO_COMMENTS") {
    if (!isInternalPage) return false;
    openOrFocusYtCommentsTab();
    sendResponse({ status: "OPENED" });
    return true;
  }
  return true;
});

// ── 核心调度逻辑 ────────────────────────────────────────────────────────────

async function startMonitoring() {
  await StorageUtil.saveSettings({
    isRunning: true,
    isPaused: false,
    enableCommentsManagerMode: true,
    enableTargetUrlsMode: false,
    emergencyBrakeReason: ""
  });
  loadCurrentUrl();
}

async function stopMonitoring(isPaused) {
  await StorageUtil.saveSettings({ isRunning: false, isPaused: isPaused });
  if (!isPaused) {
    await setWorkerState({ workerTabId: null });
  }
  await closeWorkerTab();
}

async function scheduleNextUrl() {
  const settings = await StorageUtil.getSettings();
  if (!settings.isRunning || settings.isPaused) return;

  // 核心聚焦：专业面板评论管理工具
  const waitSec = Math.max(5, settings.notificationCheckInterval || 15);
  setTimeout(() => {
    loadCurrentUrl();
  }, waitSec * 1000);
}

async function loadCurrentUrl() {
  const settings = await StorageUtil.getSettings();
  if (!settings.isRunning || settings.isPaused) return;

  // 唯一核心模式：专业面板【评论管理工具】全主页集中监控
  const targetUrl = "https://www.facebook.com/professional_dashboard/engagement/comments_manager/";
  await StorageUtil.saveSettings({
    statusMessage: "正在驻留专业面板【评论管理工具】，集中响应未回复留言...",
    currentWorkerMode: 'comments_manager'
  });

  // 统一交给单标签安全调度守卫处理（查重、防多开、防休眠、防硬刷）
  await ensureWorkerTab(targetUrl);
}

const stripUrl = (u) => {
  if (!u) return '';
  try {
    const url = new URL(u);
    return (url.origin + url.pathname).replace(/\/$/, '').toLowerCase();
  } catch(e) {
    return u.split('?')[0].replace(/\/$/, '').toLowerCase();
  }
};

async function ensureWorkerTab(targetUrl) {
  const state = await getWorkerState();
  const targetClean = stripUrl(targetUrl);
  let activeWorkerTab = null;

  // 1. 如果此前已记录 workerTabId，检验该标签页是否依然存在
  if (state.workerTabId) {
    activeWorkerTab = await new Promise(resolve => {
      chrome.tabs.get(state.workerTabId, tab => {
        if (chrome.runtime.lastError || !tab) {
          resolve(null);
        } else {
          resolve(tab);
        }
      });
    });
  }

  // 2. 跨所有浏览器窗口查询当前所有 Facebook 标签页（查重与防多开）
  const allFbTabs = await new Promise(resolve => {
    chrome.tabs.query({ url: ["*://*.facebook.com/*"] }, tabs => {
      if (chrome.runtime.lastError || !tabs) resolve([]);
      else resolve(tabs);
    });
  });

  // 如果 activeWorkerTab 已经失效，但在所有打开的标签页里找到了现成的 Facebook 页面，优先认领并复用！
  if (!activeWorkerTab && allFbTabs.length > 0) {
    const matchedTab = allFbTabs.find(t => t.url && stripUrl(t.url).includes('/comments_manager')) ||
                       allFbTabs.find(t => t.url && stripUrl(t.url) === targetClean) ||
                       allFbTabs[0];
    if (matchedTab) {
      console.log(`[Worker Tab Guard] 成功从已有标签页中认领并复用: ID ${matchedTab.id} (${matchedTab.url})`);
      activeWorkerTab = matchedTab;
      await setWorkerState({ workerTabId: matchedTab.id });
    }
  }

  // 3. 严格去重：如果发现当前浏览器中有多个 /comments_manager 标签页，关闭除当前工作标签之外的所有重复项！
  if (allFbTabs.length > 1) {
    for (const t of allFbTabs) {
      if (activeWorkerTab && t.id === activeWorkerTab.id) continue;
      const cleanU = stripUrl(t.url);
      if (cleanU.includes('/comments_manager')) {
        console.warn(`[Worker Tab Guard] 发现多余的评论管理标签页 ID ${t.id}，自动清理关闭，保持全局单标签！`);
        chrome.tabs.remove(t.id, () => {
          if (chrome.runtime.lastError) { /* ignore */ }
        });
      }
    }
  }

  // 4. 如果找到了可复用的工作标签页
  if (activeWorkerTab) {
    const tabId = activeWorkerTab.id;

    // 方案一：【防止标签页休眠】设置 autoDiscardable 为 false，禁止 Chrome 丢弃/睡眠此标签
    try {
      chrome.tabs.update(tabId, { autoDiscardable: false }, () => {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
    } catch (e) {
      console.warn("[Worker Tab Guard] 设置 autoDiscardable 异常:", e);
    }

    const currentClean = stripUrl(activeWorkerTab.url);

    // 方案三：【避免硬 F5 刷新】
    if (currentClean === targetClean) {
      if (targetClean.includes('/comments_manager')) {
        chrome.tabs.sendMessage(tabId, { action: "SOFT_REFRESH_COMMENTS_MANAGER" }, () => {
          if (chrome.runtime.lastError) { /* ignore */ }
        });
      } else {
        console.log(`[Worker Tab Guard] 工作标签页已处于目标贴文，维持当前页面`);
      }
    } else {
      // 只有当 URL 确实不同时（例如从贴文跳回通知流，或从通知流跳到新贴文），才触发平滑导航
      console.log(`[Worker Tab Guard] 标签页 ${tabId} 导航至目标地址: ${targetUrl}`);
      chrome.tabs.update(tabId, { url: targetUrl, active: false });
    }
    return activeWorkerTab;
  }

  // 5. 如果全局没有任何 Facebook 标签页，仅在此处新建 1 个标签页
  return new Promise(resolve => {
    console.log(`[Worker Tab Guard] 未检测到任何可复用的 Facebook 标签页，新建唯一工作标签页...`);
    chrome.tabs.create({ url: targetUrl, active: false }, async (newTab) => {
      if (chrome.runtime.lastError || !newTab) {
        console.error("[Worker Tab Guard] 创建工作标签页失败:", chrome.runtime.lastError?.message);
        resolve(null);
        return;
      }
      await setWorkerState({ workerTabId: newTab.id });

      // 新建标签页同样立即施加【防休眠保护】
      chrome.tabs.update(newTab.id, { autoDiscardable: false }, () => {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
      console.log(`[Worker Tab Guard] 成功创建并锁定唯一工作标签页: ID ${newTab.id} (已禁用休眠)`);
      resolve(newTab);
    });
  });
}

async function closeWorkerTab() {
  const state = await getWorkerState();
  if (state.workerTabId) {
    chrome.tabs.remove(state.workerTabId, () => {
      if (chrome.runtime.lastError) { /* suppress */ }
    });
    await setWorkerState({ workerTabId: null });
  }
}

// ── 监听标签页关闭事件，实时同步释放 workerTabId ─────────────────────────
chrome.tabs.onRemoved.addListener(async (closedTabId) => {
  const state = await getWorkerState();
  if (state.workerTabId === closedTabId) {
    console.log(`[Worker Tab Guard] 工作标签页 ${closedTabId} 已被关闭，自动重置状态`);
    await setWorkerState({ workerTabId: null });
  }
  const ytState = await getYtWorkerState();
  if (ytState.workerTabId === closedTabId) {
    console.log(`[YT Tab Guard] YouTube 工作标签页 ${closedTabId} 已被关闭，自动重置状态`);
    await setYtWorkerState({ workerTabId: null });
  }
});

// ── YouTube Studio 独立调度逻辑 ───────────────────────────────────────────

async function startYtMonitoring() {
  await StorageUtil.saveSettings({
    ytIsRunning: true,
    ytIsPaused: false,
    ytEmergencyBrakeReason: ""
  });
  await ensureYtWorkerTab(false);
}

async function stopYtMonitoring(isPaused) {
  await StorageUtil.saveSettings({ ytIsRunning: false, ytIsPaused: isPaused });
  if (!isPaused) {
    const ytState = await getYtWorkerState();
    if (ytState.workerTabId) {
      chrome.tabs.remove(ytState.workerTabId, () => {
        if (chrome.runtime.lastError) { /* suppress */ }
      });
    }
    await setYtWorkerState({ workerTabId: null });
  }
}

async function scheduleYtNextPoll() {
  const settings = await StorageUtil.getSettings();
  if (!settings.ytIsRunning || settings.ytIsPaused) return;
  const waitSec = Math.max(5, settings.ytIdleRefreshSeconds || 20);
  setTimeout(() => {
    ensureYtWorkerTab(false);
  }, waitSec * 1000);
}

async function openOrFocusYtCommentsTab() {
  const tab = await ensureYtWorkerTab(true);
  if (tab && tab.id) {
    chrome.tabs.update(tab.id, { active: true });
  }
}

async function ensureYtWorkerTab(forceActive = false) {
  const settings = await StorageUtil.getSettings();
  if (!forceActive && (!settings.ytIsRunning || settings.ytIsPaused)) return null;

  const ytState = await getYtWorkerState();
  let activeYtTab = null;

  if (ytState.workerTabId) {
    activeYtTab = await new Promise(resolve => {
      chrome.tabs.get(ytState.workerTabId, tab => {
        if (chrome.runtime.lastError || !tab) resolve(null);
        else resolve(tab);
      });
    });
  }

  const allYtTabs = await new Promise(resolve => {
    chrome.tabs.query({ url: ["https://studio.youtube.com/*"] }, tabs => {
      if (chrome.runtime.lastError || !tabs) resolve([]);
      else resolve(tabs);
    });
  });

  if (!activeYtTab && allYtTabs.length > 0) {
    const matched = allYtTabs.find(t => t.url && t.url.includes('/comments')) || allYtTabs[0];
    if (matched) {
      activeYtTab = matched;
      await setYtWorkerState({ workerTabId: matched.id });
    }
  }

  if (activeYtTab) {
    chrome.tabs.update(activeYtTab.id, { autoDiscardable: false, active: forceActive }, () => {
      if (chrome.runtime.lastError) { /* ignore */ }
    });
    if (activeYtTab.url && activeYtTab.url.includes('/comments')) {
      chrome.tabs.sendMessage(activeYtTab.id, { action: "SOFT_REFRESH_YT_COMMENTS" }, () => {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
    } else if (activeYtTab.url && /studio\.youtube\.com\/channel\/[^/]+/.test(activeYtTab.url)) {
      const m = activeYtTab.url.match(/(https:\/\/studio\.youtube\.com\/channel\/[^/?#]+)/);
      if (m) {
        chrome.tabs.update(activeYtTab.id, { url: m[1] + "/comments/inbox" });
      }
    }
    return activeYtTab;
  }

  return new Promise(resolve => {
    chrome.tabs.create({ url: "https://studio.youtube.com/", active: forceActive }, async (newTab) => {
      if (chrome.runtime.lastError || !newTab) {
        resolve(null);
        return;
      }
      await setYtWorkerState({ workerTabId: newTab.id });
      chrome.tabs.update(newTab.id, { autoDiscardable: false }, () => {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
      resolve(newTab);
    });
  });
}

async function triggerYtEmergencyBrake(reason) {
  try {
    await stopYtMonitoring(true);
    const alertMsg = reason || "检测到 YouTube 安全验证或频繁操作警告，系统已自动熔断暂停！";
    await StorageUtil.saveSettings({
      ytIsRunning: false,
      ytIsPaused: false,
      ytEmergencyBrakeReason: alertMsg,
      ytStatusMessage: "🚨 YouTube 触发紧急熔断保护，任务已终止！"
    });
    await StorageUtil.addLog({
      platform: "youtube",
      userName: "风控引擎",
      postUrl: "YouTube Studio 风控检测",
      matchedKeyword: "熔断报警",
      dmStatus: "紧急刹车",
      level: "error"
    });
    const iconUrl = chrome.runtime.getURL('assets/icon128.png');
    chrome.notifications.create("yt_emergency_brake", {
      type: "basic",
      iconUrl: iconUrl,
      title: "FB & YT 私信留言助手 - YouTube 紧急熔断通知",
      message: alertMsg
    }, () => {
      if (chrome.runtime.lastError) { /* suppress */ }
    });
  } catch (err) {
    console.error("triggerYtEmergencyBrake error:", err);
  }
}

// ── 触发风控紧急熔断保护 ──────────────────────────────────────────────────
async function triggerEmergencyBrake(reason) {
  try {
    await stopMonitoring(true);

    const alertMsg = reason || "检测到 Facebook 安全验证提示，系统已自动熔断暂停！";

    await StorageUtil.saveSettings({
      isRunning: false,
      isPaused: false,
      emergencyBrakeReason: alertMsg,
      statusMessage: "🚨 触发紧急熔断保护，任务已终止！"
    });

    await StorageUtil.addLog({
      userName: "风控引擎",
      postUrl: "全局风控检测",
      matchedKeyword: "熔断报警",
      dmStatus: "紧急刹车",
      level: "error"
    });

    const iconUrl = chrome.runtime.getURL('assets/icon128.png');
    chrome.notifications.create("fb_emergency_brake", {
      type: "basic",
      iconUrl: iconUrl,
      title: "FB & YT 私信留言助手 - Facebook 紧急熔断通知",
      message: alertMsg
    }, () => {
      if (chrome.runtime.lastError) { /* suppress */ }
    });
  } catch (err) {
    console.error("triggerEmergencyBrake error:", err);
  }
}

// ── Google OAuth 2.0 (PKCE) 授权与 Sheets API v4 直连同步引擎 ────────────────

function base64UrlEncode(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generateRandomUrlSafeString(byteLength = 32) {
  const arr = new Uint8Array(byteLength);
  crypto.getRandomValues(arr);
  return base64UrlEncode(arr.buffer);
}

async function generatePkceChallenge(verifier) {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return base64UrlEncode(digest);
}

async function startGoogleOAuthFlow() {
  const auth = await StorageUtil.getGoogleAuth();
  if (!auth.clientId) {
    throw new Error("请先导入 Google OAuth 授权凭据文件 (.json)！");
  }

  const redirectUri = chrome.identity.getRedirectURL();
  const state = generateRandomUrlSafeString(16);
  const codeVerifier = generateRandomUrlSafeString(48);
  const codeChallenge = await generatePkceChallenge(codeVerifier);

  const authParams = new URLSearchParams({
    client_id: auth.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/userinfo.email",
    access_type: "offline",
    prompt: "consent select_account",
    state: state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256"
  });

  const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${authParams.toString()}`;

  const callbackUrl = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true }, (respUrl) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message || "用户取消了授权或授权页面异常"));
        return;
      }
      if (!respUrl) {
        reject(new Error("未获取到 Google 授权回调地址"));
        return;
      }
      resolve(respUrl);
    });
  });

  const parsedCb = new URL(callbackUrl);
  const returnedError = parsedCb.searchParams.get("error");
  if (returnedError) {
    throw new Error(`Google 拒绝了授权: ${returnedError}`);
  }
  const returnedState = parsedCb.searchParams.get("state");
  if (returnedState !== state) {
    throw new Error("OAuth State 校验失败，已中止授权（防止 CSRF 攻击）");
  }
  const code = parsedCb.searchParams.get("code");
  if (!code) {
    throw new Error("未从 Google 回调中获取到授权码 (code)");
  }

  const tokenParams = new URLSearchParams({
    client_id: auth.clientId,
    code: code,
    code_verifier: codeVerifier,
    redirect_uri: redirectUri,
    grant_type: "authorization_code"
  });
  if (auth.clientSecret) {
    tokenParams.set("client_secret", auth.clientSecret);
  }

  const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: tokenParams.toString()
  });

  const tokenData = await tokenResp.json();
  if (!tokenResp.ok || !tokenData.access_token) {
    const errMsg = tokenData.error_description || tokenData.error || "换取访问令牌失败";
    throw new Error(`Token 获取失败: ${errMsg}`);
  }
  if (!String(tokenData.scope || "").includes("spreadsheets")) {
    throw new Error("您在 Google 授权页面未勾选 Google 表格访问权限，请重新授权");
  }

  // 查询授权 Google 账号邮箱用于界面展示
  let userEmail = auth.email || "";
  try {
    const infoResp = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });
    if (infoResp.ok) {
      const infoJson = await infoResp.json();
      if (infoJson.email) userEmail = infoJson.email;
    }
  } catch (e) { /* ignore email fetch error */ }

  const expiresInSec = Number(tokenData.expires_in) || 3600;
  const savedAuth = await StorageUtil.saveGoogleAuth({
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token || auth.refreshToken || "",
    expiresAt: Date.now() + expiresInSec * 1000,
    email: userEmail
  });

  return {
    success: true,
    email: savedAuth.email,
    hasRefreshToken: !!savedAuth.refreshToken
  };
}

async function getValidGoogleAccessToken() {
  const auth = await StorageUtil.getGoogleAuth();
  if (!auth.clientId) {
    throw new Error("尚未导入 Google OAuth 授权文件");
  }
  if (!auth.accessToken && !auth.refreshToken) {
    throw new Error("尚未授权登录 Google 账号，请前往控制台点击授权");
  }

  // 未过期（预留 60 秒缓冲）直接复用
  if (auth.accessToken && auth.expiresAt && Date.now() < auth.expiresAt - 60000) {
    return auth.accessToken;
  }

  // 已过期则使用 refresh_token 自动静默续期
  if (!auth.refreshToken) {
    throw new Error("Google 访问令牌已过期且缺少续期凭证，请重新点击授权登录");
  }

  const refreshParams = new URLSearchParams({
    client_id: auth.clientId,
    refresh_token: auth.refreshToken,
    grant_type: "refresh_token"
  });
  if (auth.clientSecret) {
    refreshParams.set("client_secret", auth.clientSecret);
  }

  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: refreshParams.toString()
  });

  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    await StorageUtil.saveGoogleAuth({ accessToken: "", expiresAt: 0 });
    throw new Error(`Google 授权已失效 (${data.error_description || data.error || '请重新授权登录'})`);
  }

  const expiresInSec = Number(data.expires_in) || 3600;
  await StorageUtil.saveGoogleAuth({
    accessToken: data.access_token,
    expiresAt: Date.now() + expiresInSec * 1000
  });

  return data.access_token;
}

const DEFAULT_SHEET_HEADERS = [
  "填表时间戳",
  "填表日期",
  "留言用户ID",
  "留言用户姓名",
  "留言用户主页连接",
  "评论贴文/作品连接",
  "评论内容",
  "来源",
  "标签",
  "留言日期",
  "主页/频道ID"
];

async function appendRowViaSheetsApi(accessToken, spreadsheetId, sheetName, rowArray) {
  if (!isValidSpreadsheetId(spreadsheetId)) {
    throw new Error("无效的 Google 表格 ID");
  }
  const safeSheetName = (sheetName || "Sheet1").trim().replace(/'/g, "''");
  const quotedTab = `'${safeSheetName}'`;
  const checkRange = encodeURIComponent(`${quotedTab}!A1:K1`);

  // 1. 检查首行是否为空，若空表则自动初始化标准 11 列表头
  const checkUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${checkRange}`;
  const checkResp = await fetch(checkUrl, {
    method: "GET",
    headers: { Authorization: `Bearer ${accessToken}` }
  });

  if (!checkResp.ok) {
    const errBody = await checkResp.json().catch(() => ({}));
    const msg = errBody?.error?.message || `HTTP ${checkResp.status}`;
    if (checkResp.status === 403) {
      // 自动核查 Token 实际授予的 scope（通过 POST 请求体传递 token，避免出现在 URL Query 中）
      try {
        const tiResp = await fetch("https://oauth2.googleapis.com/tokeninfo", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ access_token: accessToken }).toString()
        });
        if (tiResp.ok) {
          const tiData = await tiResp.json();
          const sc = String(tiData.scope || "");
          if (!sc.includes("spreadsheets")) {
            throw new Error("当前授权未勾选「Google 表格」读写权限！请点击上方「重新授权」，在 Google 授权页务必勾选『Google 表格』复选框后再点继续。");
          }
        }
      } catch (scopeErr) {
        if (scopeErr.message.includes("未勾选")) throw scopeErr;
      }
    }
    throw new Error(`读取表格失败 (${msg})，请确认已将表格直接「共享(编辑者)」给当前授权的谷歌邮箱，且不是 .xlsx 格式文件`);
  }

  const checkJson = await checkResp.json();
  const rowsToWrite = [];
  if (!checkJson.values || checkJson.values.length === 0) {
    rowsToWrite.push(DEFAULT_SHEET_HEADERS);
  }
  rowsToWrite.push(rowArray.map(v => (v === null || v === undefined ? "" : String(v))));

  // 2. 使用 valueInputOption=RAW 追加写入，天然杜绝表格公式注入
  const appendRange = encodeURIComponent(`${quotedTab}!A1`);
  const appendUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${appendRange}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`;
  const appendResp = await fetch(appendUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      majorDimension: "ROWS",
      values: rowsToWrite
    })
  });

  const appendJson = await appendResp.json().catch(() => ({}));
  if (!appendResp.ok) {
    const msg = appendJson?.error?.message || `HTTP ${appendResp.status}`;
    throw new Error(`写入表格失败 (${msg})`);
  }

  return appendJson;
}

async function syncToGoogleSheets(rowPayload, sourcePlatform = 'all') {
  try {
    const sheets = await StorageUtil.getGoogleSheets();
    const enabledSheets = sheets.filter(s => {
      if (!s.enabled) return false;
      const sid = s.spreadsheetId || StorageUtil.extractSpreadsheetId(s.docUrl);
      if (!isValidSpreadsheetId(sid)) return false;
      const targetPlat = s.platform || 'all';
      return targetPlat === 'all' || sourcePlatform === 'all' || targetPlat === sourcePlatform;
    });

    if (enabledSheets.length === 0) return { success: true, count: 0 };

    const accessToken = await getValidGoogleAccessToken();
    console.log(`[Google Sheets API] 开始向 ${enabledSheets.length} 个匹配表格推送 (${sourcePlatform}) 数据...`);

    const promises = enabledSheets.map(async (sheet) => {
      const sid = sheet.spreadsheetId || StorageUtil.extractSpreadsheetId(sheet.docUrl);
      try {
        const res = await appendRowViaSheetsApi(accessToken, sid, sheet.sheetName || "Sheet1", rowPayload);
        console.log(`[Google Sheets API] 表格 [${sheet.name}] 写入成功`);
        return { id: sheet.id, success: true, response: res };
      } catch (err) {
        console.error(`[Google Sheets API] 表格 [${sheet.name}] 写入失败:`, err);
        return { id: sheet.id, success: false, error: err.message };
      }
    });

    const results = await Promise.all(promises);
    return { success: true, count: enabledSheets.length, results };
  } catch (e) {
    console.error("[Google Sheets API] syncToGoogleSheets 发生异常:", e);
    return { success: false, error: e.message };
  }
}

async function testGoogleSheetConnection(spreadsheetId, sheetName) {
  try {
    const sid = StorageUtil.extractSpreadsheetId(spreadsheetId);
    if (!isValidSpreadsheetId(sid)) {
      throw new Error("无效的 Google 表格链接或表格 ID");
    }

    const accessToken = await getValidGoogleAccessToken();
    const now = new Date();
    const timeStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`;
    const dateStr = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;

    const testRow = [
      timeStr,
      dateStr,
      "100088889999000",
      "测试用户_TestUser",
      "https://www.facebook.com/test_user",
      "https://www.youtube.com/watch?v=test123",
      "这是一条来自 Google OAuth 2.0 直连模式的连通性测试数据！",
      "FB & YT 私信留言助手 (测试)",
      "测试连接",
      "刚刚",
      "test_channel_or_page"
    ];

    const res = await appendRowViaSheetsApi(accessToken, sid, sheetName || "Sheet1", testRow);
    return { success: true, response: res };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

