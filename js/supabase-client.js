/* Muda Group Portal — Supabase Backend & Storage Bridge (window.SBDB)
 * Connects Auth, app_users, clients, system_configs, content_calendar,
 * media_assets, portal_records, contact_inquiries, content-media bucket,
 * and Express /api/* backend routes.
 */
(function () {
  'use strict';

  var DEFAULT_URL = ''; /* diisi dari /api/supabase-config (env SUPABASE_URL); tidak ada URL bawaan */
  var PLACEHOLDER_KEY = '<TEMPEL_PUBLISHABLE_ANON_KEY_DISINI>';

  var state = {
    configured: false,
    ready: false,
    url: DEFAULT_URL,
    anonKey: PLACEHOLDER_KEY,
    bucket: 'content-media',
    client: null,
    user: null,
    accessToken: null,
    providerToken: null,
    syncState: 'local', // 'local' | 'connecting' | 'synced' | 'error'
    lastSyncAt: null,
    lastError: '',
    serverHealth: null,
    listeners: []
  };

  var _syncTimer = null;
  var _pendingSyncScope = null;
  var _syncInFlight = false;
  var _lastLocalMutationAt = 0;
  var _realtimeChannel = null;
  var _realtimeHealthy = false;
  var _realtimeTimer = null;
  var _pollTimer = null;
  var _pagehideBound = false;
  var _isApplyingRemote = false;
  /* --- Sinkronisasi simpan: antrean, percobaan ulang, dan perlindungan dari penimpaan --- */
  var _pendingScopes = {};     // jenis data yang menunggu dikirim ('tp' / 'ext' / 'all')
  var _pushBusy = 0;           // jumlah pengiriman yang sedang berjalan
  var _pushRetry = 0;
  var _retryTimer = null;
  var _deferredTopic = '';     // penarikan data yang ditunda sampai simpanan selesai
  var _lastPushed = { tp: {}, ext: {} };   // tanda tangan JSON per kunci yang sudah terkirim ke server
  var _lastPushError = null;
  var _lastFailToast = 0;
  var _lastWsSig = '';
  var _sse = null;
  var _bc = typeof BroadcastChannel === 'function' ? new BroadcastChannel('muda-portal-rt') : null;
  var _lastSeenVersion = 0;

  function normVisitStatus(raw) {
    var s = String(raw || '').trim().toUpperCase();
    if (s === 'SELESAI' || s === 'GREEN' || s === 'DONE') return 'SELESAI';
    if (s === 'BATAL' || s === 'RED' || s === 'CANCELLED') return 'BATAL';
    return 'TERJADWAL';
  }

  function hydrateUserMultiClient(u, joinByUser, clientById) {
    var normName = function (v) { return window.PortalSchema ? window.PortalSchema.normalizeClientName(v) : String(v || '').trim(); };
    var idSet = [];
    var brandSet = [];
    var addId = function (cid) {
      var s = String(cid || '').trim();
      if (!s) return;
      if (idSet.every(function (x) { return x.toLowerCase() !== s.toLowerCase(); })) idSet.push(s);
      var cObj = clientById && clientById[s.toLowerCase()];
      if (cObj && cObj.name) addBrand(cObj.name);
    };
    var addBrand = function (b) {
      var n = normName(b);
      if (!n) return;
      if (brandSet.every(function (x) { return x.toLowerCase() !== n.toLowerCase(); })) brandSet.push(n);
    };
    if (u && u.id && joinByUser && Array.isArray(joinByUser[u.id])) {
      joinByUser[u.id].forEach(addId);
    }
    if (u && Array.isArray(u.client_ids)) u.client_ids.forEach(addId);
    if (u && u.client_id) addId(u.client_id);
    if (u && Array.isArray(u.brands)) u.brands.forEach(addBrand);
    if (u && u.brand) addBrand(u.brand);
    var normBrand = brandSet[0] || (u && u.brand ? normName(u.brand) : null);
    var primaryId = idSet[0] || (u && u.client_id) || (normBrand ? String(normBrand).toLowerCase().replace(/[^a-z0-9]+/g, '') : '');
    return Object.assign({}, u, {
      full_name: u.full_name || u.name || '',
      avatar_url: u.avatar_url || '',
      employee_id: u.employee_id || '',
      bio: u.bio || '',
      wa_number: u.wa_number || '',
      client_id: primaryId,
      client_ids: idSet,
      brand: normBrand,
      brands: brandSet
    });
  }


  function emit(topic) {
    var snap = getState();
    snap.topic = topic || 'sync';
    state.listeners.forEach(function (fn) {
      try { fn(snap); } catch (e) { /* ignore listener errors */ }
    });
    try {
      window.dispatchEvent(new CustomEvent('sbdb-change', { detail: snap }));
    } catch (e) { /* ignore */ }
  }

  function getState() {
    return {
      configured: state.configured,
      ready: state.ready,
      url: state.url,
      bucket: state.bucket,
      user: state.user,
      providerToken: state.providerToken,
      syncState: state.syncState,
      lastSyncAt: state.lastSyncAt,
      lastError: state.lastError,
      serverHealth: state.serverHealth
    };
  }

  function normalizeSupabaseUrl(raw) {
    var s = String(raw || DEFAULT_URL).trim();
    try {
      return new URL(s).origin;
    } catch (e) {
      return s.replace(/\/(rest|auth|storage|realtime)\/v1\/?.*$/i, '').replace(/\/+$/, '') || DEFAULT_URL;
    }
  }

  function hasValidKey(key) {
    return Boolean(key && typeof key === 'string' && key.indexOf('TEMPEL_') === -1 && key.length > 20);
  }

  /* True selama ada perubahan lokal yang belum aman di server. Selama itu, data dari server TIDAK boleh menimpa layar. */
  function hasUnsavedLocal() {
    return _pushBusy > 0 || _retryTimer !== null || Object.keys(_pendingScopes).length > 0;
  }
  function notifySaveFailed(reason) {
    var now = Date.now();
    if (now - _lastFailToast < 15000) return;
    _lastFailToast = now;
    try {
      if (typeof window.toast === 'function') window.toast('Gagal menyimpan ke server' + (reason ? ' (' + reason + ')' : '') + '. Data tetap ada di perangkat ini dan akan dicoba lagi otomatis.');
    } catch (e) { /* ignore */ }
  }

  function isUiBusyForReload() {
    try {
      if (document.getElementById('tp-overlay') || document.getElementById('tp-inv-bg')) return true;
      var active = document.activeElement;
      if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return true;
      if (active && active.isContentEditable) return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function notifyWorkspaceReload(topic) {
    try {
      if (typeof window.tpReloadFromStorage === 'function') window.tpReloadFromStorage();
      if (typeof window.extReloadFromStorage === 'function') window.extReloadFromStorage();
      if (typeof window.mgReloadFrontData === 'function') window.mgReloadFrontData();
      var chatStream = document.getElementById('tp-chat-stream');
      var activeEl = document.activeElement;
      var typingChat = Boolean(chatStream && activeEl && activeEl.id === 'tp-chat-input');
      if (typingChat) {
        var wasAtBottom = (chatStream.scrollHeight - chatStream.scrollTop - chatStream.clientHeight) < 80;
        var prevDraft = activeEl.value;
        if (typeof window.tpRefresh === 'function') window.tpRefresh();
        var nextInp = document.getElementById('tp-chat-input');
        if (nextInp) {
          nextInp.value = prevDraft;
          nextInp.focus({ preventScroll: true });
        }
        var nextStream = document.getElementById('tp-chat-stream');
        if (nextStream && wasAtBottom) nextStream.scrollTop = nextStream.scrollHeight;
      } else if (!isUiBusyForReload()) {
        if (typeof window.tpRefresh === 'function') window.tpRefresh();
      }
      emit(topic || 'remote');
    } catch (e) { /* ignore */ }
  }

  function broadcastLocalTab(topic) {
    if (_bc) {
      try { _bc.postMessage({ topic: topic || 'portal', ts: Date.now() }); } catch (e) { /* ignore */ }
    }
  }

  function queueRealtimeReload(topic) {
    if (_isApplyingRemote || _syncInFlight) return;
    if (Date.now() - _lastLocalMutationAt < 1800) return;
    clearTimeout(_realtimeTimer);
    _realtimeTimer = setTimeout(function () {
      if (_syncInFlight || Date.now() - _lastLocalMutationAt < 1200) return;
      if (state.client && state.user) {
        syncFromCloud().catch(function () {});
      } else {
        syncSharedFromServer(topic).catch(function () {});
      }
      if (topic === 'front_config' || topic === 'subsidiaries' || topic === 'landing_portfolios' || topic === 'document_settings' || topic === 'online' || topic === 'reconnect') {
        fetchFrontCms().catch(function () {});
      }
    }, 650);
  }

  function subscribeSse() {
    if (_sse || typeof EventSource !== 'function') return;
    try {
      _sse = new EventSource('/api/events');
      _sse.addEventListener('sync', function (ev) {
        var meta = {};
        try { meta = JSON.parse(ev.data || '{}'); } catch (e) { /* ignore */ }
        if (meta && meta.version && Number(meta.version) <= _lastSeenVersion) return;
        if (meta && meta.version) _lastSeenVersion = Number(meta.version);
        queueRealtimeReload(meta && meta.topic ? meta.topic : 'sse');
      });
    } catch (e) { /* ignore SSE failure */ }
  }

  function subscribeRealtime() {
    subscribeSse();
    if (_bc && !_bc._bound) {
      _bc._bound = true;
      _bc.onmessage = function () {
        notifyWorkspaceReload('bc');
      };
    }
    if (!state.client || typeof state.client.channel !== 'function' || _realtimeChannel) return;
    try {
      var tables = [
        'content_calendar', 'visit_schedules', 'media_assets', 'portal_records', 'app_users', 'user_clients', 'clients', 'subsidiaries',
        'client_incidents', 'system_configs', 'finance_records',
        'kol_details', 'document_settings', 'landing_portfolios',
        'workspace_chats', 'document_validations', 'user_signatures',
        'client_recommendations', 'client_monitoring'
      ];
      var ch = state.client.channel('muda-portal-sync');
      tables.forEach(function (tbl) {
        ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: tbl }, function () {
          queueRealtimeReload(tbl);
        });
      });
      ch.subscribe(function (status) {
        if (status === 'SUBSCRIBED') {
          _rtAttempts = 0;
          _realtimeHealthy = true;
          if (_rtWasDown) { _rtWasDown = false; queueRealtimeReload('reconnect'); } /* rekonsiliasi state setelah koneksi pulih */
          return;
        }
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          _realtimeHealthy = false;
          _rtWasDown = true;
          scheduleResubscribe();
        }
      });
      _realtimeChannel = ch;
      bindResumeListeners();
    } catch (e) { /* ignore realtime setup failures */ }
  }

  var _rtAttempts = 0;
  var _rtWasDown = false;
  var _rtRetryTimer = null;
  var _rtResumeBound = false;
  function scheduleResubscribe() {
    clearTimeout(_rtRetryTimer);
    var delay = Math.min(30000, 1000 * Math.pow(2, _rtAttempts++));
    _rtRetryTimer = setTimeout(function () {
      try { if (_realtimeChannel && state.client) state.client.removeChannel(_realtimeChannel); } catch (e) { /* ignore */ }
      _realtimeChannel = null;
      subscribeRealtime();
    }, delay);
  }
  /* Perangkat yang tidur / offline lalu aktif lagi langsung menyelaraskan data (tanpa refresh manual). */
  function bindResumeListeners() {
    if (_rtResumeBound) return;
    _rtResumeBound = true;
    window.addEventListener('online', function () { queueRealtimeReload('online'); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden' && Object.keys(_pendingScopes).length) flushSync();   // jangan tunggu timer saat tab ditutup
      if (document.visibilityState === 'visible') queueRealtimeReload('resume');
    });
  }

  async function fetchFrontCms() {
    try {
      var [fcRes, subRes, docRes, pfRes] = await Promise.all([
        fetch('/api/front-config', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
        fetch('/api/subsidiaries', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
        fetch('/api/document-settings', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
        fetch('/api/portfolios', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
      ]);
      var changed = false;
      if (fcRes && fcRes.config) {
        var nextFc = JSON.stringify(fcRes.config);
        if (localStorage.getItem('muda_front_v1') !== nextFc) {
          localStorage.setItem('muda_front_v1', nextFc);
          changed = true;
        }
      }
      if (subRes && Array.isArray(subRes.items)) {
        var nextSub = JSON.stringify(subRes.items);
        if (localStorage.getItem('muda_subs_v1') !== nextSub) {
          localStorage.setItem('muda_subs_v1', nextSub);
          changed = true;
        }
      }
      if (docRes && docRes.settings) {
        var nextDoc = JSON.stringify(docRes.settings);
        if (localStorage.getItem('muda_doc_settings_v1') !== nextDoc) {
          localStorage.setItem('muda_doc_settings_v1', nextDoc);
          changed = true;
        }
      }
      if (pfRes && Array.isArray(pfRes.items)) {
        var nextPf = JSON.stringify(pfRes.items);
        if (localStorage.getItem('muda_portfolios_v1') !== nextPf) {
          localStorage.setItem('muda_portfolios_v1', nextPf);
          changed = true;
        }
      }
      if (changed && typeof window.mgReloadFrontData === 'function') {
        window.mgReloadFrontData();
      }
    } catch (e) { /* ignore */ }
  }

  async function checkBackendHealth() {
    try {
      var res = await fetch('/api/health', { cache: 'no-store' });
      if (res.ok) {
        var h = await res.json();
        state.serverHealth = h;
        emit();
        return h;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  async function init() {
    try {
      var res = await fetch('/api/supabase-config', { cache: 'no-store' });
      if (res.ok) {
        var cfg = await res.json();
        if (cfg && cfg.url) state.url = normalizeSupabaseUrl(cfg.url);
        if (cfg && cfg.anonKey) state.anonKey = cfg.anonKey;
        if (cfg && cfg.bucket) state.bucket = cfg.bucket;
      }
    } catch (e) {
      /* Fallback to defaults */
    }
    state.url = normalizeSupabaseUrl(state.url);

    if (state.url && hasValidKey(state.anonKey) && window.supabase && typeof window.supabase.createClient === 'function') {
      try {
        state.client = window.supabase.createClient(state.url, state.anonKey, {
          auth: { persistSession: true, autoRefreshToken: true }
        });
        state.configured = true;
        state.syncState = 'connecting';

        var sessRes = await state.client.auth.getSession();
        if (sessRes && sessRes.data && sessRes.data.session) {
          state.user = sessRes.data.session.user || null;
          state.accessToken = sessRes.data.session.access_token || null;
          state.providerToken = sessRes.data.session.provider_token || null;
        }
        state.client.auth.onAuthStateChange(function (event, session) {
          state.user = session ? session.user : null;
          state.accessToken = session ? (session.access_token || null) : null;
          state.providerToken = session ? (session.provider_token || state.providerToken) : null;
          if (event === 'SIGNED_OUT') {
            try {
              localStorage.removeItem('muda_session');
              if (typeof window.setAccount === 'function') window.setAccount(null);
            } catch (e) { /* ignore */ }
          } else if (state.user && (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')) {
            syncFromCloud().catch(function () {});
          }
          emit();
        });

        if (state.user) {
          await syncFromCloud();
        } else {
          state.syncState = 'local';
        }
        subscribeRealtime();
      } catch (err) {
        state.lastError = err && err.message ? err.message : 'Gagal inisialisasi Supabase';
        state.syncState = 'error';
      }
    } else {
      state.configured = false;
      state.syncState = 'local';
    }

    bindPagehideFlush();
    subscribeSse();
    await checkBackendHealth();
    await fetchFrontCms();
    if (!state.client || !state.user) {
      await syncSharedFromServer('init');
    }
    if (state.user) {
      await fetchPlannerFeedback();
    }
    startMultiDevicePolling();
    state.ready = true;
    emit('ready');
    return state.ready;
  }

  function bindPagehideFlush() {
    if (_pagehideBound || typeof window === 'undefined') return;
    _pagehideBound = true;
    var flushBeacon = function () {
      if (!_syncTimer || !_pendingSyncScope) return;
      clearTimeout(_syncTimer);
      _syncTimer = null;
      var scope = _pendingSyncScope;
      _pendingSyncScope = null;
      try {
        var hdrs = buildAuthHeaders();
        if (!hdrs['X-Portal-User'] && !hdrs.Authorization) return;
        var payload = buildSharedPayload(scope);
        fetch('/api/portal-sync', {
          method: 'POST',
          headers: Object.assign({ 'Content-Type': 'application/json' }, hdrs),
          body: JSON.stringify(payload),
          keepalive: true
        }).catch(function () {});
      } catch (e) { /* ignore */ }
    };
    window.addEventListener('pagehide', flushBeacon);
    window.addEventListener('beforeunload', flushBeacon);
  }

  async function fetchAppUserByEmail(email) {
    if (!state.client || !email) return null;
    try {
      var [res, clientsRes] = await Promise.all([
        state.client.from('app_users').select('*').ilike('email', String(email).trim().toLowerCase()).maybeSingle(),
        state.client.from('clients').select('id, name').limit(300)
      ]);
      if (!res.error && res.data) {
        var clientById = {};
        if (clientsRes && !clientsRes.error && Array.isArray(clientsRes.data)) {
          clientsRes.data.forEach(function (c) {
            if (c && c.id) clientById[String(c.id).toLowerCase()] = c;
          });
        }
        var joinByUser = {};
        if (res.data.id) {
          try {
            var ucRes = await state.client.from('user_clients').select('user_id, client_id').eq('user_id', res.data.id);
            if (ucRes && !ucRes.error && Array.isArray(ucRes.data)) {
              joinByUser[res.data.id] = ucRes.data.map(function (j) { return j.client_id; }).filter(Boolean);
            }
          } catch (e) { /* table may not exist yet */ }
        }
        return hydrateUserMultiClient(res.data, joinByUser, clientById);
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  async function signInWithEmail(email, password) {
    if (!state.client) {
      return { ok: false, fallbackLocal: true, message: 'Kunci Supabase belum dikonfigurasi; menggunakan sesi lokal.' };
    }
    try {
      var res = await state.client.auth.signInWithPassword({ email: email, password: password });
      if (res.error) throw res.error;
      state.user = res.data.user || null;
      state.accessToken = res.data.session ? res.data.session.access_token : null;

      var appUser = await fetchAppUserByEmail(email);
      if (appUser && appUser.active === false) {
        await state.client.auth.signOut().catch(function () {});
        state.user = null;
        state.accessToken = null;
        return { ok: false, error: 'Akun ini sedang dinonaktifkan oleh Direktur.' };
      }

      state.syncState = 'synced';
      await syncFromCloud();
      emit();
      return { ok: true, user: state.user, appUser: appUser };
    } catch (err) {
      state.lastError = err && err.message ? err.message : 'Login Supabase gagal';
      emit();
      return { ok: false, error: state.lastError };
    }
  }

  async function signUpClient(name, email, phone, password) {
    if (!state.client) return { ok: false, fallbackLocal: true };
    try {
      var res = await state.client.auth.signUp({
        email: email,
        password: password,
        options: { data: { name: name, phone: phone, role: 'Client' } }
      });
      if (res.error) throw res.error;
      if (res.data && res.data.session) {
        state.user = res.data.user || null;
        state.accessToken = res.data.session.access_token || null;
      }
      emit();
      return { ok: true, user: res.data ? res.data.user : null, needsEmailConfirmation: !(res.data && res.data.session) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Registrasi Supabase gagal' };
    }
  }

  async function signInWithGoogleWorkspace(scopes) {
    if (!state.client) {
      throw new Error('Supabase Auth belum dikonfigurasi. Tambahkan SUPABASE_ANON_KEY terlebih dahulu.');
    }
    var res = await state.client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        scopes: Array.isArray(scopes) ? scopes.join(' ') : (scopes || ''),
        redirectTo: window.location.origin + window.location.pathname
      }
    });
    if (res.error) throw res.error;
    return res.data;
  }

  async function signOut() {
    state.providerToken = null;
    state.accessToken = null;
    if (state.client) {
      try { await state.client.auth.signOut(); } catch (e) { /* ignore */ }
    }
    state.user = null;
    emit();
  }

  function safeParseStorage(key) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  async function syncFromCloud() {
    if (!state.client) return false;
    try {
      state.syncState = 'connecting';

      var qResults = await Promise.all([
        state.client.from('portal_records').select('id, scope, payload, updated_at').in('id', ['workspace_tp', 'workspace_ext', 'shared_tp_snapshot', 'shared_ext_snapshot']),
        state.client.from('app_users').select('*'),
        state.client.from('user_clients').select('user_id, client_id').then(function (r) { return r.error ? { data: [] } : r; }).catch(function () { return { data: [] }; }),
        state.client.from('system_configs').select('key, value'),
        state.client.from('content_calendar').select('*'),
        state.client.from('visit_schedules').select('*').order('visit_date', { ascending: true }),
        state.client.from('media_assets').select('*'),
        state.client.from('subsidiaries').select('*').order('sort_order', { ascending: true }),
        state.client.from('client_incidents').select('*'),
        state.client.from('clients').select('*').order('name', { ascending: true }),
        state.client.from('kol_details').select('*').order('created_at', { ascending: false }),
        state.client.from('workspace_chats').select('*').order('created_at', { ascending: true }).limit(250),
        state.client.from('document_validations').select('*').order('validated_at', { ascending: false }).limit(200),
        state.client.from('user_signatures').select('*').order('is_default', { ascending: false }).order('updated_at', { ascending: false }).limit(200).then(function (r) { return r.error ? { error: r.error } : r; }).catch(function () { return { error: true }; }),
        state.client.from('document_settings').select('*').eq('id', 'default').maybeSingle(),
        state.client.from('landing_portfolios').select('*').order('sort_order', { ascending: true }),
        state.client.from('finance_records').select('*').order('date', { ascending: false }),
        state.client.from('client_recommendations').select('*').order('rec_date', { ascending: false }).limit(300),
        state.client.from('client_monitoring').select('*').order('mon_date', { ascending: false }).limit(300)
      ]);

      var res = qResults[0];
      var usersRes = qResults[1];
      var ucRes = qResults[2];
      var cfgRes = qResults[3];
      var calRes = qResults[4];
      var visitRes = qResults[5];
      var mediaRes = qResults[6];
      var subRes = qResults[7];
      var incRes = qResults[8];
      var clientsRes = qResults[9];
      var kolRes = qResults[10];
      var chatRes = qResults[11];
      var valRes = qResults[12];
      var sigRes = qResults[13];
      var docRes = qResults[14];
      var pfRes = qResults[15];
      var finRes = qResults[16];
      var recRes = qResults[17];
      var monRes = qResults[18];

      if (typeof hasUnsavedLocal === 'function' && hasUnsavedLocal()) {
        if (typeof _deferredTopic !== 'undefined') _deferredTopic = 'cloud';
        return false;
      }

      var prevTpStr = localStorage.getItem('muda_tp_v5') || '';
      var prevExtStr = localStorage.getItem('muda_ext_v1') || '';
      var tpLocal = safeParseStorage('muda_tp_v5') || {};
      var extLocal = safeParseStorage('muda_ext_v1') || {};
      var changedTp = false;
      var changedExt = false;

      if (!res.error && Array.isArray(res.data)) {
        var bestTp = null;
        var bestTpTs = Date.parse(tpLocal._updatedAt || '') || 0;
        var bestExt = null;
        var bestExtTs = Date.parse(extLocal._updatedAt || '') || 0;
        res.data.forEach(function (row) {
          if (!row || !row.payload || typeof row.payload !== 'object') return;
          var ts = Date.parse(row.payload._updatedAt || row.updated_at || '') || 0;
          if ((row.id === 'workspace_tp' || row.id === 'shared_tp_snapshot') && ts >= bestTpTs) {
            bestTpTs = ts;
            bestTp = Object.assign({}, row.payload, { _updatedAt: row.payload._updatedAt || row.updated_at || '' });
          }
          if ((row.id === 'workspace_ext' || row.id === 'shared_ext_snapshot') && ts >= bestExtTs) {
            bestExtTs = ts;
            bestExt = Object.assign({}, row.payload, { _updatedAt: row.payload._updatedAt || row.updated_at || '' });
          }
        });
        if (bestTp) {
          tpLocal = Object.assign({}, tpLocal, bestTp);
          changedTp = true;
        }
        if (bestExt) {
          extLocal = Object.assign({}, extLocal, bestExt);
          changedExt = true;
        }
      }

      var clientById = {};
      if (!clientsRes.error && Array.isArray(clientsRes.data)) {
        var nextProfiles = {};
        var nextCustom = [];
        clientsRes.data.forEach(function (cl) {
          var cName = window.PortalSchema ? window.PortalSchema.normalizeClientName(cl.name) : cl.name;
          if (cl && cl.id) clientById[String(cl.id).toLowerCase()] = { id: cl.id, name: cName };
          nextProfiles[cName] = {
            id: cl.id,
            name: cName,
            email: cl.email || '',
            phone: cl.phone || '',
            wa_number: cl.wa_number || '',
            status: cl.status === 'PROSPECT' ? 'PROSPECT' : 'ACTIVE',
            service_scopes: Array.isArray(cl.service_scopes) && cl.service_scopes.length ? cl.service_scopes : ['Integrasi Penuh'],
            address: cl.address || '',
            pic_contact: cl.pic_contact || '',
            brand_notes: cl.brand_notes || '',
            operational_details: cl.operational_details || '',
            payroll_budget: Number(cl.payroll_budget || 0),
            payroll_acc_status: Boolean(cl.payroll_acc_status),
            payroll_acc_by: cl.payroll_acc_by || '',
            payroll_acc_at: cl.payroll_acc_at || ''
          };
          if (nextCustom.indexOf(cName) === -1) nextCustom.push(cName);
        });
        extLocal.clientProfiles = nextProfiles;
        extLocal.customClients = nextCustom;
        extLocal._cloudHydrated = true;
        changedExt = true;
      }

      var joinByUser = {};
      if (ucRes && !ucRes.error && Array.isArray(ucRes.data)) {
        ucRes.data.forEach(function (j) {
          if (!j || !j.user_id || !j.client_id) return;
          if (!joinByUser[j.user_id]) joinByUser[j.user_id] = [];
          joinByUser[j.user_id].push(j.client_id);
        });
      }

      if (!usersRes.error && Array.isArray(usersRes.data)) {
        tpLocal.appUsers = usersRes.data.map(function (u) {
          return hydrateUserMultiClient(u, joinByUser, clientById);
        });
        tpLocal._cloudHydrated = true;
        changedTp = true;
        // Keep active session's multi-client assignments synchronized with latest DB state
        if (state.user && state.user.email) {
          var meRow = tpLocal.appUsers.find(function (u) { return u && String(u.email || '').toLowerCase() === String(state.user.email || '').toLowerCase(); });
          if (meRow) {
            try {
              var curSess = safeParseStorage('muda_session');
              if (curSess && String(curSess.email || '').toLowerCase() === String(meRow.email || '').toLowerCase()) {
                var updatedSess = Object.assign({}, curSess, {
                  user_id: meRow.id || curSess.user_id || '',
                  name: meRow.full_name || meRow.name || curSess.name,
                  full_name: meRow.full_name || meRow.name || curSess.full_name,
                  avatar_url: meRow.avatar_url || '',
                  wa_number: meRow.wa_number || '',
                  bio: meRow.bio || '',
                  employee_id: meRow.employee_id || '',
                  brand: meRow.brand || null,
                  brands: Array.isArray(meRow.brands) ? meRow.brands : (meRow.brand ? [meRow.brand] : []),
                  client_id: meRow.client_id || '',
                  client_ids: Array.isArray(meRow.client_ids) ? meRow.client_ids : (meRow.client_id ? [meRow.client_id] : []),
                  allowed_submenus: Array.isArray(meRow.allowed_submenus) ? meRow.allowed_submenus : curSess.allowed_submenus
                });
                localStorage.setItem('muda_session', JSON.stringify(updatedSess));
                if (typeof window.TP_SESS !== 'undefined' && window.TP_SESS) Object.assign(window.TP_SESS, updatedSess);
              }
            } catch (e) { /* ignore */ }
          }
        }
      }

      if (!cfgRes.error && Array.isArray(cfgRes.data) && cfgRes.data.length) {
        tpLocal.systemConfigs = tpLocal.systemConfigs || {};
        cfgRes.data.forEach(function (row) {
          tpLocal.systemConfigs[row.key] = row.value;
          if (row.key === 'front_dashboard' && row.value && typeof row.value === 'object') {
            try { localStorage.setItem('muda_front_v1', JSON.stringify(row.value)); } catch (e) { /* ignore */ }
          }
        });
        if (Array.isArray(tpLocal.systemConfigs.navOrder) && tpLocal.systemConfigs.navOrder.indexOf('visit') === -1) {
          var vIdx = tpLocal.systemConfigs.navOrder.indexOf('kalender');
          if (vIdx >= 0) tpLocal.systemConfigs.navOrder.splice(vIdx + 1, 0, 'visit');
          else tpLocal.systemConfigs.navOrder.push('visit');
        }
        changedTp = true;
      }

      if (!calRes.error && Array.isArray(calRes.data)) {
        tpLocal.scheduledPosts = calRes.data.map(function (c) {
          var fbNote = c.client_feedback_note || c.client_revision_note || '';
          var platformsArr = window.PortalSchema
            ? window.PortalSchema.normalizePlatforms(Array.isArray(c.platforms) && c.platforms.length ? c.platforms : (c.platform || 'Instagram'))
            : (Array.isArray(c.platforms) && c.platforms.length ? c.platforms : [c.platform || 'Instagram']);
          return {
            id: c.id,
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(c.brand) : c.brand,
            date: String(c.date || '').slice(0, 10),
            deadline: c.deadline ? String(c.deadline).slice(0, 10) : '',
            time: c.time || '12:00',
            platform: platformsArr.join(', '),
            platforms: platformsArr,
            content_pillar: c.content_pillar || 'Awareness',
            content_type: c.content_type || 'Video',
            format: c.content_type || 'Video',
            title: c.title,
            concept: c.concept_flow || c.concept || '',
            concept_flow: c.concept_flow || c.concept || '',
            manager_reference: c.manager_reference || '',
            status: c.status || 'YELLOW',
            note: c.caption || '',
            caption: c.caption || '',
            hashtags: c.hashtags || '',
            reference_link: c.reference_link || '',
            reference_media_url: c.reference_media_url || c.hd_file_url || '',
            mediaUrl: c.reference_media_url || c.hd_file_url || '',
            pic_email: c.pic_email,
            owner: c.owner_id || 'pic_konten',
            thumbnail_url: c.thumbnail_url || '',
            hd_file_url: c.hd_file_url || c.reference_media_url || '',
            client_feedback_email: c.client_feedback_email || '',
            client_feedback_brand: c.client_feedback_brand || '',
            client_revision_note: fbNote,
            client_feedback_note: fbNote,
            client_feedback_at: c.client_feedback_at || '',
            created_at: c.created_at
          };
        });
        changedTp = true;
      }

      if (!visitRes.error && Array.isArray(visitRes.data)) {
        tpLocal.visitSchedules = visitRes.data.map(function (v) {
          return Object.assign({}, v, { status: normVisitStatus(v.status) });
        });
        changedTp = true;
      }

      if (!mediaRes.error && Array.isArray(mediaRes.data)) {
        tpLocal.uploads = mediaRes.data.map(function (m) {
          var p = m.payload && typeof m.payload === 'object' ? m.payload : {};
          var plats = window.PortalSchema
            ? window.PortalSchema.normalizePlatforms(Array.isArray(m.platforms) && m.platforms.length ? m.platforms : (p.platforms || m.platform || p.platform || ''), false, { mode: 'all' })
            : (Array.isArray(m.platforms) ? m.platforms : []);
          return Object.assign({}, p, {
            id: m.id,
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(m.brand || p.brand || 'Alto') : (m.brand || p.brand || 'Alto'),
            title: m.title || p.title || 'Media',
            platform: plats.length ? plats.join(', ') : (m.platform || p.platform || ''),
            platforms: plats,
            category: p.category || m.collection || 'uploads',
            kind: m.kind || p.kind || 'image',
            pic_email: m.pic_email || p.pic_email || '',
            owner: m.owner_id || p.owner || 'pic_konten',
            ownerRole: p.ownerRole || m.owner_id || 'pic_konten',
            thumbnail_url: m.thumbnail_url || p.thumbnail_url || m.hd_file_url || '',
            hd_file_url: m.hd_file_url || p.hd_file_url || '',
            mediaUrl: m.hd_file_url || p.mediaUrl || '',
            storage_path: m.storage_path || p.storage_path || '',
            fileSize: Number(m.size_bytes || p.fileSize || 0),
            annual_refresh_acc: Boolean(m.annual_refresh_acc),
            annual_refresh_acc_by: m.annual_refresh_acc_by || '',
            annual_refresh_acc_at: m.annual_refresh_acc_at || '',
            has_signature: Boolean(m.has_signature ?? p.has_signature),
            signature_hash: m.signature_hash || p.signature_hash || '',
            signature_signer: m.signature_signer || p.signature_signer || '',
            signature_role: m.signature_role || p.signature_role || '',
            signature_qr_payload: m.signature_qr_payload || p.signature_qr_payload || '',
            signature_data_url: m.signature_data_url || p.signature_data_url || '',
            signature_validated_at: m.signature_validated_at || p.signature_validated_at || '',
            created_at: m.created_at || p.created_at || ''
          });
        });
        changedTp = true;
      }

      if (!subRes.error && Array.isArray(subRes.data)) {
        tpLocal.subsidiaries = subRes.data;
        try { localStorage.setItem('muda_subs_v1', JSON.stringify(subRes.data)); } catch (e) { /* ignore */ }
        changedTp = true;
      }

      if (!incRes.error && Array.isArray(incRes.data)) {
        tpLocal.incidentTickets = incRes.data.map(function (inc) {
          var analysisTxt = inc.analysis || '';
          var evUrl = inc.evidence_url || '';
          var incPlats = window.PortalSchema
            ? window.PortalSchema.normalizePlatforms(Array.isArray(inc.platforms) && inc.platforms.length ? inc.platforms : (inc.platform || ''), false, { mode: 'live' })
            : (Array.isArray(inc.platforms) ? inc.platforms : []);
          return {
            id: inc.id,
            client_id: inc.client_id || '',
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(inc.brand) : inc.brand,
            pic_email: inc.pic_email || '',
            sessionId: inc.session_id || '',
            category: inc.category || 'human_error',
            platform: incPlats.length ? incPlats.join(', ') : (inc.platform || ''),
            platforms: incPlats,
            sessionDate: inc.session_date ? String(inc.session_date).slice(0, 10) : '',
            analysis: analysisTxt,
            picAnalysis: analysisTxt,
            evidence_url: evUrl,
            evidencePreviewUrl: evUrl,
            severity: inc.severity || 'medium',
            status: inc.status || 'open',
            handoverRequested: Boolean(inc.handover_requested),
            handoverApprovedByClient: Boolean(inc.handover_approved_by_client),
            clientHandoverFeedback: inc.client_handover_feedback || '',
            created_at: inc.created_at || '',
            isDeleted: false
          };
        });
        changedTp = true;
      }

      if (!kolRes.error && Array.isArray(kolRes.data)) {
        tpLocal.kolDetails = kolRes.data.map(function (k) {
          var kPlats = window.PortalSchema
            ? window.PortalSchema.normalizePlatforms(Array.isArray(k.platforms) && k.platforms.length ? k.platforms : (k.platform || 'Instagram'), true, { mode: 'content' })
            : (Array.isArray(k.platforms) && k.platforms.length ? k.platforms : [k.platform || 'Instagram']);
          return Object.assign({}, k, {
            platform: kPlats.join(', '),
            platforms: kPlats,
            fee: window.PortalSchema ? window.PortalSchema.parseIdrAmount(k.fee) : (Number(k.fee) || 0)
          });
        });
        changedTp = true;
      }

      if (!chatRes.error && Array.isArray(chatRes.data)) {
        tpLocal.workspaceChats = chatRes.data.map(function (c) {
          return Object.assign({}, c, {
            sender_avatar: c.sender_avatar || c.avatar_url || ''
          });
        });
        changedTp = true;
      }

      if (!valRes.error && Array.isArray(valRes.data)) {
        tpLocal.documentValidations = valRes.data.map(function (v) {
          return Object.assign({}, v, {
            document_title: v.document_title || v.doc_title || '',
            document_ref: v.document_ref || v.doc_number || ''
          });
        });
        changedTp = true;
      }

      if (sigRes && !sigRes.error && Array.isArray(sigRes.data)) {
        tpLocal.userSignatures = window.PortalSchema
          ? sigRes.data.map(window.PortalSchema.normalizeUserSignature).filter(Boolean)
          : sigRes.data;
        changedTp = true;
      }

      if (!docRes.error && docRes.data) {
        try { localStorage.setItem('muda_doc_settings_v1', JSON.stringify(docRes.data)); } catch (e) { /* ignore */ }
      }

      if (!pfRes.error && Array.isArray(pfRes.data)) {
        try { localStorage.setItem('muda_portfolios_v1', JSON.stringify(pfRes.data)); } catch (e) { /* ignore */ }
      }

      if (!finRes.error && Array.isArray(finRes.data)) {
        extLocal.financeRecords = finRes.data.map(function (f) {
          return Object.assign({}, f, {
            amount: window.PortalSchema ? window.PortalSchema.parseIdrAmount(f.amount) : (Number(f.amount) || 0)
          });
        });
        extLocal.payments = finRes.data.map(function (f) {
          var meta = f.payload && typeof f.payload === 'object' ? f.payload : {};
          return {
            id: f.id,
            tanggal: String(f.date || '').slice(0, 10),
            penerima: meta.penerima || f.notes || f.title || 'Vendor',
            deskripsi: meta.deskripsi || f.title || '',
            kategori: f.category || 'Operasional',
            jenis: f.record_type || 'pengeluaran',
            nominal: window.PortalSchema ? window.PortalSchema.parseIdrAmount(f.amount) : (Number(f.amount) || 0),
            status: f.status || 'diajukan',
            pengaju: meta.pengaju || 'direktur',
            pengajuLabel: meta.pengajuLabel || f.created_by || 'Tim',
            created_by: f.created_by || f.pic_email || '',
            log: Array.isArray(meta.log) ? meta.log : []
          };
        });
        changedExt = true;
      }

      if (!recRes.error && Array.isArray(recRes.data)) {
        extLocal.data = extLocal.data || {};
        extLocal.data.rekomendasi = recRes.data.map(function (r) {
          return {
            id: r.id,
            client_id: r.client_id || '',
            klien: window.PortalSchema ? window.PortalSchema.normalizeClientName(r.brand) : r.brand,
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(r.brand) : r.brand,
            rekomendasi: r.recommendation || '',
            tanggal: String(r.rec_date || '').slice(0, 10),
            sumber: r.source || 'Supabase',
            pic_email: r.pic_email || ''
          };
        });
        changedExt = true;
      }

      if (!monRes.error && Array.isArray(monRes.data)) {
        extLocal.data = extLocal.data || {};
        extLocal.data.monitoring = monRes.data.map(function (m) {
          return {
            id: m.id,
            client_id: m.client_id || '',
            klien: window.PortalSchema ? window.PortalSchema.normalizeClientName(m.brand) : m.brand,
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(m.brand) : m.brand,
            metrik: m.metric_name || '',
            nilai: m.metric_value || '',
            tanggal: String(m.mon_date || '').slice(0, 10),
            sumber: m.source || 'Supabase',
            pic_email: m.pic_email || ''
          };
        });
        changedExt = true;
      }

      var nextTpStr = changedTp ? JSON.stringify(tpLocal) : prevTpStr;
      var nextExtStr = changedExt ? JSON.stringify(extLocal) : prevExtStr;
      var hasDiff = (changedTp && nextTpStr !== prevTpStr) || (changedExt && nextExtStr !== prevExtStr);

      if (hasUnsavedLocal()) { _deferredTopic = 'cloud'; return false; } /* jangan timpa perubahan lokal yang belum terkirim */
      _isApplyingRemote = true;
      try {
        if (changedTp && nextTpStr !== prevTpStr) localStorage.setItem('muda_tp_v5', nextTpStr);
        if (changedExt && nextExtStr !== prevExtStr) localStorage.setItem('muda_ext_v1', nextExtStr);
      } finally {
        _isApplyingRemote = false;
      }

      state.syncState = 'synced';
      state.lastSyncAt = new Date().toISOString();
      state.lastError = '';
      if (hasDiff) {
        notifyWorkspaceReload('cloud');
      } else {
        emit('cloud');
      }
      return true;
    } catch (err) {
      state.syncState = 'error';
      state.lastError = err && err.message ? err.message : 'Gagal sinkronisasi Supabase';
      emit();
      return false;
    }
  }

  async function pushWorkspaceToCloud(scope) {
    if (!state.client || !state.user) return false;
    var who = state.user.email || 'portal';
    var now = new Date().toISOString();
    var sess = window.TP_SESS || safeParseStorage('muda_session');
    var isSuper = Boolean(window.PortalSchema && sess && window.PortalSchema.isSuperAdmin(sess));
    _syncInFlight = true;
    _lastLocalMutationAt = Date.now();
    var errors = [];
    var track = function (label, r) {
      if (r && r.error) errors.push(label + ': ' + (r.error.message || 'error'));
    };
    try {
      if (!scope || scope === 'tp') {
        var tp = safeParseStorage('muda_tp_v5');
        if (tp) {
          tp._updatedAt = now;
          try { localStorage.setItem('muda_tp_v5', JSON.stringify(tp)); } catch (e) { /* ignore */ }
          track('portal_records(tp)', await state.client.from('portal_records').upsert({
            id: 'workspace_tp',
            scope: 'tp',
            payload: tp,
            updated_by: who,
            updated_at: now
          }, { onConflict: 'id' }));

          if (isSuper && tp.systemConfigs && typeof tp.systemConfigs === 'object') {
            var cfgRows = Object.keys(tp.systemConfigs).map(function (k) {
              return { key: k, value: tp.systemConfigs[k], updated_by: who, updated_at: now };
            });
            if (cfgRows.length) track('system_configs', await state.client.from('system_configs').upsert(cfgRows, { onConflict: 'key' }));
          }

          if (isSuper && Array.isArray(tp.subsidiaries) && tp.subsidiaries.length) {
            track('subsidiaries', await state.client.from('subsidiaries').upsert(tp.subsidiaries.map(function (s, idx) {
              return {
                id: String(s.id),
                name: String(s.name || 'Entitas'),
                mark: String(s.mark || ''),
                logo_url: String(s.logo_url || s.logo || ''),
                dark_badge: Boolean(s.dark_badge ?? s.darkBadge),
                description: String(s.description ?? s.desc ?? ''),
                href: String(s.href || ''),
                link_label: String(s.link_label ?? s.linkLabel ?? ''),
                is_external: Boolean(s.is_external ?? s.ext),
                is_active: s.is_active !== false && s.active !== false,
                sort_order: Number(s.sort_order ?? idx),
                updated_at: now
              };
            }), { onConflict: 'id' }));
          }

          if (Array.isArray(tp.incidentTickets)) {
            var activeInc = tp.incidentTickets.filter(function (x) { return x && !x.isDeleted; });
            if (activeInc.length) {
              track('client_incidents', await state.client.from('client_incidents').upsert(activeInc.map(function (inc) {
                var incPlats = window.PortalSchema
                  ? window.PortalSchema.normalizePlatforms(Array.isArray(inc.platforms) && inc.platforms.length ? inc.platforms : (inc.platform || ''), false, { mode: 'live' })
                  : (Array.isArray(inc.platforms) ? inc.platforms : []);
                return {
                  id: String(inc.id),
                  client_id: String(inc.client_id || String(inc.brand || '').toLowerCase().replace(/[^a-z0-9]+/g, '')),
                  brand: inc.brand || 'Alto',
                  pic_email: inc.pic_email || who,
                  session_id: String(inc.sessionId || ''),
                  category: inc.category || 'human_error',
                  platform: incPlats.length ? incPlats.join(', ') : (inc.platform || ''),
                  platforms: incPlats,
                  session_date: inc.sessionDate ? String(inc.sessionDate).slice(0, 10) : null,
                  analysis: inc.picAnalysis || inc.analysis || '',
                  evidence_url: inc.evidencePreviewUrl || inc.evidence_url || '',
                  severity: inc.severity || 'medium',
                  status: inc.status || 'open',
                  handover_requested: Boolean(inc.handoverRequested),
                  handover_approved_by_client: Boolean(inc.handoverApprovedByClient),
                  client_handover_feedback: inc.clientHandoverFeedback || '',
                  updated_at: now
                };
              }), { onConflict: 'id' }));
            }
          }

          if (Array.isArray(tp.scheduledPosts)) {
            var activeCal = tp.scheduledPosts.filter(function (c) { return c && !c.isDeleted; });
            if (activeCal.length) {
              track('content_calendar', await state.client.from('content_calendar').upsert(activeCal.map(function (c) {
                var fbNote = c.client_feedback_note || c.client_revision_note || null;
                var plats = window.PortalSchema
                  ? window.PortalSchema.normalizePlatforms(Array.isArray(c.platforms) && c.platforms.length ? c.platforms : (c.platform || 'Instagram'))
                  : (Array.isArray(c.platforms) && c.platforms.length ? c.platforms : [c.platform || 'Instagram']);
                return {
                  id: String(c.id),
                  brand: c.brand || 'Alto',
                  date: String(c.date || now).slice(0, 10),
                  deadline: c.deadline ? String(c.deadline).slice(0, 10) : null,
                  time: c.time || '12:00',
                  platform: plats.join(', '),
                  platforms: plats,
                  content_pillar: c.content_pillar || 'Awareness',
                  content_type: c.content_type || c.format || 'Video',
                  title: c.title || 'Agenda Konten',
                  concept: c.concept_flow || c.concept || '',
                  concept_flow: c.concept_flow || c.concept || '',
                  manager_reference: c.manager_reference || '',
                  status: window.PortalSchema ? window.PortalSchema.normalizeCalStatus(c) : 'YELLOW',
                  caption: c.caption || c.note || '',
                  hashtags: c.hashtags || '',
                  reference_link: c.reference_link || '',
                  reference_media_url: c.reference_media_url || c.mediaUrl || c.hd_file_url || '',
                  pic_email: c.pic_email || who,
                  owner_id: c.owner || 'pic_konten',
                  thumbnail_url: c.thumbnail_url || null,
                  hd_file_url: c.hd_file_url || c.reference_media_url || c.mediaUrl || null,
                  client_feedback_email: c.client_feedback_email || null,
                  client_feedback_brand: c.client_feedback_brand || null,
                  client_revision_note: fbNote,
                  client_feedback_note: fbNote,
                  client_feedback_at: c.client_feedback_at || null,
                  updated_at: now
                };
              }), { onConflict: 'id' }));
            }
          }

          if (Array.isArray(tp.visitSchedules) && tp.visitSchedules.length) {
            track('visit_schedules', await state.client.from('visit_schedules').upsert(tp.visitSchedules.filter(Boolean).map(function (v) {
              return {
                id: String(v.id),
                visit_date: String(v.visit_date || now).slice(0, 10),
                visit_time: String(v.visit_time || '10:00'),
                brand: v.brand || 'Alto',
                client_id: v.client_id || '',
                location: v.location || '',
                pic_name: v.pic_name || '',
                pic_email: v.pic_email || who,
                purpose: v.purpose || '',
                status: normVisitStatus(v.status),
                notes: v.notes || '',
                updated_at: now
              };
            }), { onConflict: 'id' }));
          }

          if (Array.isArray(tp.kolDetails) && tp.kolDetails.length) {
            track('kol_details', await state.client.from('kol_details').upsert(tp.kolDetails.map(function (k) {
              var kPlats = window.PortalSchema
                ? window.PortalSchema.normalizePlatforms(Array.isArray(k.platforms) && k.platforms.length ? k.platforms : (k.platform || 'Instagram'), true, { mode: 'content' })
                : (Array.isArray(k.platforms) && k.platforms.length ? k.platforms : [k.platform || 'Instagram']);
              return {
                id: String(k.id),
                campaign_id: String(k.campaign_id || ''),
                brand: k.brand || 'Alto',
                kol_name: k.kol_name || 'KOL',
                platform: kPlats.join(', ').slice(0, 160),
                platforms: kPlats,
                profile_link: k.profile_link || '',
                contact_number: k.contact_number || '',
                fee: window.PortalSchema ? window.PortalSchema.parseIdrAmount(k.fee) : (Number(k.fee) || 0),
                status: k.status || 'Aktif',
                pic_email: k.pic_email || who,
                notes: k.notes || '',
                updated_at: now
              };
            }), { onConflict: 'id' }));
          }

          if (Array.isArray(tp.uploads)) {
            var activeMedia = tp.uploads.filter(function (u) { return u && !u.isDeleted && !u.purged_at; });
            if (activeMedia.length) {
              track('media_assets', await state.client.from('media_assets').upsert(activeMedia.map(function (u) {
                var uPlats = window.PortalSchema
                  ? window.PortalSchema.normalizePlatforms(Array.isArray(u.platforms) && u.platforms.length ? u.platforms : (u.platform || ''), false, { mode: 'all' })
                  : (Array.isArray(u.platforms) ? u.platforms : []);
                return {
                  id: String(u.id),
                  collection: String(u.category || 'uploads'),
                  brand: u.brand || 'Alto',
                  title: u.title || u.fileName || 'Media',
                  platform: uPlats.length ? uPlats.join(', ').slice(0, 160) : String(u.platform || '').slice(0, 160),
                  platforms: uPlats,
                  kind: String(u.mimeType || 'image').split('/')[0] || 'image',
                  pic_email: u.pic_email || who,
                  owner_id: u.ownerRole || u.owner || 'pic_konten',
                  thumbnail_url: u.thumbnail_url || null,
                  hd_file_url: u.hd_file_url || u.mediaUrl || null,
                  storage_path: u.storage_path || null,
                  size_bytes: Number(u.fileSize || 0),
                  annual_refresh_acc: Boolean(u.annual_refresh_acc),
                  annual_refresh_acc_by: u.annual_refresh_acc_by || null,
                  annual_refresh_acc_at: u.annual_refresh_acc_at || null,
                  has_signature: Boolean(u.has_signature),
                  signature_hash: u.signature_hash || '',
                  signature_signer: u.signature_signer || '',
                  signature_role: u.signature_role || '',
                  signature_qr_payload: u.signature_qr_payload || '',
                  signature_data_url: u.signature_data_url || '',
                  signature_validated_at: u.signature_validated_at || null,
                  payload: {
                    fileName: u.fileName || '',
                    mimeType: u.mimeType || '',
                    notes: u.notes || '',
                    uploaderName: u.uploaderName || '',
                    durationSec: Number(u.durationSec || 0),
                    uploadedAt: u.uploadedAt || '',
                    has_signature: Boolean(u.has_signature),
                    signature_hash: u.signature_hash || '',
                    signature_signer: u.signature_signer || '',
                    signature_role: u.signature_role || '',
                    signature_qr_payload: u.signature_qr_payload || '',
                    signature_data_url: u.signature_data_url || '',
                    signature_validated_at: u.signature_validated_at || ''
                  },
                  created_at: u.created_at || now,
                  updated_at: now
                };
              }), { onConflict: 'id' }));
            }
          }
        }
      }

      if (!scope || scope === 'ext') {
        var ext = safeParseStorage('muda_ext_v1');
        if (ext) {
          ext._updatedAt = now;
          try { localStorage.setItem('muda_ext_v1', JSON.stringify(ext)); } catch (e) { /* ignore */ }
          track('portal_records(ext)', await state.client.from('portal_records').upsert({
            id: 'workspace_ext',
            scope: 'ext',
            payload: ext,
            updated_by: who,
            updated_at: now
          }, { onConflict: 'id' }));

          if (isSuper && ext.clientProfiles && typeof ext.clientProfiles === 'object') {
            var clientRows = Object.keys(ext.clientProfiles).map(function (clientName) {
              var cl = ext.clientProfiles[clientName];
              return {
                id: String(cl.id || clientName.toLowerCase().replace(/[^a-z0-9]+/g, '')),
                name: cl.name || clientName,
                email: cl.email || '',
                phone: cl.phone || '',
                wa_number: cl.wa_number || '',
                status: cl.status === 'PROSPECT' ? 'PROSPECT' : 'ACTIVE',
                service_scopes: Array.isArray(cl.service_scopes) && cl.service_scopes.length ? cl.service_scopes : ['Integrasi Penuh'],
                address: cl.address || '',
                pic_contact: cl.pic_contact || '',
                brand_notes: cl.brand_notes || '',
                operational_details: cl.operational_details || '',
                payroll_budget: Number(cl.payroll_budget || 0),
                payroll_acc_status: Boolean(cl.payroll_acc_status),
                payroll_acc_by: cl.payroll_acc_by || null,
                payroll_acc_at: cl.payroll_acc_at || null,
                updated_at: now
              };
            });
            if (clientRows.length) track('clients', await state.client.from('clients').upsert(clientRows, { onConflict: 'id' }));
          }

          if (ext.data && Array.isArray(ext.data.rekomendasi) && ext.data.rekomendasi.length) {
            var recRows = ext.data.rekomendasi.filter(Boolean).map(function (r, idx) {
              var b = window.PortalSchema ? window.PortalSchema.normalizeClientName(r.brand || r.klien || '') : (r.brand || r.klien || '');
              return {
                id: String(r.id || ('rek-' + idx)),
                client_id: String(r.client_id || b.toLowerCase().replace(/[^a-z0-9]+/g, '')),
                brand: b || 'Umum',
                recommendation: String(r.rekomendasi || r.recommendation || '').slice(0, 1000),
                rec_date: String(r.tanggal || r.rec_date || now).slice(0, 10),
                source: String(r.sumber || r.source || 'Manual').slice(0, 80),
                pic_email: String(r.pic_email || who).slice(0, 160),
                updated_at: now
              };
            }).filter(function (r) { return r.recommendation; });
            if (recRows.length) track('client_recommendations', await state.client.from('client_recommendations').upsert(recRows, { onConflict: 'id' }));
          }

          if (ext.data && Array.isArray(ext.data.monitoring) && ext.data.monitoring.length) {
            var monRows = ext.data.monitoring.filter(Boolean).map(function (m, idx) {
              var b = window.PortalSchema ? window.PortalSchema.normalizeClientName(m.brand || m.klien || '') : (m.brand || m.klien || '');
              return {
                id: String(m.id || ('mon-' + idx)),
                client_id: String(m.client_id || b.toLowerCase().replace(/[^a-z0-9]+/g, '')),
                brand: b || 'Umum',
                metric_name: String(m.metrik || m.metric_name || 'Metrik').slice(0, 160),
                metric_value: String(m.nilai || m.metric_value || '').slice(0, 160),
                mon_date: String(m.tanggal || m.mon_date || now).slice(0, 10),
                source: String(m.sumber || m.source || 'Manual').slice(0, 80),
                pic_email: String(m.pic_email || who).slice(0, 160),
                updated_at: now
              };
            }).filter(function (m) { return m.metric_name; });
            if (monRows.length) track('client_monitoring', await state.client.from('client_monitoring').upsert(monRows, { onConflict: 'id' }));
          }
        }
      }

      if (errors.length) {
        state.syncState = 'error';
        state.lastError = errors[0];
        emit();
        return false;
      }
      state.syncState = 'synced';
      state.lastSyncAt = now;
      state.lastError = '';
      emit();
      return true;
    } catch (err) {
      state.syncState = 'error';
      state.lastError = err && err.message ? err.message : 'Gagal mengirim data ke Supabase';
      emit();
      return false;
    } finally {
      _syncInFlight = false;
      _lastLocalMutationAt = Date.now();
    }
  }

  async function deleteRemoteRecord(table, col, value) {
    if (!state.client || !state.user || !table || !col || value === undefined || value === null) {
      return { ok: false, error: 'Sesi Supabase belum aktif.' };
    }
    _lastLocalMutationAt = Date.now();
    try {
      var q = state.client.from(table).delete();
      q = (col === 'email') ? q.ilike(col, String(value).trim()) : q.eq(col, value);
      var r = await q;
      if (r && r.error) {
        state.lastError = r.error.message || 'Gagal menghapus data dari database.';
        return { ok: false, error: state.lastError };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'Gagal menghapus data dari database.' };
    }
  }

  async function syncSharedFromServer(topic) {
    if (hasUnsavedLocal()) { _deferredTopic = topic || 'portal_sync'; return false; }
    try {
      var res = await fetch('/api/portal-sync', { cache: 'no-store', headers: buildAuthHeaders() });
      if (!res.ok) return false;
      var data = await res.json();
      if (!data || !data.ok) return false;
      if (hasUnsavedLocal()) { _deferredTopic = topic || 'portal_sync'; return false; }   // simpan datang saat menunggu balasan
      if (data.version && Number(data.version) > _lastSeenVersion) {
        _lastSeenVersion = Number(data.version);
      }

      var prevTpStr = localStorage.getItem('muda_tp_v5') || '';
      var prevExtStr = localStorage.getItem('muda_ext_v1') || '';
      var tpLocal = safeParseStorage('muda_tp_v5') || {};
      var extLocal = safeParseStorage('muda_ext_v1') || {};
      var changedTp = false;
      var changedExt = false;

      if (data.tpShared && typeof data.tpShared === 'object' && Object.keys(data.tpShared).length) {
        var srvTpTs = Date.parse(data.tpShared._updatedAt || '') || 0;
        var locTpTs = Date.parse(tpLocal._updatedAt || '') || 0;
        if (!locTpTs || srvTpTs >= locTpTs) {
          ['scheduledPosts', 'postMetrics', 'liveSessions', 'kolCampaigns', 'kolDetails', 'designAssets', 'materials', 'incidentTickets', 'uploads', 'brandFollowers', 'appUsers', 'systemConfigs', 'plannerConfig', 'accountRisk', 'claimRules', 'commentThreads', 'activityLogs'].forEach(function (k) {
            if (data.tpShared[k] !== undefined) {
              tpLocal[k] = data.tpShared[k];
              if (typeof _lastPushed !== 'undefined' && _lastPushed.tp) _lastPushed.tp[k] = JSON.stringify(data.tpShared[k]);
              changedTp = true;
            }
          });
          if (data.tpShared._updatedAt) tpLocal._updatedAt = data.tpShared._updatedAt;
        }
      }
      if (tpLocal.systemConfigs && Array.isArray(tpLocal.systemConfigs.navOrder) && tpLocal.systemConfigs.navOrder.indexOf('visit') === -1) {
        var svIdx = tpLocal.systemConfigs.navOrder.indexOf('kalender');
        if (svIdx >= 0) tpLocal.systemConfigs.navOrder.splice(svIdx + 1, 0, 'visit');
        else tpLocal.systemConfigs.navOrder.push('visit');
        changedTp = true;
      }
      if (data.extShared && typeof data.extShared === 'object' && Object.keys(data.extShared).length) {
        var srvExtTs = Date.parse(data.extShared._updatedAt || '') || 0;
        var locExtTs = Date.parse(extLocal._updatedAt || '') || 0;
        if (!locExtTs || srvExtTs >= locExtTs) {
          ['clientProfiles', 'customClients', 'employees', 'letters', 'pph', 'clientSalaries', 'payments', 'pay', 'keu', 'status', 'sources', 'data'].forEach(function (k) {
            if (data.extShared[k] !== undefined) {
              extLocal[k] = data.extShared[k];
              if (typeof _lastPushed !== 'undefined' && _lastPushed.ext) _lastPushed.ext[k] = JSON.stringify(data.extShared[k]);
              changedExt = true;
            }
          });
          if (data.extShared._updatedAt) extLocal._updatedAt = data.extShared._updatedAt;
        }
      }

      if (Array.isArray(data.sbCal)) {
        tpLocal.scheduledPosts = data.sbCal.map(function (c) {
          var fbNote = c.client_feedback_note || c.client_revision_note || '';
          var platformsArr = window.PortalSchema
            ? window.PortalSchema.normalizePlatforms(Array.isArray(c.platforms) && c.platforms.length ? c.platforms : (c.platform || 'Instagram'))
            : (Array.isArray(c.platforms) && c.platforms.length ? c.platforms : [c.platform || 'Instagram']);
          return {
            id: c.id,
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(c.brand) : c.brand,
            date: String(c.date || '').slice(0, 10),
            deadline: c.deadline ? String(c.deadline).slice(0, 10) : '',
            time: c.time || '12:00',
            platform: platformsArr.join(', '),
            platforms: platformsArr,
            content_pillar: c.content_pillar || 'Awareness',
            content_type: c.content_type || 'Video',
            format: c.content_type || 'Video',
            title: c.title,
            concept: c.concept_flow || c.concept || '',
            concept_flow: c.concept_flow || c.concept || '',
            manager_reference: c.manager_reference || '',
            status: c.status || 'YELLOW',
            note: c.caption || '',
            caption: c.caption || '',
            hashtags: c.hashtags || '',
            reference_link: c.reference_link || '',
            reference_media_url: c.reference_media_url || c.hd_file_url || '',
            mediaUrl: c.reference_media_url || c.hd_file_url || '',
            pic_email: c.pic_email,
            owner: c.owner_id || 'pic_konten',
            thumbnail_url: c.thumbnail_url || '',
            hd_file_url: c.hd_file_url || c.reference_media_url || '',
            client_feedback_email: c.client_feedback_email || '',
            client_feedback_brand: c.client_feedback_brand || '',
            client_revision_note: fbNote,
            client_feedback_note: fbNote,
            client_feedback_at: c.client_feedback_at || '',
            created_at: c.created_at
          };
        });
        changedTp = true;
      }

      if (Array.isArray(data.sbAssets)) {
        tpLocal.uploads = data.sbAssets.map(function (m) {
          var p = m.payload && typeof m.payload === 'object' ? m.payload : {};
          var plats = window.PortalSchema
            ? window.PortalSchema.normalizePlatforms(Array.isArray(m.platforms) && m.platforms.length ? m.platforms : (p.platforms || m.platform || p.platform || ''), false, { mode: 'all' })
            : (Array.isArray(m.platforms) ? m.platforms : []);
          return Object.assign({}, p, {
            id: m.id,
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(m.brand || p.brand || 'Alto') : (m.brand || p.brand || 'Alto'),
            title: m.title || p.title || 'Media',
            platform: plats.length ? plats.join(', ') : (m.platform || p.platform || ''),
            platforms: plats,
            category: p.category || m.collection || 'uploads',
            kind: m.kind || p.kind || 'image',
            pic_email: m.pic_email || p.pic_email || '',
            owner: m.owner_id || p.owner || 'pic_konten',
            ownerRole: p.ownerRole || m.owner_id || 'pic_konten',
            thumbnail_url: m.thumbnail_url || p.thumbnail_url || m.hd_file_url || '',
            hd_file_url: m.hd_file_url || p.hd_file_url || '',
            mediaUrl: m.hd_file_url || p.mediaUrl || '',
            storage_path: m.storage_path || p.storage_path || '',
            fileSize: Number(m.size_bytes || p.fileSize || 0),
            annual_refresh_acc: Boolean(m.annual_refresh_acc),
            annual_refresh_acc_by: m.annual_refresh_acc_by || '',
            annual_refresh_acc_at: m.annual_refresh_acc_at || '',
            has_signature: Boolean(m.has_signature ?? p.has_signature),
            signature_hash: m.signature_hash || p.signature_hash || '',
            signature_signer: m.signature_signer || p.signature_signer || '',
            signature_role: m.signature_role || p.signature_role || '',
            signature_qr_payload: m.signature_qr_payload || p.signature_qr_payload || '',
            signature_data_url: m.signature_data_url || p.signature_data_url || '',
            signature_validated_at: m.signature_validated_at || p.signature_validated_at || '',
            created_at: m.created_at || p.created_at || ''
          });
        });
        changedTp = true;
      }

      if (Array.isArray(data.sbIncidents)) {
        tpLocal.incidentTickets = data.sbIncidents.map(function (inc) {
          var analysisTxt = inc.analysis || '';
          var evUrl = inc.evidence_url || '';
          var incPlats = window.PortalSchema
            ? window.PortalSchema.normalizePlatforms(Array.isArray(inc.platforms) && inc.platforms.length ? inc.platforms : (inc.platform || ''), false, { mode: 'live' })
            : (Array.isArray(inc.platforms) ? inc.platforms : []);
          return {
            id: inc.id,
            client_id: inc.client_id || '',
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(inc.brand) : inc.brand,
            pic_email: inc.pic_email || '',
            sessionId: inc.session_id || '',
            category: inc.category || 'human_error',
            platform: incPlats.length ? incPlats.join(', ') : (inc.platform || ''),
            platforms: incPlats,
            sessionDate: inc.session_date ? String(inc.session_date).slice(0, 10) : '',
            analysis: analysisTxt,
            picAnalysis: analysisTxt,
            evidence_url: evUrl,
            evidencePreviewUrl: evUrl,
            severity: inc.severity || 'medium',
            status: inc.status || 'open',
            handoverRequested: Boolean(inc.handover_requested),
            handoverApprovedByClient: Boolean(inc.handover_approved_by_client),
            clientHandoverFeedback: inc.client_handover_feedback || '',
            created_at: inc.created_at || '',
            isDeleted: false
          };
        });
        changedTp = true;
      }

      if (Array.isArray(data.sbClients)) {
        var nextProfiles = {};
        var nextCustom = [];
        data.sbClients.forEach(function (cl) {
          var cName = window.PortalSchema ? window.PortalSchema.normalizeClientName(cl.name) : cl.name;
          nextProfiles[cName] = {
            id: cl.id,
            name: cName,
            email: cl.email || '',
            phone: cl.phone || '',
            wa_number: cl.wa_number || '',
            status: cl.status === 'PROSPECT' ? 'PROSPECT' : 'ACTIVE',
            service_scopes: Array.isArray(cl.service_scopes) && cl.service_scopes.length ? cl.service_scopes : ['Integrasi Penuh'],
            address: cl.address || '',
            pic_contact: cl.pic_contact || '',
            brand_notes: cl.brand_notes || '',
            operational_details: cl.operational_details || '',
            payroll_budget: Number(cl.payroll_budget || 0),
            payroll_acc_status: Boolean(cl.payroll_acc_status),
            payroll_acc_by: cl.payroll_acc_by || '',
            payroll_acc_at: cl.payroll_acc_at || ''
          };
          if (nextCustom.indexOf(cName) === -1) nextCustom.push(cName);
        });
        extLocal.clientProfiles = nextProfiles;
        extLocal.customClients = nextCustom;
        extLocal._cloudHydrated = true;
        changedExt = true;
      }

      if (Array.isArray(data.sbUsers)) {
        tpLocal.appUsers = data.sbUsers.map(function (u) { return hydrateUserMultiClient(u, null, null); });
        tpLocal._cloudHydrated = true;
        changedTp = true;
      }

      if (Array.isArray(data.workspaceChats)) {
        tpLocal.workspaceChats = data.workspaceChats.map(function (c) {
          return Object.assign({}, c, { sender_avatar: c.sender_avatar || c.avatar_url || '' });
        });
        changedTp = true;
      }
      if (Array.isArray(data.visitSchedules)) {
        tpLocal.visitSchedules = data.visitSchedules.map(function (v) {
          return Object.assign({}, v, { status: normVisitStatus(v.status) });
        });
        changedTp = true;
      }
      if (Array.isArray(data.documentValidations)) {
        tpLocal.documentValidations = data.documentValidations.map(function (v) {
          return Object.assign({}, v, {
            document_title: v.document_title || v.doc_title || '',
            document_ref: v.document_ref || v.doc_number || ''
          });
        });
        changedTp = true;
      }
      if (Array.isArray(data.userSignatures)) {
        tpLocal.userSignatures = window.PortalSchema
          ? data.userSignatures.map(window.PortalSchema.normalizeUserSignature).filter(Boolean)
          : data.userSignatures;
        changedTp = true;
      }
      if (Array.isArray(data.kolDetails)) {
        tpLocal.kolDetails = data.kolDetails.map(function (k) {
          var kPlats = window.PortalSchema
            ? window.PortalSchema.normalizePlatforms(Array.isArray(k.platforms) && k.platforms.length ? k.platforms : (k.platform || 'Instagram'), true, { mode: 'content' })
            : (Array.isArray(k.platforms) && k.platforms.length ? k.platforms : [k.platform || 'Instagram']);
          return Object.assign({}, k, {
            platform: kPlats.join(', '),
            platforms: kPlats,
            fee: window.PortalSchema ? window.PortalSchema.parseIdrAmount(k.fee) : (Number(k.fee) || 0)
          });
        });
        changedTp = true;
      }
      if (Array.isArray(data.financeRecords)) {
        extLocal.financeRecords = data.financeRecords.map(function (f) {
          return Object.assign({}, f, {
            amount: window.PortalSchema ? window.PortalSchema.parseIdrAmount(f.amount) : (Number(f.amount) || 0)
          });
        });
        if (data.financeRecords.length) {
          extLocal.payments = data.financeRecords.map(function (f) {
            var meta = f.payload && typeof f.payload === 'object' ? f.payload : {};
            return {
              id: f.id,
              tanggal: String(f.date || '').slice(0, 10),
              penerima: meta.penerima || f.notes || f.title || 'Vendor',
              deskripsi: meta.deskripsi || f.title || '',
              kategori: f.category || 'Operasional',
              jenis: f.record_type || 'pengeluaran',
              nominal: window.PortalSchema ? window.PortalSchema.parseIdrAmount(f.amount) : (Number(f.amount) || 0),
              status: f.status || 'diajukan',
              pengaju: meta.pengaju || 'direktur',
              pengajuLabel: meta.pengajuLabel || f.created_by || 'Tim',
              created_by: f.created_by || f.pic_email || '',
              log: Array.isArray(meta.log) ? meta.log : []
            };
          });
        }
        changedExt = true;
      }
      if (Array.isArray(data.recommendations)) {
        extLocal.data = extLocal.data || {};
        extLocal.data.rekomendasi = data.recommendations.map(function (r) {
          return {
            id: r.id,
            client_id: r.client_id || '',
            klien: window.PortalSchema ? window.PortalSchema.normalizeClientName(r.brand) : r.brand,
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(r.brand) : r.brand,
            rekomendasi: r.recommendation || '',
            tanggal: String(r.rec_date || '').slice(0, 10),
            sumber: r.source || 'Server',
            pic_email: r.pic_email || ''
          };
        });
        changedExt = true;
      }
      if (Array.isArray(data.monitoring)) {
        extLocal.data = extLocal.data || {};
        extLocal.data.monitoring = data.monitoring.map(function (m) {
          return {
            id: m.id,
            client_id: m.client_id || '',
            klien: window.PortalSchema ? window.PortalSchema.normalizeClientName(m.brand) : m.brand,
            brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(m.brand) : m.brand,
            metrik: m.metric_name || '',
            nilai: m.metric_value || '',
            tanggal: String(m.mon_date || '').slice(0, 10),
            sumber: m.source || 'Server',
            pic_email: m.pic_email || ''
          };
        });
        changedExt = true;
      }

      var nextTpStr = changedTp ? JSON.stringify(tpLocal) : prevTpStr;
      var nextExtStr = changedExt ? JSON.stringify(extLocal) : prevExtStr;
      var hasDiff = (changedTp && nextTpStr !== prevTpStr) || (changedExt && nextExtStr !== prevExtStr);

      if (hasDiff) {
        _isApplyingRemote = true;
        try {
          if (changedTp && nextTpStr !== prevTpStr) localStorage.setItem('muda_tp_v5', nextTpStr);
          if (changedExt && nextExtStr !== prevExtStr) localStorage.setItem('muda_ext_v1', nextExtStr);
        } finally {
          _isApplyingRemote = false;
        }
        notifyWorkspaceReload(topic || 'portal_sync');
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function buildSharedPayload(scope) {
    var payload = { scope: scope || 'all' };
    if (!scope || scope === 'tp') {
      var tp = safeParseStorage('muda_tp_v5');
      if (tp && typeof tp === 'object') {
        payload.tp = {
          scheduledPosts: tp.scheduledPosts,
          visitSchedules: tp.visitSchedules,
          postMetrics: tp.postMetrics,
          liveSessions: tp.liveSessions,
          kolCampaigns: tp.kolCampaigns,
          kolDetails: tp.kolDetails,
          designAssets: tp.designAssets,
          materials: tp.materials,
          incidentTickets: tp.incidentTickets,
          uploads: tp.uploads,
          brandFollowers: tp.brandFollowers,
          systemConfigs: tp.systemConfigs,
          plannerConfig: tp.plannerConfig,
          accountRisk: tp.accountRisk,
          claimRules: tp.claimRules,
          commentThreads: tp.commentThreads,
          activityLogs: tp.activityLogs,
          workspaceChats: tp.workspaceChats,
          documentValidations: tp.documentValidations,
          userSignatures: tp.userSignatures
        };
      }
    }
    if (!scope || scope === 'ext') {
      var ext = safeParseStorage('muda_ext_v1');
      if (ext && typeof ext === 'object') {
        payload.ext = {
          clientProfiles: ext.clientProfiles,
          customClients: ext.customClients,
          employees: ext.employees,
          letters: ext.letters,
          pph: ext.pph,
          payments: ext.payments,
          pay: ext.pay,
          keu: ext.keu,
          status: ext.status,
          sources: ext.sources,
          clientSalaries: ext.clientSalaries,
          data: ext.data
        };
      }
    }
    return payload;
  }

  async function pushSharedToServer(scope) {
    try {
      var hdrs = buildAuthHeaders();
      if (!hdrs['X-Portal-User'] && !hdrs.Authorization) return null;
      var payload = buildSharedPayload(scope);
      /* Kirim hanya kunci yang berubah sejak pengiriman sukses terakhir (hemat data, tidak lag). */
      var pend = { tp: {}, ext: {} };
      if (typeof _lastPushed !== 'undefined') {
        ['tp', 'ext'].forEach(function (g) {
          if (!payload[g]) return;
          Object.keys(payload[g]).forEach(function (k) {
            var sg = JSON.stringify(payload[g][k]);
            if (sg === undefined || (_lastPushed[g] && _lastPushed[g][k] === sg)) delete payload[g][k];
            else pend[g][k] = sg;
          });
          if (!Object.keys(payload[g]).length) delete payload[g];
        });
        if (!payload.tp && !payload.ext) return true;
      }
      _lastLocalMutationAt = Date.now();
      var res = await fetch('/api/portal-sync', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, hdrs),
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        if (typeof _lastPushError !== 'undefined') _lastPushError = { status: res.status };
        var errJson = await res.json().catch(function () { return {}; });
        state.lastError = (errJson && errJson.error) || ('Sync gagal (HTTP ' + res.status + ')');
        state.syncState = 'error';
        emit();
        return false;
      }
      if (typeof _lastPushError !== 'undefined') _lastPushError = null;
      if (typeof _lastPushed !== 'undefined') {
        Object.keys(pend.tp).forEach(function (k) { _lastPushed.tp[k] = pend.tp[k]; });
        Object.keys(pend.ext).forEach(function (k) { _lastPushed.ext[k] = pend.ext[k]; });
      }
      broadcastLocalTab(scope || 'portal');
      return true;
    } catch (e) {
      if (typeof _lastPushError !== 'undefined') _lastPushError = { status: 0 };
      return false;
    }
  }

  function queueSync(scope) {
    if (_isApplyingRemote) return;
    _lastLocalMutationAt = Date.now();
    if (typeof _pendingScopes !== 'undefined') _pendingScopes[scope || 'all'] = true;
    if (!_pendingSyncScope) _pendingSyncScope = scope || null;
    else if (_pendingSyncScope !== scope) _pendingSyncScope = null;
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(function () { flushSync().catch(function () {}); }, 400);
  }

  async function flushSync(scopeOverride) {
    clearTimeout(_syncTimer);
    _syncTimer = null;
    var scopes = typeof _pendingScopes !== 'undefined' ? Object.keys(_pendingScopes) : [];
    if (typeof _pendingScopes !== 'undefined') _pendingScopes = {};
    var scope = scopeOverride || (scopes.length > 1 || scopes[0] === 'all' ? undefined : (scopes[0] || _pendingSyncScope || undefined));
    _pendingSyncScope = null;
    if (!scopeOverride && !scopes.length && !scope) return true;
    if (typeof _pushBusy !== 'undefined') _pushBusy++;
    _lastLocalMutationAt = Date.now();
    var ok = false;
    try {
      var jobs = [];
      if (state.client && state.user) {
        var sig = (localStorage.getItem('muda_tp_v5') || '') + '|' + (localStorage.getItem('muda_ext_v1') || '');
        if (typeof _lastWsSig === 'undefined' || sig !== _lastWsSig) {
          jobs.push(pushWorkspaceToCloud(scope).then(function (r) { if (r !== false && typeof _lastWsSig !== 'undefined') _lastWsSig = sig; return r; }));
        }
      }
      jobs.push(pushSharedToServer(scope));
      var results = await Promise.all(jobs.map(function (j) { return Promise.resolve(j).catch(function () { return false; }); }));
      ok = results.every(function (r) { return r !== false; });
    } finally {
      if (typeof _pushBusy !== 'undefined') _pushBusy--;
    }
    if (ok) {
      if (typeof _pushRetry !== 'undefined') _pushRetry = 0;
    } else if (typeof _lastPushError !== 'undefined') {
      var st = _lastPushError && _lastPushError.status;
      var retryable = !(st >= 400 && st < 500 && st !== 401 && st !== 403 && st !== 408 && st !== 429);
      if (retryable && typeof _pendingScopes !== 'undefined') {
        (scopes.length ? scopes : [scope || 'all']).forEach(function (sc) { _pendingScopes[sc] = true; });
        _pushRetry++;
        if (_pushRetry === 3 && typeof notifySaveFailed === 'function') notifySaveFailed(st ? 'kode ' + st : 'jaringan');
        clearTimeout(_retryTimer);
        _retryTimer = setTimeout(function () { _retryTimer = null; flushSync(); }, Math.min(30000, 1000 * Math.pow(2, _pushRetry)));
      } else {
        _pushRetry = 0;
        if (typeof notifySaveFailed === 'function') notifySaveFailed(st === 413 ? 'data terlalu besar, kode 413' : 'kode ' + st);
      }
    }
    if (typeof hasUnsavedLocal === 'function' && !hasUnsavedLocal() && typeof _deferredTopic !== 'undefined' && _deferredTopic) {
      var t = _deferredTopic;
      _deferredTopic = '';
      queueRealtimeReload(t);
    }
    return ok;
  }

  async function uploadMediaToBucket(file, folder) {
    if (!state.client || !file) return null;
    try {
      var safeName = String(file.name || 'media').replace(/[^a-zA-Z0-9._-]/g, '_');
      var path = (folder || 'uploads') + '/' + Date.now() + '-' + safeName;
      var upRes = await state.client.storage.from(state.bucket).upload(path, file, {
        cacheControl: '3600',
        upsert: false
      });
      if (upRes.error) return null;
      var pub = state.client.storage.from(state.bucket).getPublicUrl(path);
      return {
        storage_path: path,
        hd_file_url: pub && pub.data ? pub.data.publicUrl : '',
        bucket: state.bucket
      };
    } catch (e) {
      return null;
    }
  }

  function buildAuthHeaders() {
    var hdrs = {};
    if (state.accessToken) hdrs.Authorization = 'Bearer ' + state.accessToken;
    try {
      var sess = window.TP_SESS || (typeof TP_SESS !== 'undefined' ? TP_SESS : null);
      if (!sess && typeof localStorage !== 'undefined') {
        var raw = localStorage.getItem('muda_session');
        if (raw) sess = JSON.parse(raw);
      }
      if (sess && sess.id) {
        hdrs['X-Portal-User'] = String(sess.email || sess.username || sess.id || '');
        var effectiveRole = sess.id === 'klien' || sess.rbacRole === 'Client'
          ? 'klien'
          : (window.PortalSchema && window.PortalSchema.isSuperAdmin(sess)
            ? 'direktur'
            : (window.PortalSchema && window.PortalSchema.isSecretary(sess)
              ? 'sekretaris'
              : (sess.id || sess.rbacRole || 'pic')));
        hdrs['X-Portal-Role'] = String(effectiveRole);
        if (sess.brand) hdrs['X-Portal-Brand'] = String(sess.brand);
      }
    } catch (e) { /* ignore */ }
    return hdrs;
  }

  async function deleteContentMedia(assets) {
    var list = Array.isArray(assets) ? assets : [];
    var paths = list.map(function (a) { return a && a.storage_path; }).filter(Boolean);
    if (state.client) {
      if (paths.length) {
        try {
          await state.client.storage.from(state.bucket).remove(paths);
        } catch (e) { /* ignore storage error */ }
      }
      try {
        var ids = list.map(function (a) { return String(a.id); }).filter(Boolean);
        if (ids.length) await state.client.from('media_assets').delete().in('id', ids);
      } catch (e) { /* ignore db error */ }
    }
    // Also clean up locally stored /api/uploads files if applicable
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item) continue;
      var url = String(item.hd_file_url || item.url || item.mediaUrl || '');
      if (url.indexOf('/uploads/') === 0) {
        var fileId = url.slice('/uploads/'.length);
        try {
          await fetch('/api/uploads/' + encodeURIComponent(fileId), {
            method: 'DELETE',
            headers: buildAuthHeaders()
          });
        } catch (e) { /* ignore */ }
      }
    }
    return true;
  }

  async function saveContactInquiry(data) {
    var payload = {
      name: String((data && data.name) || '').slice(0, 120),
      email: String((data && data.email) || '').slice(0, 160),
      service: String((data && data.service) || '').slice(0, 120),
      message: String((data && data.message) || '').slice(0, 2000)
    };
    try {
      var srvRes = await fetch('/api/inquiries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (srvRes.ok) {
        var srvData = await srvRes.json().catch(function () { return {}; });
        return { ok: true, id: srvData.id || ('srv-' + Date.now()), mode: srvData.mode || 'backend' };
      }
    } catch (e) { /* fallback */ }
    if (state.client) {
      try {
        var res = await state.client.from('contact_inquiries').insert(payload);
        if (!res.error) return { ok: true, id: 'supabase', mode: 'supabase' };
      } catch (e) { /* fallback */ }
    }
    try {
      var prev = safeParseStorage('muda_contact_inquiries') || [];
      prev.unshift(Object.assign({ id: 'inq-' + Date.now(), created_at: new Date().toISOString() }, payload));
      localStorage.setItem('muda_contact_inquiries', JSON.stringify(prev.slice(0, 50)));
    } catch (e) { /* ignore */ }
    return { ok: true, id: 'local-' + Date.now(), mode: 'local' };
  }

  async function fetchPlannerFeedback() {
    try {
      var res = await fetch('/api/planner-feedback', { cache: 'no-store', headers: buildAuthHeaders() });
      if (!res.ok) return [];
      var data = await res.json();
      var items = Array.isArray(data && data.items) ? data.items : [];
      if (items.length) {
        var tpLocal = safeParseStorage('muda_tp_v5');
        if (tpLocal && Array.isArray(tpLocal.scheduledPosts)) {
          var byId = {};
          items.forEach(function (it) { if (it && it.postId) byId[it.postId] = it; });
          var changed = false;
          tpLocal.scheduledPosts.forEach(function (sp) {
            var fb = sp && byId[sp.id];
            if (fb && fb.revisionNote) {
              sp.client_feedback_email = fb.email || '';
              sp.client_feedback_brand = fb.clientBrand || '';
              sp.client_revision_note = fb.revisionNote || '';
              sp.client_feedback_at = fb.updatedAt || '';
              changed = true;
            }
          });
          if (changed) {
            _isApplyingRemote = true;
            try { localStorage.setItem('muda_tp_v5', JSON.stringify(tpLocal)); } finally { _isApplyingRemote = false; }
            notifyWorkspaceReload();
          }
        }
      }
      return items;
    } catch (e) {
      return [];
    }
  }

  async function submitPlannerFeedback(input) {
    var payload = {
      postId: String((input && input.postId) || '').trim(),
      email: String((input && input.email) || '').trim().toLowerCase(),
      clientBrand: String((input && input.clientBrand) || '').trim(),
      revisionNote: String((input && input.revisionNote) || '').trim()
    };
    try {
      var srvRes = await fetch('/api/planner-feedback', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify(payload)
      });
      var srvData = await srvRes.json().catch(function () { return {}; });
      if (!srvRes.ok) {
        return { ok: false, error: srvData.error || 'Gagal menyimpan catatan revisi.' };
      }
      return { ok: true, mode: srvData.mode || 'backend', record: srvData.record || payload };
    } catch (e) {
      if (state.client) {
        try {
          var now = new Date().toISOString();
          var up = await state.client
            .from('content_calendar')
            .update({
              client_feedback_email: payload.email,
              client_feedback_brand: payload.clientBrand,
              client_revision_note: payload.revisionNote,
              client_feedback_at: now,
              updated_at: now
            })
            .eq('id', payload.postId);
          if (!up.error) return { ok: true, mode: 'supabase', record: Object.assign({ updatedAt: now }, payload) };
        } catch (err) { /* ignore */ }
      }
      return { ok: false, error: 'Gagal menghubungi server untuk menyimpan revisi.' };
    }
  }

  async function deleteStorageUrl(url) {
    var s = String(url || '').trim();
    if (!s) return true;
    var marker = '/storage/v1/object/public/' + state.bucket + '/';
    var idx = s.indexOf(marker);
    if (state.client && idx >= 0) {
      var objPath = decodeURIComponent(s.slice(idx + marker.length).split('?')[0]);
      if (objPath) {
        try { await state.client.storage.from(state.bucket).remove([objPath]); } catch (e) { /* ignore */ }
      }
    }
    if (s.indexOf('/uploads/') === 0) {
      var fileId = s.slice('/uploads/'.length).split('?')[0];
      if (fileId) {
        try {
          await fetch('/api/uploads/' + encodeURIComponent(fileId), {
            method: 'DELETE',
            headers: buildAuthHeaders()
          });
        } catch (e) { /* ignore */ }
      }
    }
    return true;
  }

  function onChange(fn) {
    state.listeners.push(fn);
    return function () {
      state.listeners = state.listeners.filter(function (x) { return x !== fn; });
    };
  }

  function bootstrap() {
    init();
    window.addEventListener('storage', function (ev) {
      if (!ev || !ev.key) return;
      if (['muda_tp_v5', 'muda_ext_v1', 'muda_front_v1', 'muda_subs_v1'].indexOf(ev.key) >= 0) {
        notifyWorkspaceReload();
      }
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }

  async function upsertFinanceRecord(rec) {
    if (!rec) return { ok: false };
    var amountVal = window.PortalSchema ? window.PortalSchema.parseIdrAmount(rec.amount ?? rec.nominal) : (Number(rec.amount ?? rec.nominal) || 0);
    var titleVal = String(rec.title || rec.uraian || rec.deskripsi || rec.penerima || 'Transaksi Keuangan').trim().slice(0, 180);
    var payload = {
      id: String(rec.id || ('fin-' + Date.now().toString(36))).slice(0, 64),
      record_type: String(rec.record_type || rec.jenis || 'pengeluaran').slice(0, 32),
      brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(rec.brand || rec.klien || 'Umum') : String(rec.brand || rec.klien || 'Umum'),
      category: String(rec.category || rec.kategori || 'Operasional').slice(0, 80),
      title: titleVal,
      amount: amountVal,
      date: String(rec.date || rec.tanggal || new Date().toISOString().slice(0, 10)).slice(0, 10),
      status: String(rec.status || 'diajukan').slice(0, 40),
      pic_email: String(rec.pic_email || rec.created_by || (state.user && state.user.email) || '').slice(0, 160),
      notes: String(rec.notes || rec.catatan || rec.penerima || '').slice(0, 500),
      payload: Object.assign({}, rec.payload || {}, {
        penerima: rec.penerima || '',
        deskripsi: rec.deskripsi || titleVal,
        pengaju: rec.pengaju || '',
        pengajuLabel: rec.pengajuLabel || '',
        log: Array.isArray(rec.log) ? rec.log : []
      }),
      created_by: String(rec.created_by || (state.user && state.user.email) || '').slice(0, 160),
      updated_at: new Date().toISOString()
    };
    if (state.client && state.user) {
      try { await state.client.from('finance_records').upsert(payload, { onConflict: 'id' }); } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/finance', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify(payload)
      });
      var finData = await res.json().catch(function () { return {}; });
      if (res.ok) return finData;
      return { ok: false, error: finData.error || 'Gagal menyimpan data keuangan.' };
    } catch (e) {
      return { ok: false, error: 'Gagal terhubung ke server.' };
    }
  }

  async function deleteFinanceRecord(id) {
    if (!id) return false;
    var ok = false;
    if (state.client && state.user) {
      try {
        var delRes = await state.client.from('finance_records').delete().eq('id', String(id));
        if (!delRes || !delRes.error) ok = true;
      } catch (e) { /* try server */ }
    }
    try {
      var res = await fetch('/api/finance/' + encodeURIComponent(String(id)), {
        method: 'DELETE',
        headers: buildAuthHeaders()
      });
      if (res.ok) ok = true;
    } catch (e) { /* ignore */ }
    return ok;
  }

  async function upsertKolDetails(rows) {
    var list = (Array.isArray(rows) ? rows : [rows]).filter(Boolean).map(function (k, idx) {
      var kPlats = window.PortalSchema
        ? window.PortalSchema.normalizePlatforms(Array.isArray(k.platforms) && k.platforms.length ? k.platforms : (k.platform || 'Instagram'), true, { mode: 'content' })
        : (Array.isArray(k.platforms) && k.platforms.length ? k.platforms : [k.platform || 'Instagram']);
      return {
        id: String(k.id || ('kol-' + Date.now().toString(36) + '-' + idx)).slice(0, 64),
        campaign_id: String(k.campaign_id || '').slice(0, 64),
        brand: k.brand || 'Alto',
        kol_name: String(k.kol_name || k.nama || 'KOL').slice(0, 140),
        platform: kPlats.join(', ').slice(0, 160),
        platforms: kPlats,
        profile_link: String(k.profile_link || k.link || '').slice(0, 320),
        contact_number: String(k.contact_number || k.kontak || '').slice(0, 40),
        fee: window.PortalSchema ? window.PortalSchema.parseIdrAmount(k.fee) : (Number(k.fee) || 0),
        status: String(k.status || 'Aktif').slice(0, 40),
        pic_email: String(k.pic_email || (state.user && state.user.email) || '').slice(0, 160),
        notes: String(k.notes || '').slice(0, 400),
        updated_at: new Date().toISOString()
      };
    });
    if (!list.length) return { ok: false };
    if (state.client && state.user) {
      try { await state.client.from('kol_details').upsert(list, { onConflict: 'id' }); } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/kol-details', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify({ rows: list })
      });
      var kolData = await res.json().catch(function () { return {}; });
      if (res.ok) return kolData;
      return { ok: false, error: kolData.error || 'Gagal menyimpan data KOL.' };
    } catch (e) {
      return { ok: false, error: 'Gagal terhubung ke server.' };
    }
  }

  async function deleteKolDetail(id) {
    if (!id) return false;
    var ok = false;
    if (state.client && state.user) {
      try {
        var delRes = await state.client.from('kol_details').delete().eq('id', String(id));
        if (!delRes || !delRes.error) ok = true;
      } catch (e) { /* try server */ }
    }
    try {
      var res = await fetch('/api/kol-details/' + encodeURIComponent(String(id)), {
        method: 'DELETE',
        headers: buildAuthHeaders()
      });
      if (res.ok) ok = true;
    } catch (e) { /* ignore */ }
    return ok;
  }

  async function sendWorkspaceChat(msgPayload) {
    var row = msgPayload && typeof msgPayload === 'object' ? {
      id: msgPayload.id || ('chat-' + Date.now().toString(36)),
      room_id: msgPayload.room_id || '#global-tim',
      sender_email: msgPayload.sender_email || '',
      sender_name: msgPayload.sender_name || 'Anggota Tim',
      sender_role: msgPayload.sender_role || 'PIC',
      avatar_url: msgPayload.avatar_url || msgPayload.sender_avatar || '',
      message: msgPayload.message || '',
      attachment_url: msgPayload.attachment_url || '',
      mentions: Array.isArray(msgPayload.mentions) ? msgPayload.mentions : [],
      is_edited: Boolean(msgPayload.is_edited),
      created_at: msgPayload.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString()
    } : null;
    if (state.client && state.user && row && row.id) {
      try { await state.client.from('workspace_chats').upsert(row, { onConflict: 'id' }); } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/chats', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify(row || msgPayload)
      });
      var chatData = await res.json().catch(function () { return {}; });
      if (res.ok) {
        broadcastLocalTab('chats');
        return chatData;
      }
      return { ok: false, error: chatData.error || 'Gagal mengirim pesan chat.' };
    } catch (e) {
      return { ok: false, error: 'Gagal terhubung ke server.' };
    }
  }

  async function updateWorkspaceChat(id, message, mentions) {
    if (!id || !message) return { ok: false };
    var now = new Date().toISOString();
    if (state.client && state.user) {
      try {
        await state.client.from('workspace_chats').update({
          message: message,
          mentions: Array.isArray(mentions) ? mentions : [],
          is_edited: true,
          updated_at: now
        }).eq('id', String(id));
      } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/chats/' + encodeURIComponent(String(id)), {
        method: 'PATCH',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify({ message: message, mentions: Array.isArray(mentions) ? mentions : [] })
      });
      var patchData = await res.json().catch(function () { return {}; });
      if (res.ok) {
        broadcastLocalTab('chats');
        return patchData;
      }
      return { ok: false, error: patchData.error || 'Gagal mengubah pesan chat.' };
    } catch (e) {
      return { ok: false, error: 'Gagal terhubung ke server.' };
    }
  }

  async function deleteWorkspaceChat(id) {
    if (!id) return false;
    var ok = false;
    if (state.client && state.user) {
      try {
        var delRes = await state.client.from('workspace_chats').delete().eq('id', String(id));
        if (!delRes || !delRes.error) ok = true;
      } catch (e) { /* try server */ }
    }
    try {
      var res = await fetch('/api/chats/' + encodeURIComponent(String(id)), {
        method: 'DELETE',
        headers: buildAuthHeaders()
      });
      if (res.ok) {
        ok = true;
        broadcastLocalTab('chats');
      }
    } catch (e) { /* ignore */ }
    return ok;
  }

  async function clearWorkspaceChats(roomId) {
    var rid = String(roomId || '').trim();
    var ok = false;
    if (state.client && state.user) {
      try {
        var delRes = (rid && rid !== 'ALL')
          ? await state.client.from('workspace_chats').delete().eq('room_id', rid)
          : await state.client.from('workspace_chats').delete().neq('id', '');
        if (!delRes || !delRes.error) ok = true;
      } catch (e) { /* try server */ }
    }
    try {
      var res = await fetch('/api/chats' + (rid ? ('?room_id=' + encodeURIComponent(rid)) : ''), {
        method: 'DELETE',
        headers: buildAuthHeaders()
      });
      if (res.ok) {
        ok = true;
        broadcastLocalTab('chats');
      }
    } catch (e) { /* ignore */ }
    return ok;
  }

  async function upsertVisitSchedule(rec) {
    if (!rec) return { ok: false };
    var payload = {
      id: String(rec.id || ('vis-' + Date.now().toString(36))).slice(0, 64),
      visit_date: String(rec.visit_date || rec.date || '').slice(0, 10),
      visit_time: String(rec.visit_time || rec.time || '10:00').slice(0, 10),
      brand: window.PortalSchema ? window.PortalSchema.normalizeClientName(rec.brand || rec.klien || 'Alto') : (rec.brand || 'Alto'),
      client_id: String(rec.client_id || ''),
      location: String(rec.location || rec.lokasi || '').slice(0, 240),
      pic_name: String(rec.pic_name || rec.pic || '').slice(0, 120),
      pic_email: String(rec.pic_email || (state.user && state.user.email) || '').slice(0, 160),
      purpose: String(rec.purpose || rec.tujuan || 'Kunjungan & Pengambilan Konten').slice(0, 300),
      status: normVisitStatus(rec.status || 'TERJADWAL'),
      notes: String(rec.notes || rec.catatan || '').slice(0, 500),
      updated_at: new Date().toISOString()
    };
    if (state.client && state.user) {
      try { await state.client.from('visit_schedules').upsert(payload, { onConflict: 'id' }); } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/visit-schedules', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify(payload)
      });
      var visitData = await res.json().catch(function () { return {}; });
      if (res.ok) {
        broadcastLocalTab('visit_schedules');
        return visitData;
      }
      return { ok: false, error: visitData.error || 'Gagal menyimpan jadwal visit.' };
    } catch (e) {
      return { ok: false, error: 'Gagal terhubung ke server.' };
    }
  }

  async function deleteVisitSchedule(id) {
    if (!id) return false;
    var ok = false;
    if (state.client && state.user) {
      try {
        var delRes = await state.client.from('visit_schedules').delete().eq('id', String(id));
        if (!delRes || !delRes.error) ok = true;
      } catch (e) { /* try server */ }
    }
    try {
      var res = await fetch('/api/visit-schedules/' + encodeURIComponent(String(id)), {
        method: 'DELETE',
        headers: buildAuthHeaders()
      });
      if (res.ok) {
        ok = true;
        broadcastLocalTab('visit_schedules');
      }
    } catch (e) { /* ignore */ }
    return ok;
  }

  async function saveDocumentValidation(valPayload) {
    var row = valPayload && typeof valPayload === 'object' ? {
      id: valPayload.id || ('val-' + Date.now().toString(36)),
      doc_id: valPayload.doc_id || '',
      doc_type: valPayload.doc_type || 'Surat Resmi',
      doc_title: valPayload.doc_title || valPayload.document_title || '',
      doc_number: valPayload.doc_number || valPayload.document_ref || '',
      signer_name: valPayload.signer_name || '',
      signer_role: valPayload.signer_role || '',
      signer_email: valPayload.signer_email || '',
      signature_data_url: valPayload.signature_data_url || '',
      verification_hash: valPayload.verification_hash || '',
      status: valPayload.status || 'TERVALIDASI',
      note: valPayload.note || '',
      validated_at: valPayload.validated_at || new Date().toISOString()
    } : null;
    if (state.client && state.user && row && row.id) {
      try { await state.client.from('document_validations').upsert(row, { onConflict: 'id' }); } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/validations', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify(row || valPayload)
      });
      broadcastLocalTab('validations');
      var data = await res.json().catch(function () { return {}; });
      if (res.ok) return data;
      return { ok: false, error: data.error || 'Gagal memvalidasi dokumen.' };
    } catch (e) {
      return { ok: true, item: row || valPayload };
    }
  }

  async function deleteDocumentValidation(id) {
    if (!id) return false;
    if (state.client && state.user) {
      try {
        await state.client.from('document_validations').delete().eq('id', String(id));
        await state.client.from('document_validations').delete().eq('doc_id', String(id));
      } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/validations/' + encodeURIComponent(String(id)), {
        method: 'DELETE',
        headers: buildAuthHeaders()
      });
      if (res.ok) {
        broadcastLocalTab('validations');
        return true;
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  async function upsertClientRecommendation(rec) {
    if (!rec) return { ok: false };
    var brandName = window.PortalSchema ? window.PortalSchema.normalizeClientName(rec.brand || rec.klien || '') : String(rec.brand || rec.klien || '');
    var row = {
      id: String(rec.id || ('rek-' + Date.now().toString(36))).slice(0, 64),
      client_id: String(rec.client_id || brandName.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 64),
      brand: brandName || 'Umum',
      recommendation: String(rec.rekomendasi || rec.recommendation || '').trim().slice(0, 1000),
      rec_date: String(rec.tanggal || rec.rec_date || new Date().toISOString().slice(0, 10)).slice(0, 10),
      source: String(rec.sumber || rec.source || 'Manual').slice(0, 80),
      pic_email: String(rec.pic_email || (state.user && state.user.email) || '').slice(0, 160),
      updated_at: new Date().toISOString()
    };
    if (state.client && state.user) {
      try { await state.client.from('client_recommendations').upsert(row, { onConflict: 'id' }); } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/client-recommendations', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify(row)
      });
      var recData = await res.json().catch(function () { return {}; });
      if (res.ok) return recData;
      return { ok: false, error: recData.error || 'Gagal menyimpan rekomendasi klien.' };
    } catch (e) {
      return { ok: false, error: 'Gagal terhubung ke server.' };
    }
  }

  async function deleteClientRecommendation(id) {
    if (!id) return false;
    var ok = false;
    if (state.client && state.user) {
      try {
        var delRes = await state.client.from('client_recommendations').delete().eq('id', String(id));
        if (!delRes || !delRes.error) ok = true;
      } catch (e) { /* try server */ }
    }
    try {
      var res = await fetch('/api/client-recommendations/' + encodeURIComponent(String(id)), {
        method: 'DELETE',
        headers: buildAuthHeaders()
      });
      if (res.ok) ok = true;
    } catch (e) { /* ignore */ }
    return ok;
  }

  async function upsertClientMonitoring(mon) {
    if (!mon) return { ok: false };
    var brandName = window.PortalSchema ? window.PortalSchema.normalizeClientName(mon.brand || mon.klien || '') : String(mon.brand || mon.klien || '');
    var row = {
      id: String(mon.id || ('mon-' + Date.now().toString(36))).slice(0, 64),
      client_id: String(mon.client_id || brandName.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, 64),
      brand: brandName || 'Umum',
      metric_name: String(mon.metrik || mon.metric_name || '').trim().slice(0, 160),
      metric_value: String(mon.nilai || mon.metric_value || '').trim().slice(0, 160),
      mon_date: String(mon.tanggal || mon.mon_date || new Date().toISOString().slice(0, 10)).slice(0, 10),
      source: String(mon.sumber || mon.source || 'Manual').slice(0, 80),
      pic_email: String(mon.pic_email || (state.user && state.user.email) || '').slice(0, 160),
      updated_at: new Date().toISOString()
    };
    if (state.client && state.user) {
      try { await state.client.from('client_monitoring').upsert(row, { onConflict: 'id' }); } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/client-monitoring', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify(row)
      });
      var monData = await res.json().catch(function () { return {}; });
      if (res.ok) return monData;
      return { ok: false, error: monData.error || 'Gagal menyimpan monitoring klien.' };
    } catch (e) {
      return { ok: false, error: 'Gagal terhubung ke server.' };
    }
  }

  async function deleteClientMonitoring(id) {
    if (!id) return false;
    var ok = false;
    if (state.client && state.user) {
      try {
        var delRes = await state.client.from('client_monitoring').delete().eq('id', String(id));
        if (!delRes || !delRes.error) ok = true;
      } catch (e) { /* try server */ }
    }
    try {
      var res = await fetch('/api/client-monitoring/' + encodeURIComponent(String(id)), {
        method: 'DELETE',
        headers: buildAuthHeaders()
      });
      if (res.ok) ok = true;
    } catch (e) { /* ignore */ }
    return ok;
  }

  async function fetchUserSignatures(ownerEmail) {
    try {
      var qs = ownerEmail ? ('?owner_email=' + encodeURIComponent(String(ownerEmail).trim().toLowerCase())) : '?all=1';
      var res = await fetch('/api/user-signatures' + qs, {
        cache: 'no-store',
        headers: buildAuthHeaders()
      });
      if (!res.ok) return [];
      var d = await res.json();
      var items = Array.isArray(d && d.items) ? d.items : [];
      var tpLocal = safeParseStorage('muda_tp_v5');
      if (tpLocal && typeof tpLocal === 'object') {
        tpLocal.userSignatures = items;
        _isApplyingRemote = true;
        try { localStorage.setItem('muda_tp_v5', JSON.stringify(tpLocal)); } finally { _isApplyingRemote = false; }
      }
      return items;
    } catch (e) {
      return [];
    }
  }

  async function saveUserSignature(sig) {
    var norm = window.PortalSchema ? window.PortalSchema.normalizeUserSignature(sig) : sig;
    if (!norm) return { ok: false, error: 'Format TTD tidak valid.' };
    if (state.client && state.user) {
      try {
        if (norm.is_default && norm.owner_email) {
          await state.client.from('user_signatures').update({ is_default: false }).ilike('owner_email', norm.owner_email);
        }
        await state.client.from('user_signatures').upsert(norm, { onConflict: 'id' });
      } catch (e) { /* ignore if migration not yet run */ }
    }
    try {
      var res = await fetch('/api/user-signatures', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders()),
        body: JSON.stringify(norm)
      });
      broadcastLocalTab('user_signatures');
      var data = await res.json().catch(function () { return {}; });
      if (res.ok) return data;
      return { ok: false, error: data.error || 'Gagal menyimpan TTD ke koleksi.' };
    } catch (e) {
      return { ok: true, item: norm };
    }
  }

  async function setDefaultUserSignature(id, ownerEmail) {
    if (!id) return false;
    if (state.client && state.user) {
      try {
        if (ownerEmail) {
          await state.client.from('user_signatures').update({ is_default: false }).ilike('owner_email', String(ownerEmail).toLowerCase());
        }
        await state.client.from('user_signatures').update({ is_default: true, updated_at: new Date().toISOString() }).eq('id', String(id));
      } catch (e) { /* ignore */ }
    }
    try {
      var res = await fetch('/api/user-signatures/' + encodeURIComponent(String(id)) + '/default', {
        method: 'PATCH',
        headers: buildAuthHeaders()
      });
      if (res.ok) {
        broadcastLocalTab('user_signatures');
        return true;
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  async function deleteUserSignature(id) {
    if (!id) return false;
    var ok = false;
    if (state.client && state.user) {
      try {
        var delRes = await state.client.from('user_signatures').delete().eq('id', String(id));
        if (!delRes || !delRes.error) ok = true;
      } catch (e) { /* try server */ }
    }
    try {
      var res = await fetch('/api/user-signatures/' + encodeURIComponent(String(id)), {
        method: 'DELETE',
        headers: buildAuthHeaders()
      });
      if (res.ok) {
        ok = true;
        broadcastLocalTab('user_signatures');
      }
    } catch (e) { /* ignore */ }
    return ok;
  }

  async function apiJsonRequest(url, method, body) {
    _lastLocalMutationAt = Date.now();
    try {
      var opts = {
        method: method || 'GET',
        cache: 'no-store',
        headers: Object.assign({ 'Content-Type': 'application/json' }, buildAuthHeaders())
      };
      if (body !== undefined && method !== 'GET') opts.body = JSON.stringify(body);
      var res = await fetch(url, opts);
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: (data && data.error) || ('Permintaan gagal (HTTP ' + res.status + ')')
        };
      }
      return Object.assign({ ok: true, status: res.status }, data);
    } catch (err) {
      return { ok: false, status: 0, error: (err && err.message) || 'Koneksi ke server gagal.' };
    }
  }

  async function adminListUsers() {
    return apiJsonRequest('/api/admin/users', 'GET');
  }
  async function adminCreateUser(payload) {
    var out = await apiJsonRequest('/api/admin/users', 'POST', payload);
    if (out.ok) broadcastLocalTab('app_users');
    return out;
  }
  async function adminUpdateUser(idOrEmail, payload) {
    var out = await apiJsonRequest('/api/admin/users/' + encodeURIComponent(String(idOrEmail || '')), 'PATCH', payload);
    if (out.ok) broadcastLocalTab('app_users');
    return out;
  }
  async function adminDeleteUser(idOrEmail) {
    var out = await apiJsonRequest('/api/admin/users/' + encodeURIComponent(String(idOrEmail || '')), 'DELETE');
    if (out.ok) broadcastLocalTab('app_users');
    return out;
  }
  async function updateMyProfile(payload) {
    var out = await apiJsonRequest('/api/profile/me', 'PATCH', payload);
    if (out.ok) broadcastLocalTab('app_users');
    return out;
  }
  async function listClients() {
    return apiJsonRequest('/api/clients', 'GET');
  }
  async function createClient(payload) {
    var out = await apiJsonRequest('/api/clients', 'POST', payload);
    if (out.ok) broadcastLocalTab('clients');
    return out;
  }
  async function updateClient(id, payload) {
    var out = await apiJsonRequest('/api/clients/' + encodeURIComponent(String(id || '')), 'PATCH', payload);
    if (out.ok) broadcastLocalTab('clients');
    return out;
  }
  async function deleteClient(id) {
    var out = await apiJsonRequest('/api/clients/' + encodeURIComponent(String(id || '')), 'DELETE');
    if (out.ok) broadcastLocalTab('clients');
    return out;
  }
  async function saveCalendarItem(payload) {
    var out = await apiJsonRequest('/api/content-calendar', 'POST', payload);
    if (out.ok) broadcastLocalTab('content_calendar');
    return out;
  }
  async function deleteCalendarItem(id) {
    var out = await apiJsonRequest('/api/content-calendar/' + encodeURIComponent(String(id || '')), 'DELETE');
    if (out.ok) broadcastLocalTab('content_calendar');
    return out;
  }

  function startMultiDevicePolling() {
    if (_pollTimer) return;
    var runSync = function () {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (_syncInFlight || Date.now() - _lastLocalMutationAt < 2000) return;
      if (_realtimeHealthy && state.client && state.user) return;
      if (state.client && state.user) {
        syncFromCloud().catch(function () {});
      } else {
        syncSharedFromServer('poll').catch(function () {});
      }
      fetchFrontCms().catch(function () {});
    };
    _pollTimer = setInterval(runSync, 45000);
    window.addEventListener('focus', function () {
      if (!_realtimeHealthy) runSync();
    });
  }

  window.SBDB = {
    getState: getState,
    onChange: onChange,
    checkBackendHealth: checkBackendHealth,
    fetchAppUserByEmail: fetchAppUserByEmail,
    fetchFrontCms: fetchFrontCms,
    buildAuthHeaders: buildAuthHeaders,
    signInWithEmail: signInWithEmail,
    signUpClient: signUpClient,
    signInWithGoogleWorkspace: signInWithGoogleWorkspace,
    signOut: signOut,
    syncFromCloud: syncFromCloud,
    syncSharedFromServer: syncSharedFromServer,
    pushWorkspaceToCloud: pushWorkspaceToCloud,
    pushSharedToServer: pushSharedToServer,
    flushSync: flushSync,
    deleteRemoteRecord: deleteRemoteRecord,
    adminListUsers: adminListUsers,
    adminCreateUser: adminCreateUser,
    adminUpdateUser: adminUpdateUser,
    adminDeleteUser: adminDeleteUser,
    updateMyProfile: updateMyProfile,
    listClients: listClients,
    createClient: createClient,
    updateClient: updateClient,
    deleteClient: deleteClient,
    saveCalendarItem: saveCalendarItem,
    deleteCalendarItem: deleteCalendarItem,
    upsertFinanceRecord: upsertFinanceRecord,
    deleteFinanceRecord: deleteFinanceRecord,
    upsertKolDetails: upsertKolDetails,
    deleteKolDetail: deleteKolDetail,
    upsertClientRecommendation: upsertClientRecommendation,
    deleteClientRecommendation: deleteClientRecommendation,
    upsertClientMonitoring: upsertClientMonitoring,
    deleteClientMonitoring: deleteClientMonitoring,
    upsertVisitSchedule: upsertVisitSchedule,
    deleteVisitSchedule: deleteVisitSchedule,
    sendWorkspaceChat: sendWorkspaceChat,
    updateWorkspaceChat: updateWorkspaceChat,
    deleteWorkspaceChat: deleteWorkspaceChat,
    clearWorkspaceChats: clearWorkspaceChats,
    saveDocumentValidation: saveDocumentValidation,
    deleteDocumentValidation: deleteDocumentValidation,
    fetchUserSignatures: fetchUserSignatures,
    saveUserSignature: saveUserSignature,
    setDefaultUserSignature: setDefaultUserSignature,
    deleteUserSignature: deleteUserSignature,
    queueSync: queueSync,
    uploadMediaToBucket: uploadMediaToBucket,
    deleteContentMedia: deleteContentMedia,
    deleteStorageUrl: deleteStorageUrl,
    saveContactInquiry: saveContactInquiry,
    fetchPlannerFeedback: fetchPlannerFeedback,
    submitPlannerFeedback: submitPlannerFeedback,
    getAccessToken: function () { return state.accessToken; },
    flushNow: flushSync,
    hasUnsaved: hasUnsavedLocal,
    getProviderToken: function () { return state.providerToken; },
    hasClient: function () { return Boolean(state.client); }
  };
})();
