/**
 * 登入狀態的共享存放區（authStore）。
 *
 * 以 supabase-js 的 auth 維護全站單一的登入狀態：
 * 各元件以 useSyncExternalStore 訂閱 useAuth()，看見同一份狀態；
 * supabase-js 仍以動態匯入載入（與 dataStore 相同），未配置 Supabase
 * 環境變數時不會進入主 bundle，會員功能整體隱藏。
 *
 * 顯示名稱的來源：profiles.display_name 為準；若資料庫缺值
 * （觸發器建檔與 display_name 寫入之間的時機差），改以註冊時
 * 存進 user_metadata 的名稱 upsert 補回 profiles。
 */
import { useSyncExternalStore } from 'react';
import type { Session, SupabaseClient, User } from '@supabase/supabase-js';

/** 登入狀態的生命週期：初始化中、未登入、已登入。 */
export type AuthStatus = 'initializing' | 'signedOut' | 'signedIn';

/** 全站共用的登入狀態快照。 */
export interface AuthState {
  /** 目前處於哪個階段。 */
  status: AuthStatus;
  /** 已登入時的使用者；其餘為 null。 */
  user: User | null;
  /** 顯示名稱（profiles.display_name），未登入或尚未取得時為 null。 */
  displayName: string | null;
  /** Supabase 會員功能是否已配置可用。 */
  available: boolean;
  /** 特殊畫面情境標記：'recovery' 代表剛由密碼重設連結登入，畫面應顯示設定新密碼；其餘為 null。 */
  screen: 'recovery' | null;
}

/** 註冊結果：是否需要收信完成信箱驗證。 */
export interface SignUpResult {
  /** true 代表尚未產生 session，需收取確認信後重新登入。 */
  emailConfirmationRequired: boolean;
}

/** 訂閱者集合。 */
const listeners = new Set<() => void>();

/** 模組層級的狀態快照。 */
let authState: AuthState = {
  status: 'initializing',
  user: null,
  displayName: null,
  available: true,
  screen: null,
};

/** 已就緒的 Supabase 用戶端（按需動態載入後快取）。 */
let clientRef: SupabaseClient | null = null;

/** 正在進行中的用戶端初始化 Promise（防止並行重複初始化）。 */
let initPromise: Promise<SupabaseClient | null> | null = null;

/** 是否已啟動過初始化（整個應用只應呼叫一次）。 */
let started = false;

/** 是否已掛上跨分頁登入同步監聽。 */
let storageListenerAttached = false;

/** Supabase 錯誤代碼與說明文字的對照表。 */
const ERROR_TEXT: Record<string, string> = {
  invalid_credentials: '帳號或密碼不正確，請確認後再試。',
  email_not_confirmed: '信箱尚未完成驗證，請先收取確認信並完成驗證。',
  user_already_exists: '這個信箱已經註冊過，請改用登入。',
  user_not_found: '找不到這個信箱帳號，請確認輸入。',
  over_email_send_rate_limit: '寄信次數已達上限，請稍後再試。',
  weak_password: '密碼強度不足，請設定至少 6 個字元的密碼。',
};

/**
 * 判斷是否已配置 Supabase 環境變數。
 *
 * 在動態匯入 ./supabase 之前先做同步檢查，未配置時完全不載入 supabase-js chunk。
 */
function isSupabaseConfigured(): boolean {
  return Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);
}

/**
 * 判斷目前瀏覽器環境是否可能有既有登入狀態或 Auth 回跳（密碼重設／信箱確認）。
 *
 * - Supabase Auth 預設將 session 存於 localStorage 的 `sb-<ref>-auth-token`；
 * - 密碼重設與信箱確認回跳會帶 `#access_token=`、`#type=recovery`、`?code=`、`?mode=reset-password` 等參數。
 * 兩者皆無代表純未登入訪客：首屏可直接判定為 signedOut，完全省去下載 supabase-js。
 */
function hasStoredSessionOrAuthCallback(): boolean {
  if (typeof window === 'undefined') return false;

  try {
    const { search = '', hash = '' } = window.location ?? {};
    if (
      /(?:^|[?&])(code|token_hash|mode=reset-password|type=recovery)\b/.test(search) ||
      /(?:^|[#&])(access_token|refresh_token|type=recovery|error)=/.test(hash)
    ) {
      return true;
    }
  } catch {
    // location 無法讀取時忽略，繼續檢查 storage
  }

  try {
    const storage = window.localStorage;
    if (!storage) return false;
    const url = import.meta.env.VITE_SUPABASE_URL;
    if (typeof url === 'string' && url) {
      const ref = new URL(url).hostname.split('.')[0];
      if (ref && storage.getItem(`sb-${ref}-auth-token`)) return true;
    }
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith('sb-') && key.endsWith('-auth-token') && storage.getItem(key)) {
          return true;
        }
      }
    }
  } catch {
    // 隱私模式或禁用 localStorage 時無法有持久 session，視為未登入即可
  }

  return false;
}

/**
 * 把 supabase-js 的錯誤轉成面向使用者的繁中說明。
 *
 * 先比對官方錯誤代碼，再退回原始訊息文字，確保任一未知錯誤仍有畫面可顯示。
 *
 * @param cause 抓到的例外（supabase-js 的 AuthError 或其他）
 */
function describeAuthError(cause: unknown): string {
  const raw = cause as { code?: string; message?: string } | null;
  const code = raw?.code;
  if (code) {
    const text = ERROR_TEXT[code];
    if (text) return text;
  }
  const message = raw?.message ?? '';
  if (message) return message;
  return '會員操作失敗，請稍後再試。';
}

/** 讀取目前的登入狀態快照。 */
export function getAuthState(): AuthState {
  return authState;
}

/**
 * 訂閱登入狀態變化。
 *
 * @param listener 狀態變化時的通知回呼
 * @returns 取消訂閱的函式
 */
export function subscribeAuthState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 更新狀態快照並通知所有訂閱者。 */
function setAuthState(next: AuthState): void {
  authState = next;
  for (const listener of listeners) listener();
}

/** 取得已就緒的用戶端（尚未載入時按需初始化）；未配置會員功能時拋出可顯示的錯誤。 */
async function requireClient(): Promise<SupabaseClient> {
  const client = await ensureAuthReady();
  if (!client) throw new Error('會員功能尚未啟用，請確認 Supabase 設定。');
  return client;
}

/**
 * 從 user 取得註冊時留下的顯示名稱（user_metadata.display_name）。
 *
 * @param user 目前登入的使用者
 */
function metadataDisplayName(user: User): string | null {
  const meta = user.user_metadata as Record<string, unknown> | undefined;
  const value = meta?.display_name;
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * 以 upsert 把註冊時的顯示名稱補回 profiles（on conflict 更新既有列）。
 *
 * 觸發器與寫入之間的競態下，profiles 列已由觸發器建立，
 * upsert 走衝突更新路徑；列不存在時 insert 會被 RLS 擋下，
 * 靜默忽略即可，下次登入會再嘗試一次。
 *
 * @param client Supabase 用戶端
 * @param user 目前登入的使用者
 * @param name 要補上的顯示名稱
 */
async function backfillDisplayName(
  client: SupabaseClient,
  user: User,
  name: string,
): Promise<void> {
  const { error } = await client
    .from('profiles')
    .upsert({ id: user.id, display_name: name }, { onConflict: 'id' });
  if (error) return;
  setAuthState({ ...authState, displayName: name });
}

/**
 * 讀取 profiles.display_name，缺值時以註冊名稱補寫。
 *
 * 讀取失敗不阻擋登入，介面先顯示註冊時的 metadata 名稱。
 *
 * @param user 目前登入的使用者
 */
async function loadDisplayName(user: User): Promise<void> {
  const client = clientRef;
  if (!client) return;
  const { data, error } = await client
    .from('profiles')
    .select('display_name')
    .eq('id', user.id)
    .maybeSingle();
  if (error) return;
  const stored = data?.display_name ?? null;
  if (stored) {
    setAuthState({ ...authState, displayName: stored });
    return;
  }
  const meta = metadataDisplayName(user);
  if (meta) await backfillDisplayName(client, user, meta);
}

/**
 * 回應 auth 狀態事件，落成模組層級的快照。
 *
 * @param event supabase-js 的事件名稱
 * @param session 目前的 session（登入中時不為 null）
 */
function handleAuthEvent(event: string, session: Session | null): void {
  if (event === 'SIGNED_OUT' || event === 'USER_DELETED') {
    setAuthState({
      status: 'signedOut',
      user: null,
      displayName: null,
      available: true,
      screen: null,
    });
    return;
  }
  const user = session?.user ?? null;
  if (!user) return;
  // 密碼重設連結登入：標記恢復情境，畫面改為設定新密碼。
  // 同一使用者的其他重複事件（INITIAL_SESSION、TOKEN_REFRESHED 等）才會被
  // 下面的去重條件略過；恢復事件需即時切換畫面，故放在去重之前。
  if (event === 'PASSWORD_RECOVERY') {
    setAuthState({
      status: 'signedIn',
      user,
      displayName: metadataDisplayName(user),
      available: true,
      screen: 'recovery',
    });
    void loadDisplayName(user);
    return;
  }
  // 同一使用者的重複事件（INITIAL_SESSION、TOKEN_REFRESHED 等）不重複處理
  if (authState.status === 'signedIn' && authState.user?.id === user.id) return;
  setAuthState({
    status: 'signedIn',
    user,
    displayName: metadataDisplayName(user),
    available: true,
    screen: null,
  });
  void loadDisplayName(user);
}

/** 掛上跨分頁 storage 監聽：若使用者在其他分頁登入，立即按需初始化本分頁的 Auth。 */
function attachCrossTabAuthListener(): void {
  if (storageListenerAttached) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  storageListenerAttached = true;
  window.addEventListener('storage', (event) => {
    if (!event.key || !event.key.startsWith('sb-') || !event.key.endsWith('-auth-token')) return;
    if (event.newValue && !clientRef) {
      void ensureAuthReady();
    }
  });
}

/**
 * 確保 Supabase Auth 用戶端已載入並掛上事件監聽（冪等，可多次呼叫）。
 *
 * 供會員頁預熱、跨分頁登入同步、以及 signIn／signUp 等操作按需觸發；
 * 未配置 Supabase 環境變數時立即回傳 null。
 */
export function ensureAuthReady(): Promise<SupabaseClient | null> {
  if (clientRef) return Promise.resolve(clientRef);
  if (initPromise) return initPromise;
  initPromise = initializeAuth().finally(() => {
    initPromise = null;
  });
  return initPromise;
}

/**
 * 啟動登入狀態初始化（整個應用只應呼叫一次；重複呼叫以第一次為準）。
 *
 * - Supabase 未配置：同步標記為未登入與會員功能未啟用，不載入 supabase-js。
 * - 已配置但本地無 session token 且網址無 Auth 回跳參數（純未登入訪客）：
 *   同步標記為未登入且會員功能可用，略過首屏載入 supabase-js，
 *   待使用者開啟會員頁或執行登入／註冊時才按需載入。
 * - 有本地 session token 或 Auth 回跳參數：立即動態匯入 supabase-js 恢復登入態。
 */
export function startAuthLoad(): void {
  if (started) return;
  started = true;

  if (!isSupabaseConfigured()) {
    clientRef = null;
    setAuthState({
      status: 'signedOut',
      user: null,
      displayName: null,
      available: false,
      screen: null,
    });
    return;
  }

  attachCrossTabAuthListener();

  if (!hasStoredSessionOrAuthCallback()) {
    setAuthState({
      status: 'signedOut',
      user: null,
      displayName: null,
      available: true,
      screen: null,
    });
    return;
  }

  void ensureAuthReady();
}

/** 初始化的實作：建立用戶端、掛上事件監聽並恢復既有會話。 */
async function initializeAuth(): Promise<SupabaseClient | null> {
  if (!isSupabaseConfigured()) {
    clientRef = null;
    setAuthState({
      status: 'signedOut',
      user: null,
      displayName: null,
      available: false,
      screen: null,
    });
    return null;
  }
  const { getSupabaseClient } = await import('./supabase');
  const client = getSupabaseClient();
  if (!client) {
    clientRef = null;
    setAuthState({
      status: 'signedOut',
      user: null,
      displayName: null,
      available: false,
      screen: null,
    });
    return null;
  }
  clientRef = client;
  client.auth.onAuthStateChange((event, session) => handleAuthEvent(event, session));
  const { data } = await client.auth.getSession();
  if (!data?.session) {
    setAuthState({
      status: 'signedOut',
      user: null,
      displayName: null,
      available: true,
      screen: null,
    });
    return client;
  }
  handleAuthEvent('SIGNED_IN', data.session);
  return client;
}

/**
 * 會員註冊：以 Email 與密碼建立帳號，並把顯示名稱存進 user_metadata。
 *
 * 顯示名稱會在首次登入（session 建立）時補寫進 profiles；
 * 需要 Email 驗證的專案設定下，註冊後回傳需收信，尚未產生 session。
 *
 * @param email 信箱
 * @param password 密碼（至少 6 字元，由資料庫設定）
 * @param displayName 使用者自訂的顯示名稱
 * @returns 是否需要收信完成驗證
 */
export async function signUp(
  email: string,
  password: string,
  displayName: string,
): Promise<SignUpResult> {
  const client = await requireClient();
  const { data, error } = await client.auth.signUp({
    email,
    password,
    options: { data: { display_name: displayName } },
  });
  if (error) throw new Error(describeAuthError(error));
  return { emailConfirmationRequired: data.session === null };
}

/** 會員登入：以 Email 與密碼換取 session，事件系統會接手更新狀態。 */
export async function signIn(email: string, password: string): Promise<void> {
  const client = await requireClient();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(describeAuthError(error));
}

/** 登出目前的裝置；事件系統會接手清空狀態。 */
export async function signOut(): Promise<void> {
  const client = await requireClient();
  await client.auth.signOut();
}

/**
 * 寄送密碼重設信到指定信箱。
 *
 * 信中的連結導回 /auth?mode=reset-password，由 supabase-js 從網址
 * 取得 session 後觸發 PASSWORD_RECOVERY，畫面再切到設定新密碼。
 *
 * @param email 註冊時使用的信箱
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const client = await requireClient();
  const { error } = await client.auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/auth?mode=reset-password`,
  });
  if (error) throw new Error(describeAuthError(error));
}

/**
 * 以目前登入的 session 設定新密碼（密碼重設連結登入後呼叫）。
 *
 * @param newPassword 使用者輸入的新密碼
 */
export async function updatePassword(newPassword: string): Promise<void> {
  const client = await requireClient();
  const { error } = await client.auth.updateUser({ password: newPassword });
  if (error) throw new Error(describeAuthError(error));
}

/** 清除「設定新密碼」畫面的情境標記（設定完成後呼叫，回復一般登入畫面語意）。 */
export function clearRecoveryScreen(): void {
  if (authState.screen !== 'recovery') return;
  setAuthState({ ...authState, screen: null });
}

/**
 * 以 React Hook 取得全站共用的登入狀態。
 *
 * 所有訂閱的元件都會看到同一份快照，Nav 與會員頁不會各自為政。
 */
export function useAuth(): AuthState {
  return useSyncExternalStore(subscribeAuthState, getAuthState, getAuthState);
}
