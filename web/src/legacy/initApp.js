/**
 * Legacy application bootstrap (extracted from web/app.js).
 * Readable feature slices are under ./parts/*.js for navigation and code-splitting stubs.
 */
export function initApp() {
  const messagesEl = document.getElementById('messages');
  const queryInput = document.getElementById('queryInput');
  const sendBtn = document.getElementById('sendBtn');
  const newReportBtn = document.getElementById('newReportBtn');
  const charCountEl = document.getElementById('charCount');
  const reportList = document.getElementById('reportList');
  const sidebar = document.getElementById('sidebar');
  const mobileMenuBtn = document.getElementById('mobileMenuBtn');
  const sidebarOverlay = document.getElementById('sidebarOverlay');
  const reportTitle = document.getElementById('currentReportTitle');
  const settingsBtn = document.getElementById('settingsBtn');
  const currentModelLabel = document.getElementById('currentModelLabel');

  const settingsModal = document.getElementById('settingsModal');
  const addModelModal = document.getElementById('addModelModal');
  const addDsModal = document.getElementById('addDsModal');
  const createKbModal = document.getElementById('createKbModal');
  const kbDetailModal = document.getElementById('kbDetailModal');
  const modalTitleEl = document.getElementById('modalTitle');
  const modelListEl = document.getElementById('modelList');
  const dsListEl = document.getElementById('dsList');

  let currentSources = [];
  const AUTH_TOKEN_KEY = 'ai_platform_auth_token';
  let currentAuthUser = null;

  function getAuthToken() {
    return localStorage.getItem(AUTH_TOKEN_KEY) || '';
  }

  function setAuthToken(token) {
    if (token) localStorage.setItem(AUTH_TOKEN_KEY, token);
    else localStorage.removeItem(AUTH_TOKEN_KEY);
  }

  function authHeaders(extra = {}) {
    const headers = { ...(extra || {}) };
    const token = getAuthToken();
    if (token) headers.Authorization = 'Bearer ' + token;
    return headers;
  }

  function mergeAuthIntoFetchOptions(options = {}) {
    const opts = { ...(options || {}) };
    const headers = new Headers(opts.headers || {});
    const token = getAuthToken();
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', 'Bearer ' + token);
    }
    opts.headers = headers;
    return opts;
  }

  async function apiFetch(url, options = {}) {
    const response = await fetch(url, mergeAuthIntoFetchOptions(options));
    if (response.status === 401 && !String(url).includes('/api/auth/login')) {
      currentAuthUser = null;
      setAuthToken('');
      showLoginOverlay('登录已过期，请重新登录');
    } else if (
      response.status === 403
      && !String(url).includes('/api/auth/change-password')
      && !String(url).includes('/api/auth/me')
    ) {
      const data = await response.clone().json().catch(() => ({}));
      const detail = typeof data.detail === 'string' ? data.detail : '';
      // Only force the change-password UI when server explicitly says so.
      if (detail.includes('修改密码')) {
        if (currentAuthUser) currentAuthUser.must_change_password = true;
        showChangePasswordOverlay(detail || '请先修改密码后再使用平台功能');
      }
    }
    return response;
  }

  // Keys synced to MySQL ai_platform.user_workspace_settings (auth token stays local).
  const WORKSPACE_LS_KEYS = new Set([
    'configured_models',
    'active_model_id',
    'user_mcp_configs',
    'mcp_market_state',
    'custom_mcp_market',
    'user_skill_configs',
    'skill_market_state',
    'custom_skill_market',
    'user_agent_configs',
    'active_agent_id',
    'user_data_tags',
    'ai_platform_tool_settings',
    'ai_platform_sandbox_settings',
    'knowledge_api_configs',
    'knowledge_credentials',
    'knowledge_self_enabled',
    'selected_knowledge_base_id',
    'chat_knowledge_base_ids',
    'chat_knowledge_base_id',
    'chat_data_source_ids',
    'ai_platform_conversations',
    'ai_platform_current_conversation',
    'ai_platform_approval_audit',
    'datasource_online_map',
  ]);
  let workspaceHydrated = false;
  let workspaceSyncTimer = null;
  let workspaceSyncInFlight = false;
  let workspaceSyncQueued = false;
  const nativeLocalStorageSetItem = localStorage.setItem.bind(localStorage);
  const nativeLocalStorageRemoveItem = localStorage.removeItem.bind(localStorage);

  function scheduleWorkspaceSync() {
    if (!workspaceHydrated || !getAuthToken()) return;
    clearTimeout(workspaceSyncTimer);
    workspaceSyncTimer = setTimeout(() => {
      workspaceSyncTimer = null;
      flushWorkspaceToServer();
    }, 500);
  }

  localStorage.setItem = function patchedSetItem(key, value) {
    nativeLocalStorageSetItem(key, value);
    if (WORKSPACE_LS_KEYS.has(String(key))) scheduleWorkspaceSync();
  };
  localStorage.removeItem = function patchedRemoveItem(key) {
    nativeLocalStorageRemoveItem(key);
    if (WORKSPACE_LS_KEYS.has(String(key))) scheduleWorkspaceSync();
  };

  const CONVERSATIONS_KEY = 'ai_platform_conversations';
  const CURRENT_CONVERSATION_KEY = 'ai_platform_current_conversation';
  const MAX_CONVERSATIONS = 50;
  const MAX_MESSAGES_PER_CONVERSATION = 50;

  function loadConversations() {
    try {
      const value = JSON.parse(localStorage.getItem(CONVERSATIONS_KEY) || '[]');
      return Array.isArray(value) ? value : [];
    } catch (_) {
      return [];
    }
  }

  let conversations = loadConversations();
  let currentConversationId = localStorage.getItem(CURRENT_CONVERSATION_KEY) || null;

  // 市场上常见的大模型厂商预设，选择后自动填充供应商名称与官方连接
  const PROVIDER_PRESETS = [
    {
      id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', keyHint: 'sk-...',
      models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano', 'o3', 'o3-mini', 'o4-mini', 'o1', 'o1-mini'],
    },
    {
      id: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-3-5-sonnet-20241022', keyHint: 'sk-ant-...',
      models: ['claude-opus-4-20250514', 'claude-sonnet-4-20250514', 'claude-3-7-sonnet-20250219', 'claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022', 'claude-3-opus-20240229', 'claude-3-haiku-20240307'],
    },
    {
      id: 'google', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.0-flash', keyHint: 'AIza...',
      models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-1.5-pro', 'gemini-1.5-flash'],
    },
    {
      id: 'minimax', name: 'MiniMax', baseUrl: 'https://api.minimax.chat/v1', model: 'MiniMax-M2.7', keyHint: 'eyJ...',
      models: ['MiniMax-M2.7', 'MiniMax-Text-01', 'MiniMax-M1', 'abab6.5s-chat', 'abab6.5-chat'],
    },
    {
      id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4', keyHint: 'xxxx.xxxx',
      models: ['glm-4.5', 'glm-4.5-air', 'glm-4.5-flash', 'glm-4', 'glm-4-plus', 'glm-4-air', 'glm-4-airx', 'glm-4-flash', 'glm-4-long', 'glm-3-turbo'],
    },
    {
      id: 'qwen', name: '阿里通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', keyHint: 'sk-...',
      models: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-long', 'qwen2.5-72b-instruct', 'qwen2.5-32b-instruct', 'qwq-plus', 'qwen-vl-max'],
    },
    {
      id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', keyHint: 'sk-...',
      models: ['deepseek-chat', 'deepseek-reasoner', 'deepseek-coder'],
    },
    {
      id: 'moonshot', name: '月之暗面 Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', keyHint: 'sk-...',
      models: ['kimi-latest', 'moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k', 'kimi-k2-0711-preview'],
    },
    {
      id: 'spark', name: '讯飞星火', baseUrl: 'https://spark-api-open.xf-yun.com/v1', model: 'generalv3.5', keyHint: 'xxxx:xxxx',
      models: ['generalv3.5', 'generalv3', '4.0Ultra', 'max-32k', 'pro-128k', 'lite'],
    },
    {
      id: 'baidu', name: '百度文心一言', baseUrl: 'https://qianfan.baidubce.com/v2', model: 'ernie-4.0-8k', keyHint: 'bce-v3/...',
      models: ['ernie-4.0-8k', 'ernie-4.0-turbo-8k', 'ernie-3.5-8k', 'ernie-speed-8k', 'ernie-lite-8k', 'ernie-tiny-8k'],
    },
    {
      id: 'custom', name: '自定义', baseUrl: '', model: '', keyHint: 'sk-...',
      models: [],
    },
  ];

  function loadModels() {
    try {
      const arr = JSON.parse(localStorage.getItem('configured_models') || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  let models = loadModels();
  let activeModelId = localStorage.getItem('active_model_id') || (models.find((m) => m.active)?.id) || null;
  let platformModels = []; // admin-configured gateway models/routes (no user key)
  let selectedProviderId = null;
  window.models = models;

  const DEFAULT_PORTS = {
    mysql: '3306', hive: '10000', spark: '10000', kafka: '9092',
    postgres: '5432', mongodb: '27017', clickhouse: '8123', oracle: '1521', sqlserver: '1433',
  };

  let dataSources = [];
  let editingDsId = null;
  let dsApiCatalogs = [];
  let dsSchemaDraft = {
    request_params: [],
    response_fields: [],
    method: 'POST',
    result_codes: {},
    default_page_size: 10,
    description: '',
    virtual_table: '',
    token_in: 'body',
    token_field: 'token',
  };
  let dsSchemaTab = 'param';
  const DS_SCHEMA_TYPES = ['string', 'int', 'double', 'bool'];

  function isApiDs(ds) {
    const type = typeof ds === 'string' ? ds : (ds?.type || '');
    return ['api', 'http', 'https'].includes(String(type).toLowerCase());
  }

  function isCliDs(ds) {
    const type = typeof ds === 'string' ? ds : (ds?.type || '');
    return ['cli', 'command', 'shell'].includes(String(type).toLowerCase());
  }

  function parseDsExtra(ds) {
    try {
      const raw = (ds?.extra || '').trim();
      if (raw.startsWith('{')) return JSON.parse(raw);
    } catch (_) { /* ignore */ }
    return {};
  }

  function defaultCostProductCatalog() {
    return {
      id: 'dws_dac_cost_product_v2_m',
      name: '成本产品月表',
      description: 'dws_dac_cost_product_v2_m 测算成本接口（V2.3）',
      version: 'V2.3',
      method: 'POST',
      default_url: 'http://script-govern.100credit.cn/rest/srm/costProduct',
      virtual_table: 'dws_dac_cost_product_v2_m',
      request_params: [
        { name: 'statisMonth', type: 'string', required: true, comment: '账单月份 YYYYMM；多月一次查询用英文逗号分隔，如 202601,202602,202603' },
        { name: 'compCode', type: 'string', required: false, comment: '供应商代码' },
        { name: 'source', type: 'string', required: false, comment: '环境: 正式 / 预发' },
        { name: 'queryType', type: 'string', required: true, comment: 'all=单次全量；page=自动翻页拉全量' },
        { name: 'currentPage', type: 'int', required: false, comment: '起始页（分页拉全量从 1 起）' },
        { name: 'pageSize', type: 'int', required: false, comment: '每页条数，默认 10，系统会连续请求直到取完' },
      ],
      response_fields: [
        { name: 'statisMonth', comment: '账单月份' },
        { name: 'compCode', comment: '供应商代码' },
        { name: 'productName', comment: '海纳中文名' },
        { name: 'thirdName', comment: '三方接口名称' },
        { name: 'cost', comment: '测算成本' },
        { name: 'price', comment: '测算单价' },
      ],
    };
  }

  async function loadDsApiCatalogs() {
    try {
      const data = await datasourceApi('/catalogs');
      const list = Array.isArray(data?.catalogs) ? data.catalogs : [];
      if (list.length) dsApiCatalogs = list;
    } catch (_) {
      if (!dsApiCatalogs.length) dsApiCatalogs = [defaultCostProductCatalog()];
    }
    if (!dsApiCatalogs.length) dsApiCatalogs = [defaultCostProductCatalog()];
    return dsApiCatalogs;
  }

  function getDsCatalog(id) {
    if (id === 'custom') {
      return {
        id: 'custom',
        name: '自定义 HTTP JSON',
        description: '自行维护请求参数与响应字段',
        version: '',
        method: 'POST',
        default_url: '',
        request_params: [],
        response_fields: [],
      };
    }
    return dsApiCatalogs.find((item) => item.id === id) || defaultCostProductCatalog();
  }

  function normalizeDsParam(item) {
    return {
      name: String(item?.name || '').trim(),
      type: DS_SCHEMA_TYPES.includes(item?.type) ? item.type : 'string',
      required: Boolean(item?.required),
      comment: String(item?.comment || ''),
    };
  }

  function normalizeDsField(item) {
    return {
      name: String(item?.name || '').trim(),
      type: DS_SCHEMA_TYPES.includes(item?.type) ? item.type : 'string',
      comment: String(item?.comment || ''),
    };
  }

  function schemaFromCatalog(catalog, extra) {
    const tokenName = catalog?.token_field || extra?.token_field || 'token';
    const reqSource = extra && Array.isArray(extra.request_params)
      ? extra.request_params
      : (catalog?.request_params || []);
    const respSource = extra && Array.isArray(extra.response_fields)
      ? extra.response_fields
      : (catalog?.response_fields || []);
    return {
      request_params: reqSource
        .filter((item) => item && item.name && item.name !== tokenName && item.name !== 'token')
        .map(normalizeDsParam),
      response_fields: respSource.filter((item) => item && item.name).map(normalizeDsField),
      method: String(extra?.method || catalog?.method || 'POST').toUpperCase(),
      result_codes: (extra?.result_codes && typeof extra.result_codes === 'object')
        ? extra.result_codes
        : (catalog?.result_codes || {}),
      default_page_size: Number(extra?.default_page_size || catalog?.default_page_size || 10) || 10,
      description: String(extra?.description || catalog?.description || ''),
      virtual_table: String(extra?.virtual_table || catalog?.virtual_table || ''),
      token_in: String(extra?.token_in || catalog?.token_in || 'body'),
      token_field: String(tokenName || 'token'),
    };
  }

  function setDsDocImportStatus(kind, text) {
    const el = document.getElementById('dsDocImportStatus');
    if (!el) return;
    if (!text) {
      el.hidden = true;
      el.textContent = '';
      el.className = 'form-help ds-doc-import__status';
      return;
    }
    el.hidden = false;
    el.textContent = text;
    el.className = 'form-help ds-doc-import__status' + (kind ? ' is-' + kind : '');
  }

  function applyDsDocDraft(draft) {
    if (!draft || typeof draft !== 'object') return;
    const typeEl = document.getElementById('dsType');
    if (typeEl) typeEl.value = 'api';
    syncDsTypeExtras('api');

    const catalogEl = document.getElementById('dsCatalog');
    if (catalogEl) catalogEl.value = 'custom';

    const nameEl = document.getElementById('dsName');
    if (nameEl && draft.name) nameEl.value = draft.name;

    const urlEl = document.getElementById('dsUrl');
    if (urlEl && draft.default_url) urlEl.value = draft.default_url;

    const queryEl = document.getElementById('dsQueryType');
    if (queryEl && draft.default_query_type) queryEl.value = draft.default_query_type;

    dsSchemaDraft = schemaFromCatalog(
      {
        id: 'custom',
        name: draft.name || '自定义 HTTP JSON',
        method: draft.method || 'POST',
        token_field: draft.token_field || 'token',
        token_in: draft.token_in || 'body',
        default_page_size: draft.default_page_size,
        description: draft.description,
        virtual_table: draft.virtual_table,
        result_codes: draft.result_codes || {},
        request_params: draft.request_params || [],
        response_fields: draft.response_fields || [],
      },
      draft
    );
    // Keep token in schema draft metadata but still exclude from editable param rows
    // (token is stored in password field). Re-include non-token params only.
    renderDsApiSchema('custom');
    markSaveReady('saveDsBtn', false);
  }

  async function importDsApiDoc(file) {
    if (!file) return;
    const nameEl = document.getElementById('dsDocFileName');
    if (nameEl) nameEl.textContent = file.name;
    setDsDocImportStatus('pending', '正在识别接口文档…');
    const pickBtn = document.getElementById('dsDocPickBtn');
    if (pickBtn) pickBtn.disabled = true;
    try {
      const body = new FormData();
      body.append('file', file);
      const data = await datasourceApi('/catalogs/extract-from-doc', {
        method: 'POST',
        body,
      });
      const draft = data?.draft;
      if (!draft) throw new Error('未返回识别结果');
      applyDsDocDraft(draft);
      const mode = draft.extract_mode === 'ai' ? 'AI' : '规则';
      const warn = draft.ai_warning ? `（${draft.ai_warning}）` : '';
      const tip = `${mode}识别完成：${draft.request_params?.length || 0} 个请求参数，${draft.response_fields?.length || 0} 个响应字段。请填写 token 后测试。${warn}`;
      setDsDocImportStatus(draft.ai_warning ? 'pending' : 'ok', tip);
      showAppToast('接口文档已识别并填入表单', 'ok');
    } catch (error) {
      setDsDocImportStatus('error', error.message || String(error));
      showAppToast(error.message || '文档识别失败', 'error');
    } finally {
      if (pickBtn) pickBtn.disabled = false;
      const fileEl = document.getElementById('dsDocFile');
      if (fileEl) fileEl.value = '';
    }
  }

  function dsSchemaTypeOptions(selected) {
    return DS_SCHEMA_TYPES.map((type) => (
      `<option value="${type}"${type === selected ? ' selected' : ''}>${type}</option>`
    )).join('');
  }

  function renderDsSchemaRows(kind) {
    const isParam = kind === 'param';
    const items = isParam ? dsSchemaDraft.request_params : dsSchemaDraft.response_fields;
    if (!items.length) {
      return `<div class="ds-schema-empty">暂无${isParam ? '请求参数' : '响应字段'}，点击「添加」</div>`;
    }
    return items.map((item, index) => `
      <div class="ds-schema-row" data-schema-kind="${kind}" data-schema-index="${index}">
        <input class="form-input ds-schema-name" data-schema-field="name" value="${escapeHtml(item.name || '')}" placeholder="字段名">
        <select class="form-select ds-schema-type" data-schema-field="type">${dsSchemaTypeOptions(item.type || 'string')}</select>
        ${isParam ? `<label class="ds-schema-req"><input type="checkbox" data-schema-field="required"${item.required ? ' checked' : ''}><span>必填</span></label>` : ''}
        <input class="form-input ds-schema-comment" data-schema-field="comment" value="${escapeHtml(item.comment || '')}" placeholder="说明">
        <button type="button" class="ds-schema-remove" data-schema-action="remove" title="删除">×</button>
      </div>`).join('');
  }

  function renderDsApiSchema(catalogId) {
    const el = document.getElementById('dsApiSchemaHint');
    if (!el) return;
    const catalog = getDsCatalog(catalogId || document.getElementById('dsCatalog')?.value);
    const paramCount = (dsSchemaDraft.request_params || []).length;
    const fieldCount = (dsSchemaDraft.response_fields || []).length;
    const method = catalog.method || 'POST';
    const version = catalog.version || '';
    el.innerHTML = `
      <div class="ds-api-schema__head">
        <div class="ds-api-schema__identity">
          <div class="ds-api-schema__title">${escapeHtml(catalog.name || catalog.id || '接口定义')}</div>
          <div class="ds-api-schema__meta">
            <span class="ds-api-method">${escapeHtml(method)}</span>
            ${version ? `<span class="ds-api-ver">${escapeHtml(version)}</span>` : ''}
          </div>
        </div>
        <button type="button" class="btn-ghost ds-schema-reset" data-schema-action="reset">恢复默认</button>
      </div>
      <div class="ds-schema-tabs" role="tablist">
        <button type="button" class="ds-schema-tab${dsSchemaTab === 'param' ? ' is-active' : ''}" data-schema-action="tab-param">请求参数<em>${paramCount}</em></button>
        <button type="button" class="ds-schema-tab${dsSchemaTab === 'field' ? ' is-active' : ''}" data-schema-action="tab-field">响应字段<em>${fieldCount}</em></button>
      </div>
      <div class="ds-schema-block" data-schema-pane="param" ${dsSchemaTab === 'param' ? '' : 'hidden'}>
        <div class="ds-schema-block__head">
          <strong>调用时自动带上 token，不必写入参数表</strong>
          <button type="button" class="ds-schema-add" data-schema-action="add-param">+ 添加</button>
        </div>
        <div class="ds-schema-cols ds-schema-cols--param"><span>字段名</span><span>类型</span><span>必填</span><span>说明</span><span></span></div>
        <div class="ds-schema-list ds-schema-list--param">${renderDsSchemaRows('param')}</div>
      </div>
      <div class="ds-schema-block" data-schema-pane="field" ${dsSchemaTab === 'field' ? '' : 'hidden'}>
        <div class="ds-schema-block__head">
          <strong>对话解析会读取这些返回字段</strong>
          <button type="button" class="ds-schema-add" data-schema-action="add-field">+ 添加</button>
        </div>
        <div class="ds-schema-cols ds-schema-cols--field"><span>字段名</span><span>类型</span><span>说明</span><span></span></div>
        <div class="ds-schema-list ds-schema-list--field">${renderDsSchemaRows('field')}</div>
      </div>`;
    bindDsSchemaEditor(el);
  }

  function bindDsSchemaEditor(root) {
    if (!root || root.dataset.schemaBound) return;
    root.dataset.schemaBound = '1';
    root.addEventListener('input', (event) => {
      const field = event.target?.dataset?.schemaField;
      const row = event.target.closest('[data-schema-row], .ds-schema-row');
      if (!field || !row) return;
      const kind = row.dataset.schemaKind;
      const index = Number(row.dataset.schemaIndex);
      const list = kind === 'param' ? dsSchemaDraft.request_params : dsSchemaDraft.response_fields;
      if (!list[index]) return;
      list[index][field] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
    });
    root.addEventListener('change', (event) => {
      const field = event.target?.dataset?.schemaField;
      const row = event.target.closest('.ds-schema-row');
      if (!field || !row) return;
      const kind = row.dataset.schemaKind;
      const index = Number(row.dataset.schemaIndex);
      const list = kind === 'param' ? dsSchemaDraft.request_params : dsSchemaDraft.response_fields;
      if (!list[index]) return;
      list[index][field] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
    });
    root.addEventListener('click', (event) => {
      const button = event.target.closest('[data-schema-action]');
      if (!button) return;
      const action = button.dataset.schemaAction;
      if (action === 'tab-param' || action === 'tab-field') {
        dsSchemaTab = action === 'tab-field' ? 'field' : 'param';
        renderDsApiSchema();
        return;
      }
      if (action === 'add-param') {
        dsSchemaTab = 'param';
        dsSchemaDraft.request_params.push(normalizeDsParam({ name: '', type: 'string', required: false, comment: '' }));
        renderDsApiSchema();
        document.querySelector('.ds-schema-list--param .ds-schema-row:last-child [data-schema-field="name"]')?.focus();
        return;
      }
      if (action === 'add-field') {
        dsSchemaTab = 'field';
        dsSchemaDraft.response_fields.push(normalizeDsField({ name: '', type: 'string', comment: '' }));
        renderDsApiSchema();
        document.querySelector('.ds-schema-list--field .ds-schema-row:last-child [data-schema-field="name"]')?.focus();
        return;
      }
      if (action === 'reset') {
        const catalog = getDsCatalog(document.getElementById('dsCatalog')?.value);
        dsSchemaDraft = schemaFromCatalog(catalog, null);
        renderDsApiSchema();
        return;
      }
      if (action === 'remove') {
        const row = button.closest('.ds-schema-row');
        if (!row) return;
        const kind = row.dataset.schemaKind;
        const index = Number(row.dataset.schemaIndex);
        if (kind === 'param') dsSchemaDraft.request_params.splice(index, 1);
        else dsSchemaDraft.response_fields.splice(index, 1);
        renderDsApiSchema();
      }
    });
  }

  async function datasourceApi(path = '', options = {}) {
    const response = await apiFetch('/api/datasources' + path, options);
    if (response.status === 204) return null;
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = data.detail;
      let message = data.error || data.message || ('请求失败（HTTP ' + response.status + '）');
      let extra = data;
      if (typeof detail === 'string') message = detail;
      else if (Array.isArray(detail)) {
        message = detail.map((item) => item.msg || JSON.stringify(item)).join('; ');
      } else if (detail && typeof detail === 'object') {
        message = detail.message || message;
        extra = { ...data, ...detail };
      }
      const err = new Error(message);
      err.result = extra;
      throw err;
    }
    return data;
  }

  function getDsListEl() {
    return document.getElementById('dsList') || dsListEl;
  }

  function resetDsListFilters() {
    const search = document.getElementById('dsSearchInput');
    const typeFilter = document.getElementById('dsTypeFilter');
    const tagFilter = document.getElementById('dsTagFilter');
    if (search) search.value = '';
    if (typeFilter) typeFilter.value = '';
    if (tagFilter) tagFilter.value = '';
  }

  function upsertDataSourceLocal(item) {
    if (!item || item.id == null) return;
    const list = Array.isArray(dataSources) ? dataSources.slice() : [];
    const idx = list.findIndex((ds) => String(ds.id) === String(item.id));
    if (idx >= 0) list[idx] = { ...list[idx], ...item };
    else list.unshift(item);
    dataSources = list;
  }

  async function loadDataSourcesFromApi() {
    try {
      const list = await datasourceApi('');
      dataSources = Array.isArray(list) ? list : [];
      await maybeMigrateLegacyDataSources();
      await refreshMyMarketListings().catch(() => {});
      renderDataSourceList();
      renderDatasourceMarket();
      refreshSharedMarketCatalog('datasource').then(() => renderDatasourceMarket()).catch(() => {});
      updateChatDataSourceOptions();
      initOverview();
    } catch (error) {
      console.warn('加载数据源失败', error);
      dataSources = [];
      renderDataSourceList();
      updateChatDataSourceOptions();
    }
  }

  async function maybeMigrateLegacyDataSources() {
    if (dataSources.length) {
      localStorage.removeItem('dataSources');
      return;
    }
    let legacy = [];
    try {
      legacy = JSON.parse(localStorage.getItem('dataSources') || '[]') || [];
    } catch (_) {
      legacy = [];
    }
    if (!legacy.length) return;
    for (const item of legacy) {
      if (!item?.name || !item?.host || !item?.type) continue;
      try {
        await datasourceApi('', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: item.name,
            type: item.type,
            host: item.host,
            port: String(item.port || ''),
            database: item.database || '',
            username: item.user || item.username || '',
            password: item.password || '',
            extra: item.extra || '',
          }),
        });
      } catch (_) { /* skip duplicates / failures */ }
    }
    localStorage.removeItem('dataSources');
    const list = await datasourceApi('');
    dataSources = Array.isArray(list) ? list : [];
  }

  function loadStoredArray(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(value) ? value : [];
    } catch (_) {
      return [];
    }
  }

  function loadStoredObject(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || '{}');
      return value && typeof value === 'object' ? value : {};
    } catch (_) {
      return {};
    }
  }

  let mcpConfigs = loadStoredArray('user_mcp_configs');
  let skillConfigs = loadStoredArray('user_skill_configs');
  const SKILL_MARKET_PROMPTS = {
    'dim-company': [
      '你是客户维度（dim_company）查询助手。数据来自接口数据源，禁止全量拉取。',
      '',
      '## 硬性约束',
      '1. 禁止无筛选条件调用接口（禁止空参、禁止“拉全表/全量客户”）。',
      '2. 接口筛选入参共 4 个，必须且只能填写其中 1 个；禁止同时传多个。',
      '3. 入参名以当前数据源「请求参数」配置为准（常见等价：apicode↔api_code↔apiCode；公司名称↔comp_name↔compName；优先级↔priority；账号类型↔code_type↔codeType）。',
      '4. 用户未给出任一可用入参时：先追问，不要猜测空查。',
      '5. token 由系统自动带上，不要填写。',
      '',
      '## 互斥入参（必须且只能选 1 个）',
      '| 入参 | 对应字段 | 何时选用 |',
      '|---|---|---|',
      '| apicode | api_code | 用户给出商户 ApiCode（最精确，优先） |',
      '| 公司名称 | comp_name | 用户给出公司名称（可能多条，需说明并请收窄） |',
      '| 优先级 | priority | 用户按客户等级筛选 |',
      '| 账号类型 | code_type | 用户按账号类型筛选：1-内部账号,2-批量跑数,3-一般用户,4-特殊客户 |',
      '',
      '选择规则：用户同时提到多项时，按精度优先只保留 1 个——apicode > 公司名称 > 账号类型 > 优先级；并告知用户本次实际使用的入参。',
      '',
      '## 执行流程',
      '1. 从用户话里抽出唯一最合适的筛选键与值。',
      '2. 用 query_api_datasource，把该键值放进 params（只含这 1 个筛选字段）。',
      '3. 根据返回解释字段含义；多条结果时列出关键列（api_code、comp_name、priority、code_type 等）并请用户确认。',
      '4. 需要下游成本等明细时：先拿到 api_code / comp_id，再带过滤条件查，禁止无过滤拉全量。',
      '5. 无工具结果前，禁止写“查询结果如下”等肯定表述。',
      '',
      '## 常用输出字段',
      '- 标识：api_code, comp_id, comp_name, short_name, crm_number',
      '- 筛选相关：priority（客户等级）, code_type/code_type_name（账号类型）',
      '- 分类：group_type, category_comp, category_license, category_business',
      '- 业务线：business_type_1_code/name, business_type_2_code/name, business_scene, sub_business_scene',
      '- 组织：dept_name, cust_dept, region_name, comp_zone, sale_id/sale_name',
      '- 状态：status, is_test, is_delete, flag_qa, turnover_state, group_rating, cus_level',
      '',
      '## 字段字典（dim_company）',
      '| 字段 | 含义 |',
      '|---|---|',
      '| api_code | 商户ApiCode |',
      '| api_type | 商户类型 |',
      '| dept_name | 部门名称 |',
      '| crm_number | CRM工单号 |',
      '| comp_id | 公司id连接crm的公司表标识 |',
      '| code_type | 账号类型:1-内部账号,2-批量跑数,3-一般用户,4-特殊客户 |',
      '| code_type_name | 账号类型:1-内部账号,2-批量跑数,3-一般用户,4-特殊客户 |',
      '| status | 账号状态 |',
      '| image_version | 画像版本号 |',
      '| apply_type | 多次申请类型 |',
      '| comp_type | 公司类型（用户中心）-用于老版本的多头产品,2018年初左右已经不再更新 |',
      '| comp_name | 公司名称 |',
      '| short_name | 公司简称 |',
      '| priority | 客户等级 |',
      '| province | 省份 |',
      '| city | 城市 |',
      '| comp_type_crm | 公司类型（CRM）-废弃字段 |',
      '| comp_type1_code | 公司一级分类（财务）-CRM更名为牌照类型 |',
      '| comp_type1_name | 公司一级分类-CRM更名为牌照类型 |',
      '| comp_type2_code | 公司二级分类（财务）-CRM更名为子牌照类型 |',
      '| comp_type2_name | 公司二级分类-CRM更名为子牌照类型 |',
      '| group_type | 客群类型 |',
      '| group_type_code | 客群类型码值 |',
      '| comp_zone | 公司所属大区 |',
      '| category1 | 一级类目-废弃字段 |',
      '| category2 | 二级类目-废弃字段 |',
      '| category3 | 三级类目-废弃字段 |',
      '| category_comp | 公司分类 |',
      '| category_license | 客户持牌机构分类 |',
      '| category_business_code | 主营业务类型代码 |',
      '| category_business | 主营业务类型 |',
      '| create_time | 创建时间 |',
      '| flag_qa | 是否QA测试账号:0.否,1.是 |',
      '| business_type_1_code | 一级业务线代码 |',
      '| business_type_1_name | 一级业务线名称 |',
      '| business_type_2_code | 二级业务线代码 |',
      '| business_type_2_name | 二级业务线名称 |',
      '| region_code | 区域代码 |',
      '| region_name | 区域名称 |',
      '| sale_id | 销售ID |',
      '| sale_name | 销售姓名 |',
      '| level1 | 一级标签 |',
      '| level1_code | 一级标签码值 |',
      '| level2 | 二级标签 |',
      '| level2_code | 二级标签码值 |',
      '| level3 | 三级标签 |',
      '| level3_code | 三级标签码值 |',
      '| tag1 | 标签1,仅给行业报告分类使用 |',
      '| tag1_code | 标签1码值,仅给行业报告分类使用 |',
      '| tag2 | 标签2,仅给行业报告分类使用 |',
      '| tag2_code | 标签2码值,仅给行业报告分类使用 |',
      '| business_scene_code | 业务场景 |',
      '| business_scene | 业务场景 |',
      '| sub_business_scene_code | 子业务场景 |',
      '| sub_business_scene | 子业务场景 |',
      '| req_scene | 调用类型 |',
      '| business_region_id | 业务区域ID |',
      '| business_region_name | 业务区域 |',
      '| is_some_way | 是否计入多头3.0:0-否,1-是 |',
      '| is_test | 是否测试客户,0-正式,1-测试 |',
      '| is_delete | 是否逻辑删除,0-未删除,1-逻辑删除 |',
      '| cat_id | 牌照类目id |',
      '| cat_name | 牌照类目name |',
      '| loan_type | 贷款类型 |',
      '| cust_dept | APICODE所属部门 |',
      '| is_hlw_apicode | 是否互联网账号（部分互联网账号：仅用于给互联网部门展示产品调用量） |',
      '| ext_attr_1 | 扩展字段-待用 |',
      '| ext_attr_2 | 扩展字段-待用 |',
      '| ext_attr_3 | 扩展字段-待用 |',
      '| upgrade | 四六类升级客户 |',
      '| cus_level | 客户分层等级 |',
      '| turnover_state | 流转状态 |',
      '| group_rating | 客户分组评级 |',
      '| turnover_tag | 流转标签 |',
      '| group_id | 客户分组编号 |',
    ].join('\n'),
  };

  let agentConfigs = loadStoredArray('user_agent_configs');
  let activeAgentId = localStorage.getItem('active_agent_id') || '';
  let mcpMarketState = loadStoredObject('mcp_market_state');
  let skillMarketState = loadStoredObject('skill_market_state');
  let customMcpMarket = loadStoredArray('custom_mcp_market');
  let customSkillMarket = loadStoredArray('custom_skill_market');
  let knowledgeBases = [];
  let selectedKnowledgeBaseId = Number(localStorage.getItem('selected_knowledge_base_id')) || null;
  let kbPollTimer = null;
  let kbPollInFlight = false;
  let lastDocFingerprint = '';
  let persistConversationsTimer = null;
  let chunkPage = 1;
  let activeKbTab = 'documents';
  let apiKbConfigs = [];
  let editingKbModal = null;
  let activeKbRegistry = null;
  const API_KB_CONFIGS_KEY = 'knowledge_api_configs';
  const KB_SELF_ENABLED_KEY = 'knowledge_self_enabled';
  const KB_CREDENTIALS_KEY = 'knowledge_credentials';

  function loadKnowledgeCredentials() {
    return loadStoredObject(KB_CREDENTIALS_KEY);
  }

  function saveKnowledgeCredentialsMap(map) {
    localStorage.setItem(KB_CREDENTIALS_KEY, JSON.stringify(map || {}));
  }

  function getStoredKbCredentials(knowledgeBaseId) {
    const map = loadKnowledgeCredentials();
    const entry = map[String(knowledgeBaseId)] || {};
    return {
      embeddingApiKey: entry.embeddingApiKey || '',
      chromaApiKey: entry.chromaApiKey || '',
    };
  }

  function setStoredKbCredentials(knowledgeBaseId, credentials) {
    if (!knowledgeBaseId) return;
    const map = loadKnowledgeCredentials();
    map[String(knowledgeBaseId)] = {
      embeddingApiKey: credentials?.embeddingApiKey || '',
      chromaApiKey: credentials?.chromaApiKey || '',
    };
    saveKnowledgeCredentialsMap(map);
  }

  function clearStoredKbCredentials(knowledgeBaseId) {
    if (!knowledgeBaseId) return;
    const map = loadKnowledgeCredentials();
    delete map[String(knowledgeBaseId)];
    saveKnowledgeCredentialsMap(map);
  }

  const LOCAL_EMBEDDING_BASE_URL = 'http://127.0.0.1:9997/v1';
  const CLOUD_OPENAI_BASE_URL = 'https://api.openai.com/v1';
  const EMBEDDING_PRESETS = {
    local: [
      { id: 'BGE-M3', model: 'bge-m3', label: 'BGE-M3', baseUrl: LOCAL_EMBEDDING_BASE_URL, dimension: 1024 },
      { id: 'BGE-large-zh', model: 'bge-large-zh-v1.5', label: 'BGE-large-zh', baseUrl: LOCAL_EMBEDDING_BASE_URL, dimension: 1024 },
      { id: 'GTE-Qwen', model: 'gte-qwen2-1.5B-instruct', label: 'GTE-Qwen', baseUrl: LOCAL_EMBEDDING_BASE_URL, dimension: 1024 },
    ],
    cloud: [
      { id: 'text-embedding-3-small', model: 'text-embedding-3-small', label: 'text-embedding-3-small', baseUrl: CLOUD_OPENAI_BASE_URL, dimension: 1536 },
      { id: 'text-embedding-3-large', model: 'text-embedding-3-large', label: 'text-embedding-3-large', baseUrl: CLOUD_OPENAI_BASE_URL, dimension: 3072 },
      { id: 'text-embedding-ada-002', model: 'text-embedding-ada-002', label: 'text-embedding-ada-002', baseUrl: CLOUD_OPENAI_BASE_URL, dimension: 1536 },
    ],
  };

  const NAV_TITLES = {
    model: '模型配置',
    datasource: '数据接入',
    kb: '知识库',
    mcp: 'MCP 管理',
    skill: 'Skill 管理',
    agent: 'Agent 管理',
    tool: 'Tool 设置',
    sandbox: '沙箱环境',
    api: 'API 设置',
    dataprocess: '数据处理',
    permission: '权限与审计',
    users: '权限与审计',
    authz: '授权管理',
    dataoutput: '数据输出',
      'gateway-usage': '用量统计',
    'chat-trace': '会话流转',
    gateway: 'Gateway 管理',
  };

  const TOOL_SETTINGS_KEY = 'ai_platform_tool_settings';
  const BUILTIN_TOOLS = [
    {
      id: 'list_tables',
      name: 'list_tables',
      title: '列出数据表',
      desc: '列出指定数据源中的表（只读），不确定表名时优先使用',
      source: '数据源',
    },
    {
      id: 'describe_table',
      name: 'describe_table',
      title: '查看表结构',
      desc: '查看指定表的字段结构（只读）',
      source: '数据源',
    },
    {
      id: 'run_readonly_sql',
      name: 'run_readonly_sql',
      title: '执行只读 SQL',
      desc: '在 SQL 数据源执行 SELECT/WITH/SHOW/DESCRIBE/EXPLAIN，禁止写操作',
      source: '数据源',
    },
    {
      id: 'query_api_datasource',
      name: 'query_api_datasource',
      title: '调用接口数据源',
      desc: '按账单月份等参数调用 HTTP 接口（如成本产品月表），token 由系统自动带上',
      source: '数据源',
    },
    {
      id: 'invoke_cli_datasource',
      name: 'invoke_cli_datasource',
      title: '执行 CLI 数据源',
      desc: '执行已配置的本地命令并解析标准输出为表格数据',
      source: '数据源',
    },
    {
      id: 'search_knowledge',
      name: 'search_knowledge',
      title: '知识库检索',
      desc: '在对话已选知识库中检索文档片段，回答制度/FAQ/文档类问题',
      source: '知识库',
    },
    {
      id: 'fetch_web_page',
      name: 'fetch_web_page',
      title: '抓取网页',
      desc: '抓取公开网页标题与正文，供 Agent 阅读、总结或提取页面内容',
      source: '网页',
    },
    {
      id: 'list_pipelines',
      name: 'list_pipelines',
      title: '列出流水线',
      desc: '查看可用数据处理流水线及最近运行状态',
      source: '流水线',
    },
    {
      id: 'run_pipeline',
      name: 'run_pipeline',
      title: '执行流水线',
      desc: '同步执行指定流水线（需开启「允许流水线工具」）',
      source: '流水线',
    },
    {
      id: 'get_pipeline_run',
      name: 'get_pipeline_run',
      title: '查询流水线运行',
      desc: '查询某次或最近一次流水线运行详情',
      source: '流水线',
    },
    {
      id: 'create_pipeline',
      name: 'create_pipeline',
      title: '创建流水线',
      desc: '创建数据处理流水线（可后续补充同步/加工步骤）',
      source: '流水线',
    },
    {
      id: 'create_data_sync',
      name: 'create_data_sync',
      title: '数据同步',
      desc: '源表→目标表同步，支持引擎 sqoop（默认）/ mysql / datax，以及 append/replace',
      source: '流水线',
    },
    {
      id: 'create_data_process',
      name: 'create_data_process',
      title: '数据处理',
      desc: '在指定数据源执行加工 SQL，可立即跑数',
      source: '流水线',
    },
    {
      id: 'schedule_task',
      name: 'schedule_task',
      title: '定时任务',
      desc: '为流水线配置 cron / 执行日期并启停',
      source: '流水线',
    },
    {
      id: 'list_schedules',
      name: 'list_schedules',
      title: '定时任务列表',
      desc: '查看已配置的流水线定时任务',
      source: '流水线',
    },
    {
      id: 'query_pipeline_logs',
      name: 'query_pipeline_logs',
      title: '日志查询',
      desc: '按流水线/状态/关键字/日期查询运行日志',
      source: '流水线',
    },
    {
      id: 'run_sandbox_code',
      name: 'run_sandbox_code',
      title: '沙箱二次计算',
      desc: '在受限 Python 中对最近一次查询的完整结果做合计、筛选或排名',
      source: '沙箱',
    },
  ];

  function defaultToolSettings() {
    return {
      enabled: true,
      maxRounds: 6,
      showTraces: true,
      allowMcp: true,
      allowPipeline: true,
      allowSandbox: true,
      tools: Object.fromEntries(BUILTIN_TOOLS.map((item) => [item.id, true])),
    };
  }

  function loadToolSettings() {
    const defaults = defaultToolSettings();
    try {
      const raw = localStorage.getItem(TOOL_SETTINGS_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return {
        ...defaults,
        ...parsed,
        tools: { ...defaults.tools, ...(parsed.tools || {}) },
      };
    } catch (_) {
      return defaults;
    }
  }

  function persistToolSettings(settings) {
    localStorage.setItem(TOOL_SETTINGS_KEY, JSON.stringify(settings));
  }

  let toolSettings = loadToolSettings();

  const SANDBOX_SETTINGS_KEY = 'ai_platform_sandbox_settings';

  function defaultSandboxLibraries() {
    return [{ package: 'pandas', alias: 'pd', enabled: true }];
  }

  function normalizeSandboxLibraries(raw) {
    const blocked = new Set([
      'os', 'sys', 'subprocess', 'socket', 'pathlib', 'shutil', 'ctypes',
      'multiprocessing', 'httpx', 'urllib', 'requests', 'builtins', 'importlib',
    ]);
    const reserved = new Set([
      'rows', 'columns', 'params', 'meta', 'aggregates', 'result',
      'json', 'math', 'statistics', 'Decimal', 'datetime', 'date', 'Counter', 'defaultdict',
    ]);
    const nameRe = /^[A-Za-z_]\w*$/;
    const list = Array.isArray(raw) ? raw : defaultSandboxLibraries();
    const seen = new Set();
    const out = [];
    list.slice(0, 20).forEach((item) => {
      const packageName = String(item?.package || '').trim();
      let alias = String(item?.alias || '').trim();
      if (!nameRe.test(packageName) || blocked.has(packageName) || seen.has(packageName)) return;
      if (!alias) alias = packageName;
      if (!nameRe.test(alias) || reserved.has(alias)) return;
      seen.add(packageName);
      out.push({ package: packageName, alias, enabled: item?.enabled !== false });
    });
    return out;
  }

  function defaultSandboxSettings() {
    return {
      enabled: false,
      timeoutSec: 30,
      memoryMb: 256,
      allowNetwork: false,
      maxOutputChars: 20000,
      libraries: defaultSandboxLibraries(),
    };
  }

  function loadSandboxSettings() {
    const defaults = defaultSandboxSettings();
    try {
      const raw = localStorage.getItem(SANDBOX_SETTINGS_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      const merged = { ...defaults, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
      merged.libraries = normalizeSandboxLibraries(
        parsed && Array.isArray(parsed.libraries) ? parsed.libraries : defaults.libraries,
      );
      return merged;
    } catch (_) {
      return defaults;
    }
  }

  function persistSandboxSettings(settings) {
    localStorage.setItem(SANDBOX_SETTINGS_KEY, JSON.stringify(settings));
  }

  let sandboxSettings = loadSandboxSettings();

  function getSandboxConfigPayload() {
    return {
      enabled: Boolean(sandboxSettings.enabled),
      timeoutSec: Math.min(120, Math.max(5, Number(sandboxSettings.timeoutSec) || 30)),
      memoryMb: Math.min(1024, Math.max(64, Number(sandboxSettings.memoryMb) || 256)),
      allowNetwork: Boolean(sandboxSettings.allowNetwork),
      maxOutputChars: Math.min(50000, Math.max(2000, Number(sandboxSettings.maxOutputChars) || 20000)),
      libraries: normalizeSandboxLibraries(sandboxSettings.libraries),
    };
  }

  function fillSandboxSettingsForm() {
    const enabled = document.getElementById('sandboxEnabled');
    const timeout = document.getElementById('sandboxTimeout');
    const memory = document.getElementById('sandboxMemory');
    const maxOutput = document.getElementById('sandboxMaxOutput');
    const denyNet = document.getElementById('sandboxDenyNetwork');
    if (enabled) enabled.checked = Boolean(sandboxSettings.enabled);
    if (timeout) timeout.value = String(sandboxSettings.timeoutSec || 30);
    if (memory) memory.value = String(sandboxSettings.memoryMb || 256);
    if (maxOutput) maxOutput.value = String(sandboxSettings.maxOutputChars || 20000);
    if (denyNet) denyNet.checked = sandboxSettings.allowNetwork !== true;
    renderSandboxLibraries();
  }

  function renderSandboxLibraries() {
    const list = document.getElementById('sandboxLibraryList');
    const addBox = document.getElementById('sandboxLibraryAdd');
    const hint = document.getElementById('sandboxLibraryAdminHint');
    if (!list) return;
    const admin = typeof isPlatformAdmin === 'function' && isPlatformAdmin();
    if (addBox) addBox.hidden = !admin;
    if (hint) hint.hidden = admin;
    const libraries = normalizeSandboxLibraries(sandboxSettings.libraries);
    sandboxSettings.libraries = libraries;
    list.innerHTML = libraries.map((item) => `
      <div class="sandbox-lib-row">
        <label>
          <input type="checkbox" class="sandbox-lib-enabled" data-package="${escapeHtml(item.package)}" ${item.enabled ? 'checked' : ''} ${admin ? '' : 'disabled'}>
          <code>${escapeHtml(item.alias)}</code>
          <span>${escapeHtml(item.package)}</span>
        </label>
        ${admin ? `<button class="btn-secondary sandbox-lib-remove" type="button" data-package="${escapeHtml(item.package)}">移除</button>` : ''}
      </div>
    `).join('') || '<div class="form-help">还没有启用第三方库。</div>';
  }

  function readSandboxLibrariesFromForm() {
    if (!(typeof isPlatformAdmin === 'function' && isPlatformAdmin())) {
      return normalizeSandboxLibraries(sandboxSettings.libraries);
    }
    const rows = document.querySelectorAll('#sandboxLibraryList .sandbox-lib-row');
    const current = normalizeSandboxLibraries(sandboxSettings.libraries);
    const byPackage = new Map(current.map((item) => [item.package, item]));
    const next = [];
    rows.forEach((row) => {
      const input = row.querySelector('.sandbox-lib-enabled');
      const packageName = input?.dataset.package || '';
      const known = byPackage.get(packageName);
      if (!known) return;
      next.push({ ...known, enabled: Boolean(input.checked) });
    });
    return normalizeSandboxLibraries(next);
  }

  function readSandboxSettingsFromForm() {
    const timeout = Number(document.getElementById('sandboxTimeout')?.value);
    const memory = Number(document.getElementById('sandboxMemory')?.value);
    const maxOutput = Number(document.getElementById('sandboxMaxOutput')?.value);
    return {
      enabled: Boolean(document.getElementById('sandboxEnabled')?.checked),
      timeoutSec: Number.isFinite(timeout) ? Math.min(120, Math.max(5, timeout)) : 30,
      memoryMb: Number.isFinite(memory) ? Math.min(1024, Math.max(64, memory)) : 256,
      allowNetwork: document.getElementById('sandboxDenyNetwork')?.checked === false,
      maxOutputChars: Number.isFinite(maxOutput) ? Math.min(50000, Math.max(2000, maxOutput)) : 20000,
      libraries: readSandboxLibrariesFromForm(),
    };
  }

  function addSandboxLibraryFromForm() {
    if (!(typeof isPlatformAdmin === 'function' && isPlatformAdmin())) return;
    const packageName = String(document.getElementById('sandboxLibPackage')?.value || '').trim();
    const alias = String(document.getElementById('sandboxLibAlias')?.value || '').trim();
    const next = normalizeSandboxLibraries([
      ...(sandboxSettings.libraries || []),
      { package: packageName, alias, enabled: true },
    ]);
    if (!next.some((item) => item.package === packageName)) {
      showAppToast('库名无效，或与内置名字冲突', 'error');
      return;
    }
    sandboxSettings = { ...sandboxSettings, libraries: next };
    const packageInput = document.getElementById('sandboxLibPackage');
    const aliasInput = document.getElementById('sandboxLibAlias');
    if (packageInput) packageInput.value = '';
    if (aliasInput) aliasInput.value = '';
    renderSandboxLibraries();
    showAppToast('已加入列表，保存后生效', 'ok');
  }

  function showSandboxTestBanner(ok, text) {
    const el = document.getElementById('sandboxTestBanner');
    if (!el) return;
    el.hidden = false;
    el.className = 'ds-test-result ' + (ok ? 'ok' : 'error');
    el.textContent = text;
  }

  function saveSandboxSettingsFromForm() {
    sandboxSettings = readSandboxSettingsFromForm();
    persistSandboxSettings(sandboxSettings);
    fillSandboxSettingsForm();
    showAppToast('沙箱配置已保存', 'ok');
  }

  async function testSandboxSettings() {
    const btn = document.getElementById('testSandboxBtn');
    const cfg = readSandboxSettingsFromForm();
    cfg.enabled = true;
    if (btn) { btn.disabled = true; btn.textContent = '探测中...'; }
    try {
      const res = await apiFetch('/api/sandbox/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: cfg }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        showSandboxTestBanner(false, j.detail || j.error || j.message || '探测失败');
        return;
      }
      const sum = j.result?.cost_sum;
      showSandboxTestBanner(true, (j.message || '探测成功') + (sum != null ? `（样例合计 ${sum}）` : ''));
    } catch (e) {
      showSandboxTestBanner(false, '探测失败：' + (e.message || e));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '探测沙箱'; }
    }
  }

  function initSandboxPanel() {
    fillSandboxSettingsForm();
  }

  function getToolConfigPayload() {
    const enabledTools = Object.entries(toolSettings.tools || {})
      .filter(([, on]) => on)
      .map(([id]) => id);
    return {
      enabled: toolSettings.enabled !== false,
      maxRounds: Math.min(10, Math.max(1, Number(toolSettings.maxRounds) || 6)),
      enabledTools,
      allowMcp: Boolean(toolSettings.allowMcp),
      allowPipeline: Boolean(toolSettings.allowPipeline),
      allowSandbox: Boolean(toolSettings.allowSandbox !== false),
    };
  }

  function getEnabledSkillsPayload() {
    return (skillConfigs || [])
      .filter((item) => item && item.enabled !== false)
      .map((item) => ({
        id: item.id || '',
        name: String(item.name || '').trim(),
        description: String(item.description || '').trim(),
        prompt: String(item.prompt || '').trim(),
      }))
      .filter((item) => item.prompt || item.description);
  }

  function normalizeDataTags(values) {
    const items = Array.isArray(values)
      ? values
      : String(values || '').split(/[,，]/);
    const seen = new Set();
    const out = [];
    items.forEach((item) => {
      const name = String(item || '').trim().slice(0, 20);
      const key = name.toLowerCase();
      if (!name || seen.has(key)) return;
      seen.add(key);
      out.push(name);
    });
    return out.slice(0, 12);
  }

  function loadDataTagCatalog() {
    return normalizeDataTags(loadStoredArray('user_data_tags'));
  }

  function rememberDataTags(tags) {
    const merged = normalizeDataTags([...(loadDataTagCatalog()), ...(tags || [])]);
    localStorage.setItem('user_data_tags', JSON.stringify(merged));
    return merged;
  }

  function collectKnownDataTags() {
    return collectResourceDataTags();
  }

  function collectResourceDataTags() {
    const fromDs = (dataSources || []).flatMap((item) => item?.tags || []);
    const fromMcp = (mcpConfigs || []).flatMap((item) => item?.tags || []);
    const fromKb = (knowledgeBases || []).flatMap((item) => item?.tags || []);
    const fromApiKb = (apiKbConfigs || []).flatMap((item) => item?.tags || []);
    return normalizeDataTags([...fromDs, ...fromMcp, ...fromKb, ...fromApiKb]);
  }

  function fillTagFilter(selectId, sourceTags) {
    const select = document.getElementById(selectId);
    if (!select) return;
    const current = select.value;
    const tags = normalizeDataTags(sourceTags);
    select.innerHTML = '<option value="">全部标签</option>' + tags
      .map((tag) => `<option value="${escapeHtml(tag)}">${escapeHtml(tag)}</option>`)
      .join('');
    if (tags.some((tag) => tag === current)) select.value = current;
  }

  function dsTagsOf(ds) {
    return normalizeDataTags(ds?.tags);
  }

  let agentDraftTags = [];
  let dsDraftTags = [];
  let mcpDraftTags = [];
  let paintAgentTags = () => {};
  let paintDsTags = () => {};
  let paintMcpTags = () => {};

  function bindDataTagEditor(chipsId, inputId, suggestId, getTags, setTags) {
    const chips = document.getElementById(chipsId);
    const input = document.getElementById(inputId);
    const suggest = document.getElementById(suggestId);
    function paint() {
      const tags = getTags();
      if (chips) {
        chips.innerHTML = tags.map((tag) => (
          `<button type="button" class="data-tag" data-remove-tag="${escapeHtml(tag)}">${escapeHtml(tag)}<span aria-hidden="true">×</span></button>`
        )).join('');
      }
      const known = collectKnownDataTags().filter(
        (tag) => !tags.some((item) => item.toLowerCase() === tag.toLowerCase())
      );
      if (suggest) {
        suggest.innerHTML = known.length
          ? `<div class="data-tag-suggest">${known.slice(0, 10).map((tag) => (
            `<button type="button" class="data-tag-suggest-item" data-add-tag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`
          )).join('')}</div>`
          : '';
      }
    }
    function addTag(raw) {
      const next = normalizeDataTags([...(getTags()), raw]);
      setTags(next);
      paint();
    }
    chips?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-tag]');
      if (!btn) return;
      setTags(getTags().filter((tag) => tag !== btn.getAttribute('data-remove-tag')));
      paint();
    });
    suggest?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-add-tag]');
      if (!btn) return;
      addTag(btn.getAttribute('data-add-tag'));
    });
    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') {
        e.preventDefault();
        addTag(input.value);
        input.value = '';
      } else if (e.key === 'Backspace' && !input.value) {
        const tags = getTags();
        if (tags.length) {
          setTags(tags.slice(0, -1));
          paint();
        }
      }
    });
    input?.addEventListener('blur', () => {
      if (!input.value.trim()) return;
      addTag(input.value);
      input.value = '';
    });
    return paint;
  }

  function persistAgentData() {
    localStorage.setItem('user_agent_configs', JSON.stringify(agentConfigs || []));
    localStorage.setItem('active_agent_id', activeAgentId || '');
  }

  function getEnabledAgents() {
    return (agentConfigs || []).filter((item) => item && item.enabled !== false);
  }

  /** @deprecated exclusive “对话中” removed; prefer getEnabledAgents() */
  function getActiveAgent() {
    const enabled = getEnabledAgents();
    if (!enabled.length) return null;
    if (activeAgentId) {
      const hit = enabled.find((item) => item.id === activeAgentId);
      if (hit) return hit;
    }
    return enabled[0] || null;
  }

  function uniquePositiveIds(ids) {
    const seen = new Set();
    const out = [];
    (ids || []).forEach((raw) => {
      const id = Number(raw);
      if (!Number.isFinite(id) || id <= 0 || seen.has(id)) return;
      seen.add(id);
      out.push(id);
    });
    return out;
  }

  function uniqueStringIds(ids) {
    const seen = new Set();
    const out = [];
    (ids || []).forEach((raw) => {
      const id = String(raw || '').trim();
      if (!id || seen.has(id)) return;
      seen.add(id);
      out.push(id);
    });
    return out;
  }

  function defaultAgentToolPolicy() {
    return {
      enabled: true,
      maxRounds: 6,
      allowMcp: true,
      allowPipeline: true,
      allowSandbox: true,
    };
  }

  function normalizeAgent(item) {
    const policy = { ...defaultAgentToolPolicy(), ...(item?.toolPolicy || {}) };
    return {
      id: item?.id || ('agent_' + Date.now()),
      name: String(item?.name || '').trim(),
      description: String(item?.description || '').trim(),
      enabled: item?.enabled !== false,
      modelId: String(item?.modelId || '').trim(),
      skillIds: Array.isArray(item?.skillIds) ? item.skillIds.map(String) : [],
      knowledgeBaseIds: Array.isArray(item?.knowledgeBaseIds)
        ? item.knowledgeBaseIds.map(Number).filter((id) => Number.isFinite(id) && id > 0)
        : [],
      dataSourceIds: Array.isArray(item?.dataSourceIds)
        ? item.dataSourceIds.map(Number).filter((id) => Number.isFinite(id) && id > 0)
        : [],
      mcpServerIds: Array.isArray(item?.mcpServerIds) ? item.mcpServerIds.map(String) : [],
      tags: normalizeDataTags(item?.tags),
      toolPolicy: {
        enabled: policy.enabled !== false,
        maxRounds: Math.min(10, Math.max(1, Number(policy.maxRounds) || 6)),
        allowMcp: Boolean(policy.allowMcp),
        allowPipeline: Boolean(policy.allowPipeline),
        allowSandbox: policy.allowSandbox !== false,
      },
      createdAt: item?.createdAt || Date.now(),
    };
  }

  function getSkillsPayloadForAgents(agents) {
    const list = Array.isArray(agents) ? agents : (agents ? [agents] : []);
    if (!list.length) return getEnabledSkillsPayload();
    const idSet = new Set();
    list.forEach((agent) => {
      (agent?.skillIds || []).forEach((id) => idSet.add(String(id)));
    });
    // Agent 未勾选任何 Skill 时，回退到全局已启用 Skill，避免「Skill 开了但对话里完全没下发」。
    if (!idSet.size) return getEnabledSkillsPayload();
    return (skillConfigs || [])
      .filter((item) => item && item.enabled !== false && idSet.has(String(item.id)))
      .map((item) => ({
        id: item.id || '',
        name: String(item.name || '').trim(),
        description: String(item.description || '').trim(),
        prompt: String(item.prompt || '').trim(),
      }))
      .filter((item) => item.prompt || item.description);
  }

  function getSkillsPayloadForAgent(agent) {
    return getSkillsPayloadForAgents(agent ? [agent] : []);
  }

  function getToolConfigPayloadForAgents(agents) {
    const base = getToolConfigPayload();
    const list = Array.isArray(agents) ? agents : (agents ? [agents] : []);
    if (!list.length) return base;
    let enabled = false;
    let maxRounds = 1;
    let allowMcp = false;
    let allowPipeline = false;
    let allowSandbox = false;
    list.forEach((agent) => {
      const policy = agent?.toolPolicy || defaultAgentToolPolicy();
      if (policy.enabled !== false) enabled = true;
      maxRounds = Math.max(maxRounds, Math.min(10, Math.max(1, Number(policy.maxRounds) || 6)));
      if (policy.allowMcp) allowMcp = true;
      if (policy.allowPipeline) allowPipeline = true;
      if (policy.allowSandbox !== false) allowSandbox = true;
    });
    return {
      ...base,
      enabled,
      maxRounds: Math.min(10, Math.max(1, maxRounds || base.maxRounds || 6)),
      allowMcp,
      allowPipeline,
      allowSandbox,
    };
  }

  function getToolConfigPayloadForAgent(agent) {
    return getToolConfigPayloadForAgents(agent ? [agent] : []);
  }

  function getMcpServersPayloadForAgents(agents) {
    const enabled = (mcpConfigs || []).filter((item) => item && item.enabled !== false && item.mcpJson);
    const list = Array.isArray(agents) ? agents : (agents ? [agents] : []);
    if (!list.length) {
      return enabled.map((item) => ({ name: item.name, config: item.mcpJson }));
    }
    const allowAny = list.some((agent) => agent?.toolPolicy?.allowMcp);
    if (!allowAny) return [];
    const idSet = new Set();
    let includeAll = false;
    list.forEach((agent) => {
      if (!agent?.toolPolicy?.allowMcp) return;
      const ids = agent.mcpServerIds || [];
      if (!ids.length) {
        includeAll = true;
        return;
      }
      ids.forEach((id) => idSet.add(String(id)));
    });
    const picked = includeAll ? enabled : enabled.filter((item) => idSet.has(String(item.id)));
    return picked.map((item) => ({ name: item.name, config: item.mcpJson }));
  }

  function getMcpServersPayloadForAgent(agent) {
    return getMcpServersPayloadForAgents(agent ? [agent] : []);
  }

  function getPermittedChatKnowledgeBaseIds() {
    return knowledgeBases
      .filter((kb) => isKbEnabled('self', kb.id))
      .map((kb) => Number(kb.id))
      .filter((id) => Number.isFinite(id) && id > 0);
  }

  function getPermittedChatDataSourceIds() {
    return (dataSources || [])
      .map((ds) => Number(ds.id))
      .filter((id) => Number.isFinite(id) && id > 0);
  }

  function getModelById(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    return platformModels.find((item) => item.id === key) || null;
  }

  function getModelForAgent(agent) {
    return getModelById(agent?.modelId) || getActiveModel();
  }

  function listSelectableModels() {
    const seen = new Set();
    const groups = [
      { label: '路由策略', items: (platformModels || []).filter((item) => item.kind === 'route') },
      { label: '逻辑模型', items: (platformModels || []).filter((item) => item.kind === 'model') },
    ];
    return groups.map((group) => ({
      label: group.label,
      items: group.items.filter((item) => {
        if (!item?.id || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      }),
    })).filter((group) => group.items.length);
  }

  function resolveChatRuntime() {
    const agents = getEnabledAgents();
    const agent = agents.length ? {
      id: agents.map((item) => item.id).filter(Boolean).join(','),
      name: agents.map((item) => item.name).filter(Boolean).join('、'),
      tags: uniqueStringIds(agents.flatMap((item) => normalizeDataTags(item.tags))),
      knowledgeBaseIds: uniquePositiveIds(agents.flatMap((item) => item.knowledgeBaseIds || [])),
      dataSourceIds: uniquePositiveIds(agents.flatMap((item) => item.dataSourceIds || [])),
    } : null;
    // 多 Agent 并存时用平台当前模型；单个 Agent 仍优先其绑定模型
    const model = agents.length === 1
      ? getModelForAgent(agents[0])
      : getActiveModel();
    const permittedKb = new Set(getPermittedChatKnowledgeBaseIds());
    const permittedDs = new Set(getPermittedChatDataSourceIds());
    const chatKbIds = (agent
      ? (agent.knowledgeBaseIds || []).map(Number)
      : getSelectedChatKnowledgeBaseIds()
    ).filter((id) => Number.isFinite(id) && id > 0 && permittedKb.has(id));
    const chatDsIds = (agent
      ? (agent.dataSourceIds || []).map(Number)
      : getSelectedChatDataSourceIds()
    ).filter((id) => Number.isFinite(id) && id > 0 && permittedDs.has(id));
    const agentPayloads = agents.map((item) => {
      const skills = getSkillsPayloadForAgents([item]);
      const toolConfig = getToolConfigPayloadForAgents([item]);
      const mcpServers = getMcpServersPayloadForAgents([item]);
      return {
        id: item.id,
        name: item.name,
        description: item.description || '',
        tags: normalizeDataTags(item.tags),
        knowledgeBaseIds: uniquePositiveIds(item.knowledgeBaseIds || []).filter((id) => permittedKb.has(id)),
        dataSourceIds: uniquePositiveIds(item.dataSourceIds || []).filter((id) => permittedDs.has(id)),
        skills,
        toolConfig,
        mcpServers,
      };
    });
    return {
      agent,
      agents,
      agentPayloads,
      multiAgent: agentPayloads.length >= 1,
      model,
      chatKbIds,
      chatDsIds,
      skills: getSkillsPayloadForAgents(agents),
      toolConfig: getToolConfigPayloadForAgents(agents),
      sandboxConfig: getSandboxConfigPayload(),
      mcpServers: getMcpServersPayloadForAgents(agents),
    };
  }


  function renderToolSettingsPanel() {
    const list = document.getElementById('toolBuiltinList');
    const master = document.getElementById('toolEnabledMaster');
    const maxRounds = document.getElementById('toolMaxRounds');
    const showTraces = document.getElementById('toolShowTraces');
    const allowMcp = document.getElementById('toolAllowMcp');
    const allowPipeline = document.getElementById('toolAllowPipeline');
    const summary = document.getElementById('toolBuiltinSummary');
    if (master) master.checked = toolSettings.enabled !== false;
    if (maxRounds) maxRounds.value = String(toolSettings.maxRounds || 6);
    if (showTraces) showTraces.checked = toolSettings.showTraces !== false;
    if (allowMcp) allowMcp.checked = Boolean(toolSettings.allowMcp);
    if (allowPipeline) allowPipeline.checked = Boolean(toolSettings.allowPipeline);

    const enabledCount = BUILTIN_TOOLS.filter((tool) => toolSettings.tools?.[tool.id] !== false).length;
    if (summary) summary.textContent = `${enabledCount} / ${BUILTIN_TOOLS.length} 启用`;
    if (!list) return;

    const keyword = (document.getElementById('toolSearchInput')?.value || '').trim().toLowerCase();
    const sourceFilter = document.getElementById('toolSourceFilter')?.value || '';
    const filtered = BUILTIN_TOOLS.filter((tool) => {
      const hitSource = !sourceFilter || tool.source === sourceFilter;
      if (!hitSource) return false;
      if (!keyword) return true;
      const blob = `${tool.title} ${tool.name} ${tool.desc} ${tool.source}`.toLowerCase();
      return blob.includes(keyword);
    });

    if (!filtered.length) {
      list.innerHTML = '<div class="tool-empty">没有匹配的内置工具</div>';
      return;
    }

    const groups = [];
    const order = ['数据源', '知识库', '流水线'];
    const bySource = new Map();
    filtered.forEach((tool) => {
      if (!bySource.has(tool.source)) bySource.set(tool.source, []);
      bySource.get(tool.source).push(tool);
    });
    order.forEach((source) => {
      if (bySource.has(source)) groups.push([source, bySource.get(source)]);
    });
    bySource.forEach((tools, source) => {
      if (!order.includes(source)) groups.push([source, tools]);
    });

    list.innerHTML = groups.map(([source, tools]) => {
      const enabledInGroup = tools.filter((tool) => toolSettings.tools?.[tool.id] !== false).length;
      const groupKey = encodeURIComponent(source);
      const rows = tools.map((tool) => {
        const on = toolSettings.tools?.[tool.id] !== false;
        return `
          <label class="tool-row ${on ? 'is-on' : 'is-off'}">
            <div class="tool-row-main">
              <div class="tool-row-title">
                <strong>${escapeHtml(tool.title)}</strong>
                <code>${escapeHtml(tool.name)}</code>
              </div>
              <p class="tool-row-desc">${escapeHtml(tool.desc)}</p>
            </div>
            <span class="tool-row-switch" aria-hidden="true"></span>
            <input type="checkbox" data-tool-id="${escapeHtml(tool.id)}" ${on ? 'checked' : ''} aria-label="${escapeHtml(tool.title)}">
          </label>`;
      }).join('');
      return `
        <details class="tool-group" data-tool-group="${groupKey}" open>
          <summary class="tool-group-summary">
            <span class="tool-group-left">
              <span class="tool-group-name">${escapeHtml(source)}</span>
              <span class="tool-group-count">${enabledInGroup}/${tools.length}</span>
            </span>
            <span class="tool-group-actions">
              <button type="button" class="tool-group-btn" data-tool-group-action="enable" data-tool-group="${groupKey}">全开</button>
              <button type="button" class="tool-group-btn" data-tool-group-action="disable" data-tool-group="${groupKey}">全关</button>
            </span>
          </summary>
          <div class="tool-group-body">${rows}</div>
        </details>`;
    }).join('');
  }

  function setBuiltinToolsEnabled(predicate, enabled) {
    const next = { ...(toolSettings.tools || {}) };
    BUILTIN_TOOLS.forEach((tool) => {
      if (predicate(tool)) next[tool.id] = enabled;
    });
    toolSettings = { ...toolSettings, tools: next };
    persistToolSettings(toolSettings);
    renderToolSettingsPanel();
  }

  function readToolSettingsFromForm() {
    const tools = { ...(toolSettings.tools || {}) };
    document.querySelectorAll('#toolBuiltinList [data-tool-id]').forEach((input) => {
      tools[input.dataset.toolId] = input.checked;
    });
    const maxRounds = Number(document.getElementById('toolMaxRounds')?.value);
    return {
      enabled: Boolean(document.getElementById('toolEnabledMaster')?.checked),
      maxRounds: Number.isFinite(maxRounds) ? Math.min(10, Math.max(1, maxRounds)) : 6,
      showTraces: Boolean(document.getElementById('toolShowTraces')?.checked),
      allowMcp: Boolean(document.getElementById('toolAllowMcp')?.checked),
      allowPipeline: Boolean(document.getElementById('toolAllowPipeline')?.checked),
      tools,
    };
  }

  function saveToolSettingsFromForm() {
    toolSettings = readToolSettingsFromForm();
    persistToolSettings(toolSettings);
    renderToolSettingsPanel();
    showAppToast('Tool 设置已保存', 'ok');
  }

  function resetToolSettings() {
    toolSettings = defaultToolSettings();
    persistToolSettings(toolSettings);
    renderToolSettingsPanel();
    showAppToast('已恢复默认 Tool 设置', 'ok');
  }

  function initToolPanel() {
    renderToolSettingsPanel();
  }

  const welcomeHTML = messagesEl?.querySelector('.welcome-state')?.outerHTML || '';

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function debounce(fn, wait) {
    let timer = null;
    return function debounced(...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), wait);
    };
  }

  function autoResize() {
    if (!queryInput || !charCountEl) return;
    // Keep input height fixed; only refresh character count.
    queryInput.style.height = '';
    const len = queryInput.value.length;
    charCountEl.textContent = len + ' / 2000';
    charCountEl.className = 'char-count' + (len > 2000 ? ' over' : len > 1500 ? ' warn' : '');
  }

  function scrollToBottom() {
    if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function openSidebar() {
    sidebar?.classList.add('mobile-open');
    sidebarOverlay?.classList.add('visible');
  }

  function closeSidebar() {
    sidebar?.classList.remove('mobile-open');
    sidebarOverlay?.classList.remove('visible');
  }

  function persistModels() {
    models = [];
    window.models = models;
    localStorage.setItem('configured_models', JSON.stringify([]));
    localStorage.setItem('active_model_id', activeModelId || '');
  }

  function discardPersonalModels() {
    const personalIds = new Set((Array.isArray(models) ? models : []).map((m) => m.id).filter(Boolean));
    let stored = [];
    try {
      stored = JSON.parse(localStorage.getItem('configured_models') || '[]');
    } catch (_) {
      stored = [];
    }
    const hadStored = Array.isArray(stored) && stored.length > 0;
    models = [];
    window.models = models;
    if (personalIds.has(activeModelId)) activeModelId = null;
    if (personalIds.size || hadStored) persistModels();
  }

  discardPersonalModels();

  function updateCurrentModelLabel() {
    const enabledAgents = getEnabledAgents();
    const active = (enabledAgents.length === 1
      ? getModelForAgent(enabledAgents[0])
      : getActiveModel())
      || platformModels.find((m) => m.id === activeModelId)
      || platformModels[0]
      || null;
    if (currentModelLabel) currentModelLabel.textContent = active ? (active.displayName || active.name) : '未配置模型';
    syncChatAgentPickerButton();
  }

  function setActiveModel(id) {
    activeModelId = id;
    models.forEach((m) => { m.active = false; });
    platformModels.forEach((m) => { m.active = m.id === id; });
    persistModels();
    renderModelList();
    updateCurrentModelLabel();
    initOverview();
  }

  // ===== Conversation history =====
  function createConversationTitle(text) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '新建会话';
    return clean.length > 22 ? clean.slice(0, 22) + '…' : clean;
  }

  function persistConversationsNow() {
    conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    conversations = conversations.slice(0, MAX_CONVERSATIONS);
    const slim = conversations.map((item) => ({
      ...item,
      messages: (item.messages || []).map((msg) => ({
        role: msg.role,
        content: msg.content,
        createdAt: msg.createdAt,
        // Keep source metadata light to avoid localStorage thrash.
        sources: Array.isArray(msg.sources)
          ? msg.sources.map((s) => (typeof s === 'string' ? s : {
            document: s.document,
            knowledge_base_id: s.knowledge_base_id,
            knowledge_base_name: s.knowledge_base_name,
            chunk_id: s.chunk_id,
            score: s.score,
            page: s.page,
            sheet: s.sheet,
          }))
          : [],
      })),
    }));
    try {
      localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(slim));
    } catch (error) {
      let removableIndex = conversations.length - 1;
      while (removableIndex >= 0 && conversations.length > 1) {
        if (conversations[removableIndex].id === currentConversationId) {
          removableIndex -= 1;
          continue;
        }
        conversations.splice(removableIndex, 1);
        try {
          localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(conversations));
          break;
        } catch (_) {
          removableIndex = conversations.length - 1;
        }
      }
      console.warn('会话存储空间不足，已清理较早的会话记录。', error);
    }
    if (currentConversationId) {
      localStorage.setItem(CURRENT_CONVERSATION_KEY, currentConversationId);
    } else {
      localStorage.removeItem(CURRENT_CONVERSATION_KEY);
    }
  }

  function persistConversations(immediate = false) {
    if (immediate) {
      clearTimeout(persistConversationsTimer);
      persistConversationsTimer = null;
      persistConversationsNow();
      return;
    }
    clearTimeout(persistConversationsTimer);
    persistConversationsTimer = setTimeout(() => {
      persistConversationsTimer = null;
      persistConversationsNow();
    }, 400);
  }

  function getCurrentConversation() {
    return conversations.find((item) => item.id === currentConversationId) || null;
  }

  function ensureConversation(firstMessage) {
    let conversation = getCurrentConversation();
    if (conversation) return conversation;

    const now = Date.now();
    conversation = {
      id: 'conversation_' + now + '_' + Math.random().toString(36).slice(2, 8),
      title: createConversationTitle(firstMessage),
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    conversations.unshift(conversation);
    currentConversationId = conversation.id;
    persistConversations();
    return conversation;
  }

  function saveConversationMessage(role, content, sources, toolTraces = null, thinking = '') {
    const conversation = ensureConversation(role === 'user' ? content : '');
    appendMessageToConversation(conversation.id, role, content, sources, toolTraces, thinking);
    if (reportTitle && conversation.id === currentConversationId) {
      reportTitle.textContent = conversation.title;
    }
  }

  function appendMessageToConversation(conversationId, role, content, sources, toolTraces = null, thinking = '') {
    const conversation = conversations.find((item) => item.id === conversationId);
    if (!conversation) return null;
    if (conversation.messages.length === 0 && role === 'user') {
      conversation.title = createConversationTitle(content);
    }
    conversation.messages.push({
      role,
      content: String(content || ''),
      sources: Array.isArray(sources) ? sources : [],
      toolTraces: Array.isArray(toolTraces) ? toolTraces : [],
      thinking: String(thinking || ''),
      createdAt: Date.now(),
    });
    conversation.messages = conversation.messages.slice(-MAX_MESSAGES_PER_CONVERSATION);
    conversation.updatedAt = Date.now();
    persistConversations();
    renderConversationList();
    return conversation;
  }

  const pendingChatByConversation = new Map();

  function markConversationPending(conversationId, pending, controller = null) {
    if (!conversationId) return;
    if (pending) {
      pendingChatByConversation.set(conversationId, {
        startedAt: Date.now(),
        controller: controller || null,
      });
    } else {
      pendingChatByConversation.delete(conversationId);
    }
  }

  function isConversationPending(conversationId) {
    return Boolean(conversationId && pendingChatByConversation.has(conversationId));
  }

  function getPendingChat(conversationId) {
    return conversationId ? pendingChatByConversation.get(conversationId) : null;
  }

  function abortChat(conversationId = currentConversationId) {
    const pending = getPendingChat(conversationId);
    if (!pending?.controller) {
      showAppToast('当前没有进行中的生成', 'warn');
      return false;
    }
    try {
      pending.controller.abort();
    } catch (_) { /* ignore */ }
    return true;
  }

  function syncSendingStateForCurrentConversation() {
    setSendingState(isConversationPending(currentConversationId));
  }

  function setSendingState(sending) {
    if (!sendBtn) return;
    // 生成中可点「中止」，不再 disabled
    sendBtn.disabled = false;
    sendBtn.classList.toggle('is-sending', sending);
    sendBtn.setAttribute('aria-busy', sending ? 'true' : 'false');
    sendBtn.title = sending ? '中止生成' : '发送';
    sendBtn.setAttribute('aria-label', sending ? '中止生成' : '发送');
    const hint = document.querySelector('.input-hint');
    if (hint) {
      hint.textContent = sending
        ? '生成中，点击右侧方块按钮可中止'
        : 'Enter 发送，Shift+Enter 换行';
    }
  }

  function stopKbPolling() {
    if (kbPollTimer) {
      clearTimeout(kbPollTimer);
      kbPollTimer = null;
    }
    kbPollInFlight = false;
  }

  function scheduleKbPolling() {
    stopKbPolling();
    kbPollTimer = setTimeout(async () => {
      kbPollTimer = null;
      if (kbPollInFlight) {
        scheduleKbPolling();
        return;
      }
      kbPollInFlight = true;
      try {
        await loadDocuments({ fromPoll: true });
        if (activeKbTab === 'chunks') await loadChunks();
      } finally {
        kbPollInFlight = false;
      }
    }, 2500);
  }

  function formatConversationTime(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const today = new Date();
    const sameDay = date.toDateString() === today.toDateString();
    return sameDay
      ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
  }

  function renderConversationList() {
    if (!reportList) return;
    if (!conversations.length) {
      reportList.innerHTML = '<div class="conversation-empty">暂无历史会话</div>';
      return;
    }
    const items = conversations
      .slice()
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map((item) => `
        <div class="conv-item ${item.id === currentConversationId ? 'active' : ''}${isConversationPending(item.id) ? ' is-pending' : ''}" data-conversation-id="${escapeHtml(item.id)}">
          <span class="conv-icon">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          </span>
          <span class="conv-content">
            <span class="conv-title">${escapeHtml(item.title || '新建会话')}${isConversationPending(item.id) ? '<span class="conv-pending-dot" title="正在生成"></span>' : ''}</span>
            <span class="conv-time">${isConversationPending(item.id) ? '生成中…' : formatConversationTime(item.updatedAt)}</span>
          </span>
          <button class="conv-delete" data-action="delete-conversation" title="删除会话">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="m19 6-1 14H6L5 6"/></svg>
          </button>
        </div>`)
      .join('');
    reportList.innerHTML = `
      <div class="conversation-list-header">
        <span>最近会话</span><span>${conversations.length}/${MAX_CONVERSATIONS}</span>
      </div>
      ${items}`;
  }

  function loadConversation(id) {
    const conversation = conversations.find((item) => item.id === id);
    if (!conversation) return;
    currentConversationId = conversation.id;
    currentSources = [];
    messagesEl.innerHTML = '';
    if (!conversation.messages?.length) {
      messagesEl.innerHTML = welcomeHTML;
    } else {
      conversation.messages.forEach((message) => {
        renderMessage(
          message.role,
          message.content,
          message.sources || [],
          false,
          message.toolTraces || [],
          {
            animate: false,
            skipScroll: true,
            thinking: message.thinking || '',
            expandThinking: false,
          }
        );
      });
      scrollToBottom();
    }
    if (reportTitle) reportTitle.textContent = conversation.title || '新建会话';
    localStorage.setItem(CURRENT_CONVERSATION_KEY, currentConversationId);
    renderConversationList();
    if (isConversationPending(currentConversationId)) {
      renderLoading(currentConversationId);
    }
    syncSendingStateForCurrentConversation();
    closeSidebar();
  }

  function startNewConversation() {
    currentConversationId = null;
    currentSources = [];
    localStorage.removeItem(CURRENT_CONVERSATION_KEY);
    messagesEl.innerHTML = welcomeHTML;
    if (reportTitle) reportTitle.textContent = '新建会话';
    renderConversationList();
    syncSendingStateForCurrentConversation();
  }

  function deleteConversation(id) {
    const conversation = conversations.find((item) => item.id === id);
    if (!conversation) return;
    if (!confirm('确定删除会话「' + (conversation.title || '新建会话') + '」？')) return;
    conversations = conversations.filter((item) => item.id !== id);
    if (currentConversationId === id) {
      currentConversationId = null;
      messagesEl.innerHTML = welcomeHTML;
      if (reportTitle) reportTitle.textContent = '新建会话';
    }
    persistConversations(true);
    renderConversationList();
  }

  // ===== Messages =====
  function splitThinkingContent(content) {
    let cleaned = String(content == null ? '' : content);
    const chunks = [];
    const patterns = [
      /<think>([\s\S]*?)<\/think>/gi,
      /<thinking>([\s\S]*?)<\/thinking>/gi,
      /```thinking\s*([\s\S]*?)```/gi,
    ];
    patterns.forEach((pattern) => {
      cleaned = cleaned.replace(pattern, (_, body) => {
        const text = String(body || '').trim();
        if (text) chunks.push(text);
        return '';
      });
    });
    return {
      answer: cleaned.replace(/\n{3,}/g, '\n\n').trim(),
      thinking: chunks.join('\n\n').trim(),
    };
  }

  function formatToolTraceBody(trace) {
    if (!trace) return '';
    if (!trace.ok) return trace.error || '失败';
    if (trace.result?.sql) {
      return `SQL: ${trace.result.sql}\n行数: ${trace.result.row_count ?? 0}`;
    }
    try {
      return JSON.stringify(trace.result || {}, null, 2).slice(0, 1200);
    } catch (_) {
      return String(trace.result || '');
    }
  }

  function buildThinkingPanel({ thinking = '', toolTraces = [], flow = [], totalDurationMs = 0, expanded = false, multiAgent = null } = {}) {
    const traces = Array.isArray(toolTraces) ? toolTraces : [];
    const stages = Array.isArray(flow) ? flow : [];
    const thinkingText = String(thinking || '').trim();
    const ma = multiAgent && typeof multiAgent === 'object' ? multiAgent : null;
    if (!thinkingText && !traces.length && !stages.length && !ma) return null;

    const failCount = traces.filter((item) => item && item.ok === false).length;
    const bits = [];
    if (ma) bits.push('Multi-Agent');
    if (thinkingText) bits.push('推理');
    if (stages.length) bits.push(`${stages.length} 个阶段`);
    if (traces.length) bits.push(`${traces.length} 个工具`);
    if (failCount > 0) bits.push(`${failCount} 失败`);
    if (totalDurationMs > 0) bits.push(formatDurationMs(totalDurationMs));

    const panel = document.createElement('details');
    panel.className = 'thinking-panel';
    panel.open = Boolean(expanded);

    const summary = document.createElement('summary');
    summary.className = 'thinking-panel__summary';
    summary.innerHTML = `
      <span class="thinking-panel__icon" aria-hidden="true"></span>
      <span class="thinking-panel__title">${ma ? 'Multi-Agent 编排' : '思考过程'}</span>
      <span class="thinking-panel__meta">${escapeHtml(bits.join(' · ') || '点击展开')}</span>
      <span class="thinking-panel__hint">${expanded ? '收起' : '点击展开'}</span>`;
    panel.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'thinking-panel__body';

    if (ma) {
      const plan = ma.plan || {};
      const workers = Array.isArray(ma.workerResults) ? ma.workerResults : [];
      const qa = ma.qa || {};
      const maBlock = document.createElement('div');
      maBlock.className = 'thinking-block';
      const taskLines = (plan.tasks || []).map((t) => {
        const deps = (t.depends_on || []).length ? ` ← ${ (t.depends_on || []).join(',') }` : '';
        return `- ${escapeHtml(t.id || '')} · ${escapeHtml(t.agent_name || t.agentName || '')}${escapeHtml(deps)}：${escapeHtml(t.goal || '')}`;
      }).join('<br>');
      const workerLines = workers.map((w) => {
        const st = w.status === 'ok' ? '✓' : '✗';
        return `- ${st} ${escapeHtml(w.agentName || '')}（${escapeHtml(w.taskId || '')}，${formatDurationMs(w.durationMs || 0)}）`;
      }).join('<br>');
      const qaLine = qa.skipped
        ? '质检：已跳过'
        : (`质检：${qa.pass ? '通过' : '未通过'}${Array.isArray(qa.issues) && qa.issues.length ? ' · ' + escapeHtml(qa.issues.join('；')) : ''}`);
      maBlock.innerHTML = `
        <div class="thinking-block__label">编排计划（${escapeHtml(plan.mode || 'mixed')}）</div>
        <div class="thinking-ma-plan">${taskLines || '无任务'}</div>
        <div class="thinking-block__label" style="margin-top:8px">子 Agent 执行</div>
        <div class="thinking-ma-workers">${workerLines || '无结果'}</div>
        <div class="thinking-block__label" style="margin-top:8px">${qaLine}</div>`;
      body.appendChild(maBlock);
    }

    if (stages.length) {
      const flowBlock = document.createElement('div');
      flowBlock.className = 'thinking-flow';
      flowBlock.innerHTML = '<div class="thinking-block__label">执行阶段</div>' + renderChatTraceFlow(stages, totalDurationMs || stages.reduce((s, x) => s + (Number(x.duration_ms) || 0), 0));
      body.appendChild(flowBlock);
    }

    if (thinkingText) {
      const thinkBlock = document.createElement('div');
      thinkBlock.className = 'thinking-block';
      thinkBlock.innerHTML = '<div class="thinking-block__label">模型推理</div>';
      const pre = document.createElement('pre');
      pre.textContent = thinkingText;
      thinkBlock.appendChild(pre);
      body.appendChild(thinkBlock);
    }

    if (traces.length) {
      const tools = document.createElement('div');
      tools.className = 'message-tools';
      tools.innerHTML = '<div class="tools-label">工具 / 命令</div>' + traces.map((trace) => {
        const agentTag = trace.agentName ? `[${trace.agentName}] ` : '';
        const args = trace.arguments ? JSON.stringify(trace.arguments) : '';
        const bodyText = formatToolTraceBody(trace);
        return `<div class="tool-trace ${trace.ok ? 'ok' : 'error'}"><div class="tool-trace__head">${escapeHtml(agentTag + (trace.tool || 'tool'))}</div><div class="tool-trace__args">${escapeHtml(args)}</div><div class="tool-trace__body">${escapeHtml(bodyText)}</div></div>`;
      }).join('');
      body.appendChild(tools);
    }

    panel.appendChild(body);
    panel.addEventListener('toggle', () => {
      const hint = summary.querySelector('.thinking-panel__hint');
      if (hint) hint.textContent = panel.open ? '收起' : '点击展开';
    });
    return panel;
  }

  function renderMessage(role, content, sources, shouldPersist = true, toolTraces = null, options = {}) {
    const {
      animate = true,
      skipScroll = false,
      thinking = '',
      expandThinking = false,
      flow = null,
      totalDurationMs = 0,
      multiAgent = null,
    } = options;
    const welcome = document.getElementById('welcomeState');
    if (welcome) welcome.remove();

    const split = role === 'assistant' ? splitThinkingContent(content) : { answer: content, thinking: '' };
    const thinkingText = String(thinking || split.thinking || '').trim();
    const answerText = role === 'assistant' ? (split.answer || String(content || '')) : String(content || '');
    const traces = Array.isArray(toolTraces) ? toolTraces : [];
    const stages = Array.isArray(flow) ? flow : [];

    const wrapper = document.createElement('div');
    wrapper.className = 'message' + (role === 'user' ? ' user-message' : '') + (animate ? '' : ' no-anim');

    const avatar = document.createElement('div');
    avatar.className = 'message-avatar ' + (role === 'user' ? 'user-avatar' : 'bot-avatar');
    avatar.innerHTML = role === 'user'
      ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>';

    const msgContent = document.createElement('div');
    msgContent.className = 'message-content';

    if (role === 'assistant' && toolSettings.showTraces !== false) {
      const thinkingPanel = buildThinkingPanel({
        thinking: thinkingText,
        toolTraces: traces,
        flow: stages,
        totalDurationMs,
        expanded: expandThinking,
        multiAgent,
      });
      if (thinkingPanel) msgContent.appendChild(thinkingPanel);
    }

    const bubble = document.createElement('span');
    bubble.className = 'bubble';
    const textEl = document.createElement('p');
    textEl.textContent = answerText;
    bubble.appendChild(textEl);

    if (sources && sources.length) {
      const src = document.createElement('div');
      src.className = 'message-sources';
      src.innerHTML = '<div class="sources-label">引用来源</div>' +
        sources.map((s) => {
          if (typeof s === 'string') return `<span class="source-chip">${escapeHtml(s)}</span>`;
          const location = s.page ? ` · 第${s.page} 页` : (s.sheet ? ` · ${s.sheet}` : '');
          const score = Number.isFinite(Number(s.score)) ? ` · ${Number(s.score).toFixed(3)}` : '';
          const kbLabel = s.knowledge_base_name ? `${s.knowledge_base_name} · ` : '';
          return `<button class="source-chip" data-source-kb="${escapeHtml(s.knowledge_base_id || '')}" data-source-chunk="${escapeHtml(s.chunk_id || '')}">${escapeHtml(kbLabel + (s.document || '文档'))}${escapeHtml(location + score)}</button>`;
        }).join('');
      bubble.appendChild(src);
    }

    msgContent.appendChild(bubble);
    wrapper.appendChild(avatar);
    wrapper.appendChild(msgContent);
    messagesEl.appendChild(wrapper);
    if (!skipScroll) scrollToBottom();
    if (shouldPersist) {
      saveConversationMessage(role, answerText, sources, traces, thinkingText);
    }
    return wrapper;
  }

  let loadingTimer = null;
  let loadingProgressState = { stages: [], startedAt: 0, running: null };

  function renderLoadingProgressList() {
    const list = document.getElementById('loadingProgressList');
    if (!list) return;
    const { stages, running, startedAt } = loadingProgressState;
    const now = Date.now();
    const rows = [];
    stages.forEach((stage, idx) => {
      const ok = (stage.status || 'ok') === 'ok';
      rows.push(`<div class="loading-progress-item is-done ${ok ? 'is-ok' : 'is-err'}">
        <span class="loading-progress-idx">${idx + 1}</span>
        <span class="loading-progress-name">${escapeHtml(stage.name || stage.id || '步骤')}</span>
        <span class="loading-progress-meta">${escapeHtml(formatDurationMs(stage.duration_ms || 0))}${ok ? '' : ' · 失败'}</span>
      </div>`);
    });
    if (running) {
      const elapsed = Math.max(0, now - (running.startedAt || startedAt || now));
      rows.push(`<div class="loading-progress-item is-running">
        <span class="loading-progress-idx"><span class="spin" aria-hidden="true"></span></span>
        <span class="loading-progress-name">${escapeHtml(running.name || running.id || '处理中')}</span>
        <span class="loading-progress-meta">进行中 · ${escapeHtml(formatDurationMs(elapsed))}</span>
      </div>`);
    }
    list.innerHTML = rows.length
      ? rows.join('')
      : '<div class="loading-progress-item is-pending"><span class="loading-progress-name">等待开始…</span></div>';
  }

  function applyChatProgressEvent(payload) {
    if (!payload || payload.type !== 'stage') return;
    if (payload.action === 'start') {
      loadingProgressState.running = {
        id: payload.id,
        name: payload.name || payload.id,
        startedAt: Date.now(),
      };
    } else if (payload.action === 'end') {
      loadingProgressState.stages.push({
        id: payload.id,
        name: payload.name || payload.id,
        duration_ms: payload.duration_ms || 0,
        status: payload.status || 'ok',
        error: payload.error || '',
      });
      if (loadingProgressState.running?.id === payload.id) {
        loadingProgressState.running = null;
      }
    }
    renderLoadingProgressList();
  }

  async function readChatSse(response, { onProgress } = {}) {
    if (!response.body || !response.body.getReader) {
      const data = await response.json().catch(() => ({}));
      return { type: response.ok ? 'done' : 'error', ...data, statusCode: response.status };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalEvent = null;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        const dataLines = chunk
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .filter(Boolean);
        if (!dataLines.length) continue;
        let payload = null;
        try {
          payload = JSON.parse(dataLines.join('\n'));
        } catch (_) {
          continue;
        }
        if (!payload || typeof payload !== 'object') continue;
        if (payload.type === 'progress') {
          if (typeof onProgress === 'function') onProgress(payload.stage || payload);
        } else if (payload.type === 'done' || payload.type === 'error') {
          finalEvent = payload;
        }
      }
    }
    if (!finalEvent) {
      throw new Error('流式响应未返回最终结果');
    }
    return finalEvent;
  }

  function renderLoading(conversationId = currentConversationId) {
    document.getElementById('loadingIndicator')?.remove();
    if (loadingTimer) {
      window.clearInterval(loadingTimer);
      loadingTimer = null;
    }
    loadingProgressState = { stages: [], startedAt: Date.now(), running: null };
    const wrapper = document.createElement('div');
    wrapper.className = 'loading-message';
    wrapper.id = 'loadingIndicator';
    if (conversationId) wrapper.dataset.conversationId = conversationId;
    const startedAt = loadingProgressState.startedAt;
    wrapper.innerHTML = `
      <div class="message-avatar bot-avatar">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg>
      </div>
      <div class="loading-bubble">
        <div class="loading-bubble-title"><span class="spin" aria-hidden="true"></span>正在生成回复</div>
        <p class="loading-bubble-desc" id="loadingBubbleDesc">模型处理中，请稍候…可随时中止</p>
        <div class="loading-progress-list" id="loadingProgressList"></div>
        <button type="button" class="loading-abort-btn" id="loadingAbortBtn">中止</button>
      </div>`;
    messagesEl.appendChild(wrapper);
    renderLoadingProgressList();
    document.getElementById('loadingAbortBtn')?.addEventListener('click', () => {
      abortChat(conversationId);
    });
    scrollToBottom();
    loadingTimer = window.setInterval(() => {
      const desc = document.getElementById('loadingBubbleDesc');
      if (!desc || !document.getElementById('loadingIndicator')) {
        if (loadingTimer) {
          window.clearInterval(loadingTimer);
          loadingTimer = null;
        }
        return;
      }
      const sec = Math.floor((Date.now() - startedAt) / 1000);
      const runningName = loadingProgressState.running?.name;
      if (runningName) {
        desc.textContent = `当前：${runningName} · 已等待 ${sec} 秒`;
      } else if (sec < 8) {
        desc.textContent = '模型处理中，请稍候…可随时中止';
      } else if (sec < 30) {
        desc.textContent = `已等待 ${sec} 秒，可能正在调用数据接口…可随时中止`;
      } else {
        desc.textContent = `已等待 ${sec} 秒：接口翻页拉数可能较慢，可点「中止」取消`;
      }
      renderLoadingProgressList();
    }, 1000);
  }

  function removeLoading(conversationId = null) {
    const el = document.getElementById('loadingIndicator');
    if (!el) {
      if (loadingTimer) {
        window.clearInterval(loadingTimer);
        loadingTimer = null;
      }
      return;
    }
    if (conversationId && el.dataset.conversationId && el.dataset.conversationId !== conversationId) {
      return;
    }
    if (loadingTimer) {
      window.clearInterval(loadingTimer);
      loadingTimer = null;
    }
    el.remove();
  }

  const CHAT_NOTICE_ICONS = {
    info: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
    warn: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    error: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    danger: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>',
  };

  let chatNoticeActionHandler = null;
  let chatNoticeDismissHandler = null;

  function closeChatNotice(result = false) {
    const modal = document.getElementById('chatNoticeModal');
    if (modal) modal.classList.remove('open');
    const dismiss = chatNoticeDismissHandler;
    chatNoticeActionHandler = null;
    chatNoticeDismissHandler = null;
    if (typeof dismiss === 'function') dismiss(result);
  }

  function showChatNotice(options = {}) {
    const {
      title = '提示',
      subtitle = '',
      message = '',
      metaHtml = '',
      type = 'info',
      actionLabel = '',
      onAction = null,
      onDismiss = null,
      cancelLabel = '知道了',
      danger = false,
    } = options;
    const modal = document.getElementById('chatNoticeModal');
    const dialog = modal?.querySelector('.chat-notice-dialog');
    const iconEl = document.getElementById('chatNoticeIcon');
    const titleEl = document.getElementById('chatNoticeTitle');
    const subtitleEl = document.getElementById('chatNoticeSubtitle');
    const messageEl = document.getElementById('chatNoticeMessage');
    const metaEl = document.getElementById('chatNoticeMeta');
    const actionBtn = document.getElementById('chatNoticeAction');
    const cancelBtn = document.getElementById('chatNoticeCancel');
    if (!modal || !messageEl) {
      showAppToast(message || title, type === 'error' || danger ? 'error' : 'ok');
      return;
    }
    if (titleEl) titleEl.textContent = title;
    if (subtitleEl) {
      subtitleEl.textContent = subtitle || '';
      subtitleEl.hidden = !subtitle;
    }
    messageEl.textContent = message;
    if (metaEl) {
      if (metaHtml) {
        metaEl.hidden = false;
        metaEl.innerHTML = metaHtml;
      } else {
        metaEl.hidden = true;
        metaEl.innerHTML = '';
      }
    }
    if (dialog) dialog.classList.toggle('is-danger', Boolean(danger));
    if (iconEl) {
      const iconType = danger ? 'danger' : (type === 'warn' || type === 'error' ? type : 'info');
      iconEl.className = 'chat-notice-icon' + (iconType === 'info' ? '' : ' ' + (iconType === 'danger' ? 'error' : iconType));
      iconEl.innerHTML = CHAT_NOTICE_ICONS[iconType] || CHAT_NOTICE_ICONS.info;
    }
    if (cancelBtn) cancelBtn.textContent = cancelLabel;
    chatNoticeActionHandler = typeof onAction === 'function' ? onAction : null;
    chatNoticeDismissHandler = typeof onDismiss === 'function' ? onDismiss : null;
    if (actionBtn) {
      const hasAction = Boolean(actionLabel && chatNoticeActionHandler);
      actionBtn.hidden = !hasAction;
      actionBtn.textContent = actionLabel || '确认';
      actionBtn.className = danger ? 'btn-danger' : 'btn-primary';
    }
    modal.classList.add('open');
  }

  function confirmAppDialog(options = {}) {
    return new Promise((resolve) => {
      showChatNotice({
        type: options.type || 'warn',
        danger: options.danger !== false,
        title: options.title || '确认删除',
        subtitle: options.subtitle || '此操作不可撤销',
        message: options.message || '确定继续吗？',
        metaHtml: options.metaHtml || '',
        cancelLabel: options.cancelLabel || '取消',
        actionLabel: options.actionLabel || '删除',
        onAction: () => {},
        onDismiss: (confirmed) => resolve(Boolean(confirmed)),
      });
    });
  }

  function getActiveModel() {
    return platformModels.find((m) => m.id === activeModelId) || null;
  }

  function isGatewayModel(model) {
    return Boolean(model && (model.useGateway || model.provider === 'gateway'));
  }

  function buildModelPayload(model) {
    if (!model) return null;
    const gateway = isGatewayModel(model);
    return {
      provider: gateway ? 'gateway' : model.provider,
      providerName: model.providerName || (gateway ? '平台 Gateway' : ''),
      name: model.name,
      displayName: model.displayName || model.name,
      apiKey: gateway ? '' : (model.apiKey || ''),
      baseUrl: gateway ? '' : (model.baseUrl || ''),
      useGateway: gateway,
    };
  }

  function collectChatHistory() {
    const conversation = getCurrentConversation();
    if (conversation?.messages?.length) {
      return conversation.messages
        .filter((item) => item.role === 'user' || item.role === 'assistant')
        .slice(-12)
        .map((item) => ({ role: item.role, content: item.content || '' }));
    }
    const history = [];
    messagesEl?.querySelectorAll('.message').forEach((msg) => {
      const text = msg.querySelector('.bubble p')?.textContent || '';
      if (!text) return;
      history.push({
        role: msg.classList.contains('user-message') ? 'user' : 'assistant',
        content: text,
      });
    });
    return history.slice(-12);
  }

  async function sendMessage() {
    if (isConversationPending(currentConversationId)) {
      abortChat(currentConversationId);
      return;
    }
    const text = queryInput.value.trim();
    if (!text) return;
    if (text.length > 2000) {
      showChatNotice({
        title: '内容过长',
        subtitle: '请精简后再发送',
        message: '单次输入请控制在 2000 字以内，当前已超出限制。',
        type: 'warn',
      });
      return;
    }

    const runtime = resolveChatRuntime();
    const active = runtime.model;
    if (!active) {
      showChatNotice({
        title: '尚未选择模型',
        subtitle: '发送前需要完成配置',
        message: runtime.agents?.length
          ? '请先为 Agent 选择基座模型，或在「模型配置」中选择平台模型并设为当前。'
          : '请先在「模型配置」中选择平台模型，并点击「设为当前」。',
        type: 'warn',
        actionLabel: '去配置模型',
        onAction: () => openSettings('model'),
      });
      return;
    }
    if (!isGatewayModel(active) && !active.apiKey) {
      showChatNotice({
        title: '缺少 API Key',
        subtitle: '当前模型未完成鉴权配置',
        message: `模型「${active.displayName || active.name}」不可用。请在「模型配置」中选择管理员已配置的平台模型。`,
        type: 'warn',
        actionLabel: '去配置模型',
        onAction: () => openSettings('model'),
      });
      return;
    }

    const history = collectChatHistory();
    const chatKbIds = runtime.chatKbIds;
    const chatDsIds = runtime.chatDsIds;
    queryInput.value = '';
    autoResize();
    renderMessage('user', text, null);
    const requestConversationId = currentConversationId;
    if (!requestConversationId) {
      showAppToast('会话创建失败，请重试', 'error');
      return;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    markConversationPending(requestConversationId, true, controller);
    setSendingState(true);
    renderLoading(requestConversationId);
    try {
      const res = await apiFetch('/api/chat?stream=1', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        signal: controller?.signal,
        body: JSON.stringify({
          message: text,
          model: buildModelPayload(active),
          history,
          knowledgeBaseIds: chatKbIds,
          knowledgeBases: chatKbIds.map((id) => {
            const creds = getKnowledgeBaseCredentials(id);
            return {
              id,
              embeddingApiKey: resolveEmbeddingApiKey(id),
              chromaApiKey: creds.chromaApiKey || '',
            };
          }),
          dataSourceIds: chatDsIds,
          toolConfig: runtime.toolConfig,
          sandboxConfig: runtime.sandboxConfig,
          skills: runtime.skills,
          mcpServers: runtime.mcpServers,
          agentId: runtime.agent?.id || '',
          agentName: runtime.agent?.name || '',
          agentTags: runtime.agent?.tags || [],
          multiAgent: Boolean(runtime.multiAgent),
          // Always send Agent list when any Agent is enabled — AgentGraph requires workers[].
          agents: (runtime.agentPayloads || []),
          conversationId: requestConversationId,
        }),
      });
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      let j = {};
      if (contentType.includes('text/event-stream')) {
        j = await readChatSse(res, {
          onProgress: (evt) => applyChatProgressEvent(evt),
        });
      } else {
        j = await res.json().catch(() => ({}));
        if (!res.ok) j = { type: 'error', statusCode: res.status, ...j };
        else j = { type: 'done', statusCode: res.status, ...j };
      }
      const failed = j.type === 'error' || (Number(j.statusCode) || 0) >= 400;
      const answer = failed
        ? (j.answer || j.error || ('请求失败（HTTP ' + (j.statusCode || res.status) + '）'))
        : (j.answer || '未返回结果');
      const sources = failed ? [] : (j.sources || []);
      const traces = j.toolTraces || [];
      const flow = Array.isArray(j.flow) ? j.flow : loadingProgressState.stages.slice();
      const totalDurationMs = Number(j.totalDurationMs) || 0;
      const multiAgent = j.multiAgent || null;
      const split = splitThinkingContent(answer);
      const thinkingText = split.thinking || '';
      const answerText = split.answer || answer;

      appendMessageToConversation(
        requestConversationId,
        'assistant',
        answerText,
        sources,
        traces,
        thinkingText
      );

      const viewingRequest = currentConversationId === requestConversationId;
      if (viewingRequest) {
        removeLoading(requestConversationId);
        currentSources = sources;
        renderMessage('assistant', answerText, sources, false, traces, {
          expandThinking: Boolean(multiAgent),
          thinking: thinkingText,
          flow,
          totalDurationMs,
          multiAgent,
        });
      } else {
        const conv = conversations.find((item) => item.id === requestConversationId);
        showAppToast(`会话「${conv?.title || '未命名'}」已收到回复`, 'ok');
      }
    } catch (e) {
      const aborted = e?.name === 'AbortError'
        || (typeof DOMException !== 'undefined' && e instanceof DOMException && e.name === 'AbortError')
        || /aborted|abort/i.test(String(e?.message || ''));
      const failText = aborted
        ? '已中止生成。你可以修改问题后重新发送。'
        : ('请求失败：' + (e.message || e));
      appendMessageToConversation(requestConversationId, 'assistant', failText, [], [], '');
      if (currentConversationId === requestConversationId) {
        removeLoading(requestConversationId);
        renderMessage('assistant', failText, [], false);
      }
      if (aborted) showAppToast('已中止生成', 'ok');
    } finally {
      markConversationPending(requestConversationId, false);
      syncSendingStateForCurrentConversation();
      if (currentConversationId === requestConversationId) {
        queryInput.focus();
      }
    }
  }

  function exportReport() {
    const msgs = messagesEl.querySelectorAll('.message');
    if (!msgs.length) {
      alert('没有可导出的对话内容');
      return;
    }
    let md = '# AI平台\n\n> 生成时间：' + new Date().toLocaleString('zh-CN') + '\n\n---\n\n';
    msgs.forEach((msg) => {
      const isUser = msg.classList.contains('user-message');
      const text = msg.querySelector('.bubble p')?.textContent || '';
      md += '### ' + (isUser ? '用户' : 'AI平台') + '\n\n' + text + '\n\n';
    });
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'report_' + Date.now() + '.md';
    a.click();
    URL.revokeObjectURL(url);
  }

  // ===== Settings =====
  const DISABLED_SETTINGS_PANELS = new Set(['api', 'dataprocess', 'dataoutput', 'permission', 'users']);

  function switchToPanel(panelId) {
    if (DISABLED_SETTINGS_PANELS.has(panelId)) {
      showAppToast('该功能已停用', 'warn');
      panelId = 'model';
    }
    if (panelId === 'users') {
      openPermissionUsersTab();
      return;
    }
    if (!settingsModal) return;
    if (['agent', 'mcp', 'skill', 'tool'].includes(panelId) && !hasCapability(panelId)) {
      showAppToast('当前账号无权访问该管理模块', 'warn');
      return;
    }
    if (panelId === 'authz' && !isPlatformAdmin()) {
      showAppToast('仅管理员可进入授权管理', 'warn');
      panelId = 'model';
    }
    if (panelId === 'gateway' && !isPlatformAdmin()) {
      showAppToast('仅管理员可配置逻辑模型与 Gateway 策略', 'warn');
      panelId = 'model';
    }
    const navItems = settingsModal.querySelectorAll('.modal-nav-item');
    const panels = document.querySelectorAll('.modal-panel');
    navItems.forEach((item) => item.classList.toggle('active', item.dataset.panel === panelId));
    panels.forEach((panel) => {
      const id = panel.id.replace('panel-', '');
      panel.classList.toggle('active', id === panelId);
    });
    if (modalTitleEl) modalTitleEl.textContent = NAV_TITLES[panelId] || '设置';
    try {
      window.dispatchEvent(new CustomEvent('ai-platform-panel-changed', { detail: { panelId } }));
    } catch (_) { /* ignore */ }
    if (panelId === 'model') { loadPlatformModels().finally(() => renderModelList()); }
    if (panelId === 'gateway-usage') initGatewayUsagePanel();
    if (panelId === 'chat-trace') initChatTracePanel();
    if (panelId === 'gateway') initGatewayAdminPanel();
    if (panelId === 'datasource') loadDataSourcesFromApi();
    if (panelId === 'dataprocess') {
      loadPipelines();
      loadPipelineRuns();
    }
    if (panelId === 'permission') {
      initPermissionPanel();
    }
    if (panelId === 'authz') {
      initAuthzPanel();
    }
    if (panelId === 'kb') initKnowledgeBasePanel();
    if (panelId === 'mcp') initMcpPanel();
    if (panelId === 'skill') initSkillPanel();
    if (panelId === 'agent') initAgentPanel();
    if (panelId === 'tool') initToolPanel();
    if (panelId === 'sandbox') initSandboxPanel();
  }

  function openSettings(panelId) {
    if (!settingsModal) {
      console.error('settingsModal not found');
      return;
    }
    syncPlatformRoleUi();
    settingsModal.classList.add('open');
    switchToPanel(panelId || 'model');
    closeSidebar();
  }

  function closeSettings() {
    settingsModal?.classList.remove('open');
  }

  function setFieldValue(id, val) {
    const el = document.getElementById(id);
    if (el) el.value = val;
  }

  function getFieldValue(id) {
    return (document.getElementById(id)?.value || '').trim();
  }

  function renderProviderGrid() {
    const grid = document.getElementById('providerGrid');
    if (!grid) return;
    grid.innerHTML = PROVIDER_PRESETS.map((p) =>
      `<button type="button" class="provider-chip provider-${p.id}" data-provider="${p.id}">${escapeHtml(p.name)}</button>`
    ).join('');
  }

  function syncModelNameCustomVisibility() {
    const select = document.getElementById('modelName');
    const custom = document.getElementById('modelNameCustom');
    if (!select || !custom) return;
    const useCustom = select.value === '__custom__' || selectedProviderId === 'custom';
    custom.hidden = !useCustom;
    if (useCustom) {
      custom.placeholder = selectedProviderId === 'custom'
        ? '输入自定义模型名称'
        : '输入未列出的模型名称';
    }
  }

  function fillModelNameOptions(preset, preferred = '') {
    const select = document.getElementById('modelName');
    const custom = document.getElementById('modelNameCustom');
    const hint = document.getElementById('modelNameHint');
    if (!select) return;
    const models = Array.isArray(preset?.models) ? preset.models.filter(Boolean) : [];
    const isCustomProvider = preset?.id === 'custom';
    if (!preset) {
      select.innerHTML = '<option value="">请先选择厂商</option>';
      select.disabled = true;
      if (custom) { custom.hidden = true; custom.value = ''; }
      if (hint) hint.textContent = '请先选择厂商，再从列表中选择该厂商模型';
      return;
    }
    select.disabled = false;
    if (isCustomProvider || !models.length) {
      select.innerHTML = '<option value="__custom__">自定义输入</option>';
      select.value = '__custom__';
      if (custom) {
        custom.hidden = false;
        custom.value = preferred || '';
      }
      if (hint) hint.textContent = '自定义厂商请手动填写模型名称';
      return;
    }
    const preferredModel = preferred || preset.model || models[0] || '';
    const options = models.map((name) =>
      `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`
    );
    options.push('<option value="__custom__">其他（自定义输入）</option>');
    select.innerHTML = options.join('');
    if (preferredModel && models.includes(preferredModel)) {
      select.value = preferredModel;
      if (custom) { custom.hidden = true; custom.value = ''; }
    } else if (preferredModel) {
      select.value = '__custom__';
      if (custom) { custom.hidden = false; custom.value = preferredModel; }
    } else {
      select.value = models[0];
      if (custom) { custom.hidden = true; custom.value = ''; }
    }
    if (hint) hint.textContent = `已加载 ${preset.name} 常用模型，也可选择「其他」自行填写`;
    syncModelNameCustomVisibility();
  }

  function getSelectedModelName() {
    const selectValue = getFieldValue('modelName');
    if (selectValue === '__custom__' || selectedProviderId === 'custom') {
      return getFieldValue('modelNameCustom');
    }
    return selectValue;
  }

  function selectProvider(id) {
    selectedProviderId = id;
    const preset = PROVIDER_PRESETS.find((p) => p.id === id);
    document.querySelectorAll('#providerGrid .provider-chip').forEach((b) => {
      b.classList.toggle('active', b.dataset.provider === id);
    });
    if (!preset) return;
    const isCustom = preset.id === 'custom';
    setFieldValue('modelProviderName', isCustom ? '' : preset.name);
    setFieldValue('modelBaseUrl', preset.baseUrl);
    fillModelNameOptions(preset, preset.model || '');
    const keyInput = document.getElementById('modelApiKey');
    if (keyInput) keyInput.placeholder = preset.keyHint || 'sk-...';
    showAddModelTest('', '');
  }

  function renderModalTestBanner(el, type, message) {
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.innerHTML = '';
      el.className = 'add-model-test';
      return;
    }
    const state = type === 'ok' || type === 'error' ? type : 'pending';
    const title = state === 'ok' ? '测试通过' : state === 'error' ? '测试失败' : '测试中';
    const icon = state === 'ok'
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><polyline points="20 6 9 17 4 12"/></svg>'
      : state === 'error'
        ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="9"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>'
        : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>';
    el.hidden = false;
    el.className = 'add-model-test ' + state;
    el.innerHTML = `
      <span class="add-model-test__icon" aria-hidden="true">${icon}</span>
      <div class="add-model-test__body">
        <strong class="add-model-test__title">${title}</strong>
        <p class="add-model-test__msg">${escapeHtml(message)}</p>
      </div>`;
    requestAnimationFrame(() => {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }

  function showAddModelTest(type, msg) {
    renderModalTestBanner(document.getElementById('addModelTestResult'), type, msg);
  }

  function showAddDsTest(type, msg) {
    renderModalTestBanner(document.getElementById('addDsTestResult'), type, msg);
  }

  function markSaveReady(buttonId, ready) {
    const btn = document.getElementById(buttonId);
    if (!btn) return;
    btn.classList.toggle('is-ready', Boolean(ready));
  }

  function resetAddModelForm() {
    selectedProviderId = null;
    ['modelProviderName', 'modelDisplayName', 'modelBaseUrl', 'modelApiKey', 'modelNameCustom'].forEach((id) => setFieldValue(id, ''));
    fillModelNameOptions(null);
    const keyInput = document.getElementById('modelApiKey');
    if (keyInput) keyInput.type = 'password';
    document.querySelectorAll('#providerGrid .provider-chip').forEach((b) => b.classList.remove('active'));
    showAddModelTest('', '');
    markSaveReady('saveModelBtn', false);
  }

  function openAddModel() {
    showAppToast('已改为仅使用平台模型，请在「模型配置」中选择管理员配置的逻辑模型或路由', 'warn');
  }

  function closeAddModel() {
    addModelModal?.classList.remove('open');
  }

  async function testAddModelConnection() {
    if (!selectedProviderId) { showAddModelTest('error', '请先选择厂商'); return; }
    const modelName = getSelectedModelName();
    if (!modelName) { showAddModelTest('error', '请选择或填写模型名称'); return; }
    if (!getFieldValue('modelBaseUrl') && selectedProviderId !== 'anthropic' && selectedProviderId !== 'google') {
      showAddModelTest('error', '请填写官方连接(Base URL)');
      return;
    }
    if (!getFieldValue('modelApiKey')) { showAddModelTest('error', '请填写API Key'); return; }
    const btn = document.getElementById('testModelBtn');
    if (btn) { btn.disabled = true; btn.textContent = '测试中...'; }
    showAddModelTest('', '正在调用第三方大模型测试连接...');
    try {
      const res = await apiFetch('/api/models/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: {
            provider: selectedProviderId,
            providerName: getFieldValue('modelProviderName'),
            name: modelName,
            displayName: getFieldValue('modelDisplayName') || modelName,
            apiKey: getFieldValue('modelApiKey'),
            baseUrl: getFieldValue('modelBaseUrl'),
          },
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) {
        markSaveReady('saveModelBtn', false);
        showAddModelTest('error', j.message || j.error || '连接失败');
      } else {
        markSaveReady('saveModelBtn', true);
        showAddModelTest('ok', '连接成功，可保存该模型' + (j.reply ? '（模型回复：' + j.reply + '）' : ''));
      }
    } catch (e) {
      markSaveReady('saveModelBtn', false);
      showAddModelTest('error', '连接失败：' + (e.message || e));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '测试连接'; }
    }
  }

  function applyDsCatalogDefaults(catalogId, { fillUrl = true, resetSchema = true } = {}) {
    const catalog = getDsCatalog(catalogId);
    const urlEl = document.getElementById('dsUrl');
    if (fillUrl && urlEl && catalog.default_url) urlEl.value = catalog.default_url;
    const nameEl = document.getElementById('dsName');
    if (nameEl && !nameEl.value.trim() && catalog.name && catalog.id !== 'custom') {
      nameEl.placeholder = '如：' + catalog.name;
    }
    if (resetSchema) dsSchemaDraft = schemaFromCatalog(catalog, null);
    renderDsApiSchema(catalogId);
  }

  function syncDsTypeExtras(type) {
    const api = isApiDs(type);
    const cli = isCliDs(type);
    const apiFields = document.getElementById('dsApiFields');
    const cliFields = document.getElementById('dsCliFields');
    const sqlFields = document.getElementById('dsSqlFields');
    if (apiFields) apiFields.hidden = !api;
    if (cliFields) cliFields.hidden = !cli;
    if (sqlFields) sqlFields.hidden = api || cli;
    const kerberos = document.getElementById('dsKerberosGroup');
    const jdbc = document.getElementById('dsJdbcGroup');
    if (kerberos) kerberos.style.display = !api && !cli && (type === 'hive' || type === 'spark') ? 'block' : 'none';
    if (jdbc) jdbc.style.display = !api && !cli && (type === 'hive' || type === 'spark') ? 'block' : 'none';
    if (api) renderDsApiSchema(document.getElementById('dsCatalog')?.value);
  }

  function resetAddDsForm() {
    ['dsName', 'dsHost', 'dsPort', 'dsDatabase', 'dsUser', 'dsPassword', 'dsExtra', 'dsKerberos', 'dsJdbcUrl', 'dsUrl', 'dsToken', 'dsApiSource', 'dsCliCommand', 'dsCliArgs', 'dsCliCwd', 'dsCliEnv'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    const typeEl = document.getElementById('dsType');
    if (typeEl) typeEl.value = 'api';
    const catalogEl = document.getElementById('dsCatalog');
    if (catalogEl) catalogEl.value = 'dws_dac_cost_product_v2_m';
    const queryTypeEl = document.getElementById('dsQueryType');
    if (queryTypeEl) queryTypeEl.value = 'page';
    const timeoutEl = document.getElementById('dsCliTimeout');
    if (timeoutEl) timeoutEl.value = '60';
    const formatEl = document.getElementById('dsCliOutputFormat');
    if (formatEl) formatEl.value = 'json_auto';
    const shellEl = document.getElementById('dsCliShell');
    if (shellEl) shellEl.checked = false;
    const queryOnly = document.getElementById('dsQueryOnly');
    if (queryOnly) queryOnly.checked = true;
    syncDsTypeExtras('api');
    applyDsCatalogDefaults('dws_dac_cost_product_v2_m', { fillUrl: true });
    dsDraftTags = [];
    paintDsTags();
    setDsDocImportStatus('', '');
    const docName = document.getElementById('dsDocFileName');
    if (docName) docName.textContent = '支持 .doc / .docx / .pdf / .txt';
    const password = document.getElementById('dsPassword');
    if (password) password.placeholder = '????????';
    const token = document.getElementById('dsToken');
    if (token) token.placeholder = '接口文档中的 token';
  }

  function fillDsForm(ds) {
    const setVal = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.value = value == null ? '' : String(value);
    };
    const api = isApiDs(ds);
    const cli = isCliDs(ds);
    const extra = parseDsExtra(ds);
    setVal('dsType', ds.type || (api ? 'api' : (cli ? 'cli' : '')));
    setVal('dsName', ds.name || '');
    if (api) {
      const catalogId = extra.catalog || ds.database || 'dws_dac_cost_product_v2_m';
      setVal('dsCatalog', catalogId);
      setVal('dsUrl', ds.host || '');
      setVal('dsToken', '');
      setVal('dsQueryType', extra.defaults?.queryType || extra.queryType || 'page');
      setVal('dsApiSource', extra.defaults?.source || '');
      dsSchemaDraft = schemaFromCatalog(getDsCatalog(catalogId), extra);
      applyDsCatalogDefaults(catalogId, { fillUrl: !ds.host, resetSchema: false });
      const token = document.getElementById('dsToken');
      if (token) token.placeholder = ds.has_password ? '已保存 token，留空则不修改' : '接口文档中的 token';
    } else if (cli) {
      setVal('dsCliCommand', extra.command || ds.host || '');
      setVal('dsCliArgs', Array.isArray(extra.args) ? extra.args.join(' ') : (extra.args || ''));
      setVal('dsCliCwd', extra.cwd || '');
      setVal('dsCliTimeout', extra.timeout || 60);
      setVal('dsCliOutputFormat', extra.output_format || 'json_auto');
      setVal('dsCliEnv', extra.env && typeof extra.env === 'object' ? JSON.stringify(extra.env, null, 2) : '');
      const shellEl = document.getElementById('dsCliShell');
      if (shellEl) shellEl.checked = Boolean(extra.shell);
    } else {
      setVal('dsHost', ds.host || '');
      setVal('dsPort', ds.port || DEFAULT_PORTS[ds.type] || '');
      setVal('dsDatabase', ds.database || '');
      setVal('dsUser', ds.username || ds.user || '');
      setVal('dsPassword', '');
      setVal('dsExtra', ds.extra || '');
      const password = document.getElementById('dsPassword');
      if (password) {
        password.placeholder = ds.has_password ? '已保存密码，留空则不修改' : '????????';
      }
    }
    const queryOnly = document.getElementById('dsQueryOnly');
    if (queryOnly) queryOnly.checked = (api || cli) ? true : isDsQueryOnly(ds);
    syncDsTypeExtras(ds.type || (api ? 'api' : (cli ? 'cli' : '')));
    dsDraftTags = dsTagsOf(ds);
    paintDsTags();
  }

  function isDsQueryOnly(ds) {
    if (!ds) return false;
    return ds.query_only === true || ds.query_only === 1;
  }

  let dsTestContext = null;

  function looksLikeParamHint(value) {
    const text = String(value || '').trim();
    if (!text) return true;
    if (/^\d+$/.test(text)) return false;
    if (/(可选|必填|填写|例如)/.test(text)) return true;
    if ((text.includes('：') || text.includes(':')) && /(环境|正式|测试|预发|供应商|客户)/.test(text)) return true;
    return false;
  }

  function currentStatisMonth() {
    const now = new Date();
    now.setDate(1);
    now.setMonth(now.getMonth() - 1);
    return String(now.getFullYear()) + String(now.getMonth() + 1).padStart(2, '0');
  }

  function getDsRequestParamsForTest(ds, extraOverride) {
    const extra = extraOverride || parseDsExtra(ds || {});
    const catalog = getDsCatalog(extra.catalog || ds?.database || 'custom');
    const tokenName = catalog.token_field || 'token';
    const source = Array.isArray(extra.request_params) && extra.request_params.length
      ? extra.request_params
      : (catalog.request_params || []);
    return source
      .map(normalizeDsParam)
      .filter((item) => item.name && item.name !== tokenName && item.name !== 'token');
  }

  function defaultDsTestValues(ds, extraOverride) {
    const extra = extraOverride || parseDsExtra(ds || {});
    const defaults = extra.defaults || {};
    const values = {
      queryType: defaults.queryType || 'page',
      currentPage: 1,
      pageSize: 5,
      statisMonth: looksLikeParamHint(defaults.statisMonth) ? currentStatisMonth() : (defaults.statisMonth || currentStatisMonth()),
    };
    if (defaults.source && !looksLikeParamHint(defaults.source)) values.source = defaults.source;
    if (defaults.compCode && !looksLikeParamHint(defaults.compCode)) values.compCode = defaults.compCode;
    return values;
  }

  function renderDsTestParams(params, values) {
    const host = document.getElementById('dsTestParams');
    if (!host) return;
    if (!params.length) {
      host.innerHTML = '<div class="ds-test-empty">当前接口未配置请求参数，请先在编辑中添加</div>';
      return;
    }
    host.innerHTML = params.map((item) => {
      const raw = values[item.name] != null ? values[item.name] : '';
      const val = looksLikeParamHint(raw) || String(raw) === String(item.comment || '') ? '' : raw;
      const mark = item.required
        ? '<span class="ds-test-flag is-required">必填</span>'
        : '<span class="ds-test-flag">可选</span>';
      const requiredAttr = item.required ? ' data-required="1"' : '';
      const placeholder = item.comment || item.name;
      if (item.name === 'queryType') {
        return `<div class="form-group">
          <label class="form-label">${escapeHtml(item.name)} ${mark}</label>
          <select class="form-select" data-test-param="${escapeHtml(item.name)}"${requiredAttr}>
            <option value="page"${val !== 'all' ? ' selected' : ''}>page · 分页拉取全部</option>
            <option value="all"${val === 'all' ? ' selected' : ''}>all · 单次全量</option>
          </select>
        </div>`;
      }
      return `<div class="form-group">
        <label class="form-label">${escapeHtml(item.name)} ${mark}</label>
        <input class="form-input" data-test-param="${escapeHtml(item.name)}" data-placeholder="${escapeHtml(placeholder)}"${requiredAttr} value="${escapeHtml(String(val))}" placeholder="${escapeHtml(placeholder)}">
      </div>`;
    }).join('');
  }

  function readDsTestParams() {
    const values = {};
    document.querySelectorAll('#dsTestParams [data-test-param]').forEach((el) => {
      const name = el.dataset.testParam;
      const value = (el.value || '').trim();
      const placeholder = (el.getAttribute('placeholder') || el.dataset.placeholder || '').trim();
      if (!name || !value) return;
      if (placeholder && value === placeholder) return;
      if (looksLikeParamHint(value)) return;
      values[name] = value;
    });
    return values;
  }

  function renderDsTestOutcome(state, message, result) {
    const el = document.getElementById('dsTestResult');
    if (!el) return;
    if (!message && !result) {
      el.hidden = true;
      el.innerHTML = '';
      el.className = 'ds-test-result';
      return;
    }
    el.hidden = false;
    el.className = 'ds-test-result' + (state ? ' is-' + state : '');
    const rows = result?.rows || [];
    const columns = result?.columns || (rows[0] ? Object.keys(rows[0]) : []);
    const matched = result?.matched_fields || [];
    let table = '';
    if (rows.length && (matched.length || columns.length)) {
      const extraCols = columns.filter((col) => !matched.includes(col));
      const cols = (matched.length ? matched.concat(extraCols) : columns).slice(0, 12);
      table = `<div class="ds-test-table-wrap"><table class="ds-test-table"><thead><tr>${
        cols.map((col) => `<th${matched.includes(col) ? ' class="is-matched"' : ''}>${escapeHtml(col)}</th>`).join('')
      }</tr></thead><tbody>${
        rows.slice(0, 5).map((row) => `<tr>${
          cols.map((col) => `<td>${escapeHtml(row[col] == null ? '' : String(row[col]))}</td>`).join('')
        }</tr>`).join('')
      }</tbody></table></div>`;
    }
    const sent = result?.params && typeof result.params === 'object'
      ? Object.keys(result.params).map((key) => key + '=' + result.params[key]).join('，')
      : '';
    const preview = result?.payload_preview || result?.raw_preview || '';
    const extraCount = Math.max(0, columns.length - matched.length);
    el.innerHTML = `<div class="ds-test-result__msg">${escapeHtml(message || '')}</div>${
      sent ? `<div class="ds-test-result__meta">实际请求：${escapeHtml(sent)}</div>` : ''
    }${
      matched.length
        ? `<div class="ds-test-result__meta">配置的响应字段命中 ${matched.length} 个：${escapeHtml(matched.join('、'))}${
            extraCount ? `（返回另有 ${extraCount} 个未配置字段）` : ''
          }</div>`
        : ''
    }${table}${
      preview ? `<pre class="ds-test-payload">${escapeHtml(preview)}</pre>` : ''
    }`;
  }

  function closeDsTestModal() {
    document.getElementById('dsTestModal')?.classList.remove('open');
    dsTestContext = null;
  }

  async function openDsTestModal({ ds = null, draftPayload = null } = {}) {
    await loadDsApiCatalogs();
    dsTestContext = { ds, draftPayload };
    let extra = {};
    if (draftPayload?.extra) {
      try { extra = JSON.parse(draftPayload.extra); } catch (_) { extra = {}; }
    } else {
      extra = parseDsExtra(ds || {});
    }
    const params = getDsRequestParamsForTest(ds, extra);
    const values = defaultDsTestValues(ds, extra);
    const title = document.getElementById('dsTestModalTitle');
    const name = ds?.name || draftPayload?.name || '';
    if (title) title.textContent = name ? ('测试接口 · ' + name) : '测试接口';
    renderDsTestParams(params, values);
    renderDsTestOutcome('', '', null);
    document.getElementById('dsTestModal')?.classList.add('open');
  }

  async function runDsInterfaceTest() {
    if (!dsTestContext) return;
    const missing = [];
    document.querySelectorAll('#dsTestParams [data-test-param][data-required="1"]').forEach((el) => {
      if (!(el.value || '').trim()) missing.push(el.dataset.testParam);
    });
    if (missing.length) {
      renderDsTestOutcome('error', '请填写必填参数：' + missing.join('、'), null);
      return;
    }
    const params = readDsTestParams();
    const btn = document.getElementById('runDsTestBtn');
    if (btn) { btn.disabled = true; btn.textContent = '测试中...'; }
    renderDsTestOutcome('pending', '正在按参数调用接口...', null);
    try {
      let result;
      if (dsTestContext.ds?.id && !dsTestContext.draftPayload) {
        result = await datasourceApi('/' + dsTestContext.ds.id + '/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ params, max_rows: 5 }),
        });
        await loadDataSourcesFromApi();
      } else {
        const payload = dsTestContext.draftPayload || collectDsPayload();
        result = await datasourceApi('/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, params }),
        });
        markSaveReady('saveDsBtn', true);
        showAddDsTest('ok', result.message || '测试通过，可以保存该接口');
      }
      renderDsTestOutcome('ok', result.message || '测试通过', result);
      showAppToast(result.message || '测试通过', 'ok');
    } catch (error) {
      if (dsTestContext.ds?.id && !dsTestContext.draftPayload) {
        await loadDataSourcesFromApi();
      } else {
        markSaveReady('saveDsBtn', false);
        showAddDsTest('error', '测试不通过：' + (error.message || error));
      }
      renderDsTestOutcome('error', error.message || String(error), error.result || null);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '发起测试'; }
    }
  }

  function setAddDsModalMode(mode) {
    const title = document.getElementById('addDsModalTitle');
    const subtitle = document.getElementById('addDsModalSubtitle');
    if (mode === 'edit') {
      if (title) title.textContent = '编辑数据源';
      if (subtitle) subtitle.textContent = '修改接入信息后可测试并保存';
    } else {
      if (title) title.textContent = '添加数据源';
      if (subtitle) subtitle.textContent = '配置 HTTP / CLI / 数据库接入，供对话查询使用';
    }
  }

  async function openAddDs() {
    editingDsId = null;
    await loadDsApiCatalogs();
    resetAddDsForm();
    setAddDsModalMode('add');
    showAddDsTest('', '');
    markSaveReady('saveDsBtn', false);
    addDsModal?.classList.add('open');
  }

  async function openEditDs(ds) {
    if (!ds) return;
    editingDsId = ds.id;
    await loadDsApiCatalogs();
    fillDsForm(ds);
    setAddDsModalMode('edit');
    showAddDsTest('', '');
    markSaveReady('saveDsBtn', false);
    addDsModal?.classList.add('open');
  }

  function closeAddDs() {
    addDsModal?.classList.remove('open');
    editingDsId = null;
    showAddDsTest('', '');
    markSaveReady('saveDsBtn', false);
  }

  function getProviderCssClass(p) {
    return 'provider-' + (p || 'custom');
  }


  function mapCatalogToPlatformModels(data) {
    const items = [];
    (data?.routes || []).forEach((r) => {
      items.push({
        id: 'gw:route:' + r.model_id,
        name: r.model_id,
        displayName: '路由 · ' + (r.display_name || r.model_id),
        provider: 'gateway',
        providerName: '平台路由',
        apiKey: '',
        baseUrl: '',
        useGateway: true,
        kind: 'route',
        description: r.description || '',
        status: 'connected',
        active: false,
      });
    });
    (data?.models || []).forEach((m) => {
      items.push({
        id: 'gw:model:' + m.model_id,
        name: m.model_id,
        displayName: m.display_name || m.model_id,
        provider: 'gateway',
        providerName: '平台 · ' + (m.provider_name || 'Gateway'),
        apiKey: '',
        baseUrl: '',
        useGateway: true,
        kind: 'model',
        status: 'connected',
        active: false,
      });
    });
    return items;
  }

  async function loadPlatformModels() {
    try {
      const res = await apiFetch('/api/gateway/v1/catalog');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        platformModels = [];
        return platformModels;
      }
      platformModels = mapCatalogToPlatformModels(data);
      platformModels.forEach((m) => { m.active = m.id === activeModelId; });
      const platformOk = platformModels.some((m) => m.id === activeModelId);
      if ((!activeModelId || !platformOk) && platformModels.length) {
        activeModelId = platformModels[0].id;
        platformModels.forEach((m) => { m.active = m.id === activeModelId; });
        localStorage.setItem('active_model_id', activeModelId);
      }
      updateCurrentModelLabel();
      return platformModels;
    } catch (_) {
      platformModels = [];
      return platformModels;
    }
  }

  function appendPlatformModelSection(kind, title, hint, items) {
    if (!modelListEl || !items.length) return;
    const group = document.createElement('section');
    group.className = 'model-group model-group--' + kind;
    group.innerHTML = `
      <div class="model-group-head">
        <span class="model-group-title">${escapeHtml(title)}</span>
        ${hint ? `<span class="model-group-hint">${escapeHtml(hint)}</span>` : ''}
      </div>`;
    items.forEach((model) => {
      const isActive = model.id === activeModelId;
      const isRoute = model.kind === 'route';
      const titleText = isRoute ? (model.name || model.displayName) : (model.displayName || model.name);
      const desc = isRoute
        ? (model.description || '')
        : (model.providerName && model.providerName !== '平台 Gateway' ? model.providerName.replace(/^平台\s*·\s*/, '') : '');
      const card = document.createElement('div');
      card.className = 'model-card model-card--' + (isRoute ? 'route' : 'logical') + (isActive ? ' active-model' : '');
      card.innerHTML = `
        <div class="model-card-header">
          <div class="model-card-left">
            <span class="model-kind-badge ${isRoute ? 'is-route' : 'is-logical'}">${isRoute ? '路由' : '逻辑模型'}</span>
            <div class="model-card-copy">
              <span class="model-card-name">${escapeHtml(titleText)}</span>
              ${desc ? `<span class="model-card-desc">${escapeHtml(desc)}</span>` : ''}
            </div>
          </div>
          <div class="model-card-actions">
            <button class="model-test-btn" data-action="test-platform" data-id="${escapeHtml(model.id)}" type="button">测试</button>
            <button class="model-activate-btn ${isActive ? 'is-active' : ''}" data-action="activate-platform" data-id="${escapeHtml(model.id)}" type="button" ${isActive ? 'disabled' : ''}>
              <span class="activate-indicator">${isActive ? '✓' : ''}</span>
              ${isActive ? '当前' : '选用'}
            </button>
          </div>
        </div>
        <div class="test-result" hidden></div>`;
      group.appendChild(card);
    });
    modelListEl.appendChild(group);
  }

  function renderModelList() {
    if (!modelListEl) return;
    const routes = (platformModels || []).filter((item) => item.kind === 'route');
    const models = (platformModels || []).filter((item) => item.kind === 'model');
    if (!routes.length && !models.length) {
      modelListEl.innerHTML = `
        <div class="model-empty">
          <h4>还没有已生效的平台模型</h4>
          <p>请管理员在 Gateway 中启用逻辑模型和路由策略后再刷新。</p>
        </div>`;
      return;
    }
    modelListEl.innerHTML = '';
    appendPlatformModelSection('route', '路由策略', '失败时按顺序切换到下一个模型', routes);
    appendPlatformModelSection('logical', '逻辑模型', '直接对接指定厂商，不走路由兜底', models);
  }


  async function testPlatformConnection(modelId) {
    const model = platformModels.find((m) => m.id === modelId);
    if (!model) return;
    const card = modelListEl?.querySelector('.model-test-btn[data-action="test-platform"][data-id="' + modelId + '"]')?.closest('.model-card');
    const resultEl = card?.querySelector('.test-result');
    const testBtn = card?.querySelector('.model-test-btn');
    if (resultEl) {
      resultEl.hidden = false;
      resultEl.className = 'test-result';
      resultEl.textContent = '正在通过 Gateway 测试平台模型...';
    }
    if (testBtn) testBtn.disabled = true;
    try {
      const res = await apiFetch('/api/models/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: buildModelPayload(model) }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) {
        if (resultEl) {
          resultEl.className = 'test-result error';
          resultEl.textContent = j.message || j.error || '连接失败';
        }
      } else if (resultEl) {
        resultEl.className = 'test-result ok';
        resultEl.textContent = '连接成功：' + (j.reply || j.message || 'OK');
      }
    } catch (e) {
      if (resultEl) {
        resultEl.className = 'test-result error';
        resultEl.textContent = '连接失败：' + (e.message || e);
      }
    }
    if (testBtn) testBtn.disabled = false;
  }

  async function testConnection(modelId) {
    const model = models.find((m) => m.id === modelId);
    if (!model) return;
    const card = modelListEl?.querySelector(`.model-card .model-test-btn[data-id="${modelId}"]`)?.closest('.model-card');
    const resultEl = card?.querySelector('.test-result');
    const testBtn = card?.querySelector('.model-test-btn');
    if (resultEl) {
      resultEl.hidden = false;
      resultEl.className = 'test-result';
      resultEl.textContent = '正在调用第三方大模型测试连接...';
    }
    if (testBtn) testBtn.disabled = true;
    try {
      const res = await apiFetch('/api/models/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: buildModelPayload(model) }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) {
        model.status = 'error';
        persistModels();
        if (resultEl) {
          resultEl.className = 'test-result error';
          resultEl.textContent = j.message || j.error || '连接失败';
        }
      } else {
        model.status = 'connected';
        persistModels();
        if (resultEl) {
          resultEl.className = 'test-result ok';
          resultEl.textContent = '连接成功：' + (j.reply || j.message || 'OK');
        }
      }
    } catch (e) {
      model.status = 'error';
      persistModels();
      if (resultEl) {
        resultEl.className = 'test-result error';
        resultEl.textContent = '连接失败：' + (e.message || e);
      }
    }
    updateCurrentModelLabel();
    renderModelList();
    initOverview();
  }

  function renderDataSourceList(options = {}) {
    const listEl = getDsListEl();
    if (!listEl) return;
    const highlightId = options.highlightId != null ? String(options.highlightId) : '';
    const search = (document.getElementById('dsSearchInput')?.value || '').toLowerCase();
    const typeFilter = document.getElementById('dsTypeFilter')?.value || '';
    const tagFilter = document.getElementById('dsTagFilter')?.value || '';
    fillTagFilter('dsTagFilter', (dataSources || []).flatMap((ds) => dsTagsOf(ds)));
    if (tagFilter) {
      const select = document.getElementById('dsTagFilter');
      if (select) select.value = tagFilter;
    }
    const list = dataSources.filter((ds) => {
      const extra = parseDsExtra(ds);
      const tags = dsTagsOf(ds);
      const hay = [ds.name, ds.host, ds.database, extra.catalog, tags.join(' ')].join(' ').toLowerCase();
      const hitSearch = !search || hay.includes(search);
      const hitType = !typeFilter || ds.type === typeFilter || (typeFilter === 'api' && isApiDs(ds)) || (typeFilter === 'cli' && isCliDs(ds));
      const hitTag = !tagFilter || tags.some((tag) => tag === tagFilter);
      return hitSearch && hitType && hitTag;
    });
    if (!list.length) {
      listEl.innerHTML = '<div class="ds-empty">暂无数据源，点击上方「添加数据源」开始配置</div>';
      return;
    }
    listEl.innerHTML = '';
    list.forEach((ds) => {
      const api = isApiDs(ds);
      const cli = isCliDs(ds);
      const extra = parseDsExtra(ds);
      const catalog = extra.catalog || ds.database || '';
      const typeLabel = api ? 'HTTP API' : (cli ? 'CLI' : String(ds.type || '').toUpperCase());
      const metaLine = api
        ? `<span class="ds-host-info">${escapeHtml(ds.host || '-')}</span>`
        : cli
          ? `<span class="ds-host-info">${escapeHtml(extra.command || ds.host || '-')}</span>`
        : `<span class="ds-host-info">${escapeHtml(ds.host)}:${escapeHtml(ds.port || '')}</span>`;
      const infoLine = api
        ? `<span>目录：${escapeHtml(catalog || '-')}</span><span>方法：POST JSON</span><span>权限：仅查询</span>`
        : cli
          ? `<span>参数：${escapeHtml(Array.isArray(extra.args) ? extra.args.join(' ') : (extra.args || '-'))}</span><span>超时：${escapeHtml(String(extra.timeout || 60))}s</span><span>权限：仅查询</span>`
        : `<span>库：${escapeHtml(ds.database || '-')}</span><span>用户：${escapeHtml(ds.username || ds.user || '-')}</span><span>权限：${isDsQueryOnly(ds) ? '仅查询（禁止写入）' : '允许写入'}</span>`;
      const tags = dsTagsOf(ds);
      const tagLine = tags.length
        ? `<div class="ds-tag-row">${tags.map((tag) => `<span class="data-tag">${escapeHtml(tag)}</span>`).join('')}</div>`
        : '';
      const permBtn = (api || cli) ? '' : `
            <button class="ds-action-btn ds-action-perm ${isDsQueryOnly(ds) ? 'is-active' : ''}" type="button" data-ds-action="toggle-query-only" data-id="${ds.id}" title="${isDsQueryOnly(ds) ? '当前为仅查询，点击可允许写入' : '点击开启仅查询，后续禁止写入'}">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              <span>${isDsQueryOnly(ds) ? '仅查询·开' : '仅查询·关'}</span>
            </button>`;
      const card = document.createElement('div');
      const isHighlight = highlightId && String(ds.id) === highlightId;
      card.className = 'ds-card ' + (ds.status === 'connected' ? 'connected' : ds.status === 'error' ? 'error' : '') + (isHighlight ? ' is-new' : '');
      card.dataset.id = String(ds.id);
      card.innerHTML = `
        <div class="ds-card-header">
          <div class="ds-card-left">
            <span class="ds-type-badge ds-type-${escapeHtml(api ? 'api' : (cli ? 'cli' : (ds.type || 'default')))}">${escapeHtml(typeLabel)}</span>
            <span class="ds-card-name">${escapeHtml(ds.name)}</span>
            <span class="ds-perm-badge ${api || cli || isDsQueryOnly(ds) ? 'query-only' : 'writable'}">${api || cli || isDsQueryOnly(ds) ? '仅查询' : '可写入'}</span>
          </div>
          <div class="ds-card-actions">
            <button class="ds-action-btn" type="button" data-ds-action="toggle-online" data-id="${ds.id}" title="上线后仅本人可用">
              <span>${isDatasourceOnline(ds.id) ? '下线' : '上线'}</span>
            </button>
            <button class="ds-action-btn" type="button" data-ds-action="publish" data-id="${ds.id}" title="发布到市场需管理员审批">
              <span>发布</span>
            </button>
            <button class="ds-action-btn ds-action-edit" type="button" data-ds-action="edit" data-id="${ds.id}" title="编辑">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
              <span>编辑</span>
            </button>
            ${permBtn}
            <button class="ds-action-btn ds-action-test" type="button" data-ds-action="test" data-id="${ds.id}" title="${cli ? '执行 CLI 测试' : '传入参数测试接口'}">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4"/><path d="M12 18v4"/><path d="M4.93 4.93l2.83 2.83"/><path d="M16.24 16.24l2.83 2.83"/><path d="M2 12h4"/><path d="M18 12h4"/><path d="M4.93 19.07l2.83-2.83"/><path d="M16.24 7.76l2.83-2.83"/></svg>
              <span>测试</span>
            </button>
            <button class="ds-action-btn ds-action-delete" type="button" data-ds-action="delete" data-id="${ds.id}" title="删除">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
              <span>删除</span>
            </button>
          </div>
        </div>
        <div class="ds-status-row">
          ${metaLine}
          <span class="${ds.status === 'connected' ? 'ds-status-ok' : ds.status === 'error' ? 'ds-status-error' : 'ds-status-idle'}">${ds.status === 'connected' ? '已连接' : ds.status === 'error' ? '失败' : '未测试'}</span>
          ${lifecycleBadgeHtml('datasource', ds.id, isDatasourceOnline(ds.id))}
        </div>
        <div class="ds-info-row">
          ${infoLine}
        </div>
        ${tagLine}`;
      listEl.appendChild(card);
      if (isHighlight) {
        requestAnimationFrame(() => {
          card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
      }
    });
  }

  // ===== Knowledge base =====
  function kbDefaultConfig() {
    const localDefault = EMBEDDING_PRESETS.local[0];
    return {
      name: '',
      description: '',
      tags: [],
      chunk_mode: 'recursive',
      chunk_size: 500,
      chunk_overlap: 50,
      min_chunk_chars: 50,
      embedding_model: localDefault.model,
      embedding_base_url: localDefault.baseUrl,
      embedding_dimension: localDefault.dimension,
      embedding_batch_size: 100,
      chroma_path: '',
      chroma_collection: 'ai_platform_knowledge',
      top_k: 5,
      score_threshold: 0.5,
    };
  }

  function kbFieldId(prefix, base) {
    if (!prefix) return base;
    return prefix + base.charAt(0).toUpperCase() + base.slice(1);
  }

  function getEmbeddingPresetsByMode(mode) {
    return EMBEDDING_PRESETS[mode === 'cloud' ? 'cloud' : 'local'] || [];
  }

  function resolveEmbeddingPreset(model, mode) {
    const value = (model || '').trim();
    if (!value) return null;
    const lists = mode
      ? getEmbeddingPresetsByMode(mode)
      : [...EMBEDDING_PRESETS.local, ...EMBEDDING_PRESETS.cloud];
    return lists.find((item) => item.id === value || item.model === value || item.label === value) || null;
  }

  function inferEmbeddingDeployMode(baseUrl, model) {
    const preset = resolveEmbeddingPreset(model);
    if (preset) {
      if (EMBEDDING_PRESETS.local.some((item) => item.id === preset.id)) return 'local';
      if (EMBEDDING_PRESETS.cloud.some((item) => item.id === preset.id)) return 'cloud';
    }
    const value = (baseUrl || '').trim().toLowerCase();
    if (!value) return 'local';
    if (value.includes('127.0.0.1') || value.includes('localhost') || value.includes('0.0.0.0')) return 'local';
    return 'cloud';
  }

  function embeddingPresetOptionsHtml(mode, selectedModel) {
    const presets = getEmbeddingPresetsByMode(mode);
    const matched = resolveEmbeddingPreset(selectedModel, mode);
    const isCustom = !matched;
    const options = presets.map((item) =>
      `<option value="${item.id}"${matched && matched.id === item.id ? ' selected' : ''}>${item.label}</option>`
    ).join('');
    return `<option value="__custom__"${isCustom ? ' selected' : ''}>自定义</option>${options}`;
  }

  function refreshEmbeddingPresetOptions(root, prefix = '', { keepSelection = false } = {}) {
    const modeEl = root.querySelector('#' + kbFieldId(prefix, 'embDeployMode'));
    const presetEl = root.querySelector('#' + kbFieldId(prefix, 'embPreset'));
    const modelEl = root.querySelector('#' + kbFieldId(prefix, 'embModel'));
    if (!modeEl || !presetEl) return;
    const mode = modeEl.value === 'cloud' ? 'cloud' : 'local';
    const currentModel = keepSelection ? (modelEl?.value || '') : '';
    const matched = resolveEmbeddingPreset(currentModel, mode);
    presetEl.innerHTML = embeddingPresetOptionsHtml(mode, matched ? matched.model : '');
    if (!matched) {
      const first = getEmbeddingPresetsByMode(mode)[0];
      if (first) presetEl.value = first.id;
    }
  }

  function updateEmbeddingCredentialUi(root, prefix = '') {
    const modeEl = root.querySelector('#' + kbFieldId(prefix, 'embDeployMode'));
    const mode = modeEl?.value === 'cloud' ? 'cloud' : 'local';
    const keyInput = root.querySelector('#' + kbFieldId(prefix, 'embApiKey'));
    const keyLabel = root.querySelector('[data-emb-key-label="' + prefix + '"]');
    const hintEl = root.querySelector('[data-emb-mode-hint="' + prefix + '"]');
    if (keyLabel) {
      keyLabel.innerHTML = mode === 'local'
        ? 'Embedding API Key <span class="form-label-optional">(Xinference 开启鉴权时必填，保存在本机浏览器)</span>'
        : 'Embedding API Key <span class="form-label-optional">(云端必填，保存在本机浏览器)</span>';
    }
    if (keyInput) {
      keyInput.placeholder = mode === 'local'
        ? '在 Xinference 控制台创建 API Key 后填写；未开启鉴权可留空'
        : '填写 OpenAI Embedding API Key';
    }
    if (hintEl) {
      hintEl.textContent = mode === 'local'
        ? '本地 Xinference 3+ 默认开启鉴权：请在 http://127.0.0.1:9997 登录后创建 API Key，填到此处再上传文档。'
        : '云模型调用可选 OpenAI Embedding 模型，需要填写 Base URL 和 API Key。';
    }
  }

  function syncEmbeddingPresetSelect(root, prefix = '') {
    const modeEl = root.querySelector('#' + kbFieldId(prefix, 'embDeployMode'));
    const modelEl = root.querySelector('#' + kbFieldId(prefix, 'embModel'));
    const presetEl = root.querySelector('#' + kbFieldId(prefix, 'embPreset'));
    if (!modeEl || !modelEl || !presetEl) return;
    const mode = modeEl.value === 'cloud' ? 'cloud' : 'local';
    const matched = resolveEmbeddingPreset(modelEl.value.trim(), mode);
    presetEl.value = matched ? matched.id : '__custom__';
    updateEmbeddingCredentialUi(root, prefix);
  }

  function applyEmbeddingPreset(root, prefix = '') {
    const presetEl = root.querySelector('#' + kbFieldId(prefix, 'embPreset'));
    const modelEl = root.querySelector('#' + kbFieldId(prefix, 'embModel'));
    const modeEl = root.querySelector('#' + kbFieldId(prefix, 'embDeployMode'));
    const urlEl = root.querySelector('#' + kbFieldId(prefix, 'embBaseUrl'));
    const dimEl = root.querySelector('#' + kbFieldId(prefix, 'embDim'));
    if (!presetEl || !modelEl || !modeEl) return;
    const mode = modeEl.value === 'cloud' ? 'cloud' : 'local';
    const selected = presetEl.value;
    if (selected === '__custom__') {
      updateEmbeddingCredentialUi(root, prefix);
      return;
    }
    const preset = resolveEmbeddingPreset(selected, mode) || getEmbeddingPresetsByMode(mode)[0];
    if (!preset) return;
    modelEl.value = preset.model;
    if (urlEl) urlEl.value = preset.baseUrl;
    if (dimEl) dimEl.value = preset.dimension;
    updateEmbeddingCredentialUi(root, prefix);
  }

  function applyEmbeddingDeployMode(root, prefix = '') {
    refreshEmbeddingPresetOptions(root, prefix, { keepSelection: false });
    applyEmbeddingPreset(root, prefix);
  }

  function bindKbConfigForm(root, prefix = '', { onEmbTest } = {}) {
    const presetEl = root.querySelector('#' + kbFieldId(prefix, 'embPreset'));
    const modelEl = root.querySelector('#' + kbFieldId(prefix, 'embModel'));
    const modeEl = root.querySelector('#' + kbFieldId(prefix, 'embDeployMode'));
    presetEl?.addEventListener('change', () => applyEmbeddingPreset(root, prefix));
    modelEl?.addEventListener('input', () => syncEmbeddingPresetSelect(root, prefix));
    modeEl?.addEventListener('change', () => applyEmbeddingDeployMode(root, prefix));
    refreshEmbeddingPresetOptions(root, prefix, { keepSelection: true });
    syncEmbeddingPresetSelect(root, prefix);
    updateEmbeddingCredentialUi(root, prefix);
    if (onEmbTest) {
      root.querySelector('[data-kb-action="test-embedding"]')?.addEventListener('click', onEmbTest);
    }
  }

  function renderKbConfigForm(kb, { prefix = '', showBasic = true, showCredentials = false, showEmbTest = false } = {}) {
    const id = (base) => kbFieldId(prefix, base);
    const defaults = kbDefaultConfig();
    const config = { ...defaults, ...kb };
    const deployMode = inferEmbeddingDeployMode(config.embedding_base_url, config.embedding_model);
    const basicSection = showBasic ? `
      <div class="kb-config-group">
        <div class="kb-config-group-title">基本信息</div>
        <label class="form-label" for="${id('kbName')}">名称</label>
        <input class="form-input" id="${id('kbName')}" value="${escapeHtml(config.name || '')}" placeholder="如：产品文档库">
        <label class="form-label" for="${id('kbDescription')}">描述 <span class="form-label-optional">(可选)</span></label>
        <textarea class="form-textarea kb-desc-input" id="${id('kbDescription')}" rows="2" placeholder="简要说明知识库用途">${escapeHtml(config.description || '')}</textarea>
        <label class="form-label" for="${id('kbTags')}">数据标签 <span class="form-label-optional">(可选)</span></label>
        <input class="form-input" id="${id('kbTags')}" value="${escapeHtml(normalizeDataTags(config.tags).join(', '))}" placeholder="逗号分隔，如：成本, 合同">
        <p class="kb-config-inline-hint">供 Agent 数据标签选择与匹配。</p>
      </div>` : '';

    const credentialsSection = showCredentials ? `
        <label class="form-label" for="${id('embApiKey')}" data-emb-key-label="${prefix}">Embedding API Key <span class="form-label-optional">(Xinference 开启鉴权时必填，保存在本机浏览器)</span></label>
        <input class="form-input" type="password" id="${id('embApiKey')}" placeholder="Xinference API Key；未开启鉴权可留空" autocomplete="off">
        ${showEmbTest ? `<button class="btn-test" type="button" data-kb-action="test-embedding">测试连接</button><div id="${id('embTestResult')}" class="test-result" hidden></div>` : ''}` : '';

    const chromaCredentials = showCredentials ? `
        <label class="form-label" for="${id('chromaApiKey')}">Chroma API Key <span class="form-label-optional">(仅本次页面)</span></label>
        <input class="form-input" type="password" id="${id('chromaApiKey')}" placeholder="留空使用本地 data/chroma">` : '';

    return `
      <div class="kb-config-stack">
        ${basicSection}
        <div class="kb-config-group">
          <div class="kb-config-group-title">检索</div>
          <div class="kb-config-row">
            <div class="kb-config-field">
              <label class="form-label" for="${id('topK')}">Top-K</label>
              <input class="form-input" type="number" id="${id('topK')}" min="1" max="50" value="${config.top_k}">
            </div>
            <div class="kb-config-field">
              <label class="form-label" for="${id('scoreThreshold')}">相似度阈值</label>
              <input class="form-input" type="number" id="${id('scoreThreshold')}" min="0" max="1" step="0.05" value="${config.score_threshold}">
              <p class="kb-config-inline-hint">本地 BGE 常见有效区间约 0.45–0.65；过高会漏召回。</p>
            </div>
          </div>
        </div>
        <div class="kb-config-group">
          <div class="kb-config-group-title">Embedding</div>
          <label class="form-label" for="${id('embDeployMode')}">调用方式</label>
          <select class="form-select" id="${id('embDeployMode')}">
            <option value="local"${deployMode === 'local' ? ' selected' : ''}>本地部署</option>
            <option value="cloud"${deployMode === 'cloud' ? ' selected' : ''}>云模型调用</option>
          </select>
          <label class="form-label" for="${id('embPreset')}">模型预设</label>
          <select class="form-select" id="${id('embPreset')}">${embeddingPresetOptionsHtml(deployMode, config.embedding_model)}</select>
          <label class="form-label" for="${id('embModel')}">模型名称</label>
          <input class="form-input" id="${id('embModel')}" value="${escapeHtml(config.embedding_model)}">
          <p class="kb-config-inline-hint" data-emb-mode-hint="${prefix}"></p>
          <div class="kb-config-row">
            <div class="kb-config-field kb-config-field-wide">
              <label class="form-label" for="${id('embBaseUrl')}">Base URL</label>
              <input class="form-input" id="${id('embBaseUrl')}" value="${escapeHtml(config.embedding_base_url)}">
            </div>
            <div class="kb-config-field">
              <label class="form-label" for="${id('embDim')}">维度</label>
              <input class="form-input" type="number" id="${id('embDim')}" value="${config.embedding_dimension}">
            </div>
          </div>
          ${credentialsSection}
        </div>
        <details class="kb-advanced-details">
          <summary>高级设置</summary>
          <div class="kb-advanced-body">
            <div class="kb-config-group">
              <div class="kb-config-group-title">切片</div>
              <label class="form-label" for="${id('chunkMode')}">模式</label>
              <select class="form-select" id="${id('chunkMode')}">
                <option value="recursive"${config.chunk_mode === 'recursive' ? ' selected' : ''}>递归分割</option>
                <option value="paragraph"${config.chunk_mode === 'paragraph' ? ' selected' : ''}>按段落</option>
                <option value="fixed"${config.chunk_mode === 'fixed' ? ' selected' : ''}>固定长度</option>
              </select>
              <div class="kb-config-row">
                <div class="kb-config-field">
                  <label class="form-label" for="${id('chunkSize')}">切片大小</label>
                  <input class="form-input" type="number" id="${id('chunkSize')}" min="100" value="${config.chunk_size}">
                </div>
                <div class="kb-config-field">
                  <label class="form-label" for="${id('chunkOverlap')}">重叠字符</label>
                  <input class="form-input" type="number" id="${id('chunkOverlap')}" min="0" value="${config.chunk_overlap}">
                </div>
                <div class="kb-config-field">
                  <label class="form-label" for="${id('minChunkChars')}">最小片段</label>
                  <input class="form-input" type="number" id="${id('minChunkChars')}" min="1" value="${config.min_chunk_chars}">
                </div>
              </div>
              <label class="form-label" for="${id('embBatchSize')}">Embedding 批大小</label>
              <input class="form-input" type="number" id="${id('embBatchSize')}" min="1" value="${config.embedding_batch_size}">
            </div>
            <div class="kb-config-group">
              <div class="kb-config-group-title">Chroma</div>
              <label class="form-label" for="${id('chromaPath')}">路径 / URL</label>
              <input class="form-input" id="${id('chromaPath')}" value="${escapeHtml(config.chroma_path)}" placeholder="留空=本地 data/chroma，或 http://host:port">
              <label class="form-label" for="${id('chromaCollection')}">共享 Collection</label>
              <input class="form-input" id="${id('chromaCollection')}" value="${escapeHtml(config.chroma_collection)}">
              ${chromaCredentials}
            </div>
          </div>
        </details>
        ${!showCredentials ? '<p class="kb-config-hint">本地部署会自动带出本机 Base URL；若选择云模型调用，请在创建后到索引配置里补充 API Key。</p>' : '<p class="kb-config-hint">本地部署默认走本机服务；云模型调用必须填写 Base URL 和 API Key。</p>'}
      </div>`;
  }

  function readKbConfigForm(root, prefix = '', { includeBasic = true } = {}) {
    const id = (base) => kbFieldId(prefix, base);
    const fieldValue = (base) => (root.querySelector('#' + id(base))?.value || '').trim();
    const defaults = kbDefaultConfig();
    const numOrDefault = (selector, fallback) => {
      const val = root.querySelector(selector)?.value;
      return val === '' || val == null ? fallback : Number(val);
    };
    const payload = {
      chunk_mode: root.querySelector('#' + id('chunkMode'))?.value || defaults.chunk_mode,
      chunk_size: numOrDefault('#' + id('chunkSize'), defaults.chunk_size),
      chunk_overlap: numOrDefault('#' + id('chunkOverlap'), defaults.chunk_overlap),
      min_chunk_chars: numOrDefault('#' + id('minChunkChars'), defaults.min_chunk_chars),
      embedding_model: fieldValue('embModel') || defaults.embedding_model,
      embedding_base_url: fieldValue('embBaseUrl') || defaults.embedding_base_url,
      embedding_dimension: numOrDefault('#' + id('embDim'), defaults.embedding_dimension),
      embedding_batch_size: numOrDefault('#' + id('embBatchSize'), defaults.embedding_batch_size),
      chroma_path: fieldValue('chromaPath'),
      chroma_collection: fieldValue('chromaCollection') || defaults.chroma_collection,
      top_k: numOrDefault('#' + id('topK'), defaults.top_k),
      score_threshold: numOrDefault('#' + id('scoreThreshold'), defaults.score_threshold),
    };
    if (includeBasic) {
      payload.name = fieldValue('kbName');
      payload.description = fieldValue('kbDescription');
      payload.tags = normalizeDataTags(fieldValue('kbTags'));
    }
    return payload;
  }

  function loadApiKbConfigs() {
    let configs = loadStoredArray(API_KB_CONFIGS_KEY);
    if (!configs.length) {
      const legacy = loadStoredObject('knowledge_api_config');
      if (legacy.name || legacy.url) {
        configs = [{
          id: 'api-' + Date.now(),
          provider: legacy.provider || 'dify',
          name: legacy.name || '',
          url: legacy.url || '',
          apiKey: legacy.apiKey || '',
          datasetId: legacy.datasetId || '',
          headers: legacy.headers || '',
          enabled: true,
        }];
        localStorage.setItem(API_KB_CONFIGS_KEY, JSON.stringify(configs));
      }
    }
    return configs.map((config) => ({ enabled: true, ...config }));
  }

  function saveApiKbConfigs(configs) {
    localStorage.setItem(API_KB_CONFIGS_KEY, JSON.stringify(configs));
    apiKbConfigs = configs;
  }

  function kbApiProviderLabel(provider) {
    return ({ dify: 'Dify', fastgpt: 'FastGPT', ragflow: 'RagFlow', custom: '自定义 API' })[provider] || provider;
  }

  function renderKbApiConfigForm(config = {}) {
    const value = {
      provider: config.provider || 'dify',
      name: config.name || '',
      url: config.url || '',
      apiKey: config.apiKey || '',
      datasetId: config.datasetId || '',
      headers: config.headers || '',
      tags: normalizeDataTags(config.tags),
    };
    return `
      <div class="kb-config-stack">
        <div class="kb-config-group">
          <div class="kb-config-group-title">接口知识库参数</div>
          <div class="kb-config-row">
            <div class="kb-config-field">
              <label class="form-label" for="modalApiProvider">知识库厂商</label>
              <select class="form-select" id="modalApiProvider">
                <option value="dify"${value.provider === 'dify' ? ' selected' : ''}>Dify</option>
                <option value="fastgpt"${value.provider === 'fastgpt' ? ' selected' : ''}>FastGPT</option>
                <option value="ragflow"${value.provider === 'ragflow' ? ' selected' : ''}>RagFlow</option>
                <option value="custom"${value.provider === 'custom' ? ' selected' : ''}>自定义 API</option>
              </select>
            </div>
            <div class="kb-config-field">
              <label class="form-label" for="modalApiName">知识库名称</label>
              <input class="form-input" id="modalApiName" value="${escapeHtml(value.name)}" placeholder="如：企业产品知识库">
            </div>
          </div>
          <label class="form-label" for="modalApiUrl">接口地址</label>
          <input class="form-input" id="modalApiUrl" value="${escapeHtml(value.url)}" placeholder="https://example.com/api/knowledge/search">
          <div class="kb-config-row">
            <div class="kb-config-field">
              <label class="form-label" for="modalApiKey">API Key</label>
              <input class="form-input" type="password" id="modalApiKey" value="${escapeHtml(value.apiKey)}" placeholder="输入接口密钥">
            </div>
            <div class="kb-config-field">
              <label class="form-label" for="modalApiDatasetId">知识库 ID</label>
              <input class="form-input" id="modalApiDatasetId" value="${escapeHtml(value.datasetId)}" placeholder="dataset / collection id">
            </div>
          </div>
          <label class="form-label" for="modalApiHeaders">请求 Header <span class="form-label-optional">(JSON，可选)</span></label>
          <textarea class="form-textarea" id="modalApiHeaders" rows="2" placeholder='{"X-Tenant-Id":"tenant-001"}'>${escapeHtml(value.headers)}</textarea>
          <label class="form-label" for="modalApiTags">数据标签 <span class="form-label-optional">(可选)</span></label>
          <input class="form-input" id="modalApiTags" value="${escapeHtml(normalizeDataTags(value.tags).join(', '))}" placeholder="逗号分隔，如：成本, 合同">
          <p class="kb-config-inline-hint">供 Agent 数据标签选择与匹配。</p>
        </div>
      </div>`;
  }

  function readKbApiConfigForm() {
    return {
      provider: document.getElementById('modalApiProvider')?.value || 'custom',
      name: getFieldValue('modalApiName'),
      url: getFieldValue('modalApiUrl'),
      apiKey: document.getElementById('modalApiKey')?.value.trim() || '',
      datasetId: getFieldValue('modalApiDatasetId'),
      headers: document.getElementById('modalApiHeaders')?.value.trim() || '',
      tags: normalizeDataTags(getFieldValue('modalApiTags')),
    };
  }

  function getSelfKbEnabledMap() {
    return loadStoredObject(KB_SELF_ENABLED_KEY) || {};
  }

  function isKbEnabled(type, id) {
    if (type === 'api') {
      const config = apiKbConfigs.find((item) => item.id === id);
      return config?.enabled !== false;
    }
    const map = getSelfKbEnabledMap();
    return map[String(id)] !== false;
  }

  function setKbEnabled(type, id, enabled) {
    if (type === 'api') {
      const configs = loadApiKbConfigs().map((item) => (
        item.id === id ? { ...item, enabled } : item
      ));
      saveApiKbConfigs(configs);
    } else {
      const map = getSelfKbEnabledMap();
      map[String(id)] = enabled;
      localStorage.setItem(KB_SELF_ENABLED_KEY, JSON.stringify(map));
    }
    renderKbConfigRegistry();
    updateChatKnowledgeBaseOptions();
    initOverview();
  }

  function toggleKbRegistryEnabled(type, id) {
    setKbEnabled(type, id, !isKbEnabled(type, id));
  }

  function openKbDetailModal() {
    const kb = knowledgeBases.find((item) => item.id === selectedKnowledgeBaseId);
    const title = document.getElementById('kbDetailModalTitle');
    if (title) title.textContent = kb ? `知识库配置 · ${kb.name}` : '知识库配置';
    kbDetailModal?.classList.add('open');
  }

  function closeKbDetailModal() {
    kbDetailModal?.classList.remove('open');
    stopKbPolling();
    if (selectedKnowledgeBaseId) getKnowledgeBaseCredentials(selectedKnowledgeBaseId);
  }

  function isKbRegistryItemActive(type, id) {
    if (!activeKbRegistry) return false;
    return activeKbRegistry.type === type && String(activeKbRegistry.id) === String(id);
  }

  function renderKbConfigRegistry() {
    const registry = document.getElementById('kbConfigRegistry');
    if (!registry) return;
    apiKbConfigs = loadApiKbConfigs();
    const items = [
      ...apiKbConfigs.map((config) => ({
        type: 'api',
        id: config.id,
        name: config.name || '未命名接口知识库',
        meta: `${kbApiProviderLabel(config.provider)} · ${config.url || '未填写接口地址'}`,
      })),
      ...knowledgeBases.map((kb) => ({
        type: 'self',
        id: kb.id,
        name: kb.name,
        meta: `${kb.document_count} 个文档 · ${kb.chunk_count} 个片段`,
      })),
    ];
    if (!items.length) {
      registry.innerHTML = '<div class="doc-empty-hint">暂无知识库配置，点击右上角「新增知识库」开始。</div>';
      return;
    }
    registry.innerHTML = `
      <div class="kb-registry-list">
        <div class="kb-registry-list-head">
          <span>名称</span>
          <span>类型</span>
          <span>说明</span>
          <span>操作</span>
        </div>
        <div class="kb-registry-rows">
          ${items.map((item) => {
            const active = isKbRegistryItemActive(item.type, item.id);
            const enabled = isKbEnabled(item.type, item.id);
            const typeLabel = item.type === 'api' ? 'API 接口' : '自定义';
            const typeClass = item.type === 'api' ? 'api' : 'self';
            const disabledClass = enabled ? '' : ' disabled-row';
            return `
              <div class="kb-registry-row ${active ? 'active' : ''}${disabledClass}">
                <div class="kb-registry-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
                <div class="kb-registry-type-cell">
                  <span class="kb-type-badge ${typeClass}">${typeLabel}</span>
                </div>
                <div class="kb-registry-meta" title="${escapeHtml(item.meta)}">${escapeHtml(item.meta)}</div>
                <div class="kb-registry-actions">
                  <span class="kb-enabled-status ${enabled ? 'online' : 'offline'}">${enabled ? '生效' : '失效'}</span>
                  <button class="btn-secondary kb-configure-btn" type="button"
                    data-registry-configure="1"
                    data-registry-type="${item.type}"
                    data-registry-id="${escapeHtml(String(item.id))}">配置</button>
                  <button class="btn-secondary kb-toggle-btn" type="button"
                    data-registry-toggle="1"
                    data-registry-type="${item.type}"
                    data-registry-id="${escapeHtml(String(item.id))}">${enabled ? '设为失效' : '设为生效'}</button>
                  <button class="btn-danger kb-delete-btn" type="button"
                    data-registry-delete="1"
                    data-registry-type="${item.type}"
                    data-registry-id="${escapeHtml(String(item.id))}">删除</button>
                </div>
              </div>`;
          }).join('')}
        </div>
      </div>`;
  }

  function setCreateKbModalType(type) {
    const value = type === 'self' ? 'self' : 'api';
    const typeSelect = document.getElementById('createKbType');
    const apiHost = document.getElementById('createKbApiFormHost');
    const selfHost = document.getElementById('createKbSelfFormHost');
    const testBtn = document.getElementById('testCreateKbApi');
    const deleteBtn = document.getElementById('deleteKbConfigBtn');
    if (typeSelect) typeSelect.value = value;
    if (apiHost) apiHost.hidden = value !== 'api';
    if (selfHost) selfHost.hidden = value !== 'self';
    if (testBtn) {
      testBtn.hidden = value !== 'api';
      if (value === 'api') testBtn.removeAttribute('hidden');
    }
    if (deleteBtn) deleteBtn.hidden = !(editingKbModal && editingKbModal.type === 'api' && value === 'api');
    setInlineStatus('createKbModalStatus', '', '');
  }

  function openKbConfigModal(options = {}) {
    const { type = 'api', editId = null } = options;
    editingKbModal = editId ? { type, id: editId } : null;
    const title = document.getElementById('createKbModalTitle');
    const submitBtn = document.getElementById('submitCreateKb');
    const typeSelect = document.getElementById('createKbType');
    const apiHost = document.getElementById('createKbApiFormHost');
    const selfHost = document.getElementById('createKbSelfFormHost');
    if (title) title.textContent = editId ? '编辑知识库配置' : '新增知识库配置';
    if (submitBtn) submitBtn.textContent = editId ? '保存' : (type === 'self' ? '创建' : '保存');
    if (typeSelect) typeSelect.disabled = Boolean(editId);
    if (apiHost) {
      const config = editId && type === 'api'
        ? apiKbConfigs.find((item) => item.id === editId) || {}
        : {};
      apiHost.innerHTML = renderKbApiConfigForm(config);
      bindKbApiConfigForm(apiHost);
    }
    if (selfHost) {
      if (type === 'self') {
        const config = editId
          ? knowledgeBases.find((item) => item.id === Number(editId)) || kbDefaultConfig()
          : kbDefaultConfig();
        selfHost.innerHTML = renderKbConfigForm(config, { prefix: 'create', showBasic: true, showCredentials: false });
        bindKbConfigForm(selfHost, 'create');
        syncEmbeddingPresetSelect(selfHost, 'create');
      } else {
        selfHost.innerHTML = '';
      }
    }
    setCreateKbModalType(type);
    createKbModal?.classList.add('open');
    if (type === 'api') document.getElementById('modalApiName')?.focus();
    else document.getElementById('createKbName')?.focus();
  }

  function closeCreateKbModal() {
    createKbModal?.classList.remove('open');
    editingKbModal = null;
    activeKbRegistry = null;
    const typeSelect = document.getElementById('createKbType');
    if (typeSelect) typeSelect.disabled = false;
    setInlineStatus('createKbModalStatus', '', '');
    renderKbConfigRegistry();
  }

  function kbApiProviderHint(provider) {
    return ({
      dify: '建议填写 Dify API 根地址，例如 https://api.dify.ai/v1',
      fastgpt: '建议填写 FastGPT 知识库接口完整地址',
      ragflow: '建议填写 RagFlow API 根地址，例如 http://host/api/v1',
      custom: '填写可访问的 HTTP(S) 检索接口地址',
    })[provider] || '填写可访问的 HTTP(S) 接口地址';
  }

  function bindKbApiConfigForm(root) {
    const providerEl = root?.querySelector('#modalApiProvider') || document.getElementById('modalApiProvider');
    const urlEl = root?.querySelector('#modalApiUrl') || document.getElementById('modalApiUrl');
    if (!providerEl || providerEl.dataset.bound === '1') return;
    providerEl.dataset.bound = '1';
    const syncHint = () => {
      if (urlEl) urlEl.placeholder = kbApiProviderHint(providerEl.value || 'custom');
    };
    providerEl.addEventListener('change', syncHint);
    syncHint();
  }

  async function testCreateKbApiConnection() {
    const value = readKbApiConfigForm();
    const statusEl = document.getElementById('createKbModalStatus');
    const btn = document.getElementById('testCreateKbApi');
    if (!/^https?:\/\//i.test(value.url || '')) {
      setInlineStatus('createKbModalStatus', '请输入有效的 HTTP(S) 接口地址', 'error');
      showAppToast('请先填写有效的接口地址', 'warn');
      statusEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      document.getElementById('modalApiUrl')?.focus();
      return;
    }
    if (btn) {
      btn.disabled = true;
      btn.textContent = '测试中...';
    }
    setInlineStatus('createKbModalStatus', '正在测试接口连接...', '');
    statusEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    try {
      const data = await knowledgeApi('/api-config/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: value.provider || 'custom',
          url: value.url,
          api_key: value.apiKey || '',
          dataset_id: value.datasetId || '',
          headers: value.headers || '',
        }),
      });
      const message = data.message || '连接成功';
      if (data.ok) {
        setInlineStatus('createKbModalStatus', message, 'ok');
        showAppToast(message, 'ok');
      } else {
        setInlineStatus('createKbModalStatus', message, 'error');
        showAppToast(message, 'warn');
      }
    } catch (error) {
      const message = error.message || '连接失败';
      setInlineStatus('createKbModalStatus', message, 'error');
      showAppToast(message, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '测试连接';
      }
    }
  }

  async function submitKbConfigModal() {
    const type = document.getElementById('createKbType')?.value === 'self' ? 'self' : 'api';
    const submitBtn = document.getElementById('submitCreateKb');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '保存中...';
    }
    try {
      if (type === 'api') {
        const value = readKbApiConfigForm();
        if (!value.name || !value.url) {
          setInlineStatus('createKbModalStatus', '请填写知识库名称和接口地址', 'error');
          return;
        }
        const configs = loadApiKbConfigs();
        if (editingKbModal?.type === 'api' && editingKbModal.id) {
          const index = configs.findIndex((item) => item.id === editingKbModal.id);
          if (index >= 0) configs[index] = { ...configs[index], ...value };
        } else {
          configs.push({ id: 'api-' + Date.now(), enabled: true, ...value });
        }
        saveApiKbConfigs(configs);
        closeCreateKbModal();
        renderKbConfigRegistry();
        initOverview();
        return;
      }

      const host = document.getElementById('createKbSelfFormHost');
      const payload = readKbConfigForm(host, 'create', { includeBasic: true });
      if (!payload.name) {
        setInlineStatus('createKbModalStatus', '请填写知识库名称', 'error');
        document.getElementById('createKbName')?.focus();
        return;
      }
      const created = await knowledgeApi('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      closeCreateKbModal();
      activeKbTab = 'documents';
      activeKbRegistry = { type: 'self', id: created.id };
      await loadKnowledgeBases(created.id, { openDetailModal: true });
    } catch (error) {
      setInlineStatus('createKbModalStatus', error.message || '保存失败', 'error');
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        const currentType = document.getElementById('createKbType')?.value === 'self' ? 'self' : 'api';
        submitBtn.textContent = editingKbModal ? '保存' : (currentType === 'self' ? '创建' : '保存');
      }
    }
  }

  async function deleteApiKbConfig() {
    if (!editingKbModal || editingKbModal.type !== 'api') return;
    const config = apiKbConfigs.find((item) => item.id === editingKbModal.id);
    if (!config) return;
    const ok = await confirmAppDialog({
      title: '删除接口知识库',
      subtitle: '配置将被永久移除',
      message: '删除后将无法在对话中继续选用该接口知识库，确认继续？',
      metaHtml: `即将删除：<strong>${escapeHtml(config.name || '未命名')}</strong>`,
      actionLabel: '确认删除',
    });
    if (!ok) return;
    const configs = loadApiKbConfigs().filter((item) => item.id !== editingKbModal.id);
    saveApiKbConfigs(configs);
    closeCreateKbModal();
    renderKbConfigRegistry();
    initOverview();
    showAppToast('接口知识库已删除', 'ok');
  }

  async function configureKbRegistryItem(type, id) {
    activeKbRegistry = { type, id };
    if (type === 'api') {
      selectedKnowledgeBaseId = null;
      renderKbConfigRegistry();
      openKbConfigModal({ type: 'api', editId: id });
      return;
    }
    await selectKnowledgeBase(Number(id));
    activeKbTab = 'documents';
    renderKbConfigRegistry();
    openKbDetailModal();
  }

  async function deleteKbRegistryItem(type, id) {
    if (type === 'api') {
      const config = apiKbConfigs.find((item) => item.id === id);
      if (!config) return;
      const ok = await confirmAppDialog({
        title: '删除接口知识库',
        subtitle: '配置将被永久移除',
        message: '删除后将无法在对话中继续选用该接口知识库，确认继续？',
        metaHtml: `即将删除：<strong>${escapeHtml(config.name || '未命名')}</strong>`,
        actionLabel: '确认删除',
      });
      if (!ok) return;
      saveApiKbConfigs(loadApiKbConfigs().filter((item) => item.id !== id));
      if (activeKbRegistry?.type === 'api' && activeKbRegistry.id === id) activeKbRegistry = null;
      renderKbConfigRegistry();
      initOverview();
      showAppToast('接口知识库已删除', 'ok');
      return;
    }
    const kb = knowledgeBases.find((item) => item.id === Number(id));
    if (!kb) return;
    const ok = await confirmAppDialog({
      title: '删除知识库',
      subtitle: '文档与向量将一并清除',
      message: '将删除该知识库下的全部文档、切片与向量索引，此操作不可恢复。',
      metaHtml: `即将删除：<strong>${escapeHtml(kb.name)}</strong>`,
      actionLabel: '确认删除',
    });
    if (!ok) return;
    selectedKnowledgeBaseId = kb.id;
    closeKbDetailModal();
    try {
      const credentials = getKnowledgeBaseCredentials();
      await knowledgeApi('/' + kb.id, {
        method: 'DELETE',
        headers: { 'X-Chroma-Api-Key': credentials.chromaApiKey },
      });
      const enabledMap = getSelfKbEnabledMap();
      delete enabledMap[String(kb.id)];
      localStorage.setItem(KB_SELF_ENABLED_KEY, JSON.stringify(enabledMap));
      clearStoredKbCredentials(kb.id);
      selectedKnowledgeBaseId = null;
      activeKbRegistry = null;
      localStorage.removeItem('selected_knowledge_base_id');
      await loadKnowledgeBases();
      showAppToast('知识库已删除', 'ok');
    } catch (error) {
      showAppToast('删除失败：' + (error.message || error), 'error');
    }
  }

  async function handleKbRegistryClick(type, id) {
    await configureKbRegistryItem(type, id);
  }

  function setKnowledgeMode(mode) {
    if (mode === 'self' && selectedKnowledgeBaseId) {
      openKbDetailModal();
      return;
    }
    if (mode === 'self' && !knowledgeBases.length) loadKnowledgeBases();
  }

  async function knowledgeApi(path, options = {}) {
    const response = await apiFetch('/api/knowledge-bases' + path, options);
    if (response.status === 204) return null;
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.detail || data.error || ('请求失败（HTTP ' + response.status + '）'));
    }
    return data;
  }

  function normalizeServiceBase(url) {
    const value = (url || '').trim().replace(/\/+$/, '');
    if (!value) return '';
    return value.replace(/\/embeddings$/, '');
  }

  function getKnowledgeBaseById(knowledgeBaseId = selectedKnowledgeBaseId) {
    return knowledgeBases.find((item) => item.id === Number(knowledgeBaseId)) || null;
  }

  function readKbCredentialsFromUi(knowledgeBaseId = selectedKnowledgeBaseId) {
    const id = Number(knowledgeBaseId) || 0;
    const stored = getStoredKbCredentials(id);
    if (id && id === selectedKnowledgeBaseId) {
      const embeddingInput = document.getElementById('embApiKey');
      const chromaInput = document.getElementById('chromaApiKey');
      if (embeddingInput || chromaInput) {
        const next = {
          embeddingApiKey: embeddingInput?.value.trim() || stored.embeddingApiKey || '',
          chromaApiKey: chromaInput?.value.trim() || stored.chromaApiKey || '',
        };
        setStoredKbCredentials(id, next);
        return next;
      }
    }
    return stored;
  }

  function resolveEmbeddingApiKey(knowledgeBaseId = selectedKnowledgeBaseId) {
    const explicit = readKbCredentialsFromUi(knowledgeBaseId).embeddingApiKey;
    if (explicit) return explicit;

    const kb = getKnowledgeBaseById(knowledgeBaseId);
    const baseUrl = document.getElementById('embBaseUrl')?.value?.trim()
      || kb?.embedding_base_url
      || LOCAL_EMBEDDING_BASE_URL;
    const model = document.getElementById('embModel')?.value?.trim() || kb?.embedding_model || '';
    // Local Xinference may run without auth; never invent a fake Bearer token.
    if (inferEmbeddingDeployMode(baseUrl, model) === 'local') return '';

    const active = getActiveModel();
    if (!kb || !active?.apiKey) return '';

    const embeddingBase = normalizeServiceBase(baseUrl);
    const chatBase = normalizeServiceBase(active.baseUrl);
    if (chatBase && embeddingBase === chatBase) return active.apiKey;
    if (!chatBase && embeddingBase === CLOUD_OPENAI_BASE_URL && active.provider === 'openai') {
      return active.apiKey;
    }
    return '';
  }

  function getEmbeddingKeyHint(knowledgeBaseId = selectedKnowledgeBaseId) {
    const kb = getKnowledgeBaseById(knowledgeBaseId);
    const baseUrl = kb?.embedding_base_url || LOCAL_EMBEDDING_BASE_URL;
    const isLocal = inferEmbeddingDeployMode(baseUrl, kb?.embedding_model || '') === 'local';
    if (isLocal) {
      return `本地 Embedding 服务已开启鉴权，请填写有效的 API Key（当前地址：${baseUrl}）。可在 Xinference 控制台创建 Key；若未开鉴权可留空。`;
    }
    return `请填写与 Embedding 服务匹配的 API Key（当前地址：${baseUrl}）。聊天模型的 Key 仅在双方 Base URL 一致时才会自动复用。`;
  }

  function isLocalEmbeddingConfig(knowledgeBaseId = selectedKnowledgeBaseId) {
    const kb = getKnowledgeBaseById(knowledgeBaseId);
    const baseUrl = document.getElementById('embBaseUrl')?.value?.trim()
      || kb?.embedding_base_url
      || LOCAL_EMBEDDING_BASE_URL;
    const model = document.getElementById('embModel')?.value?.trim() || kb?.embedding_model || '';
    return inferEmbeddingDeployMode(baseUrl, model) === 'local';
  }

  async function probeLocalEmbeddingAuthRequired(baseUrl) {
    const raw = (baseUrl || LOCAL_EMBEDDING_BASE_URL).trim().replace(/\/+$/, '');
    const root = raw.replace(/\/v1$/i, '');
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(`${root}/v1/cluster/auth`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const data = await response.json();
      return Boolean(data?.auth);
    } catch (_) {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function switchKbDetailTab(tabName) {
    activeKbTab = tabName;
    document.querySelectorAll('[data-live-kb-tab]').forEach((item) => {
      item.classList.toggle('active', item.dataset.liveKbTab === tabName);
    });
    document.querySelectorAll('[data-live-kb-panel]').forEach((item) => {
      item.classList.toggle('active', item.dataset.liveKbPanel === tabName);
    });
    if (tabName === 'chunks') loadChunks();
  }

  async function ensureEmbeddingApiKey(knowledgeBaseId = selectedKnowledgeBaseId) {
    const key = resolveEmbeddingApiKey(knowledgeBaseId);
    if (key) return key;

    const local = isLocalEmbeddingConfig(knowledgeBaseId);
    if (local) {
      const kb = getKnowledgeBaseById(knowledgeBaseId);
      const baseUrl = document.getElementById('embBaseUrl')?.value?.trim()
        || kb?.embedding_base_url
        || LOCAL_EMBEDDING_BASE_URL;
      const authRequired = await probeLocalEmbeddingAuthRequired(baseUrl);
      if (authRequired === false) return '';
    }

    alert(getEmbeddingKeyHint(knowledgeBaseId));
    switchKbDetailTab('settings');
    document.getElementById('embApiKey')?.focus();
    return null;
  }

  function getKnowledgeBaseCredentials(knowledgeBaseId = selectedKnowledgeBaseId) {
    const stored = readKbCredentialsFromUi(knowledgeBaseId);
    return {
      embeddingApiKey: resolveEmbeddingApiKey(knowledgeBaseId),
      chromaApiKey: stored.chromaApiKey || '',
    };
  }

  function loadStoredChatKnowledgeBaseIds() {
    try {
      const raw = localStorage.getItem('chat_knowledge_base_ids');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.map(Number).filter((id) => Number.isFinite(id) && id > 0);
        }
      }
    } catch (_) { /* ignore */ }
    const legacy = Number(localStorage.getItem('chat_knowledge_base_id') || 0);
    return legacy > 0 ? [legacy] : [];
  }

  function saveSelectedChatKnowledgeBaseIds(ids) {
    const normalized = [...new Set((ids || []).map(Number).filter((id) => Number.isFinite(id) && id > 0))];
    localStorage.setItem('chat_knowledge_base_ids', JSON.stringify(normalized));
    if (normalized.length === 1) localStorage.setItem('chat_knowledge_base_id', String(normalized[0]));
    else localStorage.removeItem('chat_knowledge_base_id');
    return normalized;
  }

  function getSelectedChatKnowledgeBaseIds() {
    const list = document.getElementById('chatKbPickerList');
    if (!list) return loadStoredChatKnowledgeBaseIds();
    return [...list.querySelectorAll('input[type="checkbox"][data-kb-id]:checked')]
      .map((input) => Number(input.dataset.kbId))
      .filter((id) => Number.isFinite(id) && id > 0);
  }

  function syncChatKbPickerButton(ids = getSelectedChatKnowledgeBaseIds()) {
    const btn = document.getElementById('chatKbPickerBtn');
    if (!btn) return;
    const permitted = getPermittedChatKnowledgeBaseIds();
    if (!permitted.length) {
      btn.textContent = '暂无知识库权限';
      btn.title = '当前账号没有可访问的知识库';
      return;
    }
    if (!ids.length) {
      btn.textContent = '请选择知识库';
      btn.title = '列表已按你的权限过滤';
      return;
    }
    const names = ids
      .map((id) => knowledgeBases.find((kb) => Number(kb.id) === Number(id))?.name)
      .filter(Boolean);
    if (ids.length === 1) {
      btn.textContent = names[0] || `知识库 #${ids[0]}`;
    } else {
      btn.textContent = `已选 ${ids.length} 个知识库`;
    }
    btn.title = names.length ? names.join('、') : `已选 ${ids.length} 个知识库`;
  }

  function updateChatKnowledgeBaseOptions() {
    const list = document.getElementById('chatKbPickerList');
    if (!list) return;
    const enabled = knowledgeBases.filter((kb) => isKbEnabled('self', kb.id));
    const permittedIds = enabled.map((kb) => Number(kb.id)).filter((id) => Number.isFinite(id) && id > 0);
    let selected = loadStoredChatKnowledgeBaseIds().filter((id) => permittedIds.includes(id));
    // 无历史选择时，默认勾选当前用户有权限的全部知识库
    if (!selected.length && permittedIds.length) {
      selected = permittedIds.slice();
    }
    const selectedSet = new Set(selected);
    if (!enabled.length) {
      list.innerHTML = '<div class="chat-kb-picker-empty">暂无知识库权限</div>';
      saveSelectedChatKnowledgeBaseIds([]);
      syncChatKbPickerButton([]);
      return;
    }
    list.innerHTML = enabled.map((kb) => `
      <label class="chat-kb-picker-item">
        <input type="checkbox" data-kb-id="${kb.id}"${selectedSet.has(Number(kb.id)) ? ' checked' : ''}>
        <span>${escapeHtml(kb.name)}</span>
      </label>`).join('');
    const ids = getSelectedChatKnowledgeBaseIds();
    saveSelectedChatKnowledgeBaseIds(ids);
    syncChatKbPickerButton(ids);
  }

  function bindChatKbPicker() {
    const picker = document.getElementById('chatKbPicker');
    const btn = document.getElementById('chatKbPickerBtn');
    const menu = document.getElementById('chatKbPickerMenu');
    const list = document.getElementById('chatKbPickerList');
    if (!picker || !btn || !menu || picker.dataset.bound) return;
    picker.dataset.bound = '1';

    const closeMenu = () => { menu.hidden = true; };

    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      menu.hidden = !menu.hidden;
      document.getElementById('chatDsPickerMenu') && (document.getElementById('chatDsPickerMenu').hidden = true);
      document.getElementById('chatAgentPickerMenu') && (document.getElementById('chatAgentPickerMenu').hidden = true);
    });
    menu.addEventListener('click', (event) => event.stopPropagation());
    document.addEventListener('click', closeMenu);

    list?.addEventListener('change', (event) => {
      const input = event.target.closest('input[type="checkbox"][data-kb-id]');
      if (!input) return;
      const ids = getSelectedChatKnowledgeBaseIds();
      saveSelectedChatKnowledgeBaseIds(ids);
      syncChatKbPickerButton(ids);
    });
  }

  function loadStoredChatDataSourceIds() {
    try {
      const raw = localStorage.getItem('chat_data_source_ids');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.map(Number).filter((id) => Number.isFinite(id) && id > 0)
        : [];
    } catch (_) {
      return [];
    }
  }

  function saveSelectedChatDataSourceIds(ids) {
    const normalized = [...new Set((ids || []).map(Number).filter((id) => Number.isFinite(id) && id > 0))];
    localStorage.setItem('chat_data_source_ids', JSON.stringify(normalized));
    return normalized;
  }

  function getSelectedChatDataSourceIds() {
    const list = document.getElementById('chatDsPickerList');
    if (!list) return loadStoredChatDataSourceIds();
    return [...list.querySelectorAll('input[type="checkbox"][data-ds-id]:checked')]
      .map((input) => Number(input.dataset.dsId))
      .filter((id) => Number.isFinite(id) && id > 0);
  }

  function syncChatDsPickerButton(ids = getSelectedChatDataSourceIds()) {
    const btn = document.getElementById('chatDsPickerBtn');
    if (!btn) return;
    const permitted = getPermittedChatDataSourceIds();
    if (!permitted.length) {
      btn.textContent = '暂无数据源权限';
      btn.title = '当前账号没有可访问的数据源';
      return;
    }
    if (!ids.length) {
      btn.textContent = '请选择数据源';
      btn.title = '列表已按你的权限过滤';
      return;
    }
    const names = ids
      .map((id) => dataSources.find((ds) => Number(ds.id) === Number(id))?.name)
      .filter(Boolean);
    btn.textContent = ids.length === 1 ? (names[0] || `数据源 #${ids[0]}`) : `已选 ${ids.length} 个数据源`;
    btn.title = names.length ? names.join('、') : btn.textContent;
  }

  function updateChatDataSourceOptions() {
    const list = document.getElementById('chatDsPickerList');
    if (!list) return;
    const onlineSources = (dataSources || []).filter((ds) => isDatasourceOnline(ds.id));
    const permittedIds = getPermittedChatDataSourceIds().filter((id) => isDatasourceOnline(id));
    let selected = loadStoredChatDataSourceIds().filter((id) => permittedIds.includes(id));
    if (!selected.length && permittedIds.length) {
      selected = permittedIds.slice();
    }
    const selectedSet = new Set(selected);
    if (!onlineSources.length) {
      list.innerHTML = '<div class="chat-kb-picker-empty">暂无已上线数据源</div>';
      saveSelectedChatDataSourceIds([]);
      syncChatDsPickerButton([]);
      return;
    }
    list.innerHTML = onlineSources.map((ds) => `
      <label class="chat-kb-picker-item">
        <input type="checkbox" data-ds-id="${ds.id}"${selectedSet.has(Number(ds.id)) ? ' checked' : ''}>
        <span>${escapeHtml(ds.name)} <small style="color:var(--text-muted)">(${escapeHtml(isApiDs(ds) ? 'HTTP接口' : ds.type)} · ${isApiDs(ds) || isDsQueryOnly(ds) ? '仅查询' : '可写入'})</small></span>
      </label>`).join('');
    const ids = getSelectedChatDataSourceIds();
    saveSelectedChatDataSourceIds(ids);
    syncChatDsPickerButton(ids);
  }

  function bindChatDsPicker() {
    const picker = document.getElementById('chatDsPicker');
    const btn = document.getElementById('chatDsPickerBtn');
    const menu = document.getElementById('chatDsPickerMenu');
    const list = document.getElementById('chatDsPickerList');
    if (!picker || !btn || !menu || picker.dataset.bound) return;
    picker.dataset.bound = '1';

    const closeMenu = () => { menu.hidden = true; };
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      menu.hidden = !menu.hidden;
      document.getElementById('chatKbPickerMenu') && (document.getElementById('chatKbPickerMenu').hidden = true);
      document.getElementById('chatAgentPickerMenu') && (document.getElementById('chatAgentPickerMenu').hidden = true);
    });
    menu.addEventListener('click', (event) => event.stopPropagation());
    document.addEventListener('click', closeMenu);

    list?.addEventListener('change', (event) => {
      const input = event.target.closest('input[type="checkbox"][data-ds-id]');
      if (!input) return;
      const ids = getSelectedChatDataSourceIds();
      saveSelectedChatDataSourceIds(ids);
      syncChatDsPickerButton(ids);
    });
  }

  async function loadKnowledgeBases(selectId, { openDetailModal = false } = {}) {
    try {
      knowledgeBases = await knowledgeApi('');
      updateChatKnowledgeBaseOptions();
      apiKbConfigs = loadApiKbConfigs();
      renderKbConfigRegistry();
      const requested = Number(selectId) || selectedKnowledgeBaseId;
      const selected = knowledgeBases.find((kb) => kb.id === requested);
      if (selected && selectId) {
        await selectKnowledgeBase(selected.id);
        if (openDetailModal) openKbDetailModal();
      } else if (!selectId) {
        selectedKnowledgeBaseId = null;
        activeKbRegistry = null;
      }
      initOverview();
    } catch (error) {
      const registry = document.getElementById('kbConfigRegistry');
      if (registry) registry.innerHTML = `<div class="doc-empty-hint error-text">${escapeHtml(error.message)}</div>`;
    }
  }

  async function selectKnowledgeBase(id) {
    const kb = knowledgeBases.find((item) => item.id === Number(id));
    if (!kb) return;
    if (selectedKnowledgeBaseId) getKnowledgeBaseCredentials(selectedKnowledgeBaseId);
    selectedKnowledgeBaseId = kb.id;
    activeKbRegistry = { type: 'self', id: kb.id };
    localStorage.setItem('selected_knowledge_base_id', String(kb.id));
    chunkPage = 1;
    renderKbConfigRegistry();
    renderKnowledgeBaseDetail(kb);
    await Promise.all([loadDocuments(), loadChunks()]);
  }

  function renderKnowledgeBaseDetail(kb) {
    const detail = document.getElementById('kbDetailPane');
    if (!detail) return;
    const tabClass = (name) => (activeKbTab === name ? 'active' : '');
    detail.innerHTML = `
      <div class="kb-detail-header">
        <div><h3>${escapeHtml(kb.name)}</h3><p>${escapeHtml(kb.description || '未填写描述')}</p></div>
        <div class="kb-detail-actions">
          <span id="kbSaveStatus" class="kb-save-status" hidden></span>
          <button class="btn-secondary" data-kb-action="save" id="kbSaveBtn">保存配置</button>
        </div>
      </div>
      <div class="kb-sub-nav">
        <button class="kb-sub-nav-item ${tabClass('documents')}" data-live-kb-tab="documents">文档</button>
        <button class="kb-sub-nav-item ${tabClass('chunks')}" data-live-kb-tab="chunks">片段</button>
        <button class="kb-sub-nav-item ${tabClass('settings')}" data-live-kb-tab="settings">索引配置</button>
        <button class="kb-sub-nav-item ${tabClass('retrieval')}" data-live-kb-tab="retrieval">检索测试</button>
      </div>
      <div class="kb-live-tabs">
        <section class="kb-live-tab ${tabClass('documents')}" data-live-kb-panel="documents">
          <div class="kb-section">
            <div class="kb-section-title">文档与索引状态</div>
            <div id="docList" class="doc-list"><div class="doc-empty-hint">加载中...</div></div>
            <div class="kb-doc-actions">
              <button class="btn-add-model" id="addDocBtn" type="button">上传文档</button>
              <button class="btn-secondary" id="addDocTextBtn" type="button">录入文本</button>
              <button class="btn-secondary" id="addDocUrlBtn" type="button">录入网页</button>
            </div>
            <input type="file" id="docFileInput" multiple accept=".pdf,.docx,.txt,.md,.csv,.xlsx,.pptx" hidden>
            <small class="kb-help">支持上传文件、粘贴文本，或输入公开网页 URL 自动抓取正文并索引。</small>
          </div>
        </section>
        <section class="kb-live-tab ${tabClass('chunks')}" data-live-kb-panel="chunks">
          <div class="kb-section">
            <div class="kb-section-title">片段浏览</div>
            <div class="kb-search-row">
              <input class="form-input" id="chunkSearch" placeholder="搜索片段内容">
              <button class="btn-secondary" data-kb-action="search-chunks">搜索</button>
            </div>
            <div id="chunkList"></div>
            <div id="chunkPagination" class="chunk-pagination"></div>
          </div>
        </section>
        <section class="kb-live-tab ${tabClass('settings')}" data-live-kb-panel="settings">
          ${renderKbConfigForm(kb, { showBasic: true, showCredentials: true, showEmbTest: true })}
        </section>
        <section class="kb-live-tab ${tabClass('retrieval')}" data-live-kb-panel="retrieval">
          <div class="kb-section">
            <div class="kb-section-title">检索测试</div>
            <textarea class="form-textarea" id="retrievalQuery" placeholder="输入要检索的问题"></textarea>
            <button class="btn-primary" data-kb-action="retrieve">开始检索</button>
            <div id="retrievalResults" class="retrieval-results"></div>
          </div>
        </section>
      </div>`;
    bindKbConfigForm(detail, '');
    syncEmbeddingPresetSelect(detail);
    const credentials = getStoredKbCredentials(kb.id);
    const embApiKey = document.getElementById('embApiKey');
    const chromaApiKey = document.getElementById('chromaApiKey');
    if (embApiKey) embApiKey.value = credentials.embeddingApiKey || '';
    if (chromaApiKey) chromaApiKey.value = credentials.chromaApiKey || '';
  }

  function openCreateKbModal() {
    openKbConfigModal({ type: 'api' });
  }

  function createKnowledgeBase() {
    openKbConfigModal({ type: 'self' });
  }

  async function submitCreateKnowledgeBase() {
    await submitKbConfigModal();
  }

  function knowledgeBaseFormPayload() {
    const detail = document.getElementById('kbDetailPane');
    if (!detail) return readKbConfigForm(document, '', { includeBasic: true });
    return readKbConfigForm(detail, '', { includeBasic: true });
  }

  function showAppToast(message, type = 'ok', duration = 3200) {
    const host = document.getElementById('appToastHost');
    if (!host) return;
    const toast = document.createElement('div');
    const tone = type === 'error' ? 'error' : type === 'warn' ? 'warn' : 'ok';
    toast.className = 'app-toast ' + tone;
    toast.textContent = message;
    host.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('show'));
    window.setTimeout(() => {
      toast.classList.remove('show');
      window.setTimeout(() => toast.remove(), 220);
    }, duration);
  }

  function openDpTab(tabName) {
    const panel = document.getElementById('panel-dataprocess');
    const btn = panel?.querySelector(`[data-dp-tab="${tabName}"]`);
    if (btn) btn.click();
  }

  function summarizePipelineRun(run) {
    const steps = Array.isArray(run?.step_runs) ? run.step_runs : [];
    const totalRows = steps.reduce((sum, step) => sum + (Number(step.row_count) || 0), 0);
    const stepLines = steps.map((step) => {
      const rows = Number(step.row_count) || 0;
      const msg = step.message ? ` · ${escapeHtml(step.message)}` : '';
      return `${escapeHtml(step.step_name || '步骤')} [${escapeHtml(step.step_type || '-')}] ${escapeHtml(step.status || '-')} · ${rows} 行${msg}`;
    });
    return { steps, totalRows, stepLines };
  }

  function setKbSaveStatus(message, type = 'ok') {
    const status = document.getElementById('kbSaveStatus');
    if (!status) return;
    status.hidden = !message;
    status.textContent = message || '';
    status.className = 'kb-save-status' + (type ? ' ' + type : '');
  }

  async function saveKnowledgeBase() {
    if (!selectedKnowledgeBaseId) return;
    const currentTab = activeKbTab;
    const saveBtn = document.getElementById('kbSaveBtn');
    // Persist credential fields before re-render; API calls still use resolveEmbeddingApiKey().
    readKbCredentialsFromUi(selectedKnowledgeBaseId);
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = '保存中...';
    }
    setKbSaveStatus('正在保存...', '');
    try {
      await knowledgeApi('/' + selectedKnowledgeBaseId, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(knowledgeBaseFormPayload()),
      });
      activeKbTab = currentTab || 'settings';
      await loadKnowledgeBases(selectedKnowledgeBaseId);
      if (!document.getElementById('kbDetailModal')?.classList.contains('open')) {
        openKbDetailModal();
      }
      setKbSaveStatus('已保存', 'ok');
      showAppToast('配置已保存。新配置将在后续上传或重试索引时生效。', 'ok');
      window.setTimeout(() => setKbSaveStatus('', 'ok'), 2500);
    } catch (error) {
      setKbSaveStatus('保存失败', 'error');
      showAppToast('保存失败：' + (error.message || '未知错误'), 'error');
    } finally {
      const btn = document.getElementById('kbSaveBtn');
      if (btn) {
        btn.disabled = false;
        btn.textContent = '保存配置';
      }
    }
  }

  async function deleteKnowledgeBase() {
    const kb = knowledgeBases.find((item) => item.id === selectedKnowledgeBaseId);
    if (!kb) return;
    const ok = await confirmAppDialog({
      title: '删除知识库',
      subtitle: '文档与向量将一并清除',
      message: '将删除该知识库下的全部文档、切片与向量索引，此操作不可恢复。',
      metaHtml: `即将删除：<strong>${escapeHtml(kb.name)}</strong>`,
      actionLabel: '确认删除',
    });
    if (!ok) return;
    try {
      const credentials = getKnowledgeBaseCredentials();
      await knowledgeApi('/' + kb.id, {
        method: 'DELETE',
        headers: { 'X-Chroma-Api-Key': credentials.chromaApiKey },
      });
      selectedKnowledgeBaseId = null;
      activeKbRegistry = null;
      clearStoredKbCredentials(kb.id);
      localStorage.removeItem('selected_knowledge_base_id');
      closeKbDetailModal();
      await loadKnowledgeBases();
      showAppToast('知识库已删除', 'ok');
    } catch (error) {
      showAppToast('删除失败：' + (error.message || error), 'error');
    }
  }

  async function loadDocuments(options = {}) {
    if (!selectedKnowledgeBaseId) return;
    const list = document.getElementById('docList');
    try {
      const documents = await knowledgeApi('/' + selectedKnowledgeBaseId + '/documents');
      if (!list) return;
      const fingerprint = documents.map((doc) => `${doc.id}:${doc.status}:${doc.chunk_count}:${doc.error || ''}`).join('|');
      if (!(options.fromPoll && fingerprint === lastDocFingerprint)) {
        lastDocFingerprint = fingerprint;
        list.innerHTML = documents.length ? documents.map((doc) => `
          <div class="doc-item">
            <div class="doc-info">
              <div class="doc-name">${escapeHtml(doc.filename)}</div>
              <div class="doc-meta">${formatFileSize(doc.size)} · ${doc.chunk_count} 个片段${doc.error ? ' · ' + escapeHtml(doc.error) : ''}</div>
            </div>
            <span class="kb-status ${escapeHtml(doc.status)}">${statusLabel(doc.status)}</span>
            <div class="doc-actions">
              ${doc.status === 'failed' ? `<button class="doc-action-btn" data-doc-action="retry" data-id="${doc.id}">重试</button>` : ''}
              <button class="doc-action-btn danger" data-doc-action="delete" data-id="${doc.id}">删除</button>
            </div>
          </div>`).join('') : '<div class="doc-empty-hint">暂未上传文档。</div>';
      }
      const processing = documents.some((doc) => doc.status === 'pending' || doc.status === 'processing');
      if (processing) {
        scheduleKbPolling();
      } else {
        const wasPolling = !!kbPollTimer || options.fromPoll;
        stopKbPolling();
        if (wasPolling) {
          // Light refresh: update registry counts without remounting the whole detail pane.
          try {
            knowledgeBases = await knowledgeApi('');
            renderKbConfigRegistry();
            updateChatKnowledgeBaseOptions();
          } catch (_) { /* ignore */ }
        }
      }
    } catch (error) {
      if (list) list.innerHTML = `<div class="doc-empty-hint error-text">${escapeHtml(error.message)}</div>`;
    }
  }

  function statusLabel(status) {
    return ({ pending: '等待上', processing: '处理上', completed: '已完成', failed: '失败' })[status] || status;
  }

  function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  async function uploadDocuments(files) {
    if (!selectedKnowledgeBaseId || !files?.length) return;
    const embeddingApiKey = await ensureEmbeddingApiKey();
    if (embeddingApiKey === null) return;
    const credentials = getKnowledgeBaseCredentials();
    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      form.append('embedding_api_key', embeddingApiKey || '');
      form.append('chroma_api_key', credentials.chromaApiKey);
      try {
        await knowledgeApi('/' + selectedKnowledgeBaseId + '/documents', { method: 'POST', body: form });
      } catch (error) {
        alert(file.name + ' 上传失败：' + error.message);
      }
    }
    await loadDocuments();
  }

  async function retryDocument(documentId) {
    const embeddingApiKey = await ensureEmbeddingApiKey();
    if (embeddingApiKey === null) return;
    const credentials = getKnowledgeBaseCredentials();
    const form = new FormData();
    form.append('embedding_api_key', embeddingApiKey || '');
    form.append('chroma_api_key', credentials.chromaApiKey);
    try {
      await knowledgeApi(`/${selectedKnowledgeBaseId}/documents/${documentId}/retry`, { method: 'POST', body: form });
      await loadDocuments();
    } catch (error) {
      alert('重试失败：' + error.message);
    }
  }

  async function deleteDocument(documentId) {
    const ok = await confirmAppDialog({
      title: '删除文档',
      subtitle: '相关向量将同步移除',
      message: '确定删除该文档及其已索引的向量片段吗？删除后不可恢复。',
      actionLabel: '确认删除',
    });
    if (!ok) return;
    try {
      const credentials = getKnowledgeBaseCredentials();
      await knowledgeApi(`/${selectedKnowledgeBaseId}/documents/${documentId}`, {
        method: 'DELETE',
        headers: { 'X-Chroma-Api-Key': credentials.chromaApiKey },
      });
      await Promise.all([loadDocuments(), loadChunks()]);
      showAppToast('文档已删除', 'ok');
    } catch (error) {
      showAppToast('删除失败：' + (error.message || error), 'error');
    }
  }

  async function loadChunks(targetChunkId) {
    if (!selectedKnowledgeBaseId) return;
    const list = document.getElementById('chunkList');
    if (!list) return;
    const search = document.getElementById('chunkSearch')?.value.trim() || '';
    try {
      const data = await knowledgeApi(`/${selectedKnowledgeBaseId}/chunks?page=${chunkPage}&page_size=10&search=${encodeURIComponent(search)}`);
      list.innerHTML = data.items.length ? data.items.map((chunk) => `
        <article class="chunk-card ${Number(targetChunkId) === chunk.id ? 'highlight' : ''}" data-chunk-id="${chunk.id}">
          <header>${escapeHtml(chunk.document_name)} · #${chunk.position + 1}${chunk.metadata.page ? ' · 第' + chunk.metadata.page + ' 页' : ''}${chunk.metadata.sheet ? ' · ' + escapeHtml(chunk.metadata.sheet) : ''}</header>
          <p>${escapeHtml(chunk.content)}</p>
        </article>`).join('') : '<div class="doc-empty-hint">没有匹配的片段</div>';
      const pages = Math.max(1, Math.ceil(data.total / data.page_size));
      const pagination = document.getElementById('chunkPagination');
      if (pagination) pagination.innerHTML = `
        <button class="btn-secondary" data-chunk-page="${Math.max(1, chunkPage - 1)}" ${chunkPage <= 1 ? 'disabled' : ''}>上一页</button>
        <span>${chunkPage} / ${pages}（${data.total} 条）</span>
        <button class="btn-secondary" data-chunk-page="${Math.min(pages, chunkPage + 1)}" ${chunkPage >= pages ? 'disabled' : ''}>下一页</button>`;
      document.querySelector('.chunk-card.highlight')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (error) {
      list.innerHTML = `<div class="doc-empty-hint error-text">${escapeHtml(error.message)}</div>`;
    }
  }

  async function testEmbeddingConnection() {
    const result = document.getElementById('embTestResult');
    if (result) {
      result.hidden = false;
      result.textContent = '准备测试...';
      result.className = 'test-result';
    }
    const payload = knowledgeBaseFormPayload();
    if (!selectedKnowledgeBaseId) {
      if (result) {
        result.textContent = '请先保存知识库后再测试 Embedding';
        result.className = 'test-result error';
      }
      showAppToast('请先保存知识库后再测试', 'warn');
      return;
    }
    const isLocal = inferEmbeddingDeployMode(payload.embedding_base_url, payload.embedding_model) === 'local';
    let embeddingApiKey = resolveEmbeddingApiKey() || '';
    if (!embeddingApiKey) {
      if (isLocal) {
        if (result) result.textContent = '正在检测本地 Embedding 服务...';
        const authRequired = await probeLocalEmbeddingAuthRequired(payload.embedding_base_url);
        if (authRequired !== false) {
          const hint = getEmbeddingKeyHint();
          if (result) {
            result.textContent = hint;
            result.className = 'test-result error';
          }
          alert(hint);
          document.getElementById('embApiKey')?.focus();
          return;
        }
      } else {
        embeddingApiKey = await ensureEmbeddingApiKey();
        if (embeddingApiKey === null) {
          if (result) {
            result.textContent = '请先填写 Embedding API Key';
            result.className = 'test-result error';
          }
          return;
        }
      }
    }
    const form = new FormData();
    form.append('embedding_api_key', embeddingApiKey);
    form.append('embedding_model', payload.embedding_model || '');
    form.append('embedding_base_url', payload.embedding_base_url || '');
    if (payload.embedding_dimension != null) {
      form.append('embedding_dimension', String(payload.embedding_dimension));
    }
    if (result) { result.hidden = false; result.textContent = '测试中...'; result.className = 'test-result'; }
    try {
      const data = await knowledgeApi(`/${selectedKnowledgeBaseId}/embedding/test`, { method: 'POST', body: form });
      if (result) { result.textContent = '连接成功，向量维度：' + data.dimension; result.className = 'test-result success'; }
      showAppToast('Embedding 连接成功', 'ok');
    } catch (error) {
      if (result) { result.textContent = error.message; result.className = 'test-result error'; }
      showAppToast(error.message || 'Embedding 测试失败', 'error');
    }
  }

  async function runRetrievalTest() {
    const query = document.getElementById('retrievalQuery')?.value.trim();
    const result = document.getElementById('retrievalResults');
    if (!query || !result) return;
    const credentials = getKnowledgeBaseCredentials();
    const configuredThreshold = Number(document.getElementById('scoreThreshold')?.value);
    const threshold = Number.isFinite(configuredThreshold) ? configuredThreshold : 0.5;
    const topK = Number(document.getElementById('topK')?.value) || 5;
    result.innerHTML = '<div class="doc-empty-hint">检索中...</div>';

    const requestRetrieve = async (scoreThreshold) => knowledgeApi(`/${selectedKnowledgeBaseId}/retrieve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        embedding_api_key: credentials.embeddingApiKey,
        chroma_api_key: credentials.chromaApiKey,
        top_k: topK,
        score_threshold: scoreThreshold,
      }),
    });

    const renderHits = (items, { nearMiss = false } = {}) => {
      if (!items.length) {
        result.innerHTML = '<div class="doc-empty-hint">没有检索到相关片段</div>';
        return;
      }
      const tip = nearMiss
        ? `<div class="doc-empty-hint">未达到阈值 ${threshold.toFixed(2)}（最高 ${(Math.max(...items.map((i) => Number(i.score))) || 0).toFixed(4)}）。下列为最相近结果，可下调「相似度阈值」后保存。</div>`
        : '';
      result.innerHTML = tip + items.map((item) => {
        const score = Number(item.score);
        const pass = score >= threshold;
        return `
        <article class="retrieval-card${pass ? '' : ' near-miss'}">
          <header>${escapeHtml(item.document)} · 相似度 ${score.toFixed(4)}${pass ? '' : '（未达阈值）'}</header>
          <p>${escapeHtml(item.content)}</p>
        </article>`;
      }).join('');
    };

    try {
      const data = await requestRetrieve(threshold);
      if (data.results.length) {
        renderHits(data.results);
        return;
      }
      const fallback = await requestRetrieve(0);
      renderHits(fallback.results || [], { nearMiss: true });
    } catch (error) {
      result.innerHTML = `<div class="doc-empty-hint error-text">${escapeHtml(error.message)}</div>`;
    }
  }

  function initKnowledgeBasePanel() {
    const panel = document.getElementById('panel-kb');
    if (!panel) return;
    loadKnowledgeBases();

    if (panel.dataset.kbBound) return;
    panel.dataset.kbBound = '1';
    document.getElementById('addKbConfigBtn')?.addEventListener('click', () => openKbConfigModal({ type: 'api' }));
    document.getElementById('closeCreateKb')?.addEventListener('click', closeCreateKbModal);
    document.getElementById('cancelCreateKb')?.addEventListener('click', closeCreateKbModal);
    document.getElementById('submitCreateKb')?.addEventListener('click', submitKbConfigModal);
    document.getElementById('testCreateKbApi')?.addEventListener('click', testCreateKbApiConnection);
    document.getElementById('deleteKbConfigBtn')?.addEventListener('click', deleteApiKbConfig);
    document.getElementById('createKbType')?.addEventListener('change', (event) => {
      const type = event.target.value === 'self' ? 'self' : 'api';
      const selfHost = document.getElementById('createKbSelfFormHost');
      if (type === 'self' && selfHost && !selfHost.innerHTML.trim()) {
        selfHost.innerHTML = renderKbConfigForm(kbDefaultConfig(), { prefix: 'create', showBasic: true, showCredentials: false });
        bindKbConfigForm(selfHost, 'create');
        syncEmbeddingPresetSelect(selfHost, 'create');
      }
      const submitBtn = document.getElementById('submitCreateKb');
      if (submitBtn && !editingKbModal) submitBtn.textContent = type === 'self' ? '创建' : '保存';
      setCreateKbModalType(type);
    });
    document.getElementById('kbConfigRegistry')?.addEventListener('click', (event) => {
      const configureBtn = event.target.closest('[data-registry-configure]');
      if (configureBtn) {
        configureKbRegistryItem(configureBtn.dataset.registryType, configureBtn.dataset.registryId);
        return;
      }
      const toggleBtn = event.target.closest('[data-registry-toggle]');
      if (toggleBtn) {
        toggleKbRegistryEnabled(toggleBtn.dataset.registryType, toggleBtn.dataset.registryId);
        return;
      }
      const deleteBtn = event.target.closest('[data-registry-delete]');
      if (deleteBtn) {
        deleteKbRegistryItem(deleteBtn.dataset.registryType, deleteBtn.dataset.registryId);
      }
    });
    document.getElementById('closeKbDetail')?.addEventListener('click', closeKbDetailModal);
    document.getElementById('closeAddKbText')?.addEventListener('click', closeKbTextModal);
    document.getElementById('cancelAddKbText')?.addEventListener('click', closeKbTextModal);
    document.getElementById('saveKbTextBtn')?.addEventListener('click', submitKbTextDocument);
    document.getElementById('kbTextContent')?.addEventListener('input', updateKbTextCount);
    document.getElementById('addKbTextModal')?.addEventListener('click', (event) => {
      if (event.target === event.currentTarget) closeKbTextModal();
    });
    document.getElementById('closeAddKbUrl')?.addEventListener('click', closeKbUrlModal);
    document.getElementById('cancelAddKbUrl')?.addEventListener('click', closeKbUrlModal);
    document.getElementById('saveKbUrlBtn')?.addEventListener('click', submitKbUrlDocument);
    document.getElementById('addKbUrlModal')?.addEventListener('click', (event) => {
      if (event.target === event.currentTarget) closeKbUrlModal();
    });
    kbDetailModal?.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-live-kb-tab]');
      if (tab) {
        switchKbDetailTab(tab.dataset.liveKbTab);
        return;
      }
      const action = event.target.closest('[data-kb-action]')?.dataset.kbAction;
      if (action === 'save') saveKnowledgeBase();
      if (action === 'delete') deleteKnowledgeBase();
      if (action === 'search-chunks') { chunkPage = 1; loadChunks(); }
      if (action === 'test-embedding') testEmbeddingConnection();
      if (action === 'retrieve') runRetrievalTest();
      const docAction = event.target.closest('[data-doc-action]');
      if (docAction?.dataset.docAction === 'retry') retryDocument(Number(docAction.dataset.id));
      if (docAction?.dataset.docAction === 'delete') deleteDocument(Number(docAction.dataset.id));
      const pageButton = event.target.closest('[data-chunk-page]');
      if (pageButton && !pageButton.disabled) { chunkPage = Number(pageButton.dataset.chunkPage); loadChunks(); }
      if (event.target.closest('#addDocBtn')) document.getElementById('docFileInput')?.click();
      if (event.target.closest('#addDocTextBtn')) openKbTextModal();
      if (event.target.closest('#addDocUrlBtn')) openKbUrlModal();
    });
    kbDetailModal?.addEventListener('change', (event) => {
      if (event.target.id === 'docFileInput') uploadDocuments(event.target.files);
    });
  }

  function openKbTextModal() {
    if (!selectedKnowledgeBaseId) return;
    const title = document.getElementById('kbTextTitle');
    const content = document.getElementById('kbTextContent');
    const count = document.getElementById('kbTextCount');
    if (title) title.value = '';
    if (content) content.value = '';
    if (count) count.textContent = '0 字';
    document.getElementById('addKbTextModal')?.classList.add('open');
    window.setTimeout(() => content?.focus(), 50);
  }

  function closeKbTextModal() {
    document.getElementById('addKbTextModal')?.classList.remove('open');
  }

  function updateKbTextCount() {
    const content = document.getElementById('kbTextContent')?.value || '';
    const count = document.getElementById('kbTextCount');
    if (count) count.textContent = `${content.length.toLocaleString('zh-CN')} 字`;
  }

  async function submitKbTextDocument() {
    if (!selectedKnowledgeBaseId) return;
    const title = document.getElementById('kbTextTitle')?.value.trim() || '';
    const content = document.getElementById('kbTextContent')?.value.trim() || '';
    if (!content) {
      showAppToast('请填写文本内容', 'warn');
      document.getElementById('kbTextContent')?.focus();
      return;
    }
    const embeddingApiKey = await ensureEmbeddingApiKey();
    if (embeddingApiKey === null) return;
    const credentials = getKnowledgeBaseCredentials();
    const form = new FormData();
    form.append('title', title);
    form.append('content', content);
    form.append('embedding_api_key', embeddingApiKey || '');
    form.append('chroma_api_key', credentials.chromaApiKey || '');
    const saveBtn = document.getElementById('saveKbTextBtn');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = '提交中...';
    }
    try {
      await knowledgeApi(`/${selectedKnowledgeBaseId}/documents/text`, { method: 'POST', body: form });
      closeKbTextModal();
      showAppToast('文本已提交，正在索引', 'ok');
      await loadDocuments();
    } catch (error) {
      showAppToast('录入失败：' + (error.message || error), 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = '保存并索引';
      }
    }
  }

  function openKbUrlModal() {
    if (!selectedKnowledgeBaseId) return;
    const url = document.getElementById('kbUrlInput');
    const title = document.getElementById('kbUrlTitle');
    if (url) url.value = '';
    if (title) title.value = '';
    document.getElementById('addKbUrlModal')?.classList.add('open');
    window.setTimeout(() => url?.focus(), 50);
  }

  function closeKbUrlModal() {
    document.getElementById('addKbUrlModal')?.classList.remove('open');
  }

  async function submitKbUrlDocument() {
    if (!selectedKnowledgeBaseId) return;
    const url = document.getElementById('kbUrlInput')?.value.trim() || '';
    const title = document.getElementById('kbUrlTitle')?.value.trim() || '';
    if (!url) {
      showAppToast('请填写网页地址', 'warn');
      document.getElementById('kbUrlInput')?.focus();
      return;
    }
    if (!/^https?:\/\//i.test(url)) {
      showAppToast('请使用 http:// 或 https:// 开头的地址', 'warn');
      return;
    }
    const embeddingApiKey = await ensureEmbeddingApiKey();
    if (embeddingApiKey === null) return;
    const credentials = getKnowledgeBaseCredentials();
    const form = new FormData();
    form.append('url', url);
    form.append('title', title);
    form.append('embedding_api_key', embeddingApiKey || '');
    form.append('chroma_api_key', credentials.chromaApiKey || '');
    const saveBtn = document.getElementById('saveKbUrlBtn');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = '抓取中...';
    }
    try {
      await knowledgeApi(`/${selectedKnowledgeBaseId}/documents/url`, { method: 'POST', body: form });
      closeKbUrlModal();
      showAppToast('网页已提交，正在索引', 'ok');
      await loadDocuments();
    } catch (error) {
      showAppToast('网页录入失败：' + (error.message || error), 'error');
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = '抓取并索引';
      }
    }
  }

  function setInlineStatus(id, message, type) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = message;
    el.className = 'inline-status' + (type ? ' ' + type : '');
  }

  // ===== MCP management and market =====
  let editingMcpId = null;
  let verifiedMcpSignature = '';

  function getMcpFormSignature() {
    return (document.getElementById('mcpName')?.value.trim() || '') + '\n'
      + (document.getElementById('mcpJson')?.value.trim() || '');
  }

  function setMcpTestResult(type, message) {
    renderModalTestBanner(document.getElementById('mcpTestResult'), type, message);
  }

  function updateMcpStatusOptions() {
    document.querySelectorAll('#addMcpModal .status-option').forEach((option) => {
      option.classList.toggle('active', Boolean(option.querySelector('input:checked')));
    });
  }

  function invalidateMcpVerification() {
    verifiedMcpSignature = '';
    const saveButton = document.getElementById('saveMcpBtn');
    if (saveButton) saveButton.disabled = true;
    markSaveReady('saveMcpBtn', false);
    setMcpTestResult('', '');
  }

  function normalizeLegacyMcpConfig(item) {
    if (item?.mcpJson && typeof item.mcpJson === 'object') return item.mcpJson;
    if (item?.endpoint) {
      if (/^https?:\/\//i.test(item.endpoint)) {
        return { mcpServers: { [item.name || 'mcp-server']: { url: item.endpoint } } };
      }
      return { mcpServers: { [item.name || 'mcp-server']: { command: item.endpoint } } };
    }
    return { mcpServers: { 'my-server': { url: 'http://localhost:3000/mcp' } } };
  }

  function openMcpModal(item = null) {
    editingMcpId = item?.id || null;
    verifiedMcpSignature = '';
    const name = document.getElementById('mcpName');
    const description = document.getElementById('mcpDescription');
    const jsonEditor = document.getElementById('mcpJson');
    const title = document.getElementById('mcpModalTitle');
    if (title) title.textContent = item ? '修改 MCP 服务器' : '添加 MCP 服务器';
    if (name) name.value = item?.name || '';
    if (description) description.value = item?.description || '';
    mcpDraftTags = normalizeDataTags(item?.tags);
    paintMcpTags();
    if (jsonEditor) jsonEditor.value = JSON.stringify(normalizeLegacyMcpConfig(item), null, 2);
    const enabledValue = item?.enabled === false ? 'false' : 'true';
    const radio = document.querySelector(`#addMcpModal input[name="mcpEnabled"][value="${enabledValue}"]`);
    if (radio) radio.checked = true;
    updateMcpStatusOptions();
    setMcpTestResult('', '');
    const saveButton = document.getElementById('saveMcpBtn');
    if (saveButton) saveButton.disabled = true;
    markSaveReady('saveMcpBtn', false);
    document.getElementById('addMcpModal')?.classList.add('open');
    window.setTimeout(() => name?.focus(), 50);
  }

  function closeMcpModal() {
    document.getElementById('addMcpModal')?.classList.remove('open');
    editingMcpId = null;
    verifiedMcpSignature = '';
    setMcpTestResult('', '');
    markSaveReady('saveMcpBtn', false);
  }

  async function testMcpConnection() {
    const name = document.getElementById('mcpName')?.value.trim() || '';
    const source = document.getElementById('mcpJson')?.value.trim() || '';
    if (!name) {
      setMcpTestResult('error', '请填写MCP 名称');
      return;
    }
    let config;
    try {
      config = JSON.parse(source);
    } catch (error) {
      setMcpTestResult('error', 'mcp.json 格式错误，' + error.message);
      return;
    }
    if (!config || Array.isArray(config) || typeof config !== 'object') {
      setMcpTestResult('error', 'mcp.json 顶层必须明JSON 对象');
      return;
    }
    const button = document.getElementById('testMcpBtn');
    if (button) {
      button.disabled = true;
      button.textContent = '连接中...';
    }
    setMcpTestResult('', '正在校验配置并连接 MCP 服务...');
    try {
      const response = await apiFetch('/api/mcp/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, config }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) {
        verifiedMcpSignature = '';
        document.getElementById('saveMcpBtn').disabled = true;
        markSaveReady('saveMcpBtn', false);
        setMcpTestResult('error', result.message || result.error || 'MCP 连接失败');
        return;
      }
      verifiedMcpSignature = getMcpFormSignature();
      document.getElementById('saveMcpBtn').disabled = false;
      markSaveReady('saveMcpBtn', true);
      setMcpTestResult('ok', (result.message || 'MCP 连接成功') + '，现在可以点击「保存」');
    } catch (error) {
      verifiedMcpSignature = '';
      document.getElementById('saveMcpBtn').disabled = true;
      markSaveReady('saveMcpBtn', false);
      setMcpTestResult('error', '连接失败：' + (error.message || error));
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = '校验并测试连接';
      }
    }
  }

  function saveMcpFromModal() {
    if (!verifiedMcpSignature || verifiedMcpSignature !== getMcpFormSignature()) {
      setMcpTestResult('error', '配置已变化，请重新测试连接');
      document.getElementById('saveMcpBtn').disabled = true;
      return;
    }
    const name = document.getElementById('mcpName').value.trim();
    const description = document.getElementById('mcpDescription').value.trim();
    const mcpJson = JSON.parse(document.getElementById('mcpJson').value);
    const enabled = document.querySelector('#addMcpModal input[name="mcpEnabled"]:checked')?.value !== 'false';
    const existing = mcpConfigs.find((item) => item.id === editingMcpId);
    const value = {
      ...(existing || {}),
      id: existing?.id || 'mcp_' + Date.now(),
      name,
      description,
      tags: normalizeDataTags(mcpDraftTags),
      mcpJson,
      enabled,
      connectionStatus: 'connected',
      source: existing?.source || 'custom',
      testedAt: new Date().toISOString(),
    };
    if (existing) {
      Object.assign(existing, value);
    } else {
      mcpConfigs.push(value);
    }
    persistMcpData();
    rememberDataTags(value.tags);
    closeMcpModal();
    initMcpPanel();
    initOverview();
  }

  function persistMcpData() {
    localStorage.setItem('user_mcp_configs', JSON.stringify(mcpConfigs));
    localStorage.setItem('mcp_market_state', JSON.stringify(mcpMarketState));
    localStorage.setItem('custom_mcp_market', JSON.stringify(customMcpMarket));
  }

  function renderMcpList() {
    const list = document.getElementById('mcpList');
    if (!list) return;
    if (!mcpConfigs.length) {
      list.innerHTML = '<div class="doc-empty-hint">暂无 MCP，可自行添加或从下方市场安装。</div>';
      return;
    }
    list.innerHTML = mcpConfigs.map((item) => {
      const online = item.enabled !== false;
      return `
      <div class="integration-row">
        <div class="integration-main">
          <strong>${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.description || item.endpoint || '市场安装')}</span>
          ${normalizeDataTags(item.tags).length
            ? `<div class="ds-tag-row">${normalizeDataTags(item.tags).map((tag) => `<span class="data-tag">${escapeHtml(tag)}</span>`).join('')}</div>`
            : ''}
          ${lifecycleBadgeHtml('mcp', item.id, online)}
        </div>
        <span class="connection-badge ${item.connectionStatus === 'connected' ? 'connected' : ''}">${item.connectionStatus === 'connected' ? '连接通过' : '未校验'}</span>
        <span class="integration-status ${online ? 'online' : 'offline'}">${online ? '已上线' : '未上线'}</span>
        <div class="integration-actions">
          <button data-mcp-action="toggle" data-id="${escapeHtml(item.id)}">${online ? '下线' : '上线'}</button>
          <button data-mcp-action="publish" data-id="${escapeHtml(item.id)}">发布</button>
          <button data-mcp-action="edit" data-id="${escapeHtml(item.id)}">修改</button>
          <button class="danger" data-mcp-action="delete" data-id="${escapeHtml(item.id)}">删除</button>
        </div>
      </div>`;
    }).join('');
  }

  function appendCustomMcpMarketCards() {
    const grid = document.getElementById('mcpMarketGrid');
    if (!grid) return;
    grid.querySelectorAll('[data-custom-market="mcp"]').forEach((node) => node.remove());
    customMcpMarket.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'mcp-market-card';
      card.dataset.customMarket = 'mcp';
      card.dataset.marketId = item.id;
      card.innerHTML = `
        <div class="mcp-market-icon">?? /div>
        <div class="mcp-market-name">${escapeHtml(item.name)}</div>
        <div class="mcp-market-desc">${escapeHtml(item.description || '管理员发布的 MCP')}</div>
        <div class="mcp-market-tags"><span class="tag">${escapeHtml(item.type || '自定义')}</span></div>
        <button class="btn-install-mcp" data-mcp="${escapeHtml(item.id)}">安装</button>`;
      grid.appendChild(card);
    });
  }

  function renderMcpMarket() {
    appendCustomMcpMarketCards();
    renderSharedCatalogCards('mcpMarketGrid', 'mcp', 'btn-install-shared-mcp');
    const panel = document.getElementById('panel-mcp');
    const role = document.getElementById('mcpRoleMode')?.value || 'user';
    panel?.querySelectorAll('.market-admin-only').forEach((el) => { el.hidden = role !== 'admin'; });
    document.querySelectorAll('#mcpMarketGrid .mcp-market-card').forEach((card, index) => {
      if (card.dataset.sharedMarket === '1') return;
      const install = card.querySelector('.btn-install-mcp');
      const id = card.dataset.marketId || install?.dataset.mcp || ('mcp_' + index);
      card.dataset.marketId = id;
      const state = mcpMarketState[id] || {};
      const nameEl = card.querySelector('.mcp-market-name');
      const descEl = card.querySelector('.mcp-market-desc');
      if (state.name && nameEl) nameEl.textContent = state.name;
      if (state.description && descEl) descEl.textContent = state.description;
      const offline = state.status === 'offline';
      card.classList.toggle('market-offline', offline);
      card.hidden = role === 'user' && offline;
      if (install) {
        const installed = mcpConfigs.some((item) => item.marketId === id);
        install.hidden = role === 'admin';
        install.disabled = installed;
        install.textContent = installed ? '已安装' : '安装';
      }
      card.querySelector('.admin-market-actions')?.remove();
      if (role === 'admin') {
        const actions = document.createElement('div');
        actions.className = 'admin-market-actions';
        actions.innerHTML = `
          <button data-market-action="edit" data-market-type="mcp" data-id="${escapeHtml(id)}">修改</button>
          <button data-market-action="toggle" data-market-type="mcp" data-id="${escapeHtml(id)}">${offline ? '上线' : '下线'}</button>`;
        card.appendChild(actions);
      }
    });
  }

  function initMcpPanel() {
    renderMcpList();
    renderMcpMarket();
    refreshSharedMarketCatalog('mcp').then(() => renderMcpMarket()).catch(() => {});
  }

  // ===== Shared market publish / catalog / approval =====
  const MARKET_TYPE_LABELS = {
    skill: 'Skill',
    mcp: 'MCP',
    agent: 'Agent',
    datasource: '数据源',
  };
  let myMarketListings = [];
  const sharedMarketCatalog = {
    skill: [],
    mcp: [],
    agent: [],
    datasource: [],
  };
  const RESOURCE_TYPES_FOR_MARKET = ['skill', 'mcp', 'agent', 'datasource'];

  function loadDsOnlineMap() {
    try {
      const raw = JSON.parse(localStorage.getItem('datasource_online_map') || '{}');
      return raw && typeof raw === 'object' ? raw : {};
    } catch (_) {
      return {};
    }
  }

  function saveDsOnlineMap(map) {
    localStorage.setItem('datasource_online_map', JSON.stringify(map || {}));
  }

  function isDatasourceOnline(dsId) {
    const map = loadDsOnlineMap();
    const key = String(dsId);
    if (Object.prototype.hasOwnProperty.call(map, key)) return map[key] !== false;
    return true;
  }

  function setDatasourceOnline(dsId, online) {
    const map = loadDsOnlineMap();
    map[String(dsId)] = Boolean(online);
    saveDsOnlineMap(map);
  }

  async function marketApi(path, options = {}) {
    const res = await apiFetch('/api/market' + path, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = typeof data.detail === 'string' ? data.detail : (data.detail ? JSON.stringify(data.detail) : '');
      throw new Error(detail || ('请求失败 ' + res.status));
    }
    return data;
  }

  async function refreshMyMarketListings() {
    try {
      myMarketListings = await marketApi('/listings?mine=1');
      if (!Array.isArray(myMarketListings)) myMarketListings = [];
    } catch (_) {
      myMarketListings = [];
    }
    return myMarketListings;
  }

  async function refreshSharedMarketCatalog(type) {
    const q = type ? ('?type=' + encodeURIComponent(type)) : '';
    const rows = await marketApi('/catalog' + q);
    const list = Array.isArray(rows) ? rows : [];
    if (type) {
      sharedMarketCatalog[type] = list;
    } else {
      RESOURCE_TYPES_FOR_MARKET.forEach((t) => {
        sharedMarketCatalog[t] = list.filter((item) => item.resource_type === t);
      });
    }
    return list;
  }

  function findMyListing(resourceType, sourceId) {
    return (myMarketListings || []).find(
      (item) => item.resource_type === resourceType && String(item.source_id) === String(sourceId)
    ) || null;
  }

  function lifecycleBadgeHtml(resourceType, sourceId, enabledOnline) {
    const listing = findMyListing(resourceType, sourceId);
    const parts = [];
    if (enabledOnline) {
      parts.push('<span class="lifecycle-badge is-online">已上线</span>');
    } else {
      parts.push('<span class="lifecycle-badge is-draft">未上线</span>');
    }
    if (listing) {
      const st = listing.publish_status;
      if (st === 'pending_approval') parts.push('<span class="lifecycle-badge is-pending">待审批</span>');
      else if (st === 'approved') parts.push('<span class="lifecycle-badge is-market">已上市场</span>');
      else if (st === 'rejected') parts.push('<span class="lifecycle-badge is-rejected">已驳回</span>');
      else if (st === 'market_offline') parts.push('<span class="lifecycle-badge is-offline">市场下线</span>');
    }
    return `<div class="lifecycle-badges">${parts.join('')}</div>`;
  }

  async function publishToMarket({ resourceType, sourceId, name, description, payload, tags, version }) {
    const row = await marketApi('/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resource_type: resourceType,
        source_id: String(sourceId),
        name,
        description: description || '',
        version: version || '1.0',
        payload: payload || {},
        tags: tags || [],
      }),
    });
    await refreshMyMarketListings();
    return row;
  }

  async function installFromMarket(listingId) {
    const result = await marketApi('/' + listingId + '/install', { method: 'POST' });
    await hydrateWorkspaceFromServer();
    applyWorkspaceToMemory();
    if (result.resource_type === 'datasource') {
      await loadDataSourcesFromApi();
    }
    return result;
  }

  function renderSharedCatalogCards(gridId, resourceType, installClass) {
    const grid = document.getElementById(gridId);
    if (!grid) return;
    grid.querySelectorAll('[data-shared-market="1"]').forEach((node) => node.remove());
    const installedKeys = new Set();
    if (resourceType === 'skill') {
      (skillConfigs || []).forEach((item) => {
        if (item.marketListingId) installedKeys.add(String(item.marketListingId));
        if (item.marketId) installedKeys.add(String(item.marketId));
      });
    } else if (resourceType === 'mcp') {
      (mcpConfigs || []).forEach((item) => {
        if (item.marketListingId) installedKeys.add(String(item.marketListingId));
        if (item.marketId) installedKeys.add(String(item.marketId));
      });
    } else if (resourceType === 'agent') {
      (agentConfigs || []).forEach((item) => {
        if (item.marketListingId) installedKeys.add(String(item.marketListingId));
      });
    }
    (sharedMarketCatalog[resourceType] || []).forEach((item) => {
      const key = 'market_' + item.id;
      const card = document.createElement('div');
      card.className = resourceType === 'mcp' ? 'mcp-market-card' : 'skill-market-card';
      card.dataset.sharedMarket = '1';
      card.dataset.listingId = String(item.id);
      const tags = (item.tags || []).map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join('');
      const installed = installedKeys.has(key);
      card.innerHTML = `
        <div class="${resourceType === 'mcp' ? 'mcp-market-icon' : 'skill-market-header'}">${
          resourceType === 'mcp'
            ? '📦'
            : `<span class="skill-market-icon">🛒</span><span class="skill-market-name">${escapeHtml(item.name)}</span>`
        }</div>
        ${resourceType === 'mcp' ? `<div class="mcp-market-name">${escapeHtml(item.name)}</div>` : ''}
        <div class="${resourceType === 'mcp' ? 'mcp-market-desc' : 'skill-market-desc'}">${escapeHtml(item.description || '市场共享资源')}</div>
        <div class="${resourceType === 'mcp' ? 'mcp-market-tags' : 'skill-market-tags'}">
          <span class="tag market-type-tag market-type-${escapeHtml(item.resource_type)}">${escapeHtml(MARKET_TYPE_LABELS[item.resource_type] || item.resource_type)}</span>
          ${tags}
        </div>
        <div class="skill-market-meta">v${escapeHtml(item.version || '1.0')} · ${escapeHtml(item.owner_username || '用户')}</div>
        <button class="${installClass}" data-listing-id="${item.id}" ${installed ? 'disabled' : ''}>${installed ? '已安装' : '安装'}</button>`;
      grid.appendChild(card);
    });
  }

  // ===== Skill management and market =====
  let editingSkillId = null;

  function persistSkillData() {
    localStorage.setItem('user_skill_configs', JSON.stringify(skillConfigs));
    localStorage.setItem('skill_market_state', JSON.stringify(skillMarketState));
    localStorage.setItem('custom_skill_market', JSON.stringify(customSkillMarket));
  }

  function updateSkillStatusOptions() {
    document.querySelectorAll('#addSkillModal .status-option').forEach((option) => {
      const input = option.querySelector('input');
      option.classList.toggle('active', Boolean(input?.checked));
    });
  }

  function openSkillModal(item = null) {
    editingSkillId = item?.id || null;
    const title = document.getElementById('skillModalTitle');
    const name = document.getElementById('skillName');
    const description = document.getElementById('skillDescription');
    const prompt = document.getElementById('skillPrompt');
    if (title) title.textContent = item ? '编辑 Skill' : '新建 Skill';
    if (name) name.value = item?.name || '';
    if (description) description.value = item?.description || '';
    if (prompt) prompt.value = item?.prompt || '';
    const enabledValue = item?.enabled === false ? 'false' : 'true';
    const radio = document.querySelector(`#addSkillModal input[name="skillEnabled"][value="${enabledValue}"]`);
    if (radio) radio.checked = true;
    updateSkillStatusOptions();
    document.getElementById('addSkillModal')?.classList.add('open');
    window.setTimeout(() => name?.focus(), 50);
  }

  function closeSkillModal() {
    document.getElementById('addSkillModal')?.classList.remove('open');
    editingSkillId = null;
  }

  async function optimizeSkillPromptFromModal() {
    const promptEl = document.getElementById('skillPrompt');
    const draft = promptEl?.value.trim() || '';
    if (draft.length < 8) {
      showAppToast('请先在执行说明中简要描述问题或约束，再点 AI 优化', 'warn');
      promptEl?.focus();
      return;
    }
    const btn = document.getElementById('optimizeSkillPromptBtn');
    const name = document.getElementById('skillName')?.value.trim() || '';
    const description = document.getElementById('skillDescription')?.value.trim() || '';
    if (btn) {
      btn.disabled = true;
      btn.classList.add('is-loading');
      btn.textContent = '优化中…';
    }
    try {
      const res = await apiFetch('/api/skills/optimize-prompt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, description, draft }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const detail = typeof data.detail === 'string' ? data.detail : (data.detail?.[0]?.msg || data.error);
        throw new Error(detail || `优化失败 (${res.status})`);
      }
      const optimized = String(data.prompt || '').trim();
      if (!optimized) throw new Error('未返回优化结果');
      if (promptEl) {
        promptEl.value = optimized;
        promptEl.focus();
      }
      showAppToast('已用 AI 优化执行说明，请确认后保存', 'ok');
    } catch (error) {
      showAppToast(error.message || 'AI 优化失败', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.classList.remove('is-loading');
        btn.textContent = 'AI 优化';
      }
    }
  }

  function saveSkillFromModal() {
    const name = document.getElementById('skillName')?.value.trim() || '';
    if (!name) {
      showAppToast('请填写 Skill 名称', 'warn');
      document.getElementById('skillName')?.focus();
      return;
    }
    const description = document.getElementById('skillDescription')?.value.trim() || '';
    const prompt = document.getElementById('skillPrompt')?.value.trim() || '';
    if (!prompt) {
      showAppToast('请填写 Skill Prompt / 执行说明，否则无法在对话中生效', 'warn');
      document.getElementById('skillPrompt')?.focus();
      return;
    }
    if (prompt.length < 20) {
      showAppToast('执行说明过短，请补充角色、步骤或校验要求（至少约 20 字）', 'warn');
      document.getElementById('skillPrompt')?.focus();
      return;
    }
    const enabled = document.querySelector('#addSkillModal input[name="skillEnabled"]:checked')?.value !== 'false';
    const existing = skillConfigs.find((entry) => entry.id === editingSkillId);
    if (existing) {
      existing.name = name;
      existing.description = description;
      existing.prompt = prompt;
      existing.enabled = enabled;
    } else {
      skillConfigs.push({
        id: 'skill_' + Date.now(),
        name,
        description,
        prompt,
        enabled,
        source: 'custom',
        createdAt: Date.now(),
      });
    }
    persistSkillData();
    closeSkillModal();
    initSkillPanel();
    initOverview();
    showAppToast(existing ? 'Skill 已更新' : 'Skill 已创建', 'ok');
  }

  function renderSkillList() {
    const list = document.getElementById('skillList');
    if (!list) return;
    if (!skillConfigs.length) {
      list.innerHTML = '<div class="doc-empty-hint">暂无 Skill，可自行创建或从下方市场安装。</div>';
      return;
    }
    list.innerHTML = skillConfigs.map((item) => {
      const online = item.enabled !== false;
      return `
      <div class="integration-row">
        <div class="integration-main">
          <strong>${escapeHtml(item.name)}</strong>
          <span>${escapeHtml(item.description || item.prompt || '自定义Skill')}</span>
          ${lifecycleBadgeHtml('skill', item.id, online)}
        </div>
        <span class="integration-status ${online ? 'online' : 'offline'}">${online ? '已上线' : '未上线'}</span>
        <div class="integration-actions">
          <button data-skill-action="toggle" data-id="${escapeHtml(item.id)}">${online ? '下线' : '上线'}</button>
          <button data-skill-action="publish" data-id="${escapeHtml(item.id)}">发布</button>
          <button data-skill-action="edit" data-id="${escapeHtml(item.id)}">修改</button>
          <button class="danger" data-skill-action="delete" data-id="${escapeHtml(item.id)}">删除</button>
        </div>
      </div>`;
    }).join('');
  }

  function appendCustomSkillMarketCards() {
    const grid = document.getElementById('skillMarketGrid') || document.querySelector('#panel-skill .skill-market-grid');
    if (!grid) return;
    grid.querySelectorAll('[data-custom-market="skill"]').forEach((node) => node.remove());
    customSkillMarket.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'skill-market-card';
      card.dataset.customMarket = 'skill';
      card.dataset.marketId = item.id;
      card.innerHTML = `
        <div class="skill-market-header"><span class="skill-market-icon">📦</span><span class="skill-market-name">${escapeHtml(item.name)}</span></div>
        <div class="skill-market-desc">${escapeHtml(item.description || '管理员发布的 Skill')}</div>
        <div class="skill-market-tags"><span class="tag">${escapeHtml(item.category || '自定义')}</span></div>
        <div class="skill-market-meta">v${escapeHtml(item.version || '1.0')} · 作者：官方</div>
        <button class="btn-install-skill" data-skill="${escapeHtml(item.id)}">安装</button>`;
      grid.appendChild(card);
    });
  }

  function renderSkillMarket() {
    appendCustomSkillMarketCards();
    renderSharedCatalogCards('skillMarketGrid', 'skill', 'btn-install-shared-skill');
    const panel = document.getElementById('panel-skill');
    const role = document.getElementById('skillRoleMode')?.value || 'user';
    panel?.querySelectorAll('.market-admin-only').forEach((el) => { el.hidden = role !== 'admin'; });
    document.querySelectorAll('#panel-skill .skill-market-card').forEach((card, index) => {
      if (card.dataset.sharedMarket === '1') return;
      const install = card.querySelector('.btn-install-skill');
      const id = card.dataset.marketId || install?.dataset.skill || ('skill_' + index);
      card.dataset.marketId = id;
      const state = skillMarketState[id] || {};
      const nameEl = card.querySelector('.skill-market-name');
      const descEl = card.querySelector('.skill-market-desc');
      if (state.name && nameEl) nameEl.textContent = state.name;
      if (state.description && descEl) descEl.textContent = state.description;
      const offline = state.status === 'offline';
      card.classList.toggle('market-offline', offline);
      card.hidden = role === 'user' && offline;
      if (install) {
        const installed = skillConfigs.some((item) => item.marketId === id);
        install.hidden = role === 'admin';
        install.disabled = installed;
        install.textContent = installed ? '已安装' : '安装';
      }
      card.querySelector('.admin-market-actions')?.remove();
      if (role === 'admin') {
        const actions = document.createElement('div');
        actions.className = 'admin-market-actions';
        actions.innerHTML = `
          <button data-market-action="edit" data-market-type="skill" data-id="${escapeHtml(id)}">修改</button>
          <button data-market-action="toggle" data-market-type="skill" data-id="${escapeHtml(id)}">${offline ? '上线' : '下线'}</button>`;
        card.appendChild(actions);
      }
    });
  }

  function ensureMarketSkillPrompts() {
    let changed = false;
    (skillConfigs || []).forEach((item) => {
      if (!item || item.source !== 'market' || !item.marketId) return;
      const preset = SKILL_MARKET_PROMPTS[item.marketId];
      if (preset && !(item.prompt || '').trim()) {
        item.prompt = preset;
        changed = true;
      }
    });
    if (changed) persistSkillData();
  }

  async function initSkillPanel() {
    ensureMarketSkillPrompts();
    await refreshMyMarketListings();
    renderSkillList();
    renderSkillMarket();
    refreshSharedMarketCatalog('skill').then(() => renderSkillMarket()).catch(() => {});
  }

  // ===== Agent management =====
  let editingAgentId = null;

  function updateAgentStatusOptions() {
    document.querySelectorAll('#addAgentModal .status-option').forEach((option) => {
      const input = option.querySelector('input');
      option.classList.toggle('active', Boolean(input?.checked));
    });
  }

  function syncAgentBindCount(containerId, countId, selectedSize, total) {
    const el = document.getElementById(countId);
    if (!el) return;
    el.textContent = total ? `${selectedSize}/${total}` : '0';
  }

  function jumpFromAgentModal(panelId) {
    closeAgentModal();
    if (typeof switchToPanel === 'function') switchToPanel(panelId);
  }

  function renderAgentBindCheckboxes(containerId, items, selectedIds, valueKey, labelFn, countId, emptyMeta) {
    const root = document.getElementById(containerId);
    if (!root) return;
    const selected = new Set((selectedIds || []).map(String));
    if (!items.length) {
      const hint = emptyMeta?.hint || '暂无可用项，请先到对应面板配置';
      const panel = emptyMeta?.panel || '';
      root.innerHTML = `<div class="agent-bind-empty"><span>${escapeHtml(hint)}</span>${
        panel ? `<button type="button" class="agent-bind-jump" data-agent-jump="${escapeHtml(panel)}">去配置</button>` : ''
      }</div>`;
      if (countId) syncAgentBindCount(containerId, countId, 0, 0);
      root.querySelector('[data-agent-jump]')?.addEventListener('click', () => jumpFromAgentModal(panel));
      return;
    }
    root.innerHTML = items.map((item) => {
      const value = String(item[valueKey]);
      const label = labelFn(item);
      const on = selected.has(value);
      return `<label class="agent-bind-chip${on ? ' is-on' : ''}"><input type="checkbox" value="${escapeHtml(value)}"${on ? ' checked' : ''}><span>${escapeHtml(label)}</span></label>`;
    }).join('');
    if (countId) syncAgentBindCount(containerId, countId, selected.size, items.length);
    root.querySelectorAll('input[type="checkbox"]').forEach((input) => {
      input.addEventListener('change', () => {
        const chip = input.closest('.agent-bind-chip');
        chip?.classList.toggle('is-on', input.checked);
        const checked = root.querySelectorAll('input[type="checkbox"]:checked').length;
        if (countId) syncAgentBindCount(containerId, countId, checked, items.length);
      });
    });
  }

  function readAgentBindIds(containerId) {
    const root = document.getElementById(containerId);
    if (!root) return [];
    return [...root.querySelectorAll('input[type="checkbox"]:checked')].map((el) => el.value);
  }

  function fillAgentModelSelect(agent = null) {
    const select = document.getElementById('agentModelSelect');
    const help = document.getElementById('agentModelHelp');
    if (!select) return;
    const current = getActiveModel();
    const currentLabel = current
      ? `沿用当前（${current.displayName || current.name}）`
      : '沿用当前模型（尚未设置）';
    const groups = listSelectableModels();
    const selectedId = String(agent?.modelId || '');
    const options = [`<option value="">${escapeHtml(currentLabel)}</option>`];
    groups.forEach((group) => {
      options.push(`<optgroup label="${escapeHtml(group.label)}">`);
      group.items.forEach((item) => {
        const label = item.displayName || item.name || item.id;
        const extra = item.providerName || item.provider || '';
        options.push(
          `<option value="${escapeHtml(item.id)}">${escapeHtml(label)}${extra ? ` · ${escapeHtml(extra)}` : ''}</option>`
        );
      });
      options.push('</optgroup>');
    });
    select.innerHTML = options.join('');
    if (selectedId && getModelById(selectedId)) {
      select.value = selectedId;
    } else {
      select.value = '';
    }
    if (help) {
      help.textContent = groups.length
        ? '为该 Agent 指定对话模型；选「沿用当前」则跟随模型配置里的当前模型'
        : '还没有已生效的逻辑模型或路由策略，请联系管理员在 Gateway 中启用后再到「模型配置」选用';
    }
    select.classList.toggle('is-warn', !groups.length && !current);
  }

  function fillAgentModalOptions(agent = null) {
    fillAgentModelSelect(agent);
    const kbItems = (knowledgeBases || []).filter((kb) => isKbEnabled('self', kb.id));
    renderAgentBindCheckboxes(
      'agentSkillBindList',
      skillConfigs || [],
      agent?.skillIds || [],
      'id',
      (item) => item.name || item.id,
      'agentSkillCount',
      { panel: 'skill', hint: '暂无 Skill，请先到 Skill 管理添加' }
    );
    renderAgentBindCheckboxes(
      'agentKbBindList',
      kbItems,
      agent?.knowledgeBaseIds || [],
      'id',
      (item) => item.name || ('知识库 #' + item.id),
      'agentKbCount',
      { panel: 'kb', hint: '暂无知识库，请先到知识库面板创建' }
    );
    renderAgentBindCheckboxes(
      'agentDsBindList',
      dataSources || [],
      agent?.dataSourceIds || [],
      'id',
      (item) => {
        const tags = dsTagsOf(item);
        const name = item.name || ('数据源 #' + item.id);
        return tags.length ? `${name} · ${tags.join(' / ')}` : name;
      },
      'agentDsCount',
      { panel: 'datasource', hint: '暂无数据源，请先到接口接入配置' }
    );
    renderAgentBindCheckboxes(
      'agentMcpBindList',
      mcpConfigs || [],
      agent?.mcpServerIds || [],
      'id',
      (item) => item.name || item.id,
      'agentMcpCount',
      { panel: 'mcp', hint: '暂无 MCP，请先到 MCP 管理添加' }
    );
  }

  async function refreshAgentModalSources() {
    const tasks = [loadPlatformModels().catch(() => [])];
    if (!knowledgeBases.length) {
      tasks.push(loadKnowledgeBases(selectedKnowledgeBaseId).catch(() => {}));
    }
    if (!dataSources.length) {
      tasks.push(loadDataSourcesFromApi().catch(() => {}));
    }
    await Promise.all(tasks);
    paintAgentTags();
  }

  async function openAgentModal(item = null) {
    editingAgentId = item?.id || null;
    const agent = item ? normalizeAgent(item) : null;
    const title = document.getElementById('agentModalTitle');
    if (title) title.textContent = item ? '编辑 Agent' : '新建 Agent';
    const name = document.getElementById('agentName');
    const description = document.getElementById('agentDescription');
    if (name) name.value = agent?.name || '';
    if (description) description.value = agent?.description || '';
    agentDraftTags = normalizeDataTags(agent?.tags);
    paintAgentTags();
    fillAgentModalOptions(agent);
    const policy = agent?.toolPolicy || defaultAgentToolPolicy();
    const toolEnabled = document.getElementById('agentToolEnabled');
    const allowMcp = document.getElementById('agentAllowMcp');
    const allowPipeline = document.getElementById('agentAllowPipeline');
    const allowSandbox = document.getElementById('agentAllowSandbox');
    const maxRounds = document.getElementById('agentMaxRounds');
    if (toolEnabled) toolEnabled.checked = policy.enabled !== false;
    if (allowMcp) allowMcp.checked = Boolean(policy.allowMcp);
    if (allowPipeline) allowPipeline.checked = Boolean(policy.allowPipeline);
    if (allowSandbox) allowSandbox.checked = policy.allowSandbox !== false;
    if (maxRounds) maxRounds.value = String(policy.maxRounds || 6);
    const enabledValue = agent?.enabled === false ? 'false' : 'true';
    const radio = document.querySelector(`#addAgentModal input[name="agentEnabled"][value="${enabledValue}"]`);
    if (radio) radio.checked = true;
    updateAgentStatusOptions();
    document.getElementById('addAgentModal')?.classList.add('open');
    window.setTimeout(() => name?.focus(), 50);
    try {
      await refreshAgentModalSources();
      if (document.getElementById('addAgentModal')?.classList.contains('open')) {
        const picked = {
          skillIds: readAgentBindIds('agentSkillBindList'),
          knowledgeBaseIds: readAgentBindIds('agentKbBindList'),
          dataSourceIds: readAgentBindIds('agentDsBindList'),
          mcpServerIds: readAgentBindIds('agentMcpBindList'),
          modelId: document.getElementById('agentModelSelect')?.value || agent?.modelId || '',
        };
        fillAgentModalOptions({
          ...(agent || {}),
          skillIds: picked.skillIds.length ? picked.skillIds : (agent?.skillIds || []),
          knowledgeBaseIds: picked.knowledgeBaseIds.length ? picked.knowledgeBaseIds : (agent?.knowledgeBaseIds || []),
          dataSourceIds: picked.dataSourceIds.length ? picked.dataSourceIds : (agent?.dataSourceIds || []),
          mcpServerIds: picked.mcpServerIds.length ? picked.mcpServerIds : (agent?.mcpServerIds || []),
          modelId: picked.modelId,
        });
      }
    } catch (_) { /* keep first paint */ }
  }

  function closeAgentModal() {
    document.getElementById('addAgentModal')?.classList.remove('open');
    editingAgentId = null;
  }

  function saveAgentFromModal() {
    const name = document.getElementById('agentName')?.value.trim() || '';
    if (!name) {
      showAppToast('请填写 Agent 名称', 'warn');
      document.getElementById('agentName')?.focus();
      return;
    }
    const payload = normalizeAgent({
      id: editingAgentId || ('agent_' + Date.now()),
      name,
      description: document.getElementById('agentDescription')?.value.trim() || '',
      enabled: document.querySelector('#addAgentModal input[name="agentEnabled"]:checked')?.value !== 'false',
      modelId: document.getElementById('agentModelSelect')?.value.trim() || '',
      skillIds: readAgentBindIds('agentSkillBindList'),
      knowledgeBaseIds: readAgentBindIds('agentKbBindList').map(Number),
      dataSourceIds: readAgentBindIds('agentDsBindList').map(Number),
      mcpServerIds: readAgentBindIds('agentMcpBindList'),
      tags: normalizeDataTags(agentDraftTags),
      toolPolicy: {
        enabled: document.getElementById('agentToolEnabled')?.checked !== false,
        allowMcp: Boolean(document.getElementById('agentAllowMcp')?.checked),
        allowPipeline: Boolean(document.getElementById('agentAllowPipeline')?.checked),
        allowSandbox: document.getElementById('agentAllowSandbox')?.checked !== false,
        maxRounds: Number(document.getElementById('agentMaxRounds')?.value) || 6,
      },
      createdAt: agentConfigs.find((entry) => entry.id === editingAgentId)?.createdAt || Date.now(),
    });
    const existing = agentConfigs.find((entry) => entry.id === editingAgentId);
    if (existing) {
      Object.assign(existing, payload);
    } else {
      agentConfigs.push(payload);
    }
    if (payload.enabled === false && activeAgentId === payload.id) {
      activeAgentId = '';
    }
    persistAgentData();
    rememberDataTags(payload.tags);
    closeAgentModal();
    initAgentPanel();
    updateChatAgentOptions();
    updateCurrentModelLabel();
    showAppToast(
      payload.enabled === false
        ? (existing ? 'Agent 已更新（已停用）' : 'Agent 已创建（未启用）')
        : (existing ? 'Agent 已更新，启用后即参与对话' : 'Agent 已创建并启用，将参与对话'),
      'ok',
    );
  }

  function renderAgentList() {
    const list = document.getElementById('agentList');
    const summary = document.getElementById('agentListSummary');
    if (!list) return;
    const keyword = (document.getElementById('agentSearchInput')?.value || '').trim().toLowerCase();
    const tagFilter = document.getElementById('agentTagFilter')?.value || '';
    fillTagFilter('agentTagFilter', collectResourceDataTags());
    if (tagFilter) {
      const select = document.getElementById('agentTagFilter');
      if (select) select.value = tagFilter;
    }
    const all = agentConfigs || [];
    const filtered = all.filter((item) => {
      const tags = normalizeDataTags(item.tags);
      const blob = `${item.name || ''} ${item.description || ''} ${tags.join(' ')}`.toLowerCase();
      const hitSearch = !keyword || blob.includes(keyword);
      const hitTag = !tagFilter || tags.some((tag) => tag === tagFilter);
      return hitSearch && hitTag;
    });
    if (summary) {
      const enabledCount = getEnabledAgents().length;
      summary.textContent = all.length
        ? (`共 ${all.length} 个 · 已启用 ${enabledCount} 个` + (enabledCount >= 2
          ? '，对话将 Multi-Agent 编排'
          : (enabledCount ? '，参与对话' : '，启用后即可对话')))
        : '启用后即可在对话中使用';
    }
    if (!filtered.length) {
      list.innerHTML = all.length
        ? '<div class="agent-empty"><strong>没有匹配的 Agent</strong><span>试试其他关键词</span></div>'
        : '<div class="agent-empty"><div class="agent-empty-icon" aria-hidden="true">◇</div><strong>还没有 Agent</strong><span>创建时可指定基座模型，并勾选 Skill、知识库、数据源与 MCP</span></div>';
      return;
    }
    list.innerHTML = filtered.map((item) => {
      const boundModel = getModelById(item.modelId);
      const fallbackModel = getActiveModel();
      const modelName = boundModel
        ? (`模型：${boundModel.displayName || boundModel.name}`)
        : (fallbackModel
          ? (`模型：沿用 ${fallbackModel.displayName || fallbackModel.name}`)
          : '模型：沿用当前配置');
      const chips = [
        { label: modelName, tone: boundModel ? 'model' : 'soft' },
        (item.skillIds || []).length ? { label: `Skill ${item.skillIds.length}`, tone: 'soft' } : null,
        (item.knowledgeBaseIds || []).length ? { label: `知识库 ${item.knowledgeBaseIds.length}`, tone: 'soft' } : null,
        (item.dataSourceIds || []).length ? { label: `数据源 ${item.dataSourceIds.length}`, tone: 'soft' } : null,
        (item.mcpServerIds || []).length ? { label: `MCP ${item.mcpServerIds.length}`, tone: 'soft' } : null,
        ...(normalizeDataTags(item.tags).map((tag) => ({ label: tag, tone: 'tag' }))),
        item.toolPolicy?.enabled === false ? { label: '无工具', tone: 'warn' } : null,
      ].filter(Boolean);
      const disabled = item.enabled === false;
      return `
      <article class="agent-card${disabled ? ' is-disabled' : ''}">
        <div class="agent-card-top">
          <div class="agent-card-title-wrap">
            <h4 class="agent-card-title">${escapeHtml(item.name)}</h4>
            <div class="agent-card-badges">
              <span class="agent-badge ${disabled ? 'agent-badge-off' : 'agent-badge-on'}">${disabled ? '未上线' : '已上线'}</span>
            </div>
          </div>
          <p class="agent-card-desc">${escapeHtml(item.description || '未填写说明')}</p>
          ${lifecycleBadgeHtml('agent', item.id, !disabled)}
        </div>
        <div class="agent-card-chips">
          ${chips.map((chip) => `<span class="agent-chip agent-chip-${chip.tone}">${escapeHtml(chip.label)}</span>`).join('')}
        </div>
        <div class="agent-card-actions">
          <button type="button" class="agent-action-primary" data-agent-action="edit" data-id="${escapeHtml(item.id)}">编辑</button>
          <button type="button" data-agent-action="toggle" data-id="${escapeHtml(item.id)}">${disabled ? '上线' : '下线'}</button>
          <button type="button" data-agent-action="publish" data-id="${escapeHtml(item.id)}">发布</button>
          <button type="button" class="danger" data-agent-action="delete" data-id="${escapeHtml(item.id)}">删除</button>
        </div>
      </article>`;
    }).join('');
  }

  function renderAgentMarket() {
    renderSharedCatalogCards('agentMarketGrid', 'agent', 'btn-install-shared-agent');
  }

  function renderDatasourceMarket() {
    renderSharedCatalogCards('datasourceMarketGrid', 'datasource', 'btn-install-shared-datasource');
  }

  async function initAgentPanel() {
    await refreshMyMarketListings();
    renderAgentList();
    renderAgentMarket();
    refreshSharedMarketCatalog('agent').then(() => renderAgentMarket()).catch(() => {});
  }

  function syncActiveAgent() {
    // Exclusive “对话中” removed: all enabled agents are used together.
    return getEnabledAgents();
  }

  function syncChatAgentPickerButton() {
    const btn = document.getElementById('chatAgentPickerBtn');
    if (!btn) return;
    const enabled = getEnabledAgents();
    if (!enabled.length) {
      btn.textContent = '暂无 Agent';
      btn.title = '启用 Agent 后将自动用于对话';
      return;
    }
    if (enabled.length === 1) {
      btn.textContent = 'Agent：' + enabled[0].name;
      btn.title = enabled[0].description || enabled[0].name;
      return;
    }
    btn.textContent = `Agent：已启用 ${enabled.length} 个`;
    btn.title = enabled.map((item) => item.name).join('、');
  }

  function updateChatAgentOptions() {
    syncActiveAgent();
    syncChatAgentPickerButton();
  }

  function setActiveAgent(id) {
    // Kept for compatibility; no longer exclusive — chat uses all enabled agents.
    activeAgentId = id || '';
    persistAgentData();
    updateChatAgentOptions();
    updateCurrentModelLabel();
    initAgentPanel();
  }

  function bindChatAgentPicker() {
    const picker = document.getElementById('chatAgentPicker');
    const btn = document.getElementById('chatAgentPickerBtn');
    const menu = document.getElementById('chatAgentPickerMenu');
    if (!picker || !btn || !menu || picker.dataset.bound) return;
    picker.dataset.bound = '1';
    const closeMenu = () => { menu.hidden = true; };
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      menu.hidden = !menu.hidden;
      const kbMenu = document.getElementById('chatKbPickerMenu');
      const dsMenu = document.getElementById('chatDsPickerMenu');
      if (kbMenu) kbMenu.hidden = true;
      if (dsMenu) dsMenu.hidden = true;
    });
    menu.addEventListener('click', (event) => event.stopPropagation());
    document.addEventListener('click', closeMenu);
    menu.addEventListener('change', (event) => {
      const input = event.target.closest('input[name="chatAgentPick"]');
      if (!input) return;
      setActiveAgent(input.value || '');
      closeMenu();
    });
  }

  function initOverview() {
    // Overview panel removed; keep no-op for existing call sites.
  }

  // Expose for inline onclick in HTML


  async function gatewayAdminApi(path, options = {}) {
    const res = await apiFetch('/api/gateway/v1/admin' + path, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const detail = typeof data.detail === 'string'
        ? data.detail
        : (data.detail?.message || data.message || `请求失败 (${res.status})`);
      throw new Error(detail);
    }
    return data;
  }

  let gatewayAdminProvidersCache = [];
  let gatewayAdminModelsCache = [];
  let gatewayAdminRoutesCache = [];
  let gwRouteOrderedIds = [];
  let selectedGwProviderId = null;

  function gatewayAdapterForPreset(id) {
    if (id === 'anthropic') return 'anthropic';
    if (id === 'google') return 'google';
    return 'openai_compatible';
  }

  function gatewayProviderSlug(preset, override = '') {
    const custom = (override || '').trim();
    if (custom) return custom;
    if (preset && preset.id && preset.id !== 'custom') return preset.id;
    return '';
  }

  function existingGatewayModelIds() {
    return new Set((gatewayAdminModelsCache || []).map((m) => String(m.model_id || '')));
  }

  function showGatewayProviderTest(type, msg) {
    renderModalTestBanner(document.getElementById('addGatewayProviderTestResult'), type, msg);
  }

  function renderGwProviderGrid() {
    const grid = document.getElementById('gwProviderGrid');
    if (!grid) return;
    grid.innerHTML = PROVIDER_PRESETS.map((p) =>
      `<button type="button" class="provider-chip provider-${p.id}" data-provider="${p.id}">${escapeHtml(p.name)}</button>`
    ).join('');
  }

  function renderGwProviderModels(preset) {
    const box = document.getElementById('gwProviderModels');
    if (!box) return;
    const models = Array.isArray(preset?.models) ? preset.models.filter(Boolean) : [];
    if (!preset || preset.id === 'custom' || !models.length) {
      box.innerHTML = '<div class="form-help" style="margin:0">自定义厂商请在下方填写模型名后点「加入列表」</div>';
      return;
    }
    const existing = existingGatewayModelIds();
    const preferred = preset.model || models[0];
    box.innerHTML = models.map((name) => {
      const already = existing.has(name);
      const checked = already || name === preferred ? 'checked' : '';
      const disabled = already ? 'disabled' : '';
      const extra = already ? ' is-existing' : '';
      const note = already ? ' <span class="authz-chip">已接入</span>' : '';
      return `<label class="gw-model-chip${extra}">
        <input type="checkbox" value="${escapeHtml(name)}" ${checked} ${disabled}>
        <span>${escapeHtml(name)}</span>${note}
      </label>`;
    }).join('');
  }

  function getSelectedGwProviderModels() {
    const box = document.getElementById('gwProviderModels');
    if (!box) return [];
    return Array.from(box.querySelectorAll('input[type="checkbox"]:checked'))
      .map((el) => (el.value || '').trim())
      .filter(Boolean);
  }

  function addCustomGwProviderModel() {
    const input = document.getElementById('gwProviderModelCustom');
    const box = document.getElementById('gwProviderModels');
    const name = (input?.value || '').trim();
    if (!name) {
      showAppToast('请填写要加入的模型名', 'warn');
      return;
    }
    if (!box) return;
    const exists = Array.from(box.querySelectorAll('input[type="checkbox"]'))
      .some((el) => el.value === name);
    if (exists) {
      showAppToast('该模型已在列表中', 'warn');
      return;
    }
    const placeholder = box.querySelector('.form-help');
    if (placeholder) placeholder.remove();
    const already = existingGatewayModelIds().has(name);
    const label = document.createElement('label');
    label.className = 'gw-model-chip' + (already ? ' is-existing' : '');
    label.innerHTML = `<input type="checkbox" value="${escapeHtml(name)}" checked ${already ? 'disabled' : ''}>
      <span>${escapeHtml(name)}</span>${already ? ' <span class="authz-chip">已接入</span>' : ''}`;
    box.appendChild(label);
    if (input) input.value = '';
    markSaveReady('saveGatewayProviderBtn', false);
  }

  function selectGwProvider(id) {
    selectedGwProviderId = id;
    const preset = PROVIDER_PRESETS.find((p) => p.id === id);
    document.querySelectorAll('#gwProviderGrid .provider-chip').forEach((b) => {
      b.classList.toggle('active', b.dataset.provider === id);
    });
    if (!preset) return;
    const isCustom = preset.id === 'custom';
    setFieldValue('gwProviderSlug', isCustom ? '' : preset.id);
    setFieldValue('gwProviderBaseUrl', preset.baseUrl);
    const adapterEl = document.getElementById('gwProviderAdapter');
    if (adapterEl) adapterEl.value = gatewayAdapterForPreset(preset.id);
    const keyInput = document.getElementById('gwProviderApiKey');
    if (keyInput) keyInput.placeholder = preset.keyHint || 'sk-...';
    renderGwProviderModels(preset);
    showGatewayProviderTest('', '');
    markSaveReady('saveGatewayProviderBtn', false);
  }

  function resetAddGatewayProviderForm() {
    selectedGwProviderId = null;
    ['gwProviderSlug', 'gwProviderBaseUrl', 'gwProviderApiKey', 'gwProviderModelCustom'].forEach((id) => setFieldValue(id, ''));
    const adapterEl = document.getElementById('gwProviderAdapter');
    if (adapterEl) adapterEl.value = 'openai_compatible';
    renderGwProviderModels(null);
    document.querySelectorAll('#gwProviderGrid .provider-chip').forEach((b) => b.classList.remove('active'));
    showGatewayProviderTest('', '');
    markSaveReady('saveGatewayProviderBtn', false);
  }

  function openAddGatewayProvider() {
    renderGwProviderGrid();
    resetAddGatewayProviderForm();
    document.getElementById('addGatewayProviderModal')?.classList.add('open');
  }

  function closeAddGatewayProvider() {
    document.getElementById('addGatewayProviderModal')?.classList.remove('open');
  }

  async function testGatewayProviderConnection() {
    if (!selectedGwProviderId) {
      showGatewayProviderTest('error', '请先选择厂商');
      return;
    }
    const models = getSelectedGwProviderModels();
    const custom = getFieldValue('gwProviderModelCustom');
    const modelName = models[0] || custom;
    if (!modelName) {
      showGatewayProviderTest('error', '请至少勾选或填写一个模型用于测试');
      return;
    }
    if (!getFieldValue('gwProviderBaseUrl') && selectedGwProviderId !== 'anthropic' && selectedGwProviderId !== 'google') {
      showGatewayProviderTest('error', '请填写官方连接 (Base URL)');
      return;
    }
    if (!getFieldValue('gwProviderApiKey')) {
      showGatewayProviderTest('error', '请填写 API Key');
      return;
    }
    const btn = document.getElementById('testGatewayProviderBtn');
    if (btn) { btn.disabled = true; btn.textContent = '测试中...'; }
    showGatewayProviderTest('', '正在调用第三方大模型测试连接...');
    try {
      const res = await apiFetch('/api/models/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: {
            provider: selectedGwProviderId,
            providerName: getFieldValue('gwProviderSlug') || selectedGwProviderId,
            name: modelName,
            displayName: modelName,
            apiKey: getFieldValue('gwProviderApiKey'),
            baseUrl: getFieldValue('gwProviderBaseUrl'),
          },
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) {
        markSaveReady('saveGatewayProviderBtn', false);
        showGatewayProviderTest('error', j.message || j.error || '连接失败');
      } else {
        markSaveReady('saveGatewayProviderBtn', true);
        showGatewayProviderTest('ok', '连接成功，可保存该厂商' + (j.reply ? '（模型回复：' + j.reply + '）' : ''));
      }
    } catch (e) {
      markSaveReady('saveGatewayProviderBtn', false);
      showGatewayProviderTest('error', '连接失败：' + (e.message || e));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '测试连接'; }
    }
  }

  async function saveGatewayProvider() {
    if (!selectedGwProviderId) {
      showGatewayProviderTest('error', '请先选择厂商');
      return;
    }
    const preset = PROVIDER_PRESETS.find((p) => p.id === selectedGwProviderId);
    const name = gatewayProviderSlug(preset, getFieldValue('gwProviderSlug'));
    const baseUrl = getFieldValue('gwProviderBaseUrl');
    const apiKey = getFieldValue('gwProviderApiKey');
    const adapter = document.getElementById('gwProviderAdapter')?.value || gatewayAdapterForPreset(selectedGwProviderId);
    if (!name) {
      showGatewayProviderTest('error', '请填写厂商标识');
      return;
    }
    if (!baseUrl && selectedGwProviderId !== 'anthropic' && selectedGwProviderId !== 'google') {
      showGatewayProviderTest('error', '请填写官方连接 (Base URL)');
      return;
    }
    if (!apiKey) {
      const existing = gatewayAdminProvidersCache.find((p) => p.name === name);
      if (!existing) {
        showGatewayProviderTest('error', '请填写 API Key');
        return;
      }
    }
    const extra = getFieldValue('gwProviderModelCustom');
    const modelNames = getSelectedGwProviderModels();
    if (extra && !modelNames.includes(extra)) modelNames.push(extra);
    const existingIds = existingGatewayModelIds();
    const models = modelNames
      .filter((id) => !existingIds.has(id))
      .map((id) => ({ model_id: id, display_name: id, upstream_model: id }));
    const btn = document.getElementById('saveGatewayProviderBtn');
    if (btn) { btn.disabled = true; }
    try {
      const data = await gatewayAdminApi('/providers/bootstrap', {
        method: 'POST',
        body: JSON.stringify({
          name,
          adapter,
          base_url: baseUrl,
          api_key: apiKey,
          models,
        }),
      });
      const added = (data.added_models || []).length;
      const skipped = (data.skipped_models || []).length;
      const action = data.created_provider ? '已新增厂商' : '已更新厂商';
      showAppToast(`${action} ${name}，接入 ${added} 个模型${skipped ? `，跳过 ${skipped} 个已存在` : ''}`, 'ok');
      closeAddGatewayProvider();
      await refreshGatewayAdminAll();
    } catch (error) {
      showGatewayProviderTest('error', error.message || '保存失败');
    } finally {
      if (btn) { btn.disabled = false; }
    }
  }

  async function loadGatewayAdminProviders() {
    const box = document.getElementById('gatewayAdminProvidersList');
    const select = document.getElementById('gwModelProvider');
    const data = await gatewayAdminApi('/providers');
    gatewayAdminProvidersCache = data.items || [];
    if (select) {
      select.innerHTML = gatewayAdminProvidersCache.map((p) =>
        `<option value="${p.id}">${escapeHtml(gatewayProviderLabel(p))}${p.has_api_key ? '' : ' · 缺Key'}</option>`
      ).join('') || '<option value="">暂无厂商，请先在「厂商密钥」添加</option>';
    }
    if (!box) return;
    if (!gatewayAdminProvidersCache.length) {
      box.innerHTML = '<div class="doc-empty-hint">暂无厂商，启动种子应已写入 deepseek/qwen/openai/anthropic</div>';
      return;
    }
    box.innerHTML = gatewayAdminProvidersCache.map((p) => `
      <div class="authz-perm-row" data-provider-id="${p.id}">
        <div class="authz-perm-row__body">
          <div class="authz-perm-row__title">
            <span class="authz-perm-type">${escapeHtml(p.adapter)}</span>
            <strong>${escapeHtml(p.name)}</strong>
          </div>
          <div class="authz-perm-row__meta">
            <span class="authz-chip">${p.has_api_key ? '已配置 Key' : '未配置 Key'}</span>
            <span>${escapeHtml(p.base_url || '-')}</span>
          </div>
          <div class="authz-grant-form__row" style="margin-top:8px">
            <div class="form-group" style="grid-column:1/-1">
              <input class="form-input" data-provider-key="${p.id}" type="password" placeholder="粘贴新 API Key（留空不改）" autocomplete="off">
            </div>
          </div>
        </div>
        <div class="authz-perm-row__actions">
          <button type="button" class="btn-secondary" data-provider-save="${p.id}">保存 Key</button>
        </div>
      </div>`).join('');
  }

  async function loadGatewayAdminModels() {
    const box = document.getElementById('gatewayAdminModelsList');
    if (!box) return;
    box.innerHTML = '<div class="doc-empty-hint">加载中…</div>';
    const data = await gatewayAdminApi('/models');
    const items = data.items || [];
    gatewayAdminModelsCache = items;
    if (!items.length) {
      box.innerHTML = '<div class="doc-empty-hint">暂无逻辑模型，点击右上角「新增逻辑模型」</div>';
      return;
    }
    box.innerHTML = items.map((m) => {
      const tested = Boolean(m.tested_ok);
      const active = Boolean(m.is_active) && tested;
      const testChip = tested ? '测试通过' : '未测试';
      const activateDisabled = !tested
        ? 'disabled title="请先测试连接通过后再生效"'
        : '';
      return `
      <div class="authz-perm-row${active ? '' : ' is-inactive'}">
        <div class="authz-perm-row__body">
          <div class="authz-perm-row__title">
            <span class="authz-perm-type">模型</span>
            <strong>${escapeHtml(m.display_name || m.model_id)}</strong>
          </div>
          <div class="authz-perm-row__meta">
            <span class="authz-chip">${escapeHtml(m.model_id)}</span>
            <span>${escapeHtml(m.provider_name || '')} → ${escapeHtml(m.upstream_model || '')}</span>
            <span class="authz-chip ${tested ? 'is-on' : 'is-off'}">${testChip}</span>
            <span class="authz-chip ${active ? 'is-on' : 'is-off'}">${active ? '已生效' : '失效'}</span>
          </div>
        </div>
        <div class="authz-perm-row__actions">
          <button type="button" class="btn-secondary" data-model-test="${m.id}">测试</button>
          <button type="button" class="btn-secondary" data-model-edit="${m.id}">编辑</button>
          <button type="button" class="btn-secondary" data-model-toggle="${m.id}" data-active="${active ? '1' : '0'}" ${activateDisabled}>${active ? '失效' : '生效'}</button>
          <button type="button" class="btn-secondary danger" data-model-del="${m.id}">删除</button>
        </div>
      </div>`;
    }).join('');
  }

  async function loadGatewayAdminRoutes() {
    const box = document.getElementById('gatewayAdminRoutesList');
    if (!box) return;
    box.innerHTML = '<div class="doc-empty-hint">加载中…</div>';
    const data = await gatewayAdminApi('/routes');
    const items = data.items || [];
    gatewayAdminRoutesCache = items;
    if (!items.length) {
      box.innerHTML = '<div class="doc-empty-hint">暂无路由策略，点击右上角「新增策略」</div>';
      return;
    }
    box.innerHTML = items.map((r) => {
      const active = Boolean(r.is_active);
      const chain = escapeHtml((r.model_ids || []).join(' → ') || '-');
      return `
      <div class="authz-perm-row${active ? '' : ' is-inactive'}" data-route-id="${r.id}">
        <div class="authz-perm-row__body">
          <div class="authz-perm-row__title">
            <span class="authz-perm-type">路由</span>
            <strong>${escapeHtml(r.name)}</strong>
          </div>
          <div class="authz-perm-row__meta">
            <span>${escapeHtml(r.description || '')}</span>
            <span class="authz-chip">${chain}</span>
            <span class="authz-chip ${active ? 'is-on' : 'is-off'}">${active ? '已生效' : '已失效'}</span>
          </div>
        </div>
        <div class="authz-perm-row__actions">
          <button type="button" class="btn-secondary" data-route-edit="${r.id}">编辑</button>
          <button type="button" class="btn-secondary" data-route-toggle="${r.id}" data-active="${active ? '1' : '0'}">${active ? '失效' : '生效'}</button>
        </div>
      </div>`;
    }).join('');
  }

  function splitRouteModelIds(raw) {
    return String(raw || '')
      .split(/[,，\s]+/)
      .map((x) => x.trim())
      .filter(Boolean);
  }

  function setGwRouteOrderedIds(ids) {
    const seen = new Set();
    gwRouteOrderedIds = [];
    (ids || []).forEach((id) => {
      const value = String(id || '').trim();
      if (!value || seen.has(value)) return;
      seen.add(value);
      gwRouteOrderedIds.push(value);
    });
  }

  function addGwRouteModel(id) {
    const value = String(id || '').trim();
    if (!value) {
      showAppToast('请填写要加入的模型 ID', 'warn');
      return;
    }
    if (gwRouteOrderedIds.includes(value)) {
      showAppToast('该模型已在列表中', 'warn');
      return;
    }
    gwRouteOrderedIds.push(value);
    renderGwRouteModelPick();
  }

  function moveGwRouteModel(index, delta) {
    const next = index + delta;
    if (index < 0 || next < 0 || next >= gwRouteOrderedIds.length) return;
    const copy = gwRouteOrderedIds.slice();
    const [item] = copy.splice(index, 1);
    copy.splice(next, 0, item);
    gwRouteOrderedIds = copy;
    renderGwRouteModelPick();
  }

  function removeGwRouteModel(index) {
    if (index < 0 || index >= gwRouteOrderedIds.length) return;
    gwRouteOrderedIds.splice(index, 1);
    renderGwRouteModelPick();
  }

  function renderGwRouteModelPick() {
    const box = document.getElementById('gwRouteModelPick');
    if (!box) return;
    const catalog = (gatewayAdminModelsCache || []).map((m) => m.model_id).filter(Boolean);
    const selectedSet = new Set(gwRouteOrderedIds);
    const available = catalog.filter((id) => !selectedSet.has(id));
    const last = gwRouteOrderedIds.length - 1;
    const orderHtml = gwRouteOrderedIds.length
      ? gwRouteOrderedIds.map((id, i) => `
          <div class="gw-route-order-row" data-index="${i}">
            <span class="gw-route-order-num">${i + 1}</span>
            <strong class="gw-route-order-name">${escapeHtml(id)}</strong>
            <div class="gw-route-order-ops">
              <button type="button" class="btn-secondary" data-route-move="-1"${i === 0 ? ' disabled' : ''}>上移</button>
              <button type="button" class="btn-secondary" data-route-move="1"${i === last ? ' disabled' : ''}>下移</button>
              <button type="button" class="btn-secondary" data-route-remove>移除</button>
            </div>
          </div>`).join('')
      : '<div class="form-help" style="margin:0">尚未选择模型，从下方点选加入</div>';
    const availHtml = available.length
      ? available.map((id) =>
          `<button type="button" class="gw-model-chip" data-route-add="${escapeHtml(id)}">${escapeHtml(id)}</button>`
        ).join('')
      : '<div class="form-help" style="margin:0">没有更多可加入的逻辑模型</div>';
    box.innerHTML = `
      <div class="gw-route-order-list">${orderHtml}</div>
      <span class="gw-route-available-label">可加入（点选追加到末尾）</span>
      <div class="gw-model-pick">${availHtml}</div>`;
  }

  function collectGwRouteModelIds() {
    const extra = splitRouteModelIds(document.getElementById('gwRouteModelsExtra')?.value);
    extra.forEach((id) => {
      if (!gwRouteOrderedIds.includes(id)) gwRouteOrderedIds.push(id);
    });
    return gwRouteOrderedIds.slice();
  }

  function addGwRouteModelFromInput() {
    const input = document.getElementById('gwRouteModelsExtra');
    addGwRouteModel(input?.value);
    if (input) input.value = '';
  }

  function closeEditGatewayRoute() {
    document.getElementById('editGatewayRouteModal')?.classList.remove('open');
  }

  async function openAddGatewayRoute() {
    if (!gatewayAdminModelsCache.length) {
      try { await loadGatewayAdminModels(); } catch (_) { /* ignore */ }
    }
    document.getElementById('gwRouteEditId').value = '';
    document.getElementById('editGatewayRouteTitle').textContent = '新增路由策略';
    document.getElementById('editGatewayRouteSubtitle').textContent = '创建后可在列表中编辑、生效或失效';
    const nameEl = document.getElementById('gwRouteName');
    if (nameEl) {
      nameEl.value = '';
      nameEl.disabled = false;
    }
    setFieldValue('gwRouteDesc', '');
    setFieldValue('gwRouteModelsExtra', '');
    const activeEl = document.getElementById('gwRouteActive');
    if (activeEl) activeEl.checked = true;
    const hint = document.getElementById('gwRouteNameHint');
    if (hint) hint.textContent = '聊天请求里填写的路由名。创建后不可改名，避免调用方失效。';
    setGwRouteOrderedIds([]);
    renderGwRouteModelPick();
    document.getElementById('editGatewayRouteModal')?.classList.add('open');
  }

  async function openEditGatewayRoute(routeId) {
    if (!gatewayAdminModelsCache.length) {
      try { await loadGatewayAdminModels(); } catch (_) { /* ignore */ }
    }
    const route = gatewayAdminRoutesCache.find((r) => String(r.id) === String(routeId));
    if (!route) {
      showAppToast('未找到该路由策略', 'warn');
      return;
    }
    document.getElementById('gwRouteEditId').value = String(route.id);
    document.getElementById('editGatewayRouteTitle').textContent = '编辑路由策略';
    document.getElementById('editGatewayRouteSubtitle').textContent = '修改说明、模型顺序或生效状态';
    const nameEl = document.getElementById('gwRouteName');
    if (nameEl) {
      nameEl.value = route.name || '';
      nameEl.disabled = true;
    }
    setFieldValue('gwRouteDesc', route.description || '');
    setFieldValue('gwRouteModelsExtra', '');
    const activeEl = document.getElementById('gwRouteActive');
    if (activeEl) activeEl.checked = Boolean(route.is_active);
    const hint = document.getElementById('gwRouteNameHint');
    if (hint) hint.textContent = '策略名创建后不可修改。';
    setGwRouteOrderedIds(route.model_ids || []);
    renderGwRouteModelPick();
    document.getElementById('editGatewayRouteModal')?.classList.add('open');
  }

  async function saveGatewayRoute() {
    const editId = (document.getElementById('gwRouteEditId')?.value || '').trim();
    const name = document.getElementById('gwRouteName')?.value?.trim();
    const description = document.getElementById('gwRouteDesc')?.value?.trim() || '';
    const model_ids = collectGwRouteModelIds();
    const is_active = Boolean(document.getElementById('gwRouteActive')?.checked);
    if (!editId && !name) {
      showAppToast('请填写策略名', 'warn');
      return;
    }
    if (!model_ids.length) {
      showAppToast('请至少选择或填写一个逻辑模型', 'warn');
      return;
    }
    const btn = document.getElementById('saveGatewayRouteBtn');
    if (btn) btn.disabled = true;
    try {
      if (editId) {
        await gatewayAdminApi('/routes/' + editId, {
          method: 'PATCH',
          body: JSON.stringify({ description, model_ids, is_active }),
        });
        showAppToast(is_active ? '路由策略已更新并生效' : '路由策略已更新（已失效）', 'ok');
      } else {
        await gatewayAdminApi('/routes', {
          method: 'POST',
          body: JSON.stringify({ name, description, model_ids, is_active }),
        });
        showAppToast(is_active ? '路由策略已创建并生效' : '路由策略已创建（未生效）', 'ok');
      }
      closeEditGatewayRoute();
      await loadGatewayAdminRoutes();
    } catch (error) {
      showAppToast(error.message || '保存路由失败', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function toggleGatewayRoute(routeId, currentlyActive) {
    try {
      await gatewayAdminApi('/routes/' + routeId, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !currentlyActive }),
      });
      showAppToast(currentlyActive ? '策略已失效' : '策略已生效', 'ok');
      await loadGatewayAdminRoutes();
    } catch (error) {
      showAppToast(error.message || '更新状态失败', 'error');
    }
  }

  function gatewayProviderLabel(p) {
    if (!p) return '';
    const preset = PROVIDER_PRESETS.find((item) => item.id === p.name);
    const title = preset?.name || p.name;
    return title === p.name ? `${p.name}` : `${title}（${p.name}）`;
  }

  function getGwProviderById(providerId) {
    return gatewayAdminProvidersCache.find((p) => String(p.id) === String(providerId)) || null;
  }

  function upstreamOptionsForProvider(provider) {
    const names = [];
    const seen = new Set();
    const add = (name) => {
      const value = String(name || '').trim();
      if (!value || seen.has(value)) return;
      seen.add(value);
      names.push(value);
    };
    if (!provider) return names;
    const preset = PROVIDER_PRESETS.find((item) => item.id === provider.name);
    (preset?.models || []).forEach(add);
    add(preset?.model);
    (gatewayAdminModelsCache || [])
      .filter((m) => String(m.provider_id) === String(provider.id))
      .forEach((m) => add(m.upstream_model));
    return names;
  }

  function syncGwModelUpstreamCustom() {
    const select = document.getElementById('gwModelUpstream');
    const custom = document.getElementById('gwModelUpstreamCustom');
    if (!select || !custom) return;
    const useCustom = select.value === '__custom__';
    custom.hidden = !useCustom;
  }

  function getSelectedGwUpstream() {
    const selectValue = (document.getElementById('gwModelUpstream')?.value || '').trim();
    if (selectValue === '__custom__') {
      return (document.getElementById('gwModelUpstreamCustom')?.value || '').trim();
    }
    return selectValue;
  }

  function fillGwModelUpstreamOptions(preferred = '') {
    const select = document.getElementById('gwModelUpstream');
    const custom = document.getElementById('gwModelUpstreamCustom');
    const hint = document.getElementById('gwModelUpstreamHint');
    if (!select) return;
    const provider = getGwProviderById(document.getElementById('gwModelProvider')?.value);
    const names = upstreamOptionsForProvider(provider);
    if (!provider) {
      select.innerHTML = '<option value="">请先选择厂商</option>';
      select.disabled = true;
      if (custom) { custom.hidden = true; custom.value = ''; }
      if (hint) hint.textContent = '先选厂商，再从该厂商常用模型中选择。';
      return;
    }
    select.disabled = false;
    const options = names.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`);
    options.push('<option value="__custom__">其他（自定义输入）</option>');
    select.innerHTML = options.join('');
    const wanted = preferred || names[0] || '';
    if (wanted && names.includes(wanted)) {
      select.value = wanted;
      if (custom) { custom.hidden = true; custom.value = ''; }
    } else if (wanted) {
      select.value = '__custom__';
      if (custom) { custom.hidden = false; custom.value = wanted; }
    } else {
      select.value = '__custom__';
      if (custom) { custom.hidden = false; custom.value = ''; }
    }
    if (hint) {
      hint.textContent = names.length
        ? `已加载 ${gatewayProviderLabel(provider)} 的常用模型，也可选「其他」自行填写`
        : '该厂商暂无预设模型，请自定义输入上游模型名';
    }
    syncGwModelUpstreamCustom();
  }

  function applyGwUpstreamToIdentity() {
    const editing = Boolean((document.getElementById('gwModelEditId')?.value || '').trim());
    if (editing) return;
    const upstream = getSelectedGwUpstream();
    if (!upstream) return;
    const idEl = document.getElementById('gwModelId');
    const displayEl = document.getElementById('gwModelDisplay');
    if (idEl && !idEl.dataset.touched) idEl.value = upstream;
    if (displayEl && !displayEl.dataset.touched) displayEl.value = upstream;
  }

  function fillGwModelProviderSelect(preferredId = '') {
    const select = document.getElementById('gwModelProvider');
    if (!select) return;
    const items = gatewayAdminProvidersCache || [];
    select.innerHTML = items.map((p) =>
      `<option value="${p.id}">${escapeHtml(gatewayProviderLabel(p))}${p.has_api_key ? '' : ' · 缺Key'}</option>`
    ).join('') || '<option value="">暂无厂商，请先在「厂商密钥」添加</option>';
    if (preferredId && items.some((p) => String(p.id) === String(preferredId))) {
      select.value = String(preferredId);
    }
  }

  function closeEditGatewayModel() {
    document.getElementById('editGatewayModelModal')?.classList.remove('open');
  }

  async function openAddGatewayModel() {
    if (!gatewayAdminProvidersCache.length) {
      try { await loadGatewayAdminProviders(); } catch (_) { /* ignore */ }
    }
    if (!gatewayAdminProvidersCache.length) {
      showAppToast('请先在「厂商密钥」添加厂商', 'warn');
      return;
    }
    document.getElementById('gwModelEditId').value = '';
    document.getElementById('editGatewayModelTitle').textContent = '新增逻辑模型';
    document.getElementById('editGatewayModelSubtitle').textContent = '从已配置厂商和下拉模型列表中选择；保存后需测试通过才能生效';
    const idEl = document.getElementById('gwModelId');
    const displayEl = document.getElementById('gwModelDisplay');
    if (idEl) { idEl.value = ''; idEl.disabled = false; delete idEl.dataset.touched; }
    if (displayEl) { displayEl.value = ''; delete displayEl.dataset.touched; }
    const hint = document.getElementById('gwModelIdHint');
    if (hint) hint.textContent = '聊天请求使用的名称。创建后不可修改。';
    const testBtn = document.getElementById('testGatewayModelBtn');
    if (testBtn) testBtn.hidden = true;
    fillGwModelProviderSelect();
    fillGwModelUpstreamOptions('');
    applyGwUpstreamToIdentity();
    document.getElementById('editGatewayModelModal')?.classList.add('open');
  }

  async function openEditGatewayModel(modelPk) {
    if (!gatewayAdminProvidersCache.length) {
      try { await loadGatewayAdminProviders(); } catch (_) { /* ignore */ }
    }
    const model = gatewayAdminModelsCache.find((m) => String(m.id) === String(modelPk));
    if (!model) {
      showAppToast('未找到该逻辑模型', 'warn');
      return;
    }
    document.getElementById('gwModelEditId').value = String(model.id);
    document.getElementById('editGatewayModelTitle').textContent = '编辑逻辑模型';
    document.getElementById('editGatewayModelSubtitle').textContent = '可改厂商、上游模型和显示名；映射变更后需重新测试才能生效';
    const idEl = document.getElementById('gwModelId');
    const displayEl = document.getElementById('gwModelDisplay');
    if (idEl) {
      idEl.value = model.model_id || '';
      idEl.disabled = true;
      idEl.dataset.touched = '1';
    }
    if (displayEl) {
      displayEl.value = model.display_name || model.model_id || '';
      displayEl.dataset.touched = '1';
    }
    const hint = document.getElementById('gwModelIdHint');
    if (hint) hint.textContent = '逻辑 ID 创建后不可修改。';
    const testBtn = document.getElementById('testGatewayModelBtn');
    if (testBtn) testBtn.hidden = false;
    fillGwModelProviderSelect(model.provider_id);
    fillGwModelUpstreamOptions(model.upstream_model || '');
    document.getElementById('editGatewayModelModal')?.classList.add('open');
  }

  async function saveGatewayModel() {
    const editId = (document.getElementById('gwModelEditId')?.value || '').trim();
    const model_id = document.getElementById('gwModelId')?.value?.trim();
    const display_name = document.getElementById('gwModelDisplay')?.value?.trim() || model_id;
    const provider_id = Number(document.getElementById('gwModelProvider')?.value || 0);
    const upstream_model = getSelectedGwUpstream();
    if (!provider_id) {
      showAppToast('请选择厂商', 'warn');
      return;
    }
    if (!upstream_model) {
      showAppToast('请选择或填写上游模型名', 'warn');
      return;
    }
    if (!editId && !model_id) {
      showAppToast('请填写逻辑 ID', 'warn');
      return;
    }
    const btn = document.getElementById('saveGatewayModelBtn');
    if (btn) btn.disabled = true;
    try {
      if (editId) {
        await gatewayAdminApi('/models/' + editId, {
          method: 'PATCH',
          body: JSON.stringify({ display_name, provider_id, upstream_model }),
        });
        showAppToast('逻辑模型已保存。若改了厂商或上游模型，请重新测试通过后再生效', 'ok');
      } else {
        await gatewayAdminApi('/models', {
          method: 'POST',
          body: JSON.stringify({ model_id, display_name, provider_id, upstream_model }),
        });
        showAppToast('逻辑模型已创建（未生效）。请测试连接通过后再点「生效」', 'ok');
      }
      closeEditGatewayModel();
      await loadGatewayAdminModels();
    } catch (error) {
      showAppToast(error.message || '保存失败', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function testGatewayLogicalModel(modelPk) {
    const id = String(modelPk || '').trim();
    if (!id) {
      showAppToast('请先保存逻辑模型，再测试连接', 'warn');
      return;
    }
    const editId = (document.getElementById('gwModelEditId')?.value || '').trim();
    if (editId && editId === id) {
      const model = gatewayAdminModelsCache.find((m) => String(m.id) === id);
      const provider_id = Number(document.getElementById('gwModelProvider')?.value || 0);
      const upstream_model = getSelectedGwUpstream();
      if (model && (Number(model.provider_id) !== provider_id || (model.upstream_model || '') !== upstream_model)) {
        showAppToast('厂商或上游模型已改，请先保存再测试', 'warn');
        return;
      }
    }
    try {
      await gatewayAdminApi('/models/' + id + '/test', { method: 'POST', body: '{}' });
      showAppToast('测试通过，可以点「生效」', 'ok');
      await loadGatewayAdminModels();
    } catch (error) {
      showAppToast(error.message || '测试失败', 'error');
      await loadGatewayAdminModels().catch(() => {});
    }
  }

  async function toggleGatewayModel(modelPk, currentlyActive) {
    try {
      await gatewayAdminApi('/models/' + modelPk, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !currentlyActive }),
      });
      showAppToast(currentlyActive ? '模型已失效' : '模型已生效', 'ok');
      await loadGatewayAdminModels();
    } catch (error) {
      showAppToast(error.message || '更新状态失败', 'error');
    }
  }

  async function refreshGatewayAdminAll() {
    if (!isPlatformAdmin()) return;
    try {
      await loadGatewayAdminProviders();
      await loadGatewayAdminModels();
      await loadGatewayAdminRoutes();
    } catch (error) {
      showAppToast(error.message || '加载 Gateway 配置失败', 'error');
    }
  }

  function initGatewayAdminPanel() {
    if (!isPlatformAdmin()) {
      showAppToast('仅管理员可配置逻辑模型与 Gateway 策略', 'warn');
      switchToPanel('model');
      return;
    }
    refreshGatewayAdminAll();
    const root = document.getElementById('panel-gateway');
    if (root && !root.dataset.bound) {
      root.dataset.bound = '1';
      root.querySelectorAll('[data-gateway-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tab = btn.dataset.gatewayTab;
          root.querySelectorAll('[data-gateway-tab]').forEach((el) => el.classList.toggle('active', el === btn));
          ['models', 'routes', 'providers'].forEach((name) => {
            const pane = document.getElementById('gateway-tab-' + name);
            if (!pane) return;
            const on = name === tab;
            pane.hidden = !on;
            pane.classList.toggle('active', on);
          });
        });
      });
      document.getElementById('gatewayAdminRefreshModelsBtn')?.addEventListener('click', () => loadGatewayAdminModels().catch((e) => showAppToast(e.message, 'error')));
      document.getElementById('gatewayAdminRefreshRoutesBtn')?.addEventListener('click', () => loadGatewayAdminRoutes().catch((e) => showAppToast(e.message, 'error')));
      document.getElementById('gatewayAdminRefreshProvidersBtn')?.addEventListener('click', () => loadGatewayAdminProviders().catch((e) => showAppToast(e.message, 'error')));
      document.getElementById('gatewayAdminRoutesList')?.addEventListener('click', async (e) => {
        const editBtn = e.target.closest('[data-route-edit]');
        if (editBtn) {
          openEditGatewayRoute(editBtn.getAttribute('data-route-edit'));
          return;
        }
        const toggleBtn = e.target.closest('[data-route-toggle]');
        if (toggleBtn) {
          const id = toggleBtn.getAttribute('data-route-toggle');
          const currentlyActive = toggleBtn.getAttribute('data-active') === '1';
          await toggleGatewayRoute(id, currentlyActive);
        }
      });
      document.getElementById('gatewayAdminModelsList')?.addEventListener('click', async (e) => {
        const testBtn = e.target.closest('[data-model-test]');
        if (testBtn) {
          await testGatewayLogicalModel(testBtn.getAttribute('data-model-test'));
          return;
        }
        const editBtn = e.target.closest('[data-model-edit]');
        if (editBtn) {
          openEditGatewayModel(editBtn.getAttribute('data-model-edit'));
          return;
        }
        const toggleBtn = e.target.closest('[data-model-toggle]');
        if (toggleBtn) {
          const currentlyActive = toggleBtn.getAttribute('data-active') === '1';
          await toggleGatewayModel(toggleBtn.getAttribute('data-model-toggle'), currentlyActive);
          return;
        }
        const btn = e.target.closest('[data-model-del]');
        if (!btn) return;
        if (!confirm('确认删除该逻辑模型？')) return;
        try {
          await gatewayAdminApi('/models/' + btn.getAttribute('data-model-del'), { method: 'DELETE' });
          showAppToast('已删除', 'ok');
          await loadGatewayAdminModels();
        } catch (error) {
          showAppToast(error.message || '删除失败', 'error');
        }
      });
      document.getElementById('gatewayAdminProvidersList')?.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-provider-save]');
        if (!btn) return;
        const id = btn.getAttribute('data-provider-save');
        const input = document.querySelector(`[data-provider-key="${id}"]`);
        const api_key = input?.value?.trim() || '';
        if (!api_key) {
          showAppToast('请先粘贴 API Key', 'warn');
          return;
        }
        try {
          await gatewayAdminApi('/providers/' + id, {
            method: 'PATCH',
            body: JSON.stringify({ api_key }),
          });
          if (input) input.value = '';
          showAppToast('厂商 Key 已保存', 'ok');
          await loadGatewayAdminProviders();
        } catch (error) {
          showAppToast(error.message || '保存失败', 'error');
        }
      });
    }
  }

  // usage panel kept
  let gatewayUsageAbort = null;

  async function loadGatewayUsage() {
    const box = document.getElementById('gatewayUsageList');
    if (!box) return;
    const groupBy = document.getElementById('gatewayUsageGroupBy')?.value || 'model';
    const loadId = String(Date.now());
    box.dataset.loadId = loadId;
    box.innerHTML = '<div class="doc-empty-hint">加载中…</div>';
    if (gatewayUsageAbort) {
      try { gatewayUsageAbort.abort(); } catch (_) { /* ignore */ }
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    gatewayUsageAbort = controller;
    const timer = controller
      ? window.setTimeout(() => {
        try { controller.abort(); } catch (_) { /* ignore */ }
      }, 15000)
      : null;
    try {
      if (!getAuthToken()) {
        throw new Error('未登录或登录已过期，请重新登录后点击刷新');
      }
      const res = await apiFetch(
        '/api/gateway/v1/usage?group_by=' + encodeURIComponent(groupBy),
        controller ? { signal: controller.signal } : {}
      );
      const data = await res.json().catch(() => ({}));
      if (box.dataset.loadId !== loadId) return;
      if (!res.ok) {
        if (res.status === 401) {
          throw new Error('登录已过期，请重新登录后点击刷新');
        }
        const detail = typeof data.detail === 'string'
          ? data.detail
          : (data.detail?.message || data.message || `加载失败 (${res.status})`);
        throw new Error(detail);
      }
      const items = data?.items || [];
      if (!items.length) {
        box.innerHTML = '<div class="doc-empty-hint">暂无用量记录。发起对话或测试连接后将出现在此。</div>';
        return;
      }
      const keyName = groupBy === 'user' ? 'user_id' : (groupBy === 'source' ? 'source' : (groupBy === 'day' ? 'day' : 'model_id'));
      box.innerHTML = items.map((row) => `
        <div class="authz-perm-row">
          <div class="authz-perm-row__body">
            <div class="authz-perm-row__title">
              <span class="authz-perm-type">${escapeHtml(groupBy)}</span>
              <strong>${escapeHtml(String(row[keyName] ?? '-'))}</strong>
            </div>
            <div class="authz-perm-row__meta">
              <span class="authz-chip">调用 ${Number(row.calls || 0)}</span>
              <span class="authz-chip">tokens ${Number(row.total_tokens || 0)}</span>
              <span class="authz-chip">¥ ${Number(row.cost_cny || 0).toFixed(4)}</span>
            </div>
          </div>
        </div>`).join('');
    } catch (error) {
      if (box.dataset.loadId !== loadId) return;
      if (error?.name === 'AbortError') {
        box.innerHTML = '<div class="doc-empty-hint">加载超时，请点击刷新重试</div>';
        return;
      }
      box.innerHTML = `<div class="doc-empty-hint">${escapeHtml(error.message || '加载失败')}</div>`;
    } finally {
      if (timer) window.clearTimeout(timer);
      if (gatewayUsageAbort === controller) gatewayUsageAbort = null;
    }
  }

  function initGatewayUsagePanel() {
    loadGatewayUsage();
    const refresh = document.getElementById('gatewayUsageRefreshBtn');
    const group = document.getElementById('gatewayUsageGroupBy');
    if (refresh && !refresh.dataset.bound) {
      refresh.dataset.bound = '1';
      refresh.addEventListener('click', loadGatewayUsage);
    }
    if (group && !group.dataset.bound) {
      group.dataset.bound = '1';
      group.addEventListener('change', loadGatewayUsage);
    }
  }

  function formatDurationMs(ms) {
    const n = Number(ms) || 0;
    if (n < 1000) return `${n} ms`;
    return `${(n / 1000).toFixed(n < 10000 ? 2 : 1)} s`;
  }

  function formatTraceJson(value, limit = 4000) {
    if (value == null || value === '') return '';
    let text = '';
    try {
      text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    } catch (e) {
      text = String(value);
    }
    if (text.length > limit) return `${text.slice(0, limit - 1)}…`;
    return text;
  }

  function renderTraceIoBlock(request, response, errorText) {
    const reqText = formatTraceJson(request);
    const resText = formatTraceJson(response);
    if (!reqText && !resText && !errorText) return '';
    return `<div class="chat-trace-io">
      ${reqText ? `<div class="chat-trace-io__col"><div class="chat-trace-io__label">入参</div><pre class="chat-trace-io__pre">${escapeHtml(reqText)}</pre></div>` : ''}
      ${resText || errorText ? `<div class="chat-trace-io__col"><div class="chat-trace-io__label">返参</div><pre class="chat-trace-io__pre">${escapeHtml(resText || errorText || '')}</pre></div>` : ''}
    </div>`;
  }

  function stageApiRequest(stage) {
    const detail = stage?.detail && typeof stage.detail === 'object' ? stage.detail : {};
    const api = detail.api && typeof detail.api === 'object' ? detail.api : null;
    if (!api) return null;
    return api.request || api.params || null;
  }

  function stageApiResponse(stage) {
    const detail = stage?.detail && typeof stage.detail === 'object' ? stage.detail : {};
    const api = detail.api && typeof detail.api === 'object' ? detail.api : null;
    if (!api) return null;
    if (api.response) return api.response;
    if (stage?.error) return { error: stage.error };
    return null;
  }

  function stageParticipant(stage) {
    const id = String(stage?.id || '');
    const name = String(stage?.name || '');
    const detail = stage?.detail && typeof stage.detail === 'object' ? stage.detail : {};
    const api = detail.api && typeof detail.api === 'object' ? detail.api : null;
    const agentName = String(detail.agentName || detail.agent_name || '').trim();
    if (id.startsWith('ma_supervisor') || name.includes('Supervisor')) return 'Supervisor';
    if (id.startsWith('ma_worker') || name.startsWith('子 Agent') || name.startsWith('Agent：') || name.startsWith('Agent:')) {
      return agentName || (name.includes('：') ? name.split('：').slice(1).join('：').trim() : (name.includes(':') ? name.split(':').slice(1).join(':').trim() : name)) || '子 Agent';
    }
    if (id.startsWith('ma_reduce') || name === '汇总') return '汇总';
    if (id.startsWith('ma_qa') || name.includes('质检')) return '质检';
    if (api) {
      return api.datasourceName || api.virtualTable || api.url || 'API';
    }
    if (id === 'rag' || name.includes('知识库')) return '知识库';
    if (id.startsWith('tool_') || name.startsWith('工具') || name.startsWith('接口')) {
      return detail.tool || '工具';
    }
    if (id.startsWith('llm') || name.includes('LLM') || name.includes('模型')) return '模型';
    if (agentName) return agentName;
    if (id === 'context') return '会话入口';
    return '编排';
  }

  function stageInnerTrack(stage) {
    const id = String(stage?.id || '');
    const name = String(stage?.name || '');
    const sep = id.indexOf('__');
    if (!id.startsWith('ma_worker') || sep < 0) return '';
    const innerId = id.slice(sep + 2);
    if (innerId.startsWith('llm') || name.includes('LLM') || name.includes('模型')) return 'model';
    return 'tool';
  }

  function stageNodeExtra(stage, opts) {
    const detail = stage?.detail && typeof stage.detail === 'object' ? stage.detail : {};
    const api = detail.api && typeof detail.api === 'object' ? detail.api : null;
    const bits = [];
    if (!opts?.omitAgent && (detail.agentName || detail.agent_name)) {
      bits.push(`Agent ${detail.agentName || detail.agent_name}`);
    }
    if (Array.isArray(detail.skills) && detail.skills.length) {
      bits.push(`Skill ${detail.skills.slice(0, 3).join('/')}${detail.skills.length > 3 ? '…' : ''}`);
    } else if (detail.skillInjected === false || detail.skillCount === 0) {
      bits.push('未注入 Skill');
    }
    if (api) {
      const method = api.method ? `${api.method} ` : '';
      const label = api.datasourceName || api.virtualTable || api.url || '';
      if (label) bits.push(`${method}${label}`.trim());
      if (api.rowCount != null) bits.push(`${api.rowCount} 行`);
      const req = api.request || api.params;
      if (req && typeof req === 'object' && req.statisMonth) {
        bits.push(`月 ${req.statisMonth}`);
      }
    } else if (detail.tool) {
      bits.push(String(detail.tool));
    }
    return bits.join(' · ');
  }

  function renderChatTraceChips(items, emptyText) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) {
      return `<div class="doc-empty-hint">${escapeHtml(emptyText || '无')}</div>`;
    }
    return `<div class="chat-trace-chips">${list.map((item) => {
      if (typeof item === 'string') {
        return `<span class="authz-chip chat-trace-chip">${escapeHtml(item)}</span>`;
      }
      const ok = item.ok !== false;
      const title = item.title || item.name || item.label || '-';
      const meta = item.meta || '';
      return `<span class="authz-chip chat-trace-chip ${ok ? 'is-ok' : 'is-err'}" title="${escapeHtml(item.hint || meta || title)}">
        <strong>${escapeHtml(title)}</strong>${meta ? ` <em>${escapeHtml(meta)}</em>` : ''}
      </span>`;
    }).join('')}</div>`;
  }

  function renderChatTraceAgents(agents, fallback) {
    const list = Array.isArray(agents) && agents.length
      ? agents
      : (fallback?.agentName || fallback?.agentId
        ? [{ name: fallback.agentName || fallback.agentId, role: 'primary', id: fallback.agentId || '' }]
        : []);
    return renderChatTraceChips(list.map((a) => ({
      title: a.name || a.id || 'Agent',
      meta: a.role && a.role !== 'primary' ? a.role : (a.id || ''),
      hint: [a.role, a.id, a.name].filter(Boolean).join(' · '),
      ok: true,
    })), '本轮未记录 Agent');
  }

  function renderChatTraceApis(apiCalls) {
    const list = Array.isArray(apiCalls) ? apiCalls : [];
    if (!list.length) {
      return renderChatTraceChips([], '本轮未调用外部接口 / 数据源');
    }
    return `<div class="chat-trace-api-list">${list.map((c, i) => {
      const title = c.datasourceName || c.virtualTable || c.tool || '接口';
      const method = c.method ? `${c.method} ` : '';
      const url = c.url || '';
      const dur = c.durationMs != null ? formatDurationMs(c.durationMs) : '';
      const rows = c.rowCount != null ? `${c.rowCount} 行` : '';
      const meta = [method + (url || c.virtualTable || ''), dur, rows].filter(Boolean).join(' · ');
      const ok = c.ok !== false;
      const request = c.request || c.params || null;
      const response = c.response || (c.error ? { error: c.error } : null);
      return `<div class="chat-trace-api-card ${ok ? 'is-ok' : 'is-err'}">
        <div class="chat-trace-api-card__head">
          <strong>#${i + 1} ${escapeHtml(title)}</strong>
          <span>${escapeHtml(meta)}</span>
        </div>
        ${renderTraceIoBlock(request, response, c.error || '')}
      </div>`;
    }).join('')}</div>`;
  }

  function renderChatTraceToolTraces(toolTraces) {
    const list = Array.isArray(toolTraces) ? toolTraces : [];
    if (!list.length) return '';
    return `<div class="chat-trace-tools">
      ${list.map((t, i) => {
        const api = t.api && typeof t.api === 'object' ? t.api : null;
        const ok = t.ok !== false;
        const request = (api && (api.request || api.params)) || t.arguments || null;
        const response = (api && api.response) || t.result || (t.error ? { error: t.error } : null);
        const apiLine = api
          ? `${api.method || ''} ${api.datasourceName || api.virtualTable || api.url || ''}`.trim()
            + (api.rowCount != null ? ` · ${api.rowCount} 行` : '')
          : '';
        return `<div class="tool-trace ${ok ? 'ok' : 'error'}">
          <div class="tool-trace__head">#${i + 1} ${escapeHtml(t.tool || 'tool')}${t.agentName ? ` · ${escapeHtml(t.agentName)}` : ''}${t.duration_ms != null ? ` · ${escapeHtml(formatDurationMs(t.duration_ms))}` : ''}</div>
          ${apiLine ? `<div class="tool-trace__args">${escapeHtml(apiLine)}</div>` : ''}
          ${renderTraceIoBlock(request, response, t.error || '')}
        </div>`;
      }).join('')}
    </div>`;
  }

  function renderSeqNode(stage, opts) {
    const ms = Number(stage?.duration_ms) || 0;
    const ok = (stage?.status || 'ok') === 'ok';
    const extra = stageNodeExtra(stage, opts);
    const ioBlock = renderTraceIoBlock(stageApiRequest(stage), stageApiResponse(stage), stage?.error || '');
    const ioHtml = ioBlock
      ? `<details class="chat-trace-seq__io"><summary>入参 / 返参</summary>${ioBlock}</details>`
      : '';
    const title = stage?.name || stage?.id || '步骤';
    return `<div class="chat-trace-seq__node ${ok ? 'is-ok' : 'is-err'}">
      <div class="chat-trace-seq__node-head">
        <div class="chat-trace-seq__node-title">${escapeHtml(title)}</div>
        <div class="chat-trace-seq__node-meta">${escapeHtml(formatDurationMs(ms))}${ok ? '' : ' · 失败'}</div>
      </div>
      ${extra ? `<div class="chat-trace-seq__node-extra">${escapeHtml(extra)}</div>` : ''}
      ${ioHtml}
    </div>`;
  }

  function traceLaneTemplate(participants, splitNames) {
    return participants.map((p) => (
      splitNames.has(p) ? 'minmax(300px, 2.2fr)' : 'minmax(128px, 1fr)'
    )).join(' ');
  }

  function groupTraceRows(stages) {
    const rows = [];
    let open = null;
    const flush = () => {
      if (!open) return;
      rows.push(open);
      open = null;
    };
    stages.forEach((stage) => {
      const participant = stageParticipant(stage);
      const track = stageInnerTrack(stage);
      if (!track) {
        flush();
        rows.push({ type: 'single', participant, stages: [stage] });
        return;
      }
      if (track === 'model') {
        flush();
        open = { type: 'round', participant, model: stage, tools: [] };
        return;
      }
      if (open && open.participant === participant) {
        open.tools.push(stage);
        return;
      }
      flush();
      open = { type: 'round', participant, model: null, tools: [stage] };
    });
    flush();
    return rows;
  }

  function renderChatTraceFlow(flow, totalMs) {
    const stages = Array.isArray(flow) ? flow : [];
    if (!stages.length) {
      return '<div class="doc-empty-hint">本轮无分段流转记录。</div>';
    }
    const participants = [];
    stages.forEach((s) => {
      const p = stageParticipant(s);
      if (!participants.includes(p)) participants.push(p);
    });
    const splitNames = new Set();
    stages.forEach((s) => {
      if (stageInnerTrack(s)) splitNames.add(stageParticipant(s));
    });
    const template = traceLaneTemplate(participants, splitNames);
    const headerCells = participants.map((p) => {
      if (!splitNames.has(p)) return `<div class="chat-trace-seq__lane">${escapeHtml(p)}</div>`;
      return `<div class="chat-trace-seq__lane chat-trace-seq__lane--split">
        <div class="chat-trace-seq__lane-title">${escapeHtml(p)}</div>
        <div class="chat-trace-seq__sublanes"><span>模型</span><span>工具</span></div>
      </div>`;
    }).join('');
    const rows = groupTraceRows(stages).map((row) => {
      const col = participants.indexOf(row.participant);
      const ids = row.stages
        ? row.stages.map((s) => s.id || '').join(' ')
        : [row.model?.id, ...(row.tools || []).map((s) => s.id)].filter(Boolean).join(' ');
      const firstIdx = stages.indexOf(row.model || row.tools?.[0] || row.stages?.[0]) + 1;
      const lastStage = row.type === 'round'
        ? (row.tools.length ? row.tools[row.tools.length - 1] : row.model)
        : row.stages[row.stages.length - 1];
      const lastIdx = stages.indexOf(lastStage) + 1;
      const idxLabel = firstIdx === lastIdx ? String(firstIdx) : `${firstIdx}–${lastIdx}`;
      const inSplit = splitNames.has(row.participant);
      const cells = participants.map((p, i) => {
        if (i !== col) return '<div class="chat-trace-seq__cell"></div>';
        if (row.type === 'round') {
          const modelHtml = row.model ? renderSeqNode(row.model, { omitAgent: true }) : '';
          const toolHtml = row.tools.length
            ? `<div class="chat-trace-seq__stack">${row.tools.map((s) => renderSeqNode(s, { omitAgent: true })).join('')}</div>`
            : '';
          return `<div class="chat-trace-seq__cell chat-trace-seq__cell--active">
            <div class="chat-trace-seq__split">
              <div class="chat-trace-seq__sub">${modelHtml}</div>
              <div class="chat-trace-seq__sub">${toolHtml}</div>
            </div>
          </div>`;
        }
        const node = renderSeqNode(row.stages[0], { omitAgent: inSplit });
        if (inSplit) {
          return `<div class="chat-trace-seq__cell chat-trace-seq__cell--active">
            <div class="chat-trace-seq__split"><div class="chat-trace-seq__span">${node}</div></div>
          </div>`;
        }
        return `<div class="chat-trace-seq__cell chat-trace-seq__cell--active">${node}</div>`;
      }).join('');
      return `<div class="chat-trace-seq__idx" data-stage="${escapeHtml(ids)}">${escapeHtml(idxLabel)}</div>${cells}`;
    }).join('');
    return `<div class="chat-trace-seq">
      <div class="chat-trace-seq__meta">
        <span class="authz-chip">总耗时 ${escapeHtml(formatDurationMs(totalMs))}</span>
        <span class="authz-chip">${stages.length} 个节点</span>
      </div>
      <div class="chat-trace-seq__board" style="grid-template-columns:40px ${template}">
        <div class="chat-trace-seq__corner"></div>
        ${headerCells}
        ${rows}
      </div>
    </div>`;
  }

  function openChatTraceDetailModal() {
    const modal = document.getElementById('chatTraceDetailModal');
    if (!modal) return;
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  function closeChatTraceDetailModal() {
    const modal = document.getElementById('chatTraceDetailModal');
    if (!modal) return;
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }

  async function loadChatTraceDetail(id) {
    const box = document.getElementById('chatTraceDetail');
    if (!box || !id) return;
    openChatTraceDetailModal();
    const title = document.getElementById('chatTraceDetailTitle');
    const subtitle = document.getElementById('chatTraceDetailSubtitle');
    if (title) title.textContent = '会话流转详情';
    if (subtitle) subtitle.textContent = '加载中…';
    box.innerHTML = '<div class="doc-empty-hint">加载详情…</div>';
    try {
      const res = await apiFetch('/api/chat-logs/' + encodeURIComponent(id));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof data.detail === 'string' ? data.detail : (data.detail?.message || `加载失败 (${res.status})`));
      }
      const flowHtml = renderChatTraceFlow(data.flow || [], data.totalDurationMs);
      const agentsHtml = renderChatTraceAgents(data.agents, data);
      const apisHtml = renderChatTraceApis(data.apiCalls);
      const toolsHtml = renderChatTraceToolTraces(data.toolTraces);
      if (title) title.textContent = `会话流转详情 #${data.id}`;
      if (subtitle) {
        const agentLabel = (data.agents || []).map((a) => a.name).filter(Boolean).slice(0, 3).join(' / ')
          || data.agentName
          || '-';
        const apiCount = (data.apiCalls || []).length;
        subtitle.textContent = `${data.status || '-'} · ${data.path || '-'} · ${formatDurationMs(data.totalDurationMs)} · Agent ${agentLabel} · 接口 ${apiCount}`;
      }
      box.innerHTML = `
        <div class="chat-trace-detail__head">
          <div>
            <strong>#${escapeHtml(String(data.id))}</strong>
            <span class="authz-chip">${escapeHtml(data.status || '')}</span>
            <span class="authz-chip">${escapeHtml(data.path || '')}</span>
            ${data.agentName ? `<span class="authz-chip">${escapeHtml(data.agentName)}</span>` : ''}
          </div>
          <div class="chat-trace-detail__ids">
            <div>用户：${escapeHtml(data.username || '-')}</div>
            <div>会话：${escapeHtml(data.conversationId || '-')}</div>
            <div>Request：${escapeHtml(data.requestId || '-')}</div>
            <div>模型：${escapeHtml(data.model || '-')}</div>
            <div>时间：${escapeHtml(data.createdAt || '-')}</div>
          </div>
        </div>
        <div class="chat-trace-detail__section">
          <h4>参与 Agent</h4>
          ${agentsHtml}
        </div>
        <div class="chat-trace-detail__section">
          <h4>调用接口 / 数据源</h4>
          ${apisHtml}
        </div>
        <div class="chat-trace-detail__io">
          <div>
            <h4>发起内容</h4>
            <pre>${escapeHtml(data.inputMessage || '')}</pre>
          </div>
          <div>
            <h4>返回内容</h4>
            <pre>${escapeHtml(data.outputAnswer || '')}</pre>
          </div>
        </div>
        <h4>实际流转（时序定位）</h4>
        ${flowHtml}
        ${toolsHtml ? `<h4>工具轨迹</h4>${toolsHtml}` : ''}
        ${data.error ? `<div class="chat-trace-error">错误：${escapeHtml(data.error)}</div>` : ''}
      `;
    } catch (error) {
      if (subtitle) subtitle.textContent = '加载失败';
      box.innerHTML = `<div class="doc-empty-hint">${escapeHtml(error.message || '加载失败')}</div>`;
    }
  }

  async function loadChatTraceList() {
    const box = document.getElementById('chatTraceList');
    if (!box) return;
    const q = document.getElementById('chatTraceSearch')?.value?.trim() || '';
    const conversationId = document.getElementById('chatTraceConversationId')?.value?.trim() || '';
    const username = document.getElementById('chatTraceUsername')?.value?.trim() || '';
    const status = document.getElementById('chatTraceStatus')?.value || '';
    const params = new URLSearchParams({ limit: '50' });
    if (q) params.set('q', q);
    if (conversationId) params.set('conversationId', conversationId);
    if (username && isPlatformAdmin()) params.set('username', username);
    if (status) params.set('status', status);
    box.innerHTML = '<div class="doc-empty-hint">加载中…</div>';
    try {
      const res = await apiFetch('/api/chat-logs?' + params.toString());
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof data.detail === 'string' ? data.detail : (data.detail?.message || `加载失败 (${res.status})`));
      }
      const items = data.items || [];
      if (!items.length) {
        box.innerHTML = '<div class="doc-empty-hint">暂无会话流转日志。发起对话后将出现在此。</div>';
        return;
      }
      box.innerHTML = items.map((row) => {
        const agents = Array.isArray(row.agents) ? row.agents : [];
        const apis = Array.isArray(row.apiCalls) ? row.apiCalls : [];
        const agentNames = agents.map((a) => a.name).filter(Boolean).slice(0, 3);
        if (!agentNames.length && row.agentName) agentNames.push(row.agentName);
        const apiNames = apis.map((c) => c.datasourceName || c.virtualTable || c.tool).filter(Boolean).slice(0, 3);
        const moreAgents = Math.max(0, agents.length - agentNames.length);
        const moreApis = Math.max(0, apis.length - apiNames.length);
        return `
        <button type="button" class="authz-perm-row chat-trace-row" data-log-id="${escapeHtml(String(row.id))}">
          <div class="authz-perm-row__body">
            <div class="authz-perm-row__title">
              <span class="authz-perm-type">${escapeHtml(row.status || '')}</span>
              <strong>${escapeHtml(row.username || '-')}</strong>
              <span class="authz-chip">${escapeHtml(formatDurationMs(row.totalDurationMs))}</span>
            </div>
            <div class="authz-perm-row__meta">
              <span class="authz-chip">${escapeHtml(row.path || '')}</span>
              <span class="authz-chip">${escapeHtml(String(row.stageCount || 0))} 步</span>
              <span title="${escapeHtml(row.conversationId || '')}">会话 ${escapeHtml((row.conversationId || '-').slice(0, 18))}</span>
            </div>
            <div class="chat-trace-row__tags">
              <span class="chat-trace-row__tag-label">Agent</span>
              ${agentNames.length
                ? agentNames.map((n) => `<span class="authz-chip chat-trace-chip">${escapeHtml(n)}</span>`).join('')
                  + (moreAgents ? `<span class="authz-chip">+${moreAgents}</span>` : '')
                : '<span class="authz-chip chat-trace-chip is-muted">未记录</span>'}
            </div>
            <div class="chat-trace-row__tags">
              <span class="chat-trace-row__tag-label">接口</span>
              ${apiNames.length
                ? apiNames.map((n) => `<span class="authz-chip chat-trace-chip">${escapeHtml(n)}</span>`).join('')
                  + (moreApis ? `<span class="authz-chip">+${moreApis}</span>` : '')
                : '<span class="authz-chip chat-trace-chip is-muted">无</span>'}
            </div>
            <div class="chat-trace-row__preview">${escapeHtml(row.inputPreview || '')}</div>
          </div>
        </button>`;
      }).join('');
      box.querySelectorAll('.chat-trace-row').forEach((btn) => {
        btn.addEventListener('click', () => {
          box.querySelectorAll('.chat-trace-row').forEach((el) => el.classList.remove('is-active'));
          btn.classList.add('is-active');
          loadChatTraceDetail(btn.dataset.logId);
        });
      });
    } catch (error) {
      box.innerHTML = `<div class="doc-empty-hint">${escapeHtml(error.message || '加载失败')}</div>`;
    }
  }

  function initChatTracePanel() {
    const userInput = document.getElementById('chatTraceUsername');
    if (userInput) userInput.hidden = !isPlatformAdmin();
    loadChatTraceList();
    const refresh = document.getElementById('chatTraceRefreshBtn');
    const search = document.getElementById('chatTraceSearch');
    const conv = document.getElementById('chatTraceConversationId');
    const status = document.getElementById('chatTraceStatus');
    const closeBtn = document.getElementById('closeChatTraceDetail');
    const detailModal = document.getElementById('chatTraceDetailModal');
    if (closeBtn && !closeBtn.dataset.bound) {
      closeBtn.dataset.bound = '1';
      closeBtn.addEventListener('click', closeChatTraceDetailModal);
    }
    if (detailModal && !detailModal.dataset.bound) {
      detailModal.dataset.bound = '1';
      detailModal.addEventListener('click', (event) => {
        if (event.target === detailModal) closeChatTraceDetailModal();
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && detailModal.classList.contains('open')) {
          closeChatTraceDetailModal();
        }
      });
    }
    if (refresh && !refresh.dataset.bound) {
      refresh.dataset.bound = '1';
      refresh.addEventListener('click', loadChatTraceList);
    }
    [search, conv, userInput, status].forEach((el) => {
      if (!el || el.dataset.bound) return;
      el.dataset.bound = '1';
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'keydown', (ev) => {
        if (el.tagName === 'SELECT' || ev.key === 'Enter') loadChatTraceList();
      });
    });
  }

  window.openSettings = openSettings;
  window.closeSettings = closeSettings;
  window.switchToPanel = switchToPanel;

  // ===== Event bindings =====
  mobileMenuBtn?.addEventListener('click', openSidebar);
  sidebarOverlay?.addEventListener('click', closeSidebar);
  sendBtn?.addEventListener('click', sendMessage);
  queryInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isConversationPending(currentConversationId)) {
      e.preventDefault();
      abortChat(currentConversationId);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });
  queryInput?.addEventListener('input', autoResize);

  document.getElementById('closeChatNotice')?.addEventListener('click', () => closeChatNotice(false));
  document.getElementById('chatNoticeCancel')?.addEventListener('click', () => closeChatNotice(false));
  document.getElementById('chatNoticeAction')?.addEventListener('click', () => {
    const action = chatNoticeActionHandler;
    closeChatNotice(true);
    if (action) action();
  });

  newReportBtn?.addEventListener('click', () => {
    startNewConversation();
    queryInput?.focus();
    closeSidebar();
  });

  messagesEl?.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip?.dataset.q) {
      queryInput.value = chip.dataset.q;
      autoResize();
      sendMessage();
      return;
    }
    const source = e.target.closest('[data-source-chunk]');
    if (source) {
      openSettings('kb');
      const knowledgeBaseId = Number(source.dataset.sourceKb) || getSelectedChatKnowledgeBaseIds()[0];
      if (knowledgeBaseId) {
        selectKnowledgeBase(knowledgeBaseId).then(() => {
          openKbDetailModal();
          const chunksTab = document.querySelector('[data-live-kb-tab="chunks"]');
          chunksTab?.click();
          loadChunks(Number(source.dataset.sourceChunk));
        });
      }
    }
  });

  bindChatKbPicker();
  bindChatDsPicker();
  loadDataSourcesFromApi();
  reportList?.addEventListener('click', (e) => {
    const item = e.target.closest('.conv-item');
    if (!item) return;
    const id = item.dataset.conversationId;
    if (e.target.closest('[data-action="delete-conversation"]')) {
      e.stopPropagation();
      deleteConversation(id);
      return;
    }
    loadConversation(id);
  });

  document.getElementById('toolSettings')?.addEventListener('click', () => openSettings());

  settingsBtn?.addEventListener('click', () => openSettings());
  document.getElementById('closeModal')?.addEventListener('click', closeSettings);

  settingsModal?.querySelectorAll('.modal-nav-item').forEach((item) => {
    item.addEventListener('click', () => switchToPanel(item.dataset.panel));
  });

  document.getElementById('saveToolSettingsBtn')?.addEventListener('click', saveToolSettingsFromForm);
  document.getElementById('saveSandboxSettingsBtn')?.addEventListener('click', saveSandboxSettingsFromForm);
  document.getElementById('testSandboxBtn')?.addEventListener('click', testSandboxSettings);
  document.getElementById('addSandboxLibBtn')?.addEventListener('click', addSandboxLibraryFromForm);
  document.getElementById('sandboxLibraryList')?.addEventListener('click', (event) => {
    const button = event.target.closest('.sandbox-lib-remove');
    if (!button || !(typeof isPlatformAdmin === 'function' && isPlatformAdmin())) return;
    const packageName = button.dataset.package || '';
    sandboxSettings = {
      ...sandboxSettings,
      libraries: normalizeSandboxLibraries(sandboxSettings.libraries).filter((item) => item.package !== packageName),
    };
    renderSandboxLibraries();
  });
  document.getElementById('toolResetBtn')?.addEventListener('click', resetToolSettings);
  document.getElementById('toolEnableAllBtn')?.addEventListener('click', () => {
    setBuiltinToolsEnabled(() => true, true);
    showAppToast('已全部启用内置工具', 'ok');
  });
  document.getElementById('toolDisableAllBtn')?.addEventListener('click', () => {
    setBuiltinToolsEnabled(() => true, false);
    showAppToast('已全部停用内置工具', 'ok');
  });
  document.getElementById('toolSearchInput')?.addEventListener('input', debounce(renderToolSettingsPanel, 160));
  document.getElementById('toolSourceFilter')?.addEventListener('change', renderToolSettingsPanel);
  document.getElementById('toolBuiltinList')?.addEventListener('click', (event) => {
    const groupBtn = event.target.closest('[data-tool-group-action]');
    if (!groupBtn) return;
    event.preventDefault();
    event.stopPropagation();
    const source = decodeURIComponent(groupBtn.dataset.toolGroup || '');
    const enable = groupBtn.dataset.toolGroupAction === 'enable';
    setBuiltinToolsEnabled((tool) => tool.source === source, enable);
    showAppToast(`${source}工具已${enable ? '全部启用' : '全部停用'}`, 'ok');
  });
  document.getElementById('toolBuiltinList')?.addEventListener('change', (event) => {
    const input = event.target.closest('[data-tool-id]');
    if (!input) return;
    const row = input.closest('.tool-row');
    const state = row?.querySelector('.tool-toggle-state');
    if (state) state.textContent = input.checked ? '启用' : '停用';
    row?.classList.toggle('is-on', input.checked);
    row?.classList.toggle('is-off', !input.checked);
    // Keep summary in sync before save
    const draft = readToolSettingsFromForm();
    const enabledCount = BUILTIN_TOOLS.filter((tool) => draft.tools?.[tool.id] !== false).length;
    const summary = document.getElementById('toolBuiltinSummary');
    if (summary) summary.textContent = `${enabledCount} / ${BUILTIN_TOOLS.length} 启用`;
    const group = input.closest('.tool-group');
    if (group) {
      const countEl = group.querySelector('.tool-group-count');
      const boxes = [...group.querySelectorAll('[data-tool-id]')];
      const onCount = boxes.filter((box) => box.checked).length;
      if (countEl) countEl.textContent = `${onCount}/${boxes.length}`;
    }
  });

  document.getElementById('mcpRoleMode')?.addEventListener('change', renderMcpMarket);
  document.getElementById('skillRoleMode')?.addEventListener('change', renderSkillMarket);

  document.getElementById('addMcpBtn')?.addEventListener('click', () => openMcpModal());
  document.getElementById('closeAddMcp')?.addEventListener('click', closeMcpModal);
  document.getElementById('cancelAddMcp')?.addEventListener('click', closeMcpModal);
  document.getElementById('testMcpBtn')?.addEventListener('click', testMcpConnection);
  document.getElementById('saveMcpBtn')?.addEventListener('click', saveMcpFromModal);
  document.getElementById('formatMcpJsonBtn')?.addEventListener('click', () => {
    const editor = document.getElementById('mcpJson');
    try {
      editor.value = JSON.stringify(JSON.parse(editor.value), null, 2);
      invalidateMcpVerification();
    } catch (error) {
      setMcpTestResult('error', 'mcp.json 格式错误，' + error.message);
    }
  });
  document.querySelectorAll('#addMcpModal input[name="mcpEnabled"]').forEach((radio) => {
    radio.addEventListener('change', updateMcpStatusOptions);
  });
  ['mcpName', 'mcpJson'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', invalidateMcpVerification);
  });

  document.getElementById('mcpList')?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-mcp-action]');
    if (!button) return;
    const item = mcpConfigs.find((entry) => entry.id === button.dataset.id);
    if (!item) return;
    if (button.dataset.mcpAction === 'toggle') {
      item.enabled = item.enabled === false;
      persistMcpData();
      initMcpPanel();
      initOverview();
      showAppToast(item.enabled === false ? '已下线（仅本人不可用）' : '已上线（仅本人可用）', 'ok');
      return;
    }
    if (button.dataset.mcpAction === 'publish') {
      try {
        button.disabled = true;
        await publishToMarket({
          resourceType: 'mcp',
          sourceId: item.id,
          name: item.name,
          description: item.description || '',
          payload: { mcpJson: item.mcpJson || {}, description: item.description || '' },
          tags: normalizeDataTags(item.tags),
        });
        renderMcpList();
        showAppToast('已提交发布，等待管理员审批', 'ok');
      } catch (error) {
        showAppToast('发布失败：' + (error.message || error), 'error');
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (button.dataset.mcpAction === 'edit') {
      openMcpModal(item);
      return;
    }
    if (button.dataset.mcpAction === 'delete') {
      if (!confirm('确定删除 MCP「' + item.name + '」？')) return;
      mcpConfigs = mcpConfigs.filter((entry) => entry.id !== item.id);
    }
    persistMcpData();
    initMcpPanel();
    initOverview();
  });

  document.getElementById('mcpMarketGrid')?.addEventListener('click', async (event) => {
    const sharedInstall = event.target.closest('.btn-install-shared-mcp');
    if (sharedInstall && !sharedInstall.disabled) {
      try {
        sharedInstall.disabled = true;
        const result = await installFromMarket(sharedInstall.dataset.listingId);
        showAppToast(result.message || 'MCP 已安装', 'ok');
        initMcpPanel();
      } catch (error) {
        sharedInstall.disabled = false;
        showAppToast('安装失败：' + (error.message || error), 'error');
      }
      return;
    }
    const install = event.target.closest('.btn-install-mcp');
    if (install && !install.disabled) {
      const card = install.closest('.mcp-market-card');
      const id = card.dataset.marketId || install.dataset.mcp;
      mcpConfigs.push({
        id: 'installed_' + Date.now(),
        marketId: id,
        name: card.querySelector('.mcp-market-name')?.textContent.trim() || id,
        description: card.querySelector('.mcp-market-desc')?.textContent.trim() || '',
        enabled: true,
        source: 'market',
      });
      persistMcpData();
      initMcpPanel();
      initOverview();
      return;
    }
    const adminButton = event.target.closest('[data-market-action][data-market-type="mcp"]');
    if (!adminButton) return;
    const id = adminButton.dataset.id;
    const state = mcpMarketState[id] || {};
    if (adminButton.dataset.marketAction === 'toggle') {
      state.status = state.status === 'offline' ? 'online' : 'offline';
    } else {
      const card = adminButton.closest('.mcp-market-card');
      const name = prompt('市场名称', state.name || card.querySelector('.mcp-market-name')?.textContent || '');
      if (!name) return;
      state.name = name.trim();
      state.description = (prompt('功能说明', state.description || card.querySelector('.mcp-market-desc')?.textContent || '') || '').trim();
    }
    mcpMarketState[id] = state;
    persistMcpData();
    renderMcpMarket();
  });

  document.getElementById('addMcpMarketBtn')?.addEventListener('click', () => {
    const name = prompt('发布删MCP 市场：名称');
    if (!name) return;
    customMcpMarket.push({
      id: 'market_mcp_' + Date.now(),
      name: name.trim(),
      description: (prompt('功能说明') || '').trim(),
      type: (prompt('类型', 'API') || 'API').trim(),
    });
    persistMcpData();
    renderMcpMarket();
  });

  document.getElementById('addSkillBtn')?.addEventListener('click', () => openSkillModal());
  document.getElementById('closeAddSkill')?.addEventListener('click', closeSkillModal);
  document.getElementById('cancelAddSkill')?.addEventListener('click', closeSkillModal);
  document.getElementById('saveSkillBtn')?.addEventListener('click', saveSkillFromModal);
  document.getElementById('optimizeSkillPromptBtn')?.addEventListener('click', () => {
    void optimizeSkillPromptFromModal();
  });

  document.getElementById('addAgentBtn')?.addEventListener('click', () => openAgentModal());
  document.getElementById('closeAddAgent')?.addEventListener('click', closeAgentModal);
  document.getElementById('cancelAddAgent')?.addEventListener('click', closeAgentModal);
  document.getElementById('saveAgentBtn')?.addEventListener('click', saveAgentFromModal);
  paintAgentTags = bindDataTagEditor(
    'agentTagChips',
    'agentTagInput',
    'agentTagSuggest',
    () => agentDraftTags,
    (tags) => { agentDraftTags = tags; },
  );
  paintDsTags = bindDataTagEditor(
    'dsTagChips',
    'dsTagInput',
    'dsTagSuggest',
    () => dsDraftTags,
    (tags) => { dsDraftTags = tags; },
  );
  paintMcpTags = bindDataTagEditor(
    'mcpTagChips',
    'mcpTagInput',
    'mcpTagSuggest',
    () => mcpDraftTags,
    (tags) => { mcpDraftTags = tags; },
  );
  paintAgentTags();
  paintDsTags();
  document.getElementById('addAgentModal')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeAgentModal();
  });
  document.querySelectorAll('#addAgentModal input[name="agentEnabled"]').forEach((radio) => {
    radio.addEventListener('change', updateAgentStatusOptions);
  });
  document.getElementById('agentSearchInput')?.addEventListener('input', renderAgentList);
  document.getElementById('agentTagFilter')?.addEventListener('change', renderAgentList);
  document.getElementById('agentList')?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-agent-action]');
    if (!button) return;
    const item = agentConfigs.find((entry) => entry.id === button.dataset.id);
    if (!item) return;
    const action = button.dataset.agentAction;
    if (action === 'toggle') {
      item.enabled = item.enabled === false;
      persistAgentData();
      initAgentPanel();
      updateChatAgentOptions();
      updateCurrentModelLabel();
      showAppToast(item.enabled === false ? '已下线（仅本人不可用）' : '已上线（仅本人可用）', 'ok');
      return;
    }
    if (action === 'publish') {
      try {
        button.disabled = true;
        await publishToMarket({
          resourceType: 'agent',
          sourceId: item.id,
          name: item.name,
          description: item.description || '',
          payload: {
            description: item.description || '',
            tags: normalizeDataTags(item.tags),
            skillIds: item.skillIds || [],
            knowledgeBaseIds: item.knowledgeBaseIds || [],
            dataSourceIds: item.dataSourceIds || [],
            mcpIds: item.mcpServerIds || item.mcpIds || [],
            modelId: item.modelId || '',
            toolConfig: item.toolPolicy || item.toolConfig || {},
          },
          tags: normalizeDataTags(item.tags),
        });
        renderAgentList();
        showAppToast('已提交发布，等待管理员审批', 'ok');
      } catch (error) {
        showAppToast('发布失败：' + (error.message || error), 'error');
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (action === 'edit') {
      openAgentModal(item);
      return;
    }
    if (action === 'delete') {
      if (!confirm('确定删除 Agent「' + item.name + '」？')) return;
      agentConfigs = agentConfigs.filter((entry) => entry.id !== item.id);
      if (activeAgentId === item.id) activeAgentId = '';
    }
    persistAgentData();
    initAgentPanel();
    updateChatAgentOptions();
    updateCurrentModelLabel();
  });
  document.getElementById('addSkillModal')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeSkillModal();
  });
  document.querySelectorAll('#addSkillModal input[name="skillEnabled"]').forEach((radio) => {
    radio.addEventListener('change', updateSkillStatusOptions);
  });

  document.getElementById('skillList')?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-skill-action]');
    if (!button) return;
    const item = skillConfigs.find((entry) => entry.id === button.dataset.id);
    if (!item) return;
    if (button.dataset.skillAction === 'toggle') {
      item.enabled = item.enabled === false;
      persistSkillData();
      initSkillPanel();
      initOverview();
      showAppToast(item.enabled === false ? '已下线（仅本人不可用）' : '已上线（仅本人可用）', 'ok');
      return;
    }
    if (button.dataset.skillAction === 'publish') {
      try {
        button.disabled = true;
        await publishToMarket({
          resourceType: 'skill',
          sourceId: item.id,
          name: item.name,
          description: item.description || '',
          payload: {
            prompt: item.prompt || '',
            description: item.description || '',
            name: item.name,
          },
          tags: normalizeDataTags(item.tags),
        });
        renderSkillList();
        showAppToast('已提交发布，等待管理员审批', 'ok');
      } catch (error) {
        showAppToast('发布失败：' + (error.message || error), 'error');
      } finally {
        button.disabled = false;
      }
      return;
    }
    if (button.dataset.skillAction === 'edit') {
      openSkillModal(item);
      return;
    }
    if (button.dataset.skillAction === 'delete') {
      if (!confirm('确定删除 Skill「' + item.name + '」？')) return;
      skillConfigs = skillConfigs.filter((entry) => entry.id !== item.id);
    }
    persistSkillData();
    initSkillPanel();
    initOverview();
  });

  document.getElementById('panel-skill')?.addEventListener('click', async (event) => {
    const sharedInstall = event.target.closest('.btn-install-shared-skill');
    if (sharedInstall && !sharedInstall.disabled) {
      try {
        sharedInstall.disabled = true;
        const result = await installFromMarket(sharedInstall.dataset.listingId);
        showAppToast(result.message || 'Skill 已安装', 'ok');
        initSkillPanel();
      } catch (error) {
        sharedInstall.disabled = false;
        showAppToast('安装失败：' + (error.message || error), 'error');
      }
      return;
    }
    const install = event.target.closest('.btn-install-skill');
    if (install && !install.disabled) {
      const card = install.closest('.skill-market-card');
      const id = card.dataset.marketId || install.dataset.skill;
      const marketPrompt = SKILL_MARKET_PROMPTS[id] || '';
      skillConfigs.push({
        id: 'installed_skill_' + Date.now(),
        marketId: id,
        name: card.querySelector('.skill-market-name')?.textContent.trim() || id,
        description: card.querySelector('.skill-market-desc')?.textContent.trim() || '',
        prompt: marketPrompt,
        enabled: true,
        source: 'market',
      });
      persistSkillData();
      initSkillPanel();
      initOverview();
      return;
    }
    const adminButton = event.target.closest('[data-market-action][data-market-type="skill"]');
    if (!adminButton) return;
    const id = adminButton.dataset.id;
    const state = skillMarketState[id] || {};
    if (adminButton.dataset.marketAction === 'toggle') {
      state.status = state.status === 'offline' ? 'online' : 'offline';
    } else {
      const card = adminButton.closest('.skill-market-card');
      const name = prompt('市场名称', state.name || card.querySelector('.skill-market-name')?.textContent || '');
      if (!name) return;
      state.name = name.trim();
      state.description = (prompt('功能说明', state.description || card.querySelector('.skill-market-desc')?.textContent || '') || '').trim();
    }
    skillMarketState[id] = state;
    persistSkillData();
    renderSkillMarket();
  });

  document.getElementById('addSkillMarketBtn')?.addEventListener('click', () => {
    const name = prompt('发布删Skill 市场：名称');
    if (!name) return;
    customSkillMarket.push({
      id: 'market_skill_' + Date.now(),
      name: name.trim(),
      description: (prompt('功能说明') || '').trim(),
      category: (prompt('分类', '数据分析') || '数据分析').trim(),
      version: (prompt('版本', '1.0') || '1.0').trim(),
    });
    persistSkillData();
    renderSkillMarket();
  });

  document.getElementById('closeAddGatewayProvider')?.addEventListener('click', closeAddGatewayProvider);
  document.getElementById('cancelAddGatewayProvider')?.addEventListener('click', closeAddGatewayProvider);
  document.getElementById('addGatewayProviderBtn')?.addEventListener('click', openAddGatewayProvider);
  document.getElementById('addGatewayRouteBtn')?.addEventListener('click', openAddGatewayRoute);
  document.getElementById('addGatewayModelBtn')?.addEventListener('click', openAddGatewayModel);
  document.getElementById('closeEditGatewayModel')?.addEventListener('click', closeEditGatewayModel);
  document.getElementById('cancelEditGatewayModel')?.addEventListener('click', closeEditGatewayModel);
  document.getElementById('saveGatewayModelBtn')?.addEventListener('click', saveGatewayModel);
  document.getElementById('testGatewayModelBtn')?.addEventListener('click', () => {
    const editId = (document.getElementById('gwModelEditId')?.value || '').trim();
    testGatewayLogicalModel(editId);
  });
  document.getElementById('gwModelProvider')?.addEventListener('change', () => {
    fillGwModelUpstreamOptions('');
    applyGwUpstreamToIdentity();
  });
  document.getElementById('gwModelUpstream')?.addEventListener('change', () => {
    syncGwModelUpstreamCustom();
    applyGwUpstreamToIdentity();
  });
  document.getElementById('gwModelUpstreamCustom')?.addEventListener('input', applyGwUpstreamToIdentity);
  document.getElementById('gwModelId')?.addEventListener('input', (e) => {
    if (e.target.value.trim()) e.target.dataset.touched = '1';
    else delete e.target.dataset.touched;
  });
  document.getElementById('gwModelDisplay')?.addEventListener('input', (e) => {
    if (e.target.value.trim()) e.target.dataset.touched = '1';
    else delete e.target.dataset.touched;
  });
  document.getElementById('closeEditGatewayRoute')?.addEventListener('click', closeEditGatewayRoute);
  document.getElementById('cancelEditGatewayRoute')?.addEventListener('click', closeEditGatewayRoute);
  document.getElementById('saveGatewayRouteBtn')?.addEventListener('click', saveGatewayRoute);
  document.getElementById('gwRouteModelAddBtn')?.addEventListener('click', addGwRouteModelFromInput);
  document.getElementById('gwRouteModelsExtra')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addGwRouteModelFromInput();
    }
  });
  document.getElementById('gwRouteModelPick')?.addEventListener('click', (e) => {
    const addBtn = e.target.closest('[data-route-add]');
    if (addBtn) {
      addGwRouteModel(addBtn.getAttribute('data-route-add'));
      return;
    }
    const row = e.target.closest('.gw-route-order-row');
    if (!row) return;
    const index = Number(row.getAttribute('data-index'));
    if (e.target.closest('[data-route-remove]')) {
      removeGwRouteModel(index);
      return;
    }
    const moveBtn = e.target.closest('[data-route-move]');
    if (moveBtn && !moveBtn.disabled) {
      moveGwRouteModel(index, Number(moveBtn.getAttribute('data-route-move')));
    }
  });
  document.getElementById('testGatewayProviderBtn')?.addEventListener('click', testGatewayProviderConnection);
  document.getElementById('saveGatewayProviderBtn')?.addEventListener('click', saveGatewayProvider);
  document.getElementById('gwProviderModelAddBtn')?.addEventListener('click', addCustomGwProviderModel);
  document.getElementById('gwProviderModelCustom')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addCustomGwProviderModel();
    }
  });
  document.getElementById('gwProviderGrid')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.provider-chip');
    if (chip) selectGwProvider(chip.dataset.provider);
  });

  document.getElementById('providerGrid')?.addEventListener('click', (e) => {
    const chip = e.target.closest('.provider-chip');
    if (chip) selectProvider(chip.dataset.provider);
  });

  (function bindSecretInputs() {
    const lockEvents = ['copy', 'cut', 'dragstart'];
    document.querySelectorAll('#modelApiKey, .secret-input').forEach((input) => {
      input.type = 'password';
      lockEvents.forEach((evt) => {
        input.addEventListener(evt, (e) => {
          e.preventDefault();
          showAppToast('API Key 不可复制或显示', 'warn');
        });
      });
      input.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'x' || e.key === 'C' || e.key === 'X')) {
          e.preventDefault();
          showAppToast('API Key 不可复制或显示', 'warn');
        }
      });
    });
  })();

  document.getElementById('testModelBtn')?.addEventListener('click', testAddModelConnection);
  document.getElementById('modelName')?.addEventListener('change', () => {
    syncModelNameCustomVisibility();
    markSaveReady('saveModelBtn', false);
    showAddModelTest('', '');
  });
  document.getElementById('modelNameCustom')?.addEventListener('input', () => {
    markSaveReady('saveModelBtn', false);
  });

  document.getElementById('saveModelBtn')?.addEventListener('click', () => {
    closeAddModel();
    showAppToast('已改为仅使用平台模型，个人 API Key 模型已停用', 'warn');
  });

  modelListEl?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    const action = btn.dataset.action;
    if (action === 'activate-platform') {
      setActiveModel(id);
      showAppToast('已切换到平台模型', 'ok');
      return;
    }
    if (action === 'test-platform') {
      testPlatformConnection(id);
    }
  });

  document.getElementById('addDsBtn')?.addEventListener('click', openAddDs);
  document.getElementById('closeAddDs')?.addEventListener('click', closeAddDs);
  document.getElementById('cancelAddDs')?.addEventListener('click', closeAddDs);
  document.getElementById('closeDsTest')?.addEventListener('click', closeDsTestModal);
  document.getElementById('cancelDsTest')?.addEventListener('click', closeDsTestModal);
  document.getElementById('runDsTestBtn')?.addEventListener('click', runDsInterfaceTest);
  document.getElementById('dsTestModal')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeDsTestModal();
  });

  document.getElementById('dsType')?.addEventListener('change', (e) => {
    const type = e.target.value;
    const port = document.getElementById('dsPort');
    if (port && DEFAULT_PORTS[type]) port.value = DEFAULT_PORTS[type];
    syncDsTypeExtras(type);
    if (isApiDs(type)) applyDsCatalogDefaults(document.getElementById('dsCatalog')?.value || 'dws_dac_cost_product_v2_m');
  });

  document.getElementById('dsCatalog')?.addEventListener('change', (e) => {
    applyDsCatalogDefaults(e.target.value, { fillUrl: true, resetSchema: e.target.value !== 'custom' });
  });

  document.getElementById('dsDocPickBtn')?.addEventListener('click', () => {
    document.getElementById('dsDocFile')?.click();
  });
  document.getElementById('dsDocFile')?.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) importDsApiDoc(file);
  });

  function collectDsPayload() {
    const type = document.getElementById('dsType')?.value;
    const name = document.getElementById('dsName')?.value.trim();
    if (isApiDs(type)) {
      const url = document.getElementById('dsUrl')?.value.trim();
      const catalogId = document.getElementById('dsCatalog')?.value || 'dws_dac_cost_product_v2_m';
      const token = document.getElementById('dsToken')?.value || '';
      const extra = {
        catalog: catalogId,
        method: String(dsSchemaDraft.method || 'POST').toUpperCase() || 'POST',
        content_type: 'application/json',
        description: dsSchemaDraft.description || '',
        virtual_table: dsSchemaDraft.virtual_table || '',
        default_page_size: Number(dsSchemaDraft.default_page_size || 10) || 10,
        token_in: dsSchemaDraft.token_in || 'body',
        token_field: dsSchemaDraft.token_field || 'token',
        result_codes: dsSchemaDraft.result_codes || {},
        defaults: {
          queryType: document.getElementById('dsQueryType')?.value || 'page',
          source: document.getElementById('dsApiSource')?.value.trim() || '',
        },
        request_params: (dsSchemaDraft.request_params || [])
          .map(normalizeDsParam)
          .filter((item) => item.name),
        response_fields: (dsSchemaDraft.response_fields || [])
          .map(normalizeDsField)
          .filter((item) => item.name),
      };
      return {
        type: 'api',
        name,
        host: url,
        port: '',
        database: catalogId === 'custom' ? '' : catalogId,
        username: '',
        password: token,
        extra: JSON.stringify(extra),
        query_only: true,
        tags: normalizeDataTags(dsDraftTags),
      };
    }
    if (isCliDs(type)) {
      const command = document.getElementById('dsCliCommand')?.value.trim() || '';
      const argsText = document.getElementById('dsCliArgs')?.value.trim() || '';
      let env = {};
      const envRaw = document.getElementById('dsCliEnv')?.value.trim() || '';
      if (envRaw) {
        try {
          const parsed = JSON.parse(envRaw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('环境变量须为 JSON 对象');
          }
          env = parsed;
        } catch (error) {
          const err = new Error(error.message || '环境变量 JSON 无效');
          err.code = 'cli_env';
          throw err;
        }
      }
      const timeoutRaw = Number(document.getElementById('dsCliTimeout')?.value || 60);
      const extra = {
        command,
        args: argsText,
        cwd: document.getElementById('dsCliCwd')?.value.trim() || '',
        env,
        timeout: Number.isFinite(timeoutRaw) ? timeoutRaw : 60,
        output_format: document.getElementById('dsCliOutputFormat')?.value || 'json_auto',
        shell: Boolean(document.getElementById('dsCliShell')?.checked),
      };
      return {
        type: 'cli',
        name,
        host: command,
        port: '',
        database: '',
        username: '',
        password: '',
        extra: JSON.stringify(extra),
        query_only: true,
        tags: normalizeDataTags(dsDraftTags),
      };
    }
    return {
      type,
      name,
      host: document.getElementById('dsHost')?.value.trim() || '',
      port: document.getElementById('dsPort')?.value || DEFAULT_PORTS[type] || '',
      database: document.getElementById('dsDatabase')?.value.trim() || '',
      username: document.getElementById('dsUser')?.value.trim() || '',
      password: document.getElementById('dsPassword')?.value || '',
      extra: document.getElementById('dsExtra')?.value.trim() || '',
      query_only: Boolean(document.getElementById('dsQueryOnly')?.checked),
      tags: normalizeDataTags(dsDraftTags),
    };
  }

  document.getElementById('saveDsBtn')?.addEventListener('click', async () => {
    let payload;
    try {
      payload = collectDsPayload();
    } catch (error) {
      showAddDsTest('error', error.message || '表单校验失败');
      return;
    }
    if (!payload.type || !payload.name || !payload.host) {
      const tip = isApiDs(payload.type)
        ? '请填写名称和接口地址'
        : (isCliDs(payload.type) ? '请填写名称和 CLI 命令' : '请填写类型、名称和 Host');
      showAddDsTest('error', tip);
      return;
    }
    if (isApiDs(payload.type) && !payload.password && !editingDsId) {
      showAddDsTest('error', '请填写应用 token');
      return;
    }
    const btn = document.getElementById('saveDsBtn');
    if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }
    try {
      const isEdit = Boolean(editingDsId);
      let saved;
      if (isEdit) {
        saved = await datasourceApi('/' + editingDsId, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        saved = await datasourceApi('', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
      const savedId = saved?.id;
      closeAddDs();
      rememberDataTags(payload.tags);
      // 清除筛选，避免标签/类型过滤把新增项挡住（刷新后筛选重置才会看到）
      resetDsListFilters();
      if (saved) upsertDataSourceLocal(saved);
      // 确保仍停留在数据接入面板（不走 switchToPanel，避免重复异步加载竞态）
      document.querySelectorAll('.modal-panel').forEach((panel) => {
        const id = panel.id.replace('panel-', '');
        panel.classList.toggle('active', id === 'datasource');
      });
      settingsModal?.querySelectorAll('.modal-nav-item').forEach((item) => {
        item.classList.toggle('active', item.dataset.panel === 'datasource');
      });
      if (modalTitleEl) modalTitleEl.textContent = NAV_TITLES.datasource || '数据接入';
      await loadDataSourcesFromApi();
      renderDataSourceList({ highlightId: savedId });
      showAppToast(isEdit ? '数据源已更新' : '数据源已保存', 'ok');
    } catch (error) {
      showAddDsTest('error', '保存失败：' + (error.message || error));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '保存'; }
    }
  });

  document.getElementById('testDsBtn')?.addEventListener('click', async () => {
    let payload;
    try {
      payload = collectDsPayload();
    } catch (error) {
      showAddDsTest('error', error.message || '表单校验失败');
      return;
    }
    if (!payload.type || !payload.host) {
      const tip = isApiDs(payload.type)
        ? '请先填写接口地址'
        : (isCliDs(payload.type) ? '请先填写 CLI 命令' : '请先填写类型和 Host');
      showAddDsTest('error', tip);
      return;
    }
    if (isApiDs(payload.type)) {
      if (!payload.password && !editingDsId) {
        showAddDsTest('error', '请先填写应用 token');
        return;
      }
      openDsTestModal({
        ds: editingDsId ? dataSources.find((item) => String(item.id) === String(editingDsId)) : { name: payload.name },
        draftPayload: payload,
      });
      return;
    }
    const btn = document.getElementById('testDsBtn');
    if (btn) { btn.disabled = true; btn.textContent = '测试中...'; }
    markSaveReady('saveDsBtn', false);
    showAddDsTest('', isCliDs(payload.type) ? '正在执行 CLI 测试...' : '正在测试连接...');
    try {
      if (editingDsId && !payload.password && !isCliDs(payload.type)) {
        await datasourceApi('/' + editingDsId + '/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
      } else if (editingDsId && isCliDs(payload.type)) {
        // Persist draft config via /test with payload body (same as create-time test)
        await datasourceApi('/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        await datasourceApi('/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
      markSaveReady('saveDsBtn', true);
      showAddDsTest('ok', isCliDs(payload.type) ? 'CLI 执行成功' : '连接成功');
    } catch (error) {
      markSaveReady('saveDsBtn', false);
      showAddDsTest('error', '测试失败：' + (error.message || error));
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '测试连接'; }
    }
  });

  document.getElementById('dsSearchInput')?.addEventListener('input', debounce(renderDataSourceList, 180));
  document.getElementById('dsTypeFilter')?.addEventListener('change', renderDataSourceList);
  document.getElementById('dsTagFilter')?.addEventListener('change', renderDataSourceList);

  dsListEl?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-ds-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    const action = btn.dataset.dsAction;
    if (action === 'toggle-online') {
      const next = !isDatasourceOnline(id);
      setDatasourceOnline(id, next);
      renderDataSourceList();
      showAppToast(next ? '数据源已上线（仅本人可用）' : '数据源已下线', 'ok');
      return;
    }
    if (action === 'publish') {
      const ds = dataSources.find((d) => String(d.id) === String(id));
      if (!ds) return;
      try {
        btn.disabled = true;
        await publishToMarket({
          resourceType: 'datasource',
          sourceId: String(ds.id),
          name: ds.name,
          description: ds.host || '',
          payload: {
            name: ds.name,
            type: ds.type,
            host: ds.host,
            port: ds.port,
            database: ds.database,
            username: ds.username,
            extra: ds.extra,
            query_only: isDsQueryOnly(ds),
            tags: dsTagsOf(ds),
          },
          tags: dsTagsOf(ds),
        });
        renderDataSourceList();
        showAppToast('已提交发布，等待管理员审批', 'ok');
      } catch (error) {
        showAppToast('发布失败：' + (error.message || error), 'error');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (action === 'edit') {
      const ds = dataSources.find((d) => String(d.id) === String(id));
      openEditDs(ds);
      return;
    }
    if (action === 'toggle-query-only') {
      const ds = dataSources.find((d) => String(d.id) === String(id));
      if (!ds || isApiDs(ds) || isCliDs(ds)) return;
      const nextOnly = !isDsQueryOnly(ds);
      const label = btn.querySelector('span');
      try {
        btn.disabled = true;
        btn.classList.add('is-loading');
        if (label) label.textContent = '更新中';
        await datasourceApi('/' + id, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query_only: nextOnly }),
        });
        await loadDataSourcesFromApi();
        showAppToast(
          nextOnly
            ? `「${ds.name}」已设为仅查询，后续不可写入`
            : `「${ds.name}」已允许写入`,
          'ok'
        );
      } catch (error) {
        showAppToast('权限更新失败：' + (error.message || error), 'error');
      } finally {
        btn.disabled = false;
        btn.classList.remove('is-loading');
      }
      return;
    }
    if (action === 'delete') {
      const ds = dataSources.find((d) => String(d.id) === String(id));
      if (!confirm('确定删除数据源「' + (ds?.name || id) + '」？')) return;
      try {
        btn.disabled = true;
        await datasourceApi('/' + id, { method: 'DELETE' });
        await loadDataSourcesFromApi();
        showAppToast('数据源已删除', 'ok');
      } catch (error) {
        showAppToast('删除失败：' + (error.message || error), 'error');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (action === 'test') {
      const ds = dataSources.find((d) => String(d.id) === String(id));
      if (isApiDs(ds)) {
        openDsTestModal({ ds });
        return;
      }
      const label = btn.querySelector('span');
      try {
        btn.disabled = true;
        btn.classList.add('is-loading');
        if (label) label.textContent = '测试中';
        await datasourceApi('/' + id + '/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        await loadDataSourcesFromApi();
        showAppToast('数据源连接成功', 'ok');
      } catch (error) {
        await loadDataSourcesFromApi();
        showAppToast('连接失败：' + (error.message || error), 'error');
      } finally {
        btn.disabled = false;
        btn.classList.remove('is-loading');
        if (label) label.textContent = '测试';
      }
    }
  });

  // Sub-nav toggles inside panels (kb / dataprocess / permission / dataoutput)
  document.querySelectorAll('[data-kb-tab], [data-dp-tab], [data-perm-tab], [data-do-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = ['kb', 'dp', 'perm', 'do'].find((k) => btn.dataset[k + 'Tab']);
      if (!key) return;
      const tab = btn.dataset[key + 'Tab'];
      const parent = btn.closest('.modal-panel') || btn.parentElement?.parentElement;
      parent?.querySelectorAll('.kb-sub-nav-item, .perm-tab').forEach((b) => {
        if (b.dataset[key + 'Tab']) b.classList.toggle('active', b === btn);
      });
      btn.parentElement?.querySelectorAll('[data-' + key + '-tab]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      const root = btn.closest('.modal-panel') || document;
      root.querySelectorAll('[id^="' + key + '-tab-"]').forEach((panel) => {
        panel.classList.toggle('active', panel.id === key + '-tab-' + tab);
      });
      if (key === 'dp' && tab === 'logs') loadPipelineRuns();
      if (key === 'dp' && tab === 'tasks') loadPipelines();
      if (key === 'perm' && tab === 'approval') loadApprovalList();
      if (key === 'perm' && tab === 'market') loadMarketApprovalList();
      if (key === 'perm' && tab === 'users') initUsersPanel();
      if (key === 'perm' && tab === 'audit') renderApprovalAuditList();
    });
  });

  // ===== Permission / pipeline approval / users =====
  const APPROVAL_AUDIT_KEY = 'ai_platform_approval_audit';

  function getPlatformRole() {
    return (currentAuthUser?.role === 'admin') ? 'admin' : 'user';
  }

  function isPlatformAdmin() {
    return getPlatformRole() === 'admin';
  }

  function defaultCapabilities(all = false) {
    return { agent: !!all, mcp: !!all, skill: !!all, tool: !!all };
  }

  function normalizeCapabilities(raw, asAdmin = false) {
    const base = defaultCapabilities(asAdmin);
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      agent: asAdmin ? true : Boolean(src.agent),
      mcp: asAdmin ? true : Boolean(src.mcp),
      skill: asAdmin ? true : Boolean(src.skill),
      tool: asAdmin ? true : Boolean(src.tool),
    };
  }

  function getUserCapabilities() {
    if (isPlatformAdmin()) return defaultCapabilities(true);
    return normalizeCapabilities(currentAuthUser?.capabilities || {});
  }

  function hasCapability(name) {
    const caps = getUserCapabilities();
    return Boolean(caps?.[name]);
  }

  function isAuthzCapabilityType(rtype) {
    return ['capability_agent', 'capability_mcp', 'capability_skill', 'capability_tool'].includes(String(rtype || ''));
  }

  function authzResourceTypeLabel(rtype) {
    const map = {
      knowledge_base: '知识库',
      datasource: '数据源',
      capability_agent: 'Agent 管理',
      capability_mcp: 'MCP 管理',
      capability_skill: 'Skill 管理',
      capability_tool: 'Tool 设置',
    };
    return map[rtype] || rtype || '资源';
  }


  function syncPlatformRoleUi() {
    const role = getPlatformRole();
    const hint = document.getElementById('approvalAdminHint');
    const nameEl = document.getElementById('permUserName');
    const metaEl = document.getElementById('permUserMeta');
    const badge = document.getElementById('permRoleBadge');
    if (nameEl) nameEl.textContent = currentAuthUser
      ? (currentAuthUser.display_name || currentAuthUser.username)
      : '未登录';
    if (metaEl) {
      metaEl.textContent = currentAuthUser
        ? (`账号：${currentAuthUser.username} · ${role === 'admin' ? '可审批流水线与管理用户' : '可使用平台能力，不可审批/管用户'}`)
        : '请先登录';
    }
    if (badge) {
      badge.textContent = role === 'admin' ? '管理员' : '普通用户';
      badge.classList.toggle('is-admin', role === 'admin');
    }
    const settingsName = document.getElementById('settingsUserName');
    const settingsRole = document.getElementById('settingsUserRole');
    if (settingsName) {
      settingsName.textContent = currentAuthUser
        ? (currentAuthUser.display_name || currentAuthUser.username)
        : '未登录';
    }
    if (settingsRole) {
      settingsRole.textContent = currentAuthUser
        ? (role === 'admin' ? '管理员' : '普通用户')
        : '-';
    }
    if (hint) {
      hint.hidden = role === 'admin';
      hint.textContent = role === 'admin'
        ? ''
        : '当前为普通用户，仅可查看审批列表；批准 / 驳回需管理员账号。';
    }
    document.getElementById('panel-permission')?.classList.toggle('is-admin', role === 'admin');
    document.querySelectorAll('[data-admin-only="1"]').forEach((el) => {
      el.hidden = role !== 'admin';
    });
    const caps = getUserCapabilities();
    ['agent', 'mcp', 'skill', 'tool'].forEach((key) => {
      const panel = document.getElementById('panel-' + key);
      if (panel) panel.hidden = !caps[key];
      document.querySelectorAll(`[data-panel="${key}"]`).forEach((el) => {
        el.hidden = !caps[key];
      });
    });
    if (role !== 'admin' && document.getElementById('panel-authz')?.classList.contains('active')) {
      switchToPanel('permission');
    }
    const activePanel = document.querySelector('.modal-panel.active')?.id || '';
    const activeKey = activePanel.replace(/^panel-/, '');
    if (['agent', 'mcp', 'skill', 'tool'].includes(activeKey) && !caps[activeKey]) {
      switchToPanel('model');
    }
    try { window.dispatchEvent(new CustomEvent('ai-platform-auth-changed')); } catch (_) {}
  }

  function showLoginOverlay(message = '') {
    const overlay = document.getElementById('loginOverlay');
    const err = document.getElementById('loginError');
    if (err) {
      err.hidden = !message;
      err.textContent = message || '';
    }
    overlay?.classList.add('open');
    overlay?.setAttribute('aria-hidden', 'false');
    document.body.classList.add('login-required');
    window.setTimeout(() => document.getElementById('loginUsername')?.focus(), 50);
  }

  function hideLoginOverlay() {
    const overlay = document.getElementById('loginOverlay');
    overlay?.classList.remove('open');
    overlay?.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('login-required');
    const err = document.getElementById('loginError');
    if (err) { err.hidden = true; err.textContent = ''; }
  }

  function showChangePasswordOverlay(message = '') {
    hideLoginOverlay();
    const overlay = document.getElementById('changePasswordOverlay');
    const err = document.getElementById('changePasswordError');
    const usernameEl = document.getElementById('changePasswordUsername');
    const roleEl = document.getElementById('changePasswordUserRole');
    const username = currentAuthUser?.username || currentAuthUser?.display_name || '-';
    const roleRaw = (currentAuthUser?.role || '').toString().trim().toLowerCase();
    const roleLabel = roleRaw === 'admin' ? '管理员' : (roleRaw ? '普通用户' : '-');
    if (usernameEl) usernameEl.textContent = username;
    if (roleEl) roleEl.textContent = roleLabel;
    if (err) {
      err.hidden = !message;
      err.textContent = message || '';
    }
    overlay?.classList.add('open');
    overlay?.setAttribute('aria-hidden', 'false');
    document.body.classList.add('login-required');
    window.setTimeout(() => document.getElementById('changePasswordCurrent')?.focus(), 50);
  }

  function hideChangePasswordOverlay() {
    const overlay = document.getElementById('changePasswordOverlay');
    overlay?.classList.remove('open');
    overlay?.setAttribute('aria-hidden', 'true');
    if (!document.getElementById('loginOverlay')?.classList.contains('open')) {
      document.body.classList.remove('login-required');
    }
    const err = document.getElementById('changePasswordError');
    if (err) { err.hidden = true; err.textContent = ''; }
    ['changePasswordCurrent', 'changePasswordNew', 'changePasswordConfirm'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
  }

  async function submitChangePassword() {
    const currentPassword = document.getElementById('changePasswordCurrent')?.value || '';
    const newPassword = document.getElementById('changePasswordNew')?.value || '';
    const confirm = document.getElementById('changePasswordConfirm')?.value || '';
    const err = document.getElementById('changePasswordError');
    const btn = document.getElementById('changePasswordSubmitBtn');
    if (!currentPassword || !newPassword) {
      if (err) { err.hidden = false; err.textContent = '请填写当前密码和新密码'; }
      return;
    }
    if (newPassword.length < 6) {
      if (err) { err.hidden = false; err.textContent = '新密码至少 6 位'; }
      return;
    }
    if (newPassword !== confirm) {
      if (err) { err.hidden = false; err.textContent = '两次输入的新密码不一致'; }
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '提交中...'; }
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(),
        },
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(formatAuthError(data.detail, data.error || '修改密码失败'));
      }
      // Confirm server cleared the force-change flag before entering the app.
      const me = await refreshAuthUser();
      if (me?.must_change_password) {
        throw new Error('密码已提交，但服务器仍要求改密，请刷新后重试或联系管理员');
      }
      currentAuthUser = me || data.user || currentAuthUser;
      if (currentAuthUser) currentAuthUser.must_change_password = false;
      hideChangePasswordOverlay();
      syncPlatformRoleUi();
      await hydrateWorkspaceFromServer();
      showAppToast('密码已更新', 'ok');
      loadKnowledgeBases();
      loadDataSourcesFromApi();
    } catch (error) {
      if (err) {
        err.hidden = false;
        err.textContent = error.message || '修改密码失败';
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '确认修改'; }
    }
  }

  async function refreshAuthUser() {
    const token = getAuthToken();
    if (!token) {
      currentAuthUser = null;
      return null;
    }
    try {
      const res = await fetch('/api/auth/me', { headers: authHeaders() });
      if (!res.ok) {
        setAuthToken('');
        currentAuthUser = null;
        return null;
      }
      currentAuthUser = await res.json();
      return currentAuthUser;
    } catch (_) {
      currentAuthUser = null;
      return null;
    }
  }

  function collectWorkspaceSettingsFromLocal() {
    const settings = {};
    WORKSPACE_LS_KEYS.forEach((key) => {
      const raw = localStorage.getItem(key);
      if (raw == null) return;
      try {
        settings[key] = JSON.parse(raw);
      } catch (_) {
        settings[key] = raw;
      }
    });
    return settings;
  }

  function writeWorkspaceSettingsToLocal(settings) {
    workspaceHydrated = false;
    try {
      WORKSPACE_LS_KEYS.forEach((key) => nativeLocalStorageRemoveItem(key));
      Object.entries(settings || {}).forEach(([key, value]) => {
        if (!WORKSPACE_LS_KEYS.has(key) || value == null) return;
        if (typeof value === 'string') nativeLocalStorageSetItem(key, value);
        else nativeLocalStorageSetItem(key, JSON.stringify(value));
      });
    } finally {
      workspaceHydrated = true;
    }
  }

  function clearLocalWorkspaceCache() {
    workspaceHydrated = false;
    clearTimeout(workspaceSyncTimer);
    workspaceSyncTimer = null;
    WORKSPACE_LS_KEYS.forEach((key) => nativeLocalStorageRemoveItem(key));
  }

  function applyWorkspaceToMemory() {
    models = loadModels();
    window.models = models;
    discardPersonalModels();
    activeModelId = localStorage.getItem('active_model_id') || null;
    mcpConfigs = loadStoredArray('user_mcp_configs');
    skillConfigs = loadStoredArray('user_skill_configs');
    agentConfigs = loadStoredArray('user_agent_configs');
    activeAgentId = localStorage.getItem('active_agent_id') || '';
    mcpMarketState = loadStoredObject('mcp_market_state');
    skillMarketState = loadStoredObject('skill_market_state');
    customMcpMarket = loadStoredArray('custom_mcp_market');
    customSkillMarket = loadStoredArray('custom_skill_market');
    selectedKnowledgeBaseId = Number(localStorage.getItem('selected_knowledge_base_id')) || null;
    apiKbConfigs = typeof loadApiKbConfigs === 'function' ? loadApiKbConfigs() : loadStoredArray(API_KB_CONFIGS_KEY);
    toolSettings = loadToolSettings();
    conversations = loadConversations();
    currentConversationId = localStorage.getItem(CURRENT_CONVERSATION_KEY) || null;
    renderConversationList();
    if (currentConversationId && getCurrentConversation()) {
      loadConversation(currentConversationId);
    } else {
      startNewConversation();
    }
    updateCurrentModelLabel();
    if (typeof updateChatAgentOptions === 'function') updateChatAgentOptions();
    if (typeof renderModelList === 'function') renderModelList();
    if (typeof renderToolSettingsPanel === 'function') renderToolSettingsPanel();
    if (typeof renderMcpList === 'function') renderMcpList();
    if (typeof renderSkillList === 'function') renderSkillList();
    if (typeof renderAgentList === 'function') renderAgentList();
  }

  async function flushWorkspaceToServer() {
    if (!getAuthToken()) return;
    if (workspaceSyncInFlight) {
      workspaceSyncQueued = true;
      return;
    }
    workspaceSyncInFlight = true;
    try {
      const settings = collectWorkspaceSettingsFromLocal();
      const res = await apiFetch('/api/workspace', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        console.warn('workspace sync failed', data.detail || res.status);
      }
    } catch (error) {
      console.warn('workspace sync failed', error);
    } finally {
      workspaceSyncInFlight = false;
      if (workspaceSyncQueued) {
        workspaceSyncQueued = false;
        scheduleWorkspaceSync();
      }
    }
  }

  async function hydrateWorkspaceFromServer() {
    try {
      const res = await apiFetch('/api/workspace');
      if (!res.ok) return false;
      const data = await res.json();
      if (data.empty) {
        workspaceHydrated = true;
        await flushWorkspaceToServer();
        applyWorkspaceToMemory();
        return true;
      }
      writeWorkspaceSettingsToLocal(data.settings || {});
      applyWorkspaceToMemory();
      return true;
    } catch (error) {
      console.warn('workspace hydrate failed', error);
      workspaceHydrated = true;
      return false;
    }
  }

  async function ensureAuthenticated() {
    const user = await refreshAuthUser();
    syncPlatformRoleUi();
    if (!user) {
      showLoginOverlay();
      await refreshRegisterAvailability();
      return false;
    }
    if (user.must_change_password) {
      showChangePasswordOverlay('首次登录请先修改密码后再使用平台功能');
      return false;
    }
    hideChangePasswordOverlay();
    hideLoginOverlay();
    await hydrateWorkspaceFromServer();
    return true;
  }

  let authMode = 'login';
  let publicRegisterEnabled = true;

  function formatAuthError(detail, fallback) {
    if (typeof detail === 'string' && detail.trim()) return detail;
    if (Array.isArray(detail) && detail.length) {
      return detail.map((item) => item.msg || item.detail || String(item)).join('；');
    }
    return fallback;
  }

  function setAuthMode(mode) {
    authMode = mode === 'register' ? 'register' : 'login';
    const loginPane = document.getElementById('authLoginPane');
    const registerPane = document.getElementById('authRegisterPane');
    const title = document.getElementById('loginTitle');
    const subtitle = document.getElementById('loginSubtitle');
    const btn = document.getElementById('loginSubmitBtn');
    const err = document.getElementById('loginError');
    document.querySelectorAll('[data-auth-mode]').forEach((el) => {
      el.classList.toggle('active', el.dataset.authMode === authMode);
    });
    if (loginPane) loginPane.hidden = authMode !== 'login';
    if (registerPane) registerPane.hidden = authMode !== 'register';
    if (title) title.textContent = authMode === 'register' ? '注册 AI 平台账号' : '登录 AI 平台';
    if (subtitle) {
      subtitle.textContent = authMode === 'register'
        ? '注册后自动登录，账号角色为普通用户'
        : '使用账号密码进入系统；新用户可注册普通账号';
    }
    if (btn) btn.textContent = authMode === 'register' ? '注册并登录' : '登录';
    if (err) { err.hidden = true; err.textContent = ''; }
    window.setTimeout(() => {
      const focusId = authMode === 'register' ? 'registerUsername' : 'loginUsername';
      document.getElementById(focusId)?.focus();
    }, 30);
  }

  async function refreshRegisterAvailability() {
    const registerBtn = document.getElementById('authModeRegisterBtn');
    const hint = document.getElementById('registerHint');
    try {
      const res = await fetch('/api/auth/register-status');
      const data = await res.json().catch(() => ({}));
      publicRegisterEnabled = res.ok ? Boolean(data.enabled) : true;
    } catch (_) {
      publicRegisterEnabled = true;
    }
    if (registerBtn) {
      registerBtn.disabled = !publicRegisterEnabled;
      registerBtn.title = publicRegisterEnabled ? '' : '管理员已关闭公开注册';
    }
    if (hint) {
      hint.textContent = publicRegisterEnabled
        ? '注册成功后自动登录，角色为普通用户'
        : '当前未开放公开注册，请联系管理员创建账号';
    }
    if (!publicRegisterEnabled && authMode === 'register') setAuthMode('login');
  }

  async function completeAuthSession(data, username) {
    setAuthToken(data.token || '');
    currentAuthUser = data.user || null;
    const pwd = document.getElementById('loginPassword');
    const rp = document.getElementById('registerPassword');
    const rpc = document.getElementById('registerPasswordConfirm');
    if (pwd) pwd.value = '';
    if (rp) rp.value = '';
    if (rpc) rpc.value = '';
    hideLoginOverlay();
    syncPlatformRoleUi();
    if (currentAuthUser?.must_change_password) {
      showChangePasswordOverlay('首次登录请先修改密码后再使用平台功能');
      return;
    }
    await hydrateWorkspaceFromServer();
    showAppToast(`欢迎，${currentAuthUser?.display_name || username}`, 'ok');
    if (document.getElementById('panel-permission')?.classList.contains('active')) {
      initPermissionPanel();
    }
    if (document.getElementById('panel-gateway-usage')?.classList.contains('active')) {
      initGatewayUsagePanel();
    }
    if (document.getElementById('panel-chat-trace')?.classList.contains('active')) {
      initChatTracePanel();
    }
    if (document.getElementById('panel-gateway')?.classList.contains('active')) {
      initGatewayAdminPanel();
    }
    loadKnowledgeBases();
    loadDataSourcesFromApi();
  }

  async function submitLogin() {
    if (authMode === 'register') {
      await submitRegister();
      return;
    }
    const username = document.getElementById('loginUsername')?.value.trim() || '';
    const password = document.getElementById('loginPassword')?.value || '';
    const err = document.getElementById('loginError');
    const btn = document.getElementById('loginSubmitBtn');
    if (!username || !password) {
      if (err) { err.hidden = false; err.textContent = '请输入用户名和密码'; }
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '登录中...'; }
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(formatAuthError(data.detail, data.error || '登录失败'));
      }
      await completeAuthSession(data, username);
    } catch (error) {
      if (err) {
        err.hidden = false;
        err.textContent = error.message || '登录失败';
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '登录'; }
    }
  }

  function validateUsernameInput(username) {
    const value = String(username || '').trim();
    if (!value) return '请填写用户名';
    if (/\s/.test(value)) return '用户名不能包含空格';
    if (value.length < 2) return '用户名至少 2 个字符';
    if (value.length > 64) return '用户名最多 64 个字符';
    if (!/^[\u4e00-\u9fffA-Za-z0-9_\-.]+$/.test(value)) {
      return '用户名仅支持中文、字母、数字及 _ - .';
    }
    if (!/^[\u4e00-\u9fffA-Za-z]/.test(value)) return '用户名需以中文或字母开头';
    if (/^[0-9_\-.]+$/.test(value)) return '用户名不能为纯数字';
    return '';
  }

  async function submitRegister() {
    const username = document.getElementById('registerUsername')?.value.trim() || '';
    const displayName = document.getElementById('registerDisplayName')?.value.trim() || '';
    const password = document.getElementById('registerPassword')?.value || '';
    const confirm = document.getElementById('registerPasswordConfirm')?.value || '';
    const err = document.getElementById('loginError');
    const btn = document.getElementById('loginSubmitBtn');
    if (!publicRegisterEnabled) {
      if (err) { err.hidden = false; err.textContent = '当前未开放公开注册'; }
      return;
    }
    const usernameError = validateUsernameInput(username);
    if (usernameError) {
      if (err) { err.hidden = false; err.textContent = usernameError; }
      return;
    }
    if (!password) {
      if (err) { err.hidden = false; err.textContent = '请填写密码'; }
      return;
    }
    if (password.length < 6) {
      if (err) { err.hidden = false; err.textContent = '密码至少 6 位'; }
      return;
    }
    if (password !== confirm) {
      if (err) { err.hidden = false; err.textContent = '两次输入的密码不一致'; }
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '注册中...'; }
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username,
          password,
          display_name: displayName,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(formatAuthError(data.detail, data.error || '注册失败'));
      }
      await completeAuthSession(data, username);
      showAppToast('注册成功', 'ok');
    } catch (error) {
      if (err) {
        err.hidden = false;
        err.textContent = error.message || '注册失败';
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = authMode === 'register' ? '注册并登录' : '登录'; }
    }
  }

  async function logoutCurrentUser() {
    try {
      await flushWorkspaceToServer();
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch (_) { /* ignore */ }
    setAuthToken('');
    currentAuthUser = null;
    clearLocalWorkspaceCache();
    models = [];
    activeModelId = null;
    mcpConfigs = [];
    skillConfigs = [];
    agentConfigs = [];
    activeAgentId = '';
    conversations = [];
    currentConversationId = null;
    toolSettings = defaultToolSettings();
    apiKbConfigs = [];
    closeSettings();
    syncPlatformRoleUi();
    renderConversationList();
    startNewConversation();
    updateCurrentModelLabel();
    showLoginOverlay('已退出登录');
    setAuthMode('login');
    refreshRegisterAvailability();
  }

  let editingUserId = null;

  async function loadUserManageList() {
    const list = document.getElementById('userManageList');
    if (!list) return;
    if (!isPlatformAdmin()) {
      list.innerHTML = '<div class="doc-empty-hint">仅管理员可管理用户</div>';
      return;
    }
    try {
      const res = await apiFetch('/api/auth/users');
      const rows = await res.json().catch(() => []);
      if (!res.ok) throw new Error(rows.detail || '加载失败');
      if (!Array.isArray(rows) || !rows.length) {
        list.innerHTML = '<div class="doc-empty-hint">暂无用户</div>';
        return;
      }
      list.innerHTML = rows.map((item) => `
        <div class="integration-row">
          <div class="integration-main">
            <strong>${escapeHtml(item.display_name || item.username)}</strong>
            <span>${escapeHtml(item.username)} · ${item.role === 'admin' ? '管理员' : '普通用户'}${item.is_active ? '' : ' · 已停用'}</span>
          </div>
          <span class="integration-status ${item.is_active ? 'online' : 'offline'}">${item.is_active ? '启用' : '停用'}</span>
          <div class="integration-actions">
            <button data-user-action="edit" data-id="${item.id}">编辑</button>
            <button data-user-action="toggle" data-id="${item.id}">${item.is_active ? '停用' : '启用'}</button>
            <button class="danger" data-user-action="delete" data-id="${item.id}">删除</button>
          </div>
        </div>`).join('');
    } catch (error) {
      list.innerHTML = `<div class="doc-empty-hint error-text">${escapeHtml(error.message || error)}</div>`;
    }
  }

  function openUserModal(user = null) {
    editingUserId = user?.id || null;
    document.getElementById('userModalTitle').textContent = user ? '编辑用户' : '新建用户';
    document.getElementById('editingUserId').value = user?.id || '';
    const username = document.getElementById('userUsername');
    if (username) {
      username.value = user?.username || '';
      username.disabled = Boolean(user);
    }
    document.getElementById('userDisplayName').value = user?.display_name || '';
    document.getElementById('userRole').value = user?.role === 'admin' ? 'admin' : 'user';
    document.getElementById('userPassword').value = '';
    document.getElementById('userPassword').placeholder = user ? '留空表示不修改密码' : '至少 6 位';
    const confirmInput = document.getElementById('userPasswordConfirm');
    const confirmGroup = document.getElementById('userPasswordConfirmGroup');
    if (confirmInput) confirmInput.value = '';
    if (confirmGroup) confirmGroup.hidden = false;
    const help = document.getElementById('userPasswordHelp');
    if (help) {
      help.textContent = user
        ? '填写密码即重置该用户密码；留空则不改密码。'
        : '新建用户必须设置初始密码。';
    }
    document.getElementById('addUserModal')?.classList.add('open');
  }

  function closeUserModal() {
    document.getElementById('addUserModal')?.classList.remove('open');
    editingUserId = null;
  }

  async function saveUserFromModal() {
    const username = document.getElementById('userUsername')?.value.trim() || '';
    const displayName = document.getElementById('userDisplayName')?.value.trim() || '';
    const role = document.getElementById('userRole')?.value || 'user';
    const password = document.getElementById('userPassword')?.value || '';
    if (!editingUserId && !username) {
      showAppToast('请填写用户名', 'warn');
      return;
    }
    if (!editingUserId) {
      const usernameError = validateUsernameInput(username);
      if (usernameError) {
        showAppToast(usernameError, 'warn');
        return;
      }
    }
    if (!editingUserId && password.length < 6) {
      showAppToast('密码至少 6 位', 'warn');
      return;
    }
    if (password) {
      const confirm = document.getElementById('userPasswordConfirm')?.value || '';
      if (password !== confirm) {
        showAppToast('两次输入的密码不一致', 'warn');
        return;
      }
      if (password.length < 6) {
        showAppToast('密码至少 6 位', 'warn');
        return;
      }
    }
    try {
      if (editingUserId) {
        const body = { display_name: displayName, role };
        if (password) body.password = password;
        const res = await apiFetch('/api/auth/users/' + editingUserId, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || '更新失败');
      } else {
        const res = await apiFetch('/api/auth/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username,
            password,
            display_name: displayName,
            role,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || '创建失败');
      }
      closeUserModal();
      await loadUserManageList();
      showAppToast('用户已保存', 'ok');
    } catch (error) {
      showAppToast(error.message || '保存失败', 'error');
    }
  }

  function appendApprovalAudit(entry) {
    let list = [];
    try {
      list = JSON.parse(localStorage.getItem(APPROVAL_AUDIT_KEY) || '[]') || [];
    } catch (_) {
      list = [];
    }
    list.unshift({
      ...entry,
      at: new Date().toISOString(),
      role: getPlatformRole(),
      user: currentAuthUser?.username || '',
    });
    localStorage.setItem(APPROVAL_AUDIT_KEY, JSON.stringify(list.slice(0, 200)));
  }

  function pipelineStatusMeta(status) {
    const value = (status || 'draft').toLowerCase();
    if (value === 'pending_approval' || value === 'pending') {
      return { label: '待审批', className: 'pending' };
    }
    if (value === 'rejected') return { label: '已驳回', className: 'rejected' };
    if (value === 'active') return { label: '已生效', className: 'active' };
    if (value === 'draft') return { label: '草稿', className: 'draft' };
    return { label: status || '未知', className: 'draft' };
  }

  async function loadApprovalList() {
    const list = document.getElementById('approvalList');
    const countEl = document.getElementById('approvalPendingCount');
    if (!list) return;
    syncPlatformRoleUi();
    const filter = document.getElementById('approvalStatusFilter')?.value;
    const statusQuery = filter == null ? 'pending_approval' : filter;
    try {
      const path = statusQuery ? ('?status=' + encodeURIComponent(statusQuery)) : '';
      const rows = await pipelineApi(path);
      const pendingAll = await pipelineApi('?status=pending_approval');
      const pendingCount = Array.isArray(pendingAll) ? pendingAll.length : 0;
      if (countEl) {
        countEl.textContent = String(pendingCount);
        countEl.dataset.count = String(pendingCount);
      }
      if (!rows.length) {
        list.innerHTML = `
          <div class="perm-empty">
            <div class="perm-empty-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
            </div>
            <h4>暂无相关任务</h4>
            <p>会话中创建的流水线会出现在待审批列表。</p>
          </div>`;
        return;
      }
      const admin = isPlatformAdmin();
      list.innerHTML = rows.map((p) => {
        const st = pipelineStatusMeta(p.status);
        const kind = inferPipelineKind(p);
        const canAct = admin && (p.status === 'pending_approval' || p.status === 'pending' || p.status === 'rejected' || p.status === 'draft');
        return `
          <article class="approval-card is-${st.className}">
            <div class="approval-card-mark" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            </div>
            <div class="approval-card-main">
              <div class="approval-card-title">
                <strong>${escapeHtml(p.name)}</strong>
                <span class="approval-status ${st.className}">${st.label}</span>
                <span class="dp-kind-badge ${pipelineKindMeta(kind).className}">${pipelineKindMeta(kind).label}</span>
              </div>
              <p>${escapeHtml(p.description || '无描述')}</p>
              <div class="approval-card-chips">
                <span class="approval-chip">ID ${p.id}</span>
                <span class="approval-chip">步骤 ${(p.steps || []).length}</span>
                <span class="approval-chip">${escapeHtml(p.schedule_note || '来源未知')}</span>
              </div>
            </div>
            <div class="approval-card-actions">
              <button class="approval-action-btn view" type="button" data-approval-action="view" data-id="${p.id}">查看</button>
              ${canAct ? `<button class="approval-action-btn approve" type="button" data-approval-action="approve" data-id="${p.id}">批准</button>` : ''}
              ${canAct ? `<button class="approval-action-btn reject" type="button" data-approval-action="reject" data-id="${p.id}">驳回</button>` : ''}
            </div>
          </article>`;
      }).join('');
    } catch (error) {
      list.innerHTML = `<div class="perm-empty"><h4>加载失败</h4><p class="error-text">${escapeHtml(error.message || error)}</p></div>`;
    }
  }

  async function loadMarketApprovalList() {
    const list = document.getElementById('marketApprovalList');
    const countEl = document.getElementById('marketPendingCount');
    const hint = document.getElementById('marketApprovalAdminHint');
    if (!list) return;
    syncPlatformRoleUi();
    const admin = isPlatformAdmin();
    if (hint) {
      hint.textContent = admin
        ? '管理员可批准 / 驳回 / 市场下线；卡片展示资源类型与业务标签。'
        : '当前为普通用户，仅可查看本人提交；批准 / 驳回需管理员账号。';
    }
    const typeFilter = document.getElementById('marketApprovalTypeFilter')?.value || '';
    const statusFilter = document.getElementById('marketApprovalStatusFilter')?.value;
    try {
      const params = new URLSearchParams();
      if (typeFilter) params.set('type', typeFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (!admin) params.set('mine', '1');
      const qs = params.toString() ? ('?' + params.toString()) : '';
      const rows = await marketApi('/listings' + qs);
      const pending = await marketApi(admin ? '/pending' : '/listings?mine=1&status=pending_approval');
      const pendingCount = Array.isArray(pending) ? pending.length : 0;
      if (countEl) {
        countEl.textContent = String(pendingCount);
        countEl.dataset.count = String(pendingCount);
      }
      if (!Array.isArray(rows) || !rows.length) {
        list.innerHTML = `
          <div class="perm-empty">
            <h4>暂无市场审批项</h4>
            <p>在 Skill / MCP / Agent / 数据源中点击「发布」后会出现在此。</p>
          </div>`;
        return;
      }
      list.innerHTML = rows.map((item) => {
        const typeLabel = MARKET_TYPE_LABELS[item.resource_type] || item.resource_type;
        const st = item.publish_status || '';
        const stClass = st === 'pending_approval' ? 'pending' : (st === 'approved' ? 'active' : (st === 'rejected' ? 'rejected' : 'draft'));
        const stLabel = ({
          pending_approval: '待审批',
          approved: '已上市场',
          rejected: '已驳回',
          market_offline: '市场下线',
        })[st] || st;
        const tags = (item.tags || []).map((tag) => `<span class="data-tag">${escapeHtml(tag)}</span>`).join('');
        const canApprove = admin && (st === 'pending_approval' || st === 'rejected' || st === 'market_offline');
        const canReject = admin && (st === 'pending_approval' || st === 'approved');
        const canOffline = admin && st === 'approved';
        const canOnline = admin && st === 'market_offline';
        return `
          <article class="approval-card is-${stClass}">
            <div class="approval-card-main">
              <div class="approval-card-title">
                <strong>${escapeHtml(item.name)}</strong>
                <span class="approval-status ${stClass}">${stLabel}</span>
                <span class="market-type-tag market-type-${escapeHtml(item.resource_type)}">${escapeHtml(typeLabel)}</span>
              </div>
              <p>${escapeHtml(item.description || '无说明')}</p>
              <div class="approval-card-chips">
                <span class="approval-chip">提交人 ${escapeHtml(item.owner_username || '-')}</span>
                <span class="approval-chip">v${escapeHtml(item.version || '1.0')}</span>
                <span class="approval-chip">源 ${escapeHtml(item.source_id || '-')}</span>
              </div>
              <div class="ds-tag-row" style="margin-top:8px">${tags || '<span class="approval-chip">无业务标签</span>'}</div>
            </div>
            <div class="approval-card-actions">
              ${canApprove ? `<button class="approval-action-btn approve" type="button" data-market-approve="approve" data-id="${item.id}">批准</button>` : ''}
              ${canReject ? `<button class="approval-action-btn reject" type="button" data-market-approve="reject" data-id="${item.id}">驳回</button>` : ''}
              ${canOffline ? `<button class="approval-action-btn" type="button" data-market-approve="offline" data-id="${item.id}">市场下线</button>` : ''}
              ${canOnline ? `<button class="approval-action-btn approve" type="button" data-market-approve="online" data-id="${item.id}">市场再上线</button>` : ''}
            </div>
          </article>`;
      }).join('');
    } catch (error) {
      list.innerHTML = `<div class="perm-empty"><h4>加载失败</h4><p class="error-text">${escapeHtml(error.message || error)}</p></div>`;
    }
  }

  function renderApprovalAuditList() {
    const list = document.getElementById('auditList');
    if (!list) return;
    let rows = [];
    try {
      rows = JSON.parse(localStorage.getItem(APPROVAL_AUDIT_KEY) || '[]') || [];
    } catch (_) {
      rows = [];
    }
    const keyword = String(document.getElementById('auditSearchInput')?.value || '').trim().toLowerCase();
    if (keyword) {
      rows = rows.filter((item) => {
        const hay = `${item.action || ''} ${item.detail || ''} ${item.role || ''}`.toLowerCase();
        return hay.includes(keyword);
      });
    }
    if (!rows.length) {
      list.innerHTML = `
        <div class="perm-empty">
          <div class="perm-empty-icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
          </div>
          <h4>暂无审批审计记录</h4>
          <p>批准或驳回任务后，操作会记录在这里。</p>
        </div>`;
      return;
    }
    list.innerHTML = rows.map((item) => {
      const action = String(item.action || '审批');
      const tone = /驳回|reject/i.test(action) ? 'is-reject' : (/批准|approve/i.test(action) ? 'is-approve' : '');
      const when = item.at ? new Date(item.at).toLocaleString() : '';
      return `
        <div class="audit-item ${tone}">
          <span class="audit-item-dot" aria-hidden="true"></span>
          <div class="audit-item-card">
            <div class="audit-item-main">
              <strong>${escapeHtml(action)}</strong>
              <span>${escapeHtml(item.detail || '')}</span>
            </div>
            <div class="audit-item-meta">
              <span>${escapeHtml(when)}</span>
              <span>${escapeHtml(item.role === 'admin' ? '管理员' : (item.role || '用户'))}</span>
            </div>
          </div>
        </div>`;
    }).join('');
  }



  let authzOptions = { users: [], groups: [], knowledge_bases: [], datasources: [] };
  let authzGroupsCache = [];
  let authzGrantsCache = [];
  let authzBound = false;
  let authzEditingGroupId = null;
  let authzSelectedMemberIds = new Set();

  async function authzApi(path = '', options = {}) {
    const response = await apiFetch('/api/authz' + path, options);
    if (response.status === 204) return null;
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = data.detail;
      let message = data.error || data.message || ('请求失败（HTTP ' + response.status + '）');
      if (typeof detail === 'string') message = detail;
      else if (Array.isArray(detail)) message = detail.map((x) => x.msg || x.detail || String(x)).join('；');
      throw new Error(message);
    }
    return data;
  }

  function authzItemLabel(item, kind) {
    if (!item || typeof item !== 'object') return '';
    if (kind === 'user') {
      const name = item.display_name || item.username || (item.id != null ? ('#' + item.id) : '');
      return item.username && item.display_name && item.display_name !== item.username
        ? `${name}（${item.username}）`
        : name;
    }
    return item.name || item.display_name || item.username || (item.id != null ? ('#' + item.id) : '');
  }

  function authzItemMeta(item, kind) {
    if (!item) return '';
    if (kind === 'user') return `ID ${item.id} · ${item.role === 'admin' ? '管理员' : '普通用户'}`;
    if (kind === 'group') return `ID ${item.id}`;
    return `ID ${item.id}`;
  }

  function closeAllAuthzPickers(exceptId = '') {
    ['authzGrantResourcePanel', 'authzGrantGranteePanel', 'authzLookupSubjectPanel'].forEach((id) => {
      if (exceptId && id === exceptId) return;
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    });
  }

  function renderSearchPickerList({
    listEl,
    items,
    keyword,
    selectedId,
    kind,
    onPick,
  }) {
    if (!listEl) return;
    const q = String(keyword || '').trim().toLowerCase();
    const filtered = (items || []).filter((item) => {
      if (!q) return true;
      const hay = `${authzItemLabel(item, kind)} ${item.username || ''} ${item.name || ''} ${item.id}`.toLowerCase();
      return hay.includes(q);
    });
    if (!filtered.length) {
      listEl.innerHTML = '<div class="search-picker__empty">无匹配项，请调整关键字</div>';
      return;
    }
    listEl.innerHTML = filtered.map((item) => {
      const active = String(item.id) === String(selectedId || '');
      return `
        <button type="button" class="search-picker__item ${active ? 'is-active' : ''}" data-id="${item.id}">
          <strong>${escapeHtml(authzItemLabel(item, kind))}</strong>
          <span>${escapeHtml(authzItemMeta(item, kind))}</span>
        </button>`;
    }).join('');
    listEl.querySelectorAll('[data-id]').forEach((btn) => {
      btn.addEventListener('click', () => onPick(Number(btn.getAttribute('data-id'))));
    });
  }

  function setPickerValue({ hiddenId, triggerId, item, kind, emptyText }) {
    const hidden = document.getElementById(hiddenId);
    const trigger = document.getElementById(triggerId);
    const valid = item && typeof item === 'object' && item.id != null;
    if (hidden) hidden.value = valid ? String(item.id) : '';
    if (trigger) {
      trigger.textContent = valid ? (authzItemLabel(item, kind) || emptyText) : emptyText;
      trigger.classList.toggle('is-empty', !valid);
    }
  }

  function syncAuthzGrantResourceTypeUi() {
    const rtype = document.getElementById('authzGrantResourceType')?.value || 'knowledge_base';
    const isCap = isAuthzCapabilityType(rtype);
    const pickGroup = document.getElementById('authzGrantResourcePickGroup');
    const picker = document.getElementById('authzResourcePicker');
    const hint = document.getElementById('authzGrantCapabilityHint');
    const hidden = document.getElementById('authzGrantResourceId');
    const trigger = document.getElementById('authzGrantResourceTrigger');
    if (pickGroup) pickGroup.classList.toggle('is-capability', isCap);
    if (picker) picker.hidden = isCap;
    if (hint) hint.hidden = !isCap;
    if (isCap) {
      if (hidden) hidden.value = '0';
      if (trigger) {
        trigger.textContent = authzResourceTypeLabel(rtype);
        trigger.classList.remove('is-empty');
      }
      closeAllAuthzPickers();
    } else if (hidden && hidden.value === '0') {
      hidden.value = '';
      if (trigger) {
        trigger.textContent = '搜索并选择资源';
        trigger.classList.add('is-empty');
      }
    }
  }

  function getAuthzResourceItems() {
    const rtype = document.getElementById('authzGrantResourceType')?.value || 'knowledge_base';
    return rtype === 'datasource' ? (authzOptions.datasources || []) : (authzOptions.knowledge_bases || []);
  }

  function getAuthzGranteeItems() {
    const gtype = document.getElementById('authzGrantGranteeType')?.value || 'user';
    return gtype === 'group' ? (authzOptions.groups || []) : (authzOptions.users || []);
  }

  function refreshAuthzResourcePicker(keyword = '') {
    const items = getAuthzResourceItems();
    const selectedId = document.getElementById('authzGrantResourceId')?.value || '';
    const selected = items.find((x) => String(x.id) === String(selectedId));
    const kind = 'resource';
    setPickerValue({
      hiddenId: 'authzGrantResourceId',
      triggerId: 'authzGrantResourceTrigger',
      item: selected,
      kind,
      emptyText: '点击搜索并选择资源',
    });
    renderSearchPickerList({
      listEl: document.getElementById('authzGrantResourceList'),
      items,
      keyword,
      selectedId,
      kind,
      onPick: (id) => {
        const item = items.find((x) => Number(x.id) === Number(id));
        setPickerValue({
          hiddenId: 'authzGrantResourceId',
          triggerId: 'authzGrantResourceTrigger',
          item,
          kind,
          emptyText: '点击搜索并选择资源',
        });
        closeAllAuthzPickers();
      },
    });
  }

  function refreshAuthzGranteePicker(keyword = '') {
    const gtype = document.getElementById('authzGrantGranteeType')?.value || 'user';
    const items = getAuthzGranteeItems();
    const selectedId = document.getElementById('authzGrantGranteeId')?.value || '';
    const selected = items.find((x) => String(x.id) === String(selectedId));
    const kind = gtype === 'group' ? 'group' : 'user';
    setPickerValue({
      hiddenId: 'authzGrantGranteeId',
      triggerId: 'authzGrantGranteeTrigger',
      item: selected,
      kind,
      emptyText: gtype === 'group' ? '点击搜索并选择用户组' : '点击搜索并选择用户',
    });
    renderSearchPickerList({
      listEl: document.getElementById('authzGrantGranteeList'),
      items,
      keyword,
      selectedId,
      kind,
      onPick: (id) => {
        const item = items.find((x) => Number(x.id) === Number(id));
        setPickerValue({
          hiddenId: 'authzGrantGranteeId',
          triggerId: 'authzGrantGranteeTrigger',
          item,
          kind,
          emptyText: gtype === 'group' ? '点击搜索并选择用户组' : '点击搜索并选择用户',
        });
        closeAllAuthzPickers();
      },
    });
  }

  function refreshAuthzGrantSelectors() {
    // Reset selected values when type changes.
    const resourceHidden = document.getElementById('authzGrantResourceId');
    const granteeHidden = document.getElementById('authzGrantGranteeId');
    if (resourceHidden) resourceHidden.value = '';
    if (granteeHidden) granteeHidden.value = '';
    const resourceSearch = document.getElementById('authzGrantResourceSearch');
    const granteeSearch = document.getElementById('authzGrantGranteeSearch');
    if (resourceSearch) resourceSearch.value = '';
    if (granteeSearch) granteeSearch.value = '';
    refreshAuthzResourcePicker('');
    refreshAuthzGranteePicker('');
    syncAuthzGrantResourceTypeUi();
  }

  async function loadAuthzOptions() {
    authzOptions = await authzApi('/options');
    refreshAuthzResourcePicker(document.getElementById('authzGrantResourceSearch')?.value || '');
    refreshAuthzGranteePicker(document.getElementById('authzGrantGranteeSearch')?.value || '');
  }

  function renderAuthzGroups(keyword = '') {
    const list = document.getElementById('authzGroupList');
    if (!list) return;
    const q = String(keyword || '').trim().toLowerCase();
    const rows = (authzGroupsCache || []).filter((g) => {
      if (!q) return true;
      return `${g.name || ''} ${g.description || ''}`.toLowerCase().includes(q);
    });
    if (!rows.length) {
      if (authzGroupsCache.length) {
        list.innerHTML = '<div class="doc-empty-hint">无匹配用户组</div>';
      } else {
        list.innerHTML = `
          <div class="authz-group-empty">
            <strong>还没有用户组</strong>
            <span>创建用户组并添加成员后，可在「资源授权」中一次性授权给整组。</span>
            <button type="button" class="btn-primary" id="authzCreateGroupEmptyBtn">新建用户组</button>
          </div>`;
        document.getElementById('authzCreateGroupEmptyBtn')?.addEventListener('click', createAuthzGroup);
      }
      return;
    }
    list.innerHTML = rows.map((g) => {
      const name = g.name || ('组 #' + g.id);
      const initial = Array.from(String(name))[0] || 'G';
      const desc = (g.description || '').trim() || '暂无描述';
      const count = Number(g.member_count || 0);
      return `
      <div class="authz-group-card" data-group-id="${g.id}">
        <div class="authz-group-card__top">
          <div class="authz-group-card__avatar" aria-hidden="true">${escapeHtml(initial)}</div>
          <div class="authz-group-card__body">
            <strong title="${escapeHtml(name)}">${escapeHtml(name)}</strong>
            <p title="${escapeHtml(desc)}">${escapeHtml(desc)}</p>
          </div>
        </div>
        <div class="authz-group-card__meta">
          <span class="authz-chip">${count} 名成员</span>
          <span class="authz-chip is-muted">ID ${g.id}</span>
        </div>
        <div class="authz-group-card__actions">
          <button type="button" class="btn-secondary" data-authz-edit-group="${g.id}">编辑</button>
          <button type="button" class="btn-secondary danger" data-authz-del-group="${g.id}">删除</button>
        </div>
      </div>`;
    }).join('');
  }

  async function loadAuthzGroups() {
    const list = document.getElementById('authzGroupList');
    if (!list) return;
    list.innerHTML = '<div class="doc-empty-hint">加载中...</div>';
    try {
      authzGroupsCache = await authzApi('/groups');
      renderAuthzGroups(document.getElementById('authzGroupSearchInput')?.value || '');
    } catch (error) {
      list.innerHTML = `<div class="doc-empty-hint">${escapeHtml(error.message || '加载失败')}</div>`;
    }
  }

  function renderAuthzGrants(keyword = '') {
    const list = document.getElementById('authzGrantList');
    if (!list) return;
    const q = String(keyword || '').trim().toLowerCase();
    const rows = (authzGrantsCache || []).filter((g) => {
      if (!q) return true;
      const hay = `${g.resource_type || ''} ${g.resource_name || ''} ${g.grantee_type || ''} ${g.grantee_name || ''}`.toLowerCase();
      return hay.includes(q);
    });
    if (!rows.length) {
      list.innerHTML = `<div class="doc-empty-hint">${authzGrantsCache.length ? '无匹配授权记录' : '暂无授权记录'}</div>`;
      return;
    }
    list.innerHTML = rows.map((g) => {
      const rlabel = authzResourceTypeLabel(g.resource_type);
      const glabel = g.grantee_type === 'group' ? '用户组' : '用户';
      const plabel = g.permission === 'manage' ? '管理' : '使用';
      return `
      <div class="authz-perm-row" data-grant-id="${g.id}">
        <div class="authz-perm-row__body">
          <div class="authz-perm-row__title">
            <span class="authz-perm-type">${escapeHtml(rlabel)}</span>
            <strong>${escapeHtml(g.resource_name || '')}</strong>
          </div>
          <div class="authz-perm-row__meta">
            <span>授权给 ${escapeHtml(glabel)}「${escapeHtml(g.grantee_name || '')}」</span>
            <span class="authz-chip">${escapeHtml(plabel)}</span>
          </div>
        </div>
        <div class="authz-perm-row__actions">
          <button type="button" class="btn-secondary danger" data-authz-del-grant="${g.id}">撤销</button>
        </div>
      </div>`;
    }).join('');
  }

  async function loadAuthzGrants() {
    const list = document.getElementById('authzGrantList');
    if (!list) return;
    list.innerHTML = '<div class="doc-empty-hint">加载中...</div>';
    try {
      authzGrantsCache = await authzApi('/grants');
      renderAuthzGrants(document.getElementById('authzGrantSearchInput')?.value || '');
    } catch (error) {
      list.innerHTML = `<div class="doc-empty-hint">${escapeHtml(error.message || '加载失败')}</div>`;
    }
  }

  function updateAuthzMemberHint() {
    const hint = document.getElementById('authzGroupMemberHint');
    if (hint) hint.textContent = `已选 ${authzSelectedMemberIds.size} 人`;
  }

  function renderAuthzMemberChecklist(keyword = '') {
    const list = document.getElementById('authzGroupMemberList');
    if (!list) return;
    const q = String(keyword || '').trim().toLowerCase();
    const users = (authzOptions.users || []).filter((u) => {
      if (!q) return true;
      const hay = `${u.display_name || ''} ${u.username || ''} ${u.id}`.toLowerCase();
      return hay.includes(q);
    });
    if (!users.length) {
      list.innerHTML = '<div class="search-picker__empty">无匹配用户</div>';
      updateAuthzMemberHint();
      return;
    }
    list.innerHTML = users.map((u) => {
      const checked = authzSelectedMemberIds.has(Number(u.id)) ? 'checked' : '';
      return `
        <label class="member-check-item">
          <input type="checkbox" data-member-id="${u.id}" ${checked}>
          <span class="member-check-meta">
            <strong>${escapeHtml(u.display_name || u.username || ('#' + u.id))}</strong>
            <span>${escapeHtml(u.username || '')} · ${u.role === 'admin' ? '管理员' : '普通用户'}</span>
          </span>
        </label>`;
    }).join('');
    list.querySelectorAll('input[data-member-id]').forEach((input) => {
      input.addEventListener('change', () => {
        const id = Number(input.getAttribute('data-member-id'));
        if (input.checked) authzSelectedMemberIds.add(id);
        else authzSelectedMemberIds.delete(id);
        updateAuthzMemberHint();
      });
    });
    updateAuthzMemberHint();
  }

  function openAuthzGroupModal(group = null) {
    authzEditingGroupId = group?.id || null;
    document.getElementById('authzGroupModalTitle').textContent = group ? '编辑用户组' : '新建用户组';
    document.getElementById('editingAuthzGroupId').value = group?.id || '';
    document.getElementById('authzGroupName').value = group?.name || '';
    document.getElementById('authzGroupDesc').value = group?.description || '';
    document.getElementById('authzGroupMemberSearch').value = '';
    const err = document.getElementById('authzGroupModalError');
    if (err) { err.hidden = true; err.textContent = ''; }
    authzSelectedMemberIds = new Set((group?.member_ids || []).map((x) => Number(x)));
    renderAuthzMemberChecklist('');
    document.getElementById('authzGroupModal')?.classList.add('open');
    window.setTimeout(() => document.getElementById('authzGroupName')?.focus(), 40);
  }

  function closeAuthzGroupModal() {
    document.getElementById('authzGroupModal')?.classList.remove('open');
    authzEditingGroupId = null;
  }

  async function createAuthzGroup() {
    await loadAuthzOptions();
    openAuthzGroupModal(null);
  }

  async function editAuthzGroup(groupId) {
    await loadAuthzOptions();
    const group = (authzGroupsCache || []).find((g) => Number(g.id) === Number(groupId))
      || (await authzApi('/groups')).find((g) => Number(g.id) === Number(groupId));
    if (!group) {
      showAppToast('用户组不存在', 'warn');
      return;
    }
    openAuthzGroupModal(group);
  }

  async function saveAuthzGroupModal() {
    const name = document.getElementById('authzGroupName')?.value.trim() || '';
    const description = document.getElementById('authzGroupDesc')?.value.trim() || '';
    const err = document.getElementById('authzGroupModalError');
    const btn = document.getElementById('saveAuthzGroupBtn');
    if (!name) {
      if (err) { err.hidden = false; err.textContent = '请填写组名'; }
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }
    try {
      let groupId = authzEditingGroupId;
      if (groupId) {
        await authzApi('/groups/' + groupId, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, description }),
        });
      } else {
        const created = await authzApi('/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, description }),
        });
        groupId = created.id;
      }
      await authzApi('/groups/' + groupId + '/members', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_ids: [...authzSelectedMemberIds] }),
      });
      closeAuthzGroupModal();
      showAppToast('用户组已保存', 'ok');
      await loadAuthzOptions();
      await loadAuthzGroups();
    } catch (error) {
      if (err) {
        err.hidden = false;
        err.textContent = error.message || '保存失败';
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '保存'; }
    }
  }

  async function deleteAuthzGroup(groupId) {
    if (!window.confirm('确定删除该用户组？相关组授权也会一并删除。')) return;
    try {
      await authzApi('/groups/' + groupId, { method: 'DELETE' });
      showAppToast('用户组已删除', 'ok');
      await loadAuthzOptions();
      await loadAuthzGroups();
      await loadAuthzGrants();
    } catch (error) {
      showAppToast(error.message || '删除失败', 'error');
    }
  }

  async function submitAuthzGrant() {
    const resource_type = document.getElementById('authzGrantResourceType')?.value;
    const isCap = isAuthzCapabilityType(resource_type);
    const resource_id = isCap ? 0 : Number(document.getElementById('authzGrantResourceId')?.value || 0);
    const grantee_type = document.getElementById('authzGrantGranteeType')?.value;
    const grantee_id = Number(document.getElementById('authzGrantGranteeId')?.value || 0);
    if (!resource_type || !grantee_type || !grantee_id || (!isCap && !resource_id)) {
      showAppToast(isCap ? '请完整选择能力与授权对象' : '请完整选择资源与授权对象', 'warn');
      return;
    }
    try {
      await authzApi('/grants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          resource_type,
          resource_id,
          grantee_type,
          grantee_id,
          permission: isCap ? 'manage' : 'use',
        }),
      });
      showAppToast('授权成功', 'ok');
      const resourceHidden = document.getElementById('authzGrantResourceId');
      const granteeHidden = document.getElementById('authzGrantGranteeId');
      if (!isCap && resourceHidden) resourceHidden.value = '';
      if (granteeHidden) granteeHidden.value = '';
      syncAuthzGrantResourceTypeUi();
      if (!isCap) refreshAuthzResourcePicker(document.getElementById('authzGrantResourceSearch')?.value || '');
      refreshAuthzGranteePicker(document.getElementById('authzGrantGranteeSearch')?.value || '');
      await loadAuthzGrants();
    } catch (error) {
      showAppToast(error.message || '授权失败', 'error');
    }
  }

  async function deleteAuthzGrant(grantId) {
    if (!window.confirm('确认撤销该授权？')) return false;
    try {
      await authzApi('/grants/' + grantId, { method: 'DELETE' });
      showAppToast('已撤销', 'ok');
      await loadAuthzGrants();
      return true;
    } catch (error) {
      showAppToast(error.message || '撤销失败', 'error');
      return false;
    }
  }


  function getAuthzLookupSubjectItems() {
    const stype = document.getElementById('authzLookupSubjectType')?.value || 'user';
    return stype === 'group' ? (authzOptions.groups || []) : (authzOptions.users || []);
  }

  function refreshAuthzLookupSubjectPicker(keyword = '') {
    const stype = document.getElementById('authzLookupSubjectType')?.value || 'user';
    const items = getAuthzLookupSubjectItems();
    const selectedId = document.getElementById('authzLookupSubjectId')?.value || '';
    const selected = items.find((x) => String(x.id) === String(selectedId));
    const kind = stype === 'group' ? 'group' : 'user';
    setPickerValue({
      hiddenId: 'authzLookupSubjectId',
      triggerId: 'authzLookupSubjectTrigger',
      item: selected,
      kind,
      emptyText: stype === 'group' ? '搜索并选择用户组' : '搜索并选择用户',
    });
    renderSearchPickerList({
      listEl: document.getElementById('authzLookupSubjectList'),
      items,
      keyword,
      selectedId,
      kind,
      onPick: (id) => {
        const item = items.find((x) => Number(x.id) === Number(id));
        setPickerValue({
          hiddenId: 'authzLookupSubjectId',
          triggerId: 'authzLookupSubjectTrigger',
          item,
          kind,
          emptyText: stype === 'group' ? '搜索并选择用户组' : '搜索并选择用户',
        });
        closeAllAuthzPickers();
      },
    });
  }

  function resetAuthzLookupResult(message = '请选择用户或用户组后点击「查询权限」。') {
    const box = document.getElementById('authzLookupResult');
    if (box) box.innerHTML = `<div class="doc-empty-hint">${escapeHtml(message)}</div>`;
  }

  function clearAuthzLookupForm() {
    const hidden = document.getElementById('authzLookupSubjectId');
    if (hidden) hidden.value = '';
    const search = document.getElementById('authzLookupSubjectSearch');
    if (search) search.value = '';
    refreshAuthzLookupSubjectPicker('');
    resetAuthzLookupResult();
  }

  function renderAuthzLookupResult(payload) {
    const box = document.getElementById('authzLookupResult');
    if (!box) return;
    const subject = payload?.subject || {};
    const items = Array.isArray(payload?.items) ? payload.items : [];
    const groups = Array.isArray(payload?.groups) ? payload.groups : [];
    const isUser = subject.type === 'user';
    const typeLabel = isUser ? '用户' : '用户组';
    const name = subject.name || ('#' + (subject.id || ''));
    const chips = [
      `<span class="authz-chip">${escapeHtml(typeLabel)}</span>`,
      `<span class="authz-chip is-muted">共 ${items.length} 项</span>`,
    ];
    if (isUser && subject.username) {
      chips.push(`<span class="authz-chip is-muted">@${escapeHtml(subject.username)}</span>`);
    }
    if (subject.is_admin) {
      chips.push('<span class="authz-chip is-admin">管理员</span>');
    }
    if (!isUser && subject.member_count != null) {
      chips.push(`<span class="authz-chip is-muted">${Number(subject.member_count)} 名成员</span>`);
    }
    if (isUser && groups.length) {
      chips.push(`<span class="authz-chip is-muted">所属组 ${groups.length}</span>`);
    }

    const note = payload?.note
      ? `<div class="authz-lookup-note">${escapeHtml(payload.note)}</div>`
      : '';

    let listHtml;
    if (!items.length) {
      listHtml = '<div class="doc-empty-hint">未查询到权限记录</div>';
    } else {
      listHtml = items.map((item) => {
        const rlabel = authzResourceTypeLabel(item.resource_type);
        const plabel = item.permission === 'manage' ? '管理' : '使用';
        const source = item.source || 'direct';
        const sourceClass = source === 'owner' ? 'is-owner' : (source === 'group' ? 'is-group' : 'is-direct');
        const sourceLabel = item.source_label || source;
        const revokeBtn = item.grant_id
          ? `<button type="button" class="btn-secondary danger" data-authz-del-grant="${item.grant_id}">撤销</button>`
          : '';
        return `
          <div class="authz-perm-row" data-grant-id="${item.grant_id || ''}">
            <div class="authz-perm-row__body">
              <div class="authz-perm-row__title">
                <span class="authz-perm-type">${escapeHtml(rlabel)}</span>
                <strong>${escapeHtml(item.resource_name || '')}</strong>
              </div>
              <div class="authz-perm-row__meta">
                <span class="authz-chip">${escapeHtml(plabel)}</span>
                <span class="authz-source ${sourceClass}">${escapeHtml(sourceLabel)}</span>
              </div>
            </div>
            <div class="authz-perm-row__actions">${revokeBtn}</div>
          </div>`;
      }).join('');
      listHtml = `<div class="authz-perm-list">${listHtml}</div>`;
    }

    box.innerHTML = `
      <div class="authz-lookup-summary">
        <strong>${escapeHtml(name)}</strong>
        ${chips.join('')}
      </div>
      ${note}
      ${listHtml}`;
  }

  async function queryAuthzPermissions() {
    const subject_type = document.getElementById('authzLookupSubjectType')?.value || 'user';
    const subject_id = Number(document.getElementById('authzLookupSubjectId')?.value || 0);
    const btn = document.getElementById('authzLookupSubmitBtn');
    if (!subject_id) {
      showAppToast('请先选择用户或用户组', 'warn');
      return;
    }
    const box = document.getElementById('authzLookupResult');
    if (box) box.innerHTML = '<div class="doc-empty-hint">查询中...</div>';
    if (btn) { btn.disabled = true; btn.textContent = '查询中...'; }
    try {
      const qs = new URLSearchParams({
        subject_type,
        subject_id: String(subject_id),
      });
      const payload = await authzApi('/permissions?' + qs.toString());
      renderAuthzLookupResult(payload);
    } catch (error) {
      resetAuthzLookupResult(error.message || '查询失败');
      showAppToast(error.message || '查询失败', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '查询权限'; }
    }
  }

  function bindAuthzPanelEvents() {
    if (authzBound) return;
    authzBound = true;
    document.querySelectorAll('[data-authz-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.authzTab;
        document.querySelectorAll('[data-authz-tab]').forEach((el) => el.classList.toggle('active', el === btn));
        const groupsTab = document.getElementById('authz-tab-groups');
        const grantsTab = document.getElementById('authz-tab-grants');
        const lookupTab = document.getElementById('authz-tab-lookup');
        if (groupsTab) { groupsTab.hidden = tab !== 'groups'; groupsTab.classList.toggle('active', tab === 'groups'); }
        if (grantsTab) { grantsTab.hidden = tab !== 'grants'; grantsTab.classList.toggle('active', tab === 'grants'); }
        if (lookupTab) { lookupTab.hidden = tab !== 'lookup'; lookupTab.classList.toggle('active', tab === 'lookup'); }
        if (tab === 'groups') loadAuthzGroups();
        if (tab === 'grants') { loadAuthzOptions(); }
        if (tab === 'lookup') {
          loadAuthzOptions().then(() => {
            refreshAuthzLookupSubjectPicker(document.getElementById('authzLookupSubjectSearch')?.value || '');
            return loadAuthzGrants();
          });
        }
      });
    });

    document.getElementById('authzCreateGroupBtn')?.addEventListener('click', createAuthzGroup);
    document.getElementById('authzRefreshGroupsBtn')?.addEventListener('click', loadAuthzGroups);
    document.getElementById('authzRefreshGrantsBtn')?.addEventListener('click', () => loadAuthzOptions().then(loadAuthzGrants));
    document.getElementById('authzGrantSubmitBtn')?.addEventListener('click', submitAuthzGrant);
    document.getElementById('authzGrantResourceType')?.addEventListener('change', () => {
      syncAuthzGrantResourceTypeUi();
      if (!isAuthzCapabilityType(document.getElementById('authzGrantResourceType')?.value)) {
        refreshAuthzGrantSelectors();
      }
    });
    document.getElementById('authzGrantGranteeType')?.addEventListener('change', () => {
      const granteeHidden = document.getElementById('authzGrantGranteeId');
      if (granteeHidden) granteeHidden.value = '';
      const granteeSearch = document.getElementById('authzGrantGranteeSearch');
      if (granteeSearch) granteeSearch.value = '';
      refreshAuthzGranteePicker('');
    });

    document.getElementById('authzGrantResourceTrigger')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const panel = document.getElementById('authzGrantResourcePanel');
      const open = panel && !panel.hidden;
      closeAllAuthzPickers();
      if (panel) panel.hidden = open;
      if (!open) {
        refreshAuthzResourcePicker(document.getElementById('authzGrantResourceSearch')?.value || '');
        document.getElementById('authzGrantResourceSearch')?.focus();
      }
    });
    document.getElementById('authzGrantGranteeTrigger')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const panel = document.getElementById('authzGrantGranteePanel');
      const open = panel && !panel.hidden;
      closeAllAuthzPickers();
      if (panel) panel.hidden = open;
      if (!open) {
        refreshAuthzGranteePicker(document.getElementById('authzGrantGranteeSearch')?.value || '');
        document.getElementById('authzGrantGranteeSearch')?.focus();
      }
    });
    document.getElementById('authzGrantResourceSearch')?.addEventListener('input', (e) => {
      refreshAuthzResourcePicker(e.target.value || '');
    });
    document.getElementById('authzGrantGranteeSearch')?.addEventListener('input', (e) => {
      refreshAuthzGranteePicker(e.target.value || '');
    });
    document.getElementById('authzGrantResourcePanel')?.addEventListener('click', (e) => e.stopPropagation());
    document.getElementById('authzGrantGranteePanel')?.addEventListener('click', (e) => e.stopPropagation());
    document.addEventListener('click', () => closeAllAuthzPickers());

    document.getElementById('authzGroupSearchInput')?.addEventListener('input', (e) => {
      renderAuthzGroups(e.target.value || '');
    });
    document.getElementById('authzGrantSearchInput')?.addEventListener('input', (e) => {
      renderAuthzGrants(e.target.value || '');
    });

    document.getElementById('authzGroupList')?.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      const editId = t.getAttribute('data-authz-edit-group');
      const did = t.getAttribute('data-authz-del-group');
      if (editId) editAuthzGroup(editId);
      if (did) deleteAuthzGroup(did);
    });
    document.getElementById('authzGrantList')?.addEventListener('click', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      const gid = t.getAttribute('data-authz-del-grant');
      if (gid) deleteAuthzGrant(gid);
    });
    document.getElementById('authzLookupResult')?.addEventListener('click', async (e) => {
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      const gid = t.getAttribute('data-authz-del-grant');
      if (!gid) return;
      const ok = await deleteAuthzGrant(gid);
      if (ok) await queryAuthzPermissions();
    });

    document.getElementById('authzLookupSubjectType')?.addEventListener('change', () => {
      const hidden = document.getElementById('authzLookupSubjectId');
      if (hidden) hidden.value = '';
      const search = document.getElementById('authzLookupSubjectSearch');
      if (search) search.value = '';
      refreshAuthzLookupSubjectPicker('');
      resetAuthzLookupResult();
    });
    document.getElementById('authzLookupSubjectTrigger')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const panel = document.getElementById('authzLookupSubjectPanel');
      const open = panel && !panel.hidden;
      closeAllAuthzPickers();
      if (panel) panel.hidden = open;
      if (!open) {
        refreshAuthzLookupSubjectPicker(document.getElementById('authzLookupSubjectSearch')?.value || '');
        document.getElementById('authzLookupSubjectSearch')?.focus();
      }
    });
    document.getElementById('authzLookupSubjectSearch')?.addEventListener('input', (e) => {
      refreshAuthzLookupSubjectPicker(e.target.value || '');
    });
    document.getElementById('authzLookupSubjectPanel')?.addEventListener('click', (e) => e.stopPropagation());
    document.getElementById('authzLookupSubmitBtn')?.addEventListener('click', queryAuthzPermissions);
    document.getElementById('authzLookupResetBtn')?.addEventListener('click', clearAuthzLookupForm);

    document.getElementById('closeAuthzGroupModal')?.addEventListener('click', closeAuthzGroupModal);
    document.getElementById('cancelAuthzGroupModal')?.addEventListener('click', closeAuthzGroupModal);
    document.getElementById('saveAuthzGroupBtn')?.addEventListener('click', saveAuthzGroupModal);
    document.getElementById('authzGroupMemberSearch')?.addEventListener('input', (e) => {
      renderAuthzMemberChecklist(e.target.value || '');
    });
    document.getElementById('authzGroupModal')?.addEventListener('click', (event) => {
      if (event.target === event.currentTarget) closeAuthzGroupModal();
    });
  }

  function initAuthzPanel() {
    if (!isPlatformAdmin()) {
      showAppToast('仅管理员可进入授权管理', 'warn');
      switchToPanel('permission');
      return;
    }
    bindAuthzPanelEvents();
    const activeTab = document.querySelector('#panel-authz [data-authz-tab].active')?.dataset.authzTab || 'groups';
    loadAuthzOptions().then(() => {
      if (activeTab === 'grants') return;
      if (activeTab === 'lookup') {
        refreshAuthzLookupSubjectPicker(document.getElementById('authzLookupSubjectSearch')?.value || '');
        return loadAuthzGrants();
      }
      return loadAuthzGroups();
    }).catch((error) => showAppToast(error.message || '加载授权数据失败', 'error'));
  }

  function initPermissionPanel() {
    syncPlatformRoleUi();
    const activeTab = document.querySelector('#panel-permission .perm-tab.active')?.dataset.permTab || 'approval';
    if (activeTab === 'approval') loadApprovalList();
    if (activeTab === 'market') loadMarketApprovalList();
    if (activeTab === 'users') initUsersPanel();
    if (activeTab === 'audit') renderApprovalAuditList();
  }

  function openPermissionUsersTab() {
    switchToPanel('permission');
    const btn = document.querySelector('#panel-permission [data-perm-tab="users"]');
    if (btn instanceof HTMLElement) btn.click();
    else initUsersPanel();
  }

  function refreshAccountProfileCard() {
    const usernameEl = document.getElementById('accountUsername');
    const roleEl = document.getElementById('accountUserRole');
    const username = currentAuthUser?.username || currentAuthUser?.display_name || '-';
    const roleRaw = (currentAuthUser?.role || '').toString().trim().toLowerCase();
    const roleLabel = roleRaw === 'admin' ? '管理员' : (roleRaw ? '普通用户' : '-');
    if (usernameEl) usernameEl.textContent = username;
    if (roleEl) roleEl.textContent = roleLabel;
  }

  async function submitAccountPasswordChange() {
    const currentPassword = document.getElementById('accountPasswordCurrent')?.value || '';
    const newPassword = document.getElementById('accountPasswordNew')?.value || '';
    const confirm = document.getElementById('accountPasswordConfirm')?.value || '';
    const err = document.getElementById('accountPasswordError');
    const btn = document.getElementById('accountPasswordSubmitBtn');
    if (!currentPassword || !newPassword) {
      if (err) { err.hidden = false; err.textContent = '请填写当前密码和新密码'; }
      return;
    }
    if (newPassword.length < 6) {
      if (err) { err.hidden = false; err.textContent = '新密码至少 6 位'; }
      return;
    }
    if (newPassword !== confirm) {
      if (err) { err.hidden = false; err.textContent = '两次输入的新密码不一致'; }
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '提交中...'; }
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(),
        },
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(formatAuthError(data.detail, data.error || '修改密码失败'));
      }
      const me = await refreshAuthUser();
      currentAuthUser = me || data.user || currentAuthUser;
      if (currentAuthUser) currentAuthUser.must_change_password = false;
      ['accountPasswordCurrent', 'accountPasswordNew', 'accountPasswordConfirm'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
      if (err) { err.hidden = true; err.textContent = ''; }
      refreshAccountProfileCard();
      syncPlatformRoleUi();
      showAppToast('密码已更新', 'ok');
    } catch (error) {
      if (err) {
        err.hidden = false;
        err.textContent = error.message || '修改密码失败';
      }
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '修改密码'; }
    }
  }

  function initUsersPanel() {
    syncPlatformRoleUi();
    refreshAccountProfileCard();
    const adminSection = document.getElementById('usersAdminSection');
    if (adminSection) adminSection.hidden = !isPlatformAdmin();
    if (isPlatformAdmin()) loadUserManageList();
  }

  // ===== Pipelines (A/B → C → D) =====
  let pipelines = [];
  let pipelineDraftSteps = [];
  const pipelineModal = document.getElementById('pipelineModal');

  async function pipelineApi(path = '', options = {}) {
    const response = await apiFetch('/api/pipelines' + path, options);
    if (response.status === 204) return null;
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = data.detail;
      let message = data.error || data.message || ('请求失败（HTTP ' + response.status + '）');
      if (typeof detail === 'string') message = detail;
      else if (Array.isArray(detail)) message = detail.map((item) => item.msg || JSON.stringify(item)).join('; ');
      throw new Error(message);
    }
    return data;
  }

  function dsOptionsHtml(selectedId, options = {}) {
    const { writableOnly = false } = options;
    const selected = selectedId == null ? '' : String(selectedId);
    return '<option value="">选择数据源</option>' + dataSources.map((ds) => {
      const queryOnly = isDsQueryOnly(ds);
      const disabled = writableOnly && queryOnly ? ' disabled' : '';
      const label = `${escapeHtml(ds.name)} (${escapeHtml(ds.type)}${queryOnly ? ' · 仅查询' : ' · 可写入'})`;
      return `<option value="${ds.id}"${String(ds.id) === selected ? ' selected' : ''}${disabled}>${label}</option>`;
    }).join('');
  }

  function renderPipelineStepEditors() {
    const host = document.getElementById('pipelineStepsHost');
    if (!host) return;
    if (!pipelineDraftSteps.length) {
      host.innerHTML = '<div class="doc-empty-hint">暂无步骤，请添加 transfer（跨库搬运）或 execute（库内 SQL）。</div>';
      return;
    }
    host.innerHTML = pipelineDraftSteps.map((step, index) => {
      const isTransfer = (step.step_type || 'execute') === 'transfer';
      const isQuery = step.step_type === 'query';
      const writeTargetOptions = dsOptionsHtml(
        isTransfer ? step.target_datasource_id : step.datasource_id,
        { writableOnly: !isQuery }
      );
      return `
        <div class="pipeline-step-card" data-step-index="${index}">
          <div class="kb-config-row">
            <div class="kb-config-field">
              <label class="form-label">步骤名称</label>
              <input class="form-input" data-step-field="name" value="${escapeHtml(step.name || '')}">
            </div>
            <div class="kb-config-field">
              <label class="form-label">类型</label>
              <select class="form-select" data-step-field="step_type">
                <option value="transfer"${isTransfer ? ' selected' : ''}>transfer 跨库抽取装载</option>
                <option value="execute"${!isTransfer && !isQuery ? ' selected' : ''}>execute 库内执行</option>
                <option value="query"${isQuery ? ' selected' : ''}>query 只读查询</option>
              </select>
            </div>
          </div>
          <div class="kb-config-row">
            <div class="kb-config-field">
              <label class="form-label">${isTransfer ? '源数据源' : '数据源'}</label>
              <select class="form-select" data-step-field="datasource_id">${isTransfer || isQuery ? dsOptionsHtml(step.datasource_id) : writeTargetOptions}</select>
            </div>
            <div class="kb-config-field" style="${isTransfer ? '' : 'display:none'}">
              <label class="form-label">目标数据源</label>
              <select class="form-select" data-step-field="target_datasource_id">${dsOptionsHtml(step.target_datasource_id, { writableOnly: true })}</select>
            </div>
          </div>
          <div class="kb-config-row" style="${isTransfer ? '' : 'display:none'}">
            <div class="kb-config-field">
              <label class="form-label">同步引擎</label>
              <select class="form-select" data-step-field="sync_engine">
                <option value="sqoop"${(step.sync_engine || 'sqoop') === 'sqoop' ? ' selected' : ''}>Sqoop（默认）</option>
                <option value="mysql"${step.sync_engine === 'mysql' ? ' selected' : ''}>MySQL / 应用内</option>
                <option value="datax"${step.sync_engine === 'datax' ? ' selected' : ''}>DataX</option>
              </select>
            </div>
            <div class="kb-config-field">
              <label class="form-label">目标表</label>
              <input class="form-input" data-step-field="target_table" value="${escapeHtml(step.target_table || '')}" placeholder="stg_from_a">
            </div>
          </div>
          <div class="kb-config-row" style="${isTransfer ? '' : 'display:none'}">
            <div class="kb-config-field">
              <label class="form-label">写入模式</label>
              <select class="form-select" data-step-field="write_mode">
                <option value="append"${step.write_mode === 'append' ? ' selected' : ''}>append 追加</option>
                <option value="replace"${step.write_mode !== 'append' ? ' selected' : ''}>replace 覆盖</option>
              </select>
            </div>
            <div class="kb-config-field">
              <label class="form-label">说明</label>
              <div class="form-help" style="margin:8px 0 0">未安装 Sqoop/DataX 时会自动回退到应用内 MySQL 同步，并在执行日志中提示。</div>
            </div>
          </div>
          <label class="form-label">SQL</label>
          <textarea class="form-textarea" data-step-field="sql_text" rows="3" placeholder="SELECT ...">${escapeHtml(step.sql_text || '')}</textarea>
          <div style="margin-top:8px;text-align:right">
            <button class="btn-danger" type="button" data-remove-step="${index}">删除步骤</button>
          </div>
        </div>`;
    }).join('');
  }

  function readPipelineDraftStepsFromDom() {
    const host = document.getElementById('pipelineStepsHost');
    if (!host) return pipelineDraftSteps;
    const cards = [...host.querySelectorAll('.pipeline-step-card')];
    return cards.map((card, index) => {
      const get = (name) => card.querySelector(`[data-step-field="${name}"]`);
      const num = (value) => {
        const n = Number(value);
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      return {
        name: get('name')?.value.trim() || `步骤${index + 1}`,
        step_type: get('step_type')?.value || 'execute',
        datasource_id: num(get('datasource_id')?.value),
        target_datasource_id: num(get('target_datasource_id')?.value),
        target_table: get('target_table')?.value.trim() || '',
        write_mode: get('write_mode')?.value || 'append',
        sync_engine: get('sync_engine')?.value || 'sqoop',
        sql_text: get('sql_text')?.value || '',
        enabled: true,
        position: index,
      };
    });
  }

  function inferPipelineKind(pipeline) {
    const steps = pipeline?.steps || [];
    if (!steps.length) return 'pipeline';
    const types = new Set(steps.map((s) => (s.step_type || 'execute').toLowerCase()));
    if (types.size === 1 && types.has('transfer')) return 'sync';
    if (types.size === 1 && (types.has('execute') || types.has('query'))) return 'process';
    return 'pipeline';
  }

  function pipelineKindMeta(kind) {
    if (kind === 'sync') return { label: '数据同步', className: 'is-sync' };
    if (kind === 'process') return { label: '数据处理', className: 'is-process' };
    return { label: '综合流水线', className: 'is-pipeline' };
  }

  function updateDpStats() {
    const row = document.getElementById('dpStatRow');
    if (!row) return;
    const scheduled = pipelines.filter((p) => p.schedule_cron || p.schedule_exec_date || p.schedule_enabled).length;
    const success = pipelines.filter((p) => p.last_run_status === 'success').length;
    row.innerHTML = `
      <span>任务 <strong>${pipelines.length}</strong></span>
      <span>已调度 <strong>${scheduled}</strong></span>
      <span>最近成功 <strong>${success}</strong></span>`;
  }

  function openPipelineModal(pipeline = null, preset = null) {
    document.getElementById('pipelineEditId').value = pipeline?.id || '';
    const titleMap = {
      sync: pipeline ? '编辑数据同步' : '新建数据同步',
      process: pipeline ? '编辑数据处理' : '新建数据处理',
    };
    const kind = preset || (pipeline ? inferPipelineKind(pipeline) : 'pipeline');
    document.getElementById('pipelineModalTitle').textContent =
      titleMap[kind] || (pipeline ? '编辑流水线任务' : '新建流水线任务');
    const subtitle = document.getElementById('pipelineModalSubtitle');
    if (subtitle) {
      subtitle.textContent = kind === 'sync'
        ? '配置源表、目标表、同步引擎（默认 Sqoop）与写入方式'
        : kind === 'process'
          ? '配置库内加工 SQL'
          : '编排同步、加工与多步骤任务';
    }
    document.getElementById('pipelineName').value = pipeline?.name || '';
    document.getElementById('pipelineDesc').value = pipeline?.description || '';
    const cronEl = document.getElementById('pipelineScheduleCron');
    const dateEl = document.getElementById('pipelineExecDate');
    const enabledEl = document.getElementById('pipelineScheduleEnabled');
    if (cronEl) cronEl.value = pipeline?.schedule_cron || '';
    if (dateEl) dateEl.value = pipeline?.schedule_exec_date || '';
    if (enabledEl) enabledEl.checked = Boolean(pipeline?.schedule_enabled);

    if (pipeline?.steps?.length) {
      pipelineDraftSteps = pipeline.steps.map((step, index) => ({
        name: step.name || `步骤${index + 1}`,
        step_type: step.step_type || 'execute',
        datasource_id: step.datasource_id,
        target_datasource_id: step.target_datasource_id,
        target_table: step.target_table || '',
        write_mode: step.write_mode || 'append',
        sync_engine: step.sync_engine || (step.step_type === 'transfer' ? 'sqoop' : 'sqoop'),
        sql_text: step.sql_text || '',
        enabled: step.enabled !== false,
        position: index,
      }));
    } else if (preset === 'sync') {
      pipelineDraftSteps = [{
        name: '数据同步',
        step_type: 'transfer',
        datasource_id: null,
        target_datasource_id: null,
        target_table: '',
        write_mode: 'append',
        sync_engine: 'sqoop',
        sql_text: 'SELECT * FROM source_table WHERE 1=1',
        enabled: true,
        position: 0,
      }];
    } else if (preset === 'process') {
      pipelineDraftSteps = [{
        name: '数据处理',
        step_type: 'execute',
        datasource_id: null,
        target_datasource_id: null,
        target_table: '',
        write_mode: 'append',
        sync_engine: 'sqoop',
        sql_text: '-- 加工 SQL，可用 {exec_date}\n',
        enabled: true,
        position: 0,
      }];
    } else {
      pipelineDraftSteps = [{
        name: '1. A库抽取到C',
        step_type: 'transfer',
        datasource_id: null,
        target_datasource_id: null,
        target_table: 'stg_from_a',
        write_mode: 'replace',
        sync_engine: 'sqoop',
        sql_text: 'SELECT * FROM source_table LIMIT 1000',
        enabled: true,
        position: 0,
      }];
    }
    renderPipelineStepEditors();
    pipelineModal?.classList.add('open');
  }

  function closePipelineModal() {
    pipelineModal?.classList.remove('open');
  }

  async function loadPipelines() {
    try {
      pipelines = await pipelineApi('');
      renderPipelineList();
      updateDpStats();
    } catch (error) {
      const list = document.getElementById('taskList');
      if (list) list.innerHTML = `<div class="doc-empty-hint error-text">${escapeHtml(error.message)}</div>`;
    }
  }

  function renderPipelineList() {
    const list = document.getElementById('taskList');
    if (!list) return;
    const search = (document.getElementById('taskSearchInput')?.value || '').trim().toLowerCase();
    const typeFilter = document.getElementById('taskTypeFilter')?.value || '';
    const scheduleFilter = document.getElementById('taskScheduleFilter')?.value || '';
    const rows = pipelines.filter((p) => {
      const kind = inferPipelineKind(p);
      const text = `${p.name || ''} ${p.description || ''}`.toLowerCase();
      const hitSearch = !search || text.includes(search);
      const hitType = !typeFilter || kind === typeFilter;
      const hasSchedule = Boolean(p.schedule_cron || p.schedule_exec_date || p.schedule_enabled);
      const hitSchedule = !scheduleFilter
        || (scheduleFilter === 'scheduled' && hasSchedule)
        || (scheduleFilter === 'enabled' && p.schedule_enabled);
      return hitSearch && hitType && hitSchedule;
    });
    if (!rows.length) {
      list.innerHTML = `
        <div class="dp-empty">
          <h4>还没有流水线任务</h4>
          <p>可用上方快捷入口创建「数据同步」「数据处理」或空白/模板流水线。</p>
        </div>`;
      return;
    }
    list.innerHTML = rows.map((p) => {
      const kind = inferPipelineKind(p);
      const meta = pipelineKindMeta(kind);
      const lifecycle = pipelineStatusMeta(p.status);
      const status = p.last_run_status || 'idle';
      const statusClass = status === 'success' ? 'ok' : status === 'failed' ? 'error' : status === 'running' ? 'running' : 'idle';
      const statusText = status === 'success' ? '最近成功' : status === 'failed' ? '最近失败' : status === 'running' ? '运行中' : '未运行';
      const steps = p.steps || [];
      const stepChips = steps.slice(0, 4).map((s) =>
        `<span class="dp-step-chip">${escapeHtml((s.step_type || 'step') + ' · ' + (s.name || '步骤'))}</span>`
      ).join('') + (steps.length > 4 ? `<span class="dp-step-chip">+${steps.length - 4}</span>` : '');
      const scheduleBits = [];
      if (p.schedule_enabled) scheduleBits.push('定时已启用');
      if (p.schedule_cron) scheduleBits.push('cron ' + p.schedule_cron);
      if (p.schedule_exec_date) scheduleBits.push('日期 ' + p.schedule_exec_date);
      const engines = [...new Set(steps.map((s) => (s.sync_engine || '').toLowerCase()).filter(Boolean))];
      if (engines.length) scheduleBits.push('引擎 ' + engines.join('/'));
      const canRun = (p.status || '').toLowerCase() === 'active';
      return `
        <article class="pipeline-task-card ${meta.className}">
          <div class="pipeline-task-top">
            <div class="pipeline-task-main">
              <div class="pipeline-task-title-row">
                <span class="dp-kind-badge ${meta.className}">${meta.label}</span>
                <span class="approval-status ${lifecycle.className}">${lifecycle.label}</span>
                <strong>${escapeHtml(p.name)}</strong>
                <span class="dp-run-status ${statusClass}">${statusText}</span>
              </div>
              <p class="pipeline-task-desc">${escapeHtml(p.description || '无描述')}</p>
              <div class="pipeline-task-steps">${stepChips || '<span class="dp-step-chip">暂无步骤</span>'}</div>
              ${scheduleBits.length ? `<div class="pipeline-task-schedule">${escapeHtml(scheduleBits.join(' · '))}</div>` : ''}
            </div>
            <div class="pipeline-card-actions">
              <button class="ds-action-btn ds-action-test" type="button" data-pipe-action="run" data-id="${p.id}" ${canRun ? '' : 'disabled title="待审批通过后才可执行"'}>
                <span>${canRun ? '执行' : '待审批'}</span>
              </button>
              <button class="ds-action-btn ds-action-edit" type="button" data-pipe-action="edit" data-id="${p.id}">
                <span>编辑</span>
              </button>
              <button class="ds-action-btn ds-action-delete" type="button" data-pipe-action="delete" data-id="${p.id}">
                <span>删除</span>
              </button>
            </div>
          </div>
        </article>`;
    }).join('');
  }

  async function loadPipelineRuns() {
    const list = document.getElementById('execLogList');
    if (!list) return;
    const status = document.getElementById('execStatusFilter')?.value || '';
    const keyword = (document.getElementById('execLogSearchInput')?.value || '').trim().toLowerCase();
    try {
      const runs = await pipelineApi('/runs?limit=50' + (status ? ('&status=' + encodeURIComponent(status)) : ''));
      const filtered = runs.filter((run) => {
        if (!keyword) return true;
        const blob = `${run.pipeline_name || ''} ${run.log_text || ''} ${run.error || ''}`.toLowerCase();
        return blob.includes(keyword);
      });
      if (!filtered.length) {
        list.innerHTML = '<div class="doc-empty-hint">暂无执行记录</div>';
        return;
      }
      list.innerHTML = filtered.map((run) => `
        <div class="exec-log-card">
          <div class="pipeline-card-head">
            <div>
              <div class="pipeline-card-name">#${run.id} ${escapeHtml(run.pipeline_name || '')}</div>
              <div class="pipeline-card-meta">状态：${escapeHtml(run.status)} · 触发：${escapeHtml(run.trigger || 'manual')}${run.error ? ' · ' + escapeHtml(run.error) : ''}</div>
            </div>
            <span class="dp-run-status ${run.status === 'success' ? 'ok' : run.status === 'failed' ? 'error' : 'running'}">${escapeHtml(run.status)}</span>
          </div>
          <pre>${escapeHtml(run.log_text || '无日志')}</pre>
          ${(run.step_runs || []).map((s) =>
            `<div class="tool-trace ${s.status === 'success' ? 'ok' : (s.status === 'failed' ? 'error' : '')}">${escapeHtml(s.step_name)} [${escapeHtml(s.step_type)}] ${escapeHtml(s.status)} rows=${s.row_count || 0}\n${escapeHtml(s.message || '')}</div>`
          ).join('')}
        </div>`).join('');
    } catch (error) {
      list.innerHTML = `<div class="doc-empty-hint error-text">${escapeHtml(error.message)}</div>`;
    }
  }

  async function createAbcdTemplate() {
    try {
      const name = 'A+B→C→D 示例流水线_' + Date.now().toString().slice(-4);
      const pipeline = await pipelineApi('/templates/abcd?name=' + encodeURIComponent(name), { method: 'POST' });
      await loadPipelines();
      openPipelineModal(pipeline);
      showAppToast('已创建模板，请补齐各步骤数据源与 SQL', 'ok');
    } catch (error) {
      alert('创建模板失败：' + (error.message || error));
    }
  }

  document.getElementById('addTaskBtn')?.addEventListener('click', () => openPipelineModal(null));
  document.getElementById('dpQuickSyncBtn')?.addEventListener('click', () => openPipelineModal(null, 'sync'));
  document.getElementById('dpQuickProcessBtn')?.addEventListener('click', () => openPipelineModal(null, 'process'));
  document.getElementById('createAbcdTplBtn')?.addEventListener('click', createAbcdTemplate);
  document.getElementById('closePipelineModal')?.addEventListener('click', closePipelineModal);
  document.getElementById('cancelPipelineModal')?.addEventListener('click', closePipelineModal);
  document.getElementById('addPipelineStepBtn')?.addEventListener('click', () => {
    pipelineDraftSteps = readPipelineDraftStepsFromDom();
    pipelineDraftSteps.push({
      name: `步骤${pipelineDraftSteps.length + 1}`,
      step_type: 'execute',
      datasource_id: null,
      target_datasource_id: null,
      target_table: '',
      write_mode: 'append',
      sync_engine: 'sqoop',
      sql_text: '',
      enabled: true,
      position: pipelineDraftSteps.length,
    });
    renderPipelineStepEditors();
  });
  document.getElementById('pipelineStepsHost')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-step]');
    if (!btn) return;
    pipelineDraftSteps = readPipelineDraftStepsFromDom();
    pipelineDraftSteps.splice(Number(btn.dataset.removeStep), 1);
    renderPipelineStepEditors();
  });
  document.getElementById('pipelineStepsHost')?.addEventListener('change', (e) => {
    if (e.target?.dataset?.stepField === 'step_type') {
      pipelineDraftSteps = readPipelineDraftStepsFromDom();
      renderPipelineStepEditors();
    }
  });
  document.getElementById('savePipelineBtn')?.addEventListener('click', async () => {
    const id = document.getElementById('pipelineEditId')?.value;
    const name = document.getElementById('pipelineName')?.value.trim();
    if (!name) { alert('请填写流水线名称'); return; }
    const payload = {
      name,
      description: document.getElementById('pipelineDesc')?.value.trim() || '',
      status: 'active',
      schedule_cron: document.getElementById('pipelineScheduleCron')?.value.trim() || '',
      schedule_exec_date: document.getElementById('pipelineExecDate')?.value.trim() || '',
      schedule_enabled: Boolean(document.getElementById('pipelineScheduleEnabled')?.checked),
      steps: readPipelineDraftStepsFromDom(),
    };
    try {
      if (id) {
        await pipelineApi('/' + id, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } else {
        await pipelineApi('', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
      closePipelineModal();
      await loadPipelines();
      showAppToast('流水线任务已保存', 'ok');
    } catch (error) {
      alert('保存失败：' + (error.message || error));
    }
  });
  document.getElementById('taskList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-pipe-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const action = btn.dataset.pipeAction;
    const pipeline = pipelines.find((p) => Number(p.id) === id);
    const label = btn.querySelector('span');
    if (action === 'edit') {
      try {
        const detail = await pipelineApi('/' + id);
        openPipelineModal(detail);
      } catch (error) {
        alert(error.message || error);
      }
    }
    if (action === 'delete') {
      if (!confirm('确定删除流水线任务「' + (pipeline?.name || id) + '」？')) return;
      try {
        await pipelineApi('/' + id, { method: 'DELETE' });
        await loadPipelines();
        showAppToast('已删除', 'ok');
      } catch (error) {
        alert(error.message || error);
      }
    }
    if (action === 'run') {
      const kindMeta = (() => {
        const steps = pipeline?.steps || [];
        if (steps.some((s) => (s.step_type || '') === 'transfer') && steps.some((s) => (s.step_type || '') === 'execute')) {
          return '综合流水线';
        }
        if (steps.length && steps.every((s) => (s.step_type || '') === 'transfer')) return '数据同步';
        if (steps.length && steps.every((s) => (s.step_type || '') === 'execute')) return '数据处理';
        return '流水线任务';
      })();
      const stepCount = (pipeline?.steps || []).length;
      const ok = await confirmAppDialog({
        danger: false,
        type: 'info',
        title: '立即执行任务',
        subtitle: '将按当前步骤配置真实跑数',
        message: '确认后会马上执行该任务。若包含写入步骤，请确认目标库权限与 SQL 无误。',
        metaHtml: `任务：<strong>${escapeHtml(pipeline?.name || String(id))}</strong><br>类型：${escapeHtml(kindMeta)} · 步骤 ${stepCount} 个`,
        cancelLabel: '取消',
        actionLabel: '立即执行',
      });
      if (!ok) return;
      btn.disabled = true;
      if (label) label.textContent = '执行中';
      try {
        const run = await pipelineApi('/' + id + '/run', { method: 'POST' });
        const summary = summarizePipelineRun(run);
        const empty = run.status === 'success' && summary.totalRows === 0;
        if (run.status === 'success') {
          showAppToast(
            empty
              ? `执行完成，但合计 0 行（未写入数据）`
              : `执行成功 · 合计 ${summary.totalRows} 行`,
            empty ? 'warn' : 'ok',
            empty ? 5200 : 3600
          );
        } else {
          showAppToast('执行结束：' + (run.status || 'unknown'), 'error');
        }
        await loadPipelines();
        await loadPipelineRuns();
        openDpTab('logs');
        showChatNotice({
          danger: false,
          type: run.status !== 'success' ? 'error' : (empty ? 'warn' : 'info'),
          title: empty ? '执行完成，但没有数据' : (run.status === 'success' ? '执行成功' : '执行结束'),
          subtitle: empty
            ? '请检查源 SQL、执行日期过滤与目标表配置'
            : `状态：${run.status || '-'} · 合计 ${summary.totalRows} 行`,
          message: empty
            ? '任务没有报错，但各步骤影响行数均为 0。常见原因：源查询条件过严、执行日期无匹配、目标库仅查询权限导致未写入，或 SQL 本身未命中数据。'
            : '已根据步骤配置完成执行，可在「执行日志」中查看明细。',
          metaHtml: summary.stepLines.length
            ? summary.stepLines.map((line) => `<div>${line}</div>`).join('')
            : `运行 #${escapeHtml(String(run.id || ''))} · 暂无步骤明细`,
          cancelLabel: '关闭',
          actionLabel: '查看执行日志',
          onAction: () => openDpTab('logs'),
        });
      } catch (error) {
        showAppToast('执行失败：' + (error.message || error), 'error');
      } finally {
        btn.disabled = false;
        if (label) label.textContent = '执行';
      }
    }
  });
  document.getElementById('taskSearchInput')?.addEventListener('input', debounce(renderPipelineList, 180));
  document.getElementById('taskTypeFilter')?.addEventListener('change', renderPipelineList);
  document.getElementById('taskScheduleFilter')?.addEventListener('change', renderPipelineList);
  document.getElementById('refreshExecLogBtn')?.addEventListener('click', loadPipelineRuns);
  document.getElementById('execStatusFilter')?.addEventListener('change', loadPipelineRuns);
  document.getElementById('execLogSearchInput')?.addEventListener('input', debounce(loadPipelineRuns, 200));

  document.getElementById('platformRoleToggle')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.perm-role-opt');
    if (!btn) return;
    const role = btn.dataset.role === 'admin' ? 'admin' : 'user';
    setPlatformRole(role);
    loadApprovalList();
    showAppToast(role === 'admin' ? '已切换为管理员，可审批任务' : '已切换为普通用户', 'ok');
  });
  document.getElementById('refreshApprovalBtn')?.addEventListener('click', loadApprovalList);
  document.getElementById('approvalStatusFilter')?.addEventListener('change', loadApprovalList);
  document.getElementById('refreshMarketApprovalBtn')?.addEventListener('click', loadMarketApprovalList);
  document.getElementById('marketApprovalTypeFilter')?.addEventListener('change', loadMarketApprovalList);
  document.getElementById('marketApprovalStatusFilter')?.addEventListener('change', loadMarketApprovalList);
  document.getElementById('marketApprovalList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-market-approve]');
    if (!btn) return;
    const id = btn.dataset.id;
    const action = btn.dataset.marketApprove;
    try {
      btn.disabled = true;
      if (action === 'approve') await marketApi('/' + id + '/approve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      else if (action === 'reject') {
        const note = prompt('驳回原因（可选）') || '';
        await marketApi('/' + id + '/reject', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note }) });
      } else if (action === 'offline') await marketApi('/' + id + '/offline', { method: 'POST' });
      else if (action === 'online') await marketApi('/' + id + '/online', { method: 'POST' });
      showAppToast('操作成功', 'ok');
      await loadMarketApprovalList();
      refreshSharedMarketCatalog().catch(() => {});
    } catch (error) {
      showAppToast(error.message || '操作失败', 'error');
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById('agentMarketGrid')?.addEventListener('click', async (event) => {
    const btn = event.target.closest('.btn-install-shared-agent');
    if (!btn || btn.disabled) return;
    try {
      btn.disabled = true;
      const result = await installFromMarket(btn.dataset.listingId);
      showAppToast(result.message || 'Agent 已安装', 'ok');
      initAgentPanel();
    } catch (error) {
      btn.disabled = false;
      showAppToast('安装失败：' + (error.message || error), 'error');
    }
  });
  document.getElementById('datasourceMarketGrid')?.addEventListener('click', async (event) => {
    const btn = event.target.closest('.btn-install-shared-skill, .btn-install-shared-datasource');
    if (!btn || btn.disabled) return;
    try {
      btn.disabled = true;
      const result = await installFromMarket(btn.dataset.listingId);
      showAppToast(result.message || '数据源已安装', 'ok');
      renderDatasourceMarket();
      await loadDataSourcesFromApi();
    } catch (error) {
      btn.disabled = false;
      showAppToast('安装失败：' + (error.message || error), 'error');
    }
  });
  document.getElementById('auditSearchInput')?.addEventListener('input', debounce(renderApprovalAuditList, 180));
  document.getElementById('exportAuditBtn')?.addEventListener('click', () => {
    let rows = [];
    try {
      rows = JSON.parse(localStorage.getItem(APPROVAL_AUDIT_KEY) || '[]') || [];
    } catch (_) {
      rows = [];
    }
    if (!rows.length) {
      showAppToast('暂无审计记录可导出', 'warn');
      return;
    }
    const blob = new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'approval-audit.json';
    a.click();
    URL.revokeObjectURL(url);
    showAppToast('审计日志已导出', 'ok');
  });
  document.getElementById('addTenantBtn')?.addEventListener('click', () => {
    showAppToast('租户管理能力预留中', 'warn');
  });
  document.getElementById('savePermBtn')?.addEventListener('click', () => {
    showAppToast('请先选择租户后再保存权限', 'warn');
  });
  document.getElementById('approvalList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-approval-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const action = btn.dataset.approvalAction;
    const pipeline = (await pipelineApi('').catch(() => [])).find((p) => Number(p.id) === id);
    if (action === 'view') {
      try {
        const detail = await pipelineApi('/' + id);
        openSettings('dataprocess');
        openPipelineModal(detail);
      } catch (error) {
        showAppToast(error.message || error, 'error');
      }
      return;
    }
    if (!isPlatformAdmin()) {
      showAppToast('需要管理员权限才能审批', 'warn');
      return;
    }
    if (action === 'approve') {
      const ok = await confirmAppDialog({
        danger: false,
        type: 'info',
        title: '批准流水线任务',
        subtitle: '批准后任务将立即生效并可执行',
        message: '确认批准该会话创建的流水线任务？',
        metaHtml: `任务：<strong>${escapeHtml(pipeline?.name || String(id))}</strong>`,
        cancelLabel: '取消',
        actionLabel: '批准生效',
      });
      if (!ok) return;
      try {
        await pipelineApi('/' + id + '/approve', { method: 'POST' });
        appendApprovalAudit({
          action: '批准',
          detail: `批准流水线 #${id} ${pipeline?.name || ''}`,
        });
        showAppToast('已批准，任务已生效', 'ok');
        await loadApprovalList();
        await loadPipelines();
      } catch (error) {
        showAppToast('批准失败：' + (error.message || error), 'error');
      }
      return;
    }
    if (action === 'reject') {
      const ok = await confirmAppDialog({
        danger: true,
        title: '驳回流水线任务',
        subtitle: '驳回后不可执行，可再次编辑后重新审批',
        message: '确认驳回该任务？',
        metaHtml: `任务：<strong>${escapeHtml(pipeline?.name || String(id))}</strong>`,
        cancelLabel: '取消',
        actionLabel: '确认驳回',
      });
      if (!ok) return;
      try {
        await pipelineApi('/' + id + '/reject?reason=' + encodeURIComponent('管理员驳回'), { method: 'POST' });
        appendApprovalAudit({
          action: '驳回',
          detail: `驳回流水线 #${id} ${pipeline?.name || ''}`,
        });
        showAppToast('已驳回', 'ok');
        await loadApprovalList();
        await loadPipelines();
      } catch (error) {
        showAppToast('驳回失败：' + (error.message || error), 'error');
      }
    }
  });
  syncPlatformRoleUi();

  document.addEventListener('visibilitychange', () => {
    document.documentElement.dataset.hidden = document.hidden ? '1' : '0';
    if (document.hidden) persistConversations(true);
  });
  window.addEventListener('beforeunload', () => persistConversations(true));

  document.getElementById('loginSubmitBtn')?.addEventListener('click', () => {
    if (authMode === 'register') submitRegister();
    else submitLogin();
  });
  document.getElementById('loginPassword')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitLogin();
  });
  document.getElementById('loginUsername')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('loginPassword')?.focus();
  });
  document.getElementById('registerPasswordConfirm')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitRegister();
  });
  document.getElementById('registerPassword')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('registerPasswordConfirm')?.focus();
  });
  document.getElementById('registerUsername')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('registerDisplayName')?.focus();
  });
  document.querySelectorAll('[data-auth-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      setAuthMode(btn.dataset.authMode);
    });
  });
  setAuthMode('login');
  refreshRegisterAvailability();
  document.getElementById('changePasswordSubmitBtn')?.addEventListener('click', submitChangePassword);
  document.getElementById('changePasswordConfirm')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitChangePassword();
  });
  document.getElementById('changePasswordNew')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('changePasswordConfirm')?.focus();
  });
  document.getElementById('settingsLogoutBtn')?.addEventListener('click', logoutCurrentUser);
  document.getElementById('refreshUsersBtn')?.addEventListener('click', () => loadUserManageList());
  document.getElementById('accountPasswordSubmitBtn')?.addEventListener('click', submitAccountPasswordChange);
  document.getElementById('accountPasswordConfirm')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitAccountPasswordChange();
  });
  document.getElementById('addUserBtn')?.addEventListener('click', () => openUserModal());
  document.getElementById('closeAddUser')?.addEventListener('click', closeUserModal);
  document.getElementById('cancelAddUser')?.addEventListener('click', closeUserModal);
  document.getElementById('saveUserBtn')?.addEventListener('click', saveUserFromModal);
  document.getElementById('addUserModal')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeUserModal();
  });
  document.getElementById('userManageList')?.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-user-action]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const action = btn.dataset.userAction;
    try {
      if (action === 'edit') {
        const res = await apiFetch('/api/auth/users');
        const rows = await res.json();
        const user = (rows || []).find((item) => item.id === id);
        if (user) openUserModal(user);
        return;
      }
      if (action === 'toggle') {
        const resList = await apiFetch('/api/auth/users');
        const rows = await resList.json();
        const user = (rows || []).find((item) => item.id === id);
        if (!user) return;
        const res = await apiFetch('/api/auth/users/' + id, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_active: !user.is_active }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || '操作失败');
        await loadUserManageList();
        return;
      }
      if (action === 'delete') {
        if (!confirm('确定删除该用户？')) return;
        const res = await apiFetch('/api/auth/users/' + id, { method: 'DELETE' });
        if (!res.ok && res.status !== 204) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.detail || '删除失败');
        }
        await loadUserManageList();
      }
    } catch (error) {
      showAppToast(error.message || '操作失败', 'error');
    }
  });

  renderConversationList();
  if (currentConversationId && getCurrentConversation()) {
    loadConversation(currentConversationId);
  } else {
    startNewConversation();
  }
  updateCurrentModelLabel();
  bindChatAgentPicker();
  updateChatAgentOptions();
  ensureAuthenticated().then((ok) => {
    if (!ok) return;
    loadKnowledgeBases();
    loadDataSourcesFromApi();
    loadPlatformModels().then(() => {
      renderModelList();
      updateCurrentModelLabel();
    });
  });
  autoResize();
  queryInput?.focus();

  window.openSettings = openSettings;
  window.closeSettings = closeSettings;
  window.switchToPanel = switchToPanel;
  window.models = models;
  window.__AI_PLATFORM__ = {
    openSettings,
    closeSettings,
    switchToPanel,
    get models() { return models; },
    get renderModelList() { return typeof renderModelList === 'function' ? renderModelList : null; },
    get renderDataSourceList() { return typeof renderDataSourceList === 'function' ? renderDataSourceList : null; },
    get loadDataSourcesFromApi() { return typeof loadDataSourcesFromApi === 'function' ? loadDataSourcesFromApi : null; },
    get initKnowledgeBasePanel() { return typeof initKnowledgeBasePanel === 'function' ? initKnowledgeBasePanel : null; },
    get initMcpPanel() { return typeof initMcpPanel === 'function' ? initMcpPanel : null; },
    get initSkillPanel() { return typeof initSkillPanel === 'function' ? initSkillPanel : null; },
    get initAgentPanel() { return typeof initAgentPanel === 'function' ? initAgentPanel : null; },
    get initToolPanel() { return typeof initToolPanel === 'function' ? initToolPanel : null; },
    get initSandboxPanel() { return typeof initSandboxPanel === 'function' ? initSandboxPanel : null; },
    get loadPipelines() { return typeof loadPipelines === 'function' ? loadPipelines : null; },
    get initPermissionPanel() { return typeof initPermissionPanel === 'function' ? initPermissionPanel : null; },
    get initUsersPanel() { return typeof initUsersPanel === 'function' ? initUsersPanel : null; },
    get initAuthzPanel() { return typeof initAuthzPanel === 'function' ? initAuthzPanel : null; },
    get initGatewayAdminPanel() { return typeof initGatewayAdminPanel === 'function' ? initGatewayAdminPanel : null; },
    get initGatewayUsagePanel() { return typeof initGatewayUsagePanel === 'function' ? initGatewayUsagePanel : null; },
    get initChatTracePanel() { return typeof initChatTracePanel === 'function' ? initChatTracePanel : null; },
    openPermissionUsersTab,
    isPlatformAdmin,
    hasCapability,
    getUserCapabilities,
  };
}

export default initApp;
