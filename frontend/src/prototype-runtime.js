import {createDeploymentHistory} from './deployment-history.js'
import {createBuildResults} from './build-results.js'
import {loadDeploymentSelection, saveDeploymentSelection as persistDeploymentSelection} from './deployment-selection.js'
import {canConvertFailedQuickDeploymentToReview, canDeployReviewedTask, deploymentProgress, deploymentReviewBlockers, deploymentReviewWarnings} from './deployment-presentation.js'

(function () {
  if (document.getElementById('issues-app') || document.getElementById('knowledge-app')) return
  const statusMap = {UNTESTED: 'untested', REACHABLE: 'online', FAILED: 'error'}
  const typeMap = {BUILD: 'build', CONTAINER: 'container', VM: 'vm'}

  async function request(url, options) {
    const headers = new Headers(options?.headers)
    if (typeof options?.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json')
    const response = await fetch(url, {...options, headers})
    if (!response.ok) {
      const body = await response.json().catch(() => ({message: '请求失败'}))
      throw new Error(body.message || '请求失败')
    }
    return response.status === 204 ? null : response.json()
  }

  function mapEnvironment(item) {
    return {
      id: 'db-' + item.id,
      _apiId: item.id,
      _version: item.version,
      type: typeMap[item.type],
      version: 'dbv-' + item.releaseVersion.id,
      name: item.name,
      ip: item.host,
      port: String(item.sshPort),
      user: item.type === 'VM' ? item.sshUser : item.type === 'BUILD' ? 'huawei' : 'sopuser',
      password: item.password,
      rootPassword: item.rootPassword || '',
      workdir: item.workDirectory || '',
      architecture: (item.architecture || '').toLowerCase(),
      businessPlaneUrl: item.businessPlaneUrl || '',
      businessPlaneUser: item.businessPlaneUser || '',
      businessPlanePassword: item.businessPlanePassword || '',
      managementPlaneUrl: item.managementPlaneUrl || '',
      managementPlaneUser: item.managementPlaneUser || '',
      managementPlanePassword: item.managementPlanePassword || '',
      sshPasswordConfigured: Boolean(item.password),
      rootPasswordConfigured: Boolean(item.rootPassword),
      status: statusMap[item.connectionStatus],
      lastTest: item.lastTestedAt ? new Date(item.lastTestedAt).toLocaleString('zh-CN') : '尚未测试',
      latency: item.lastTestLatencyMs != null ? item.lastTestLatencyMs + ' ms' : item.lastTestError || '—',
      outcome: statusMap[item.connectionStatus]
    }
  }

  function selectedSshUser(environment) {
    if (environment.type === 'vm') return 'VM'
    if (environment.type === 'build') return 'HUAWEI'
    const selector = document.querySelector('[data-test-user="' + environment.id + '"]')
    return selector?.value || 'SOPUSER'
  }

  function username(user) {
    return {HUAWEI: 'huawei', SOPUSER: 'sopuser', ROOT: 'root'}[user]
  }

  function normalizeAddress(address) {
    if (!address) return ''
    try {
      const candidate = /^https?:\/\//i.test(address) ? address : 'http://' + address
      const parsed = new URL(candidate)
      return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : ''
    } catch {
      return ''
    }
  }

  function serviceCell(environment, prefix, label) {
    const address = environment[prefix + 'Url']
    if (!address) return '<div data-label="' + label + '"><span class="environment-cell-copy">—</span></div>'
    const url = normalizeAddress(address)
    const user = environment[prefix + 'User'] || '—'
    const password = environment[prefix + 'Password'] || '—'
    const addressHtml = url
      ? '<a class="service-address mono" href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(address) + '</a>'
      : '<strong class="mono">' + escapeHtml(address) + '</strong>'
    return '<div class="service-cell" data-label="' + label + '">' + addressHtml
      + '<span class="credential-line"><span>账号 ' + escapeHtml(user) + '</span><button type="button" data-copy-credential="' + prefix + 'User" data-environment-id="' + environment.id + '">复制</button></span>'
      + '<span class="credential-line"><span>密码 ' + escapeHtml(password) + '</span><button type="button" data-copy-credential="' + prefix + 'Password" data-environment-id="' + environment.id + '">复制</button></span></div>'
  }

  function compactServiceEntry(environment, prefix, label) {
    const address = environment[prefix + 'Url']
    if (!address) return '<span><b>' + label + '</b><em>未配置</em></span>'
    const url = normalizeAddress(address)
    const parsed = url && new URL(url)
    if (!parsed || parsed.username || parsed.password) return '<span><b>' + label + '</b><em>请检查地址</em></span>'
    // The summary must not expose login parameters from a saved URL.
    const path = parsed.pathname === '/' ? '' : parsed.pathname
    const safeAddress = parsed.origin + path
    const displayAddress = parsed.protocol === 'https:' ? parsed.host + path : safeAddress
    const content = '<a href="' + escapeHtml(safeAddress) + '" title="' + escapeHtml(safeAddress) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(displayAddress) + '</a>'
    return '<span><b>' + label + '</b>' + content + '</span>'
  }

  function credentialDetail(environment, label, value, property) {
    return '<div class="container-detail-item"><span>' + label + '</span><strong class="mono">' + escapeHtml(value || '未配置') + '</strong>'
      + (value ? '<button type="button" data-copy-credential="' + property + '" data-environment-id="' + environment.id + '">复制</button>' : '') + '</div>'
  }

  function architectureLabel(value) { return value === 'aarch64' ? 'ARM' : value === 'x86_64' ? 'x86' : '待检测' }

  function containerDetails(environment) {
    return '<div class="container-detail-row"><div class="container-detail-grid">'
      + credentialDetail(environment, '工作目录', environment.workdir, 'workdir')
      + '<div class="container-detail-item"><span>系统架构</span><strong>' + architectureLabel(environment.architecture) + '</strong></div>'
      + credentialDetail(environment, 'sopuser 密码', environment.password, 'password')
      + credentialDetail(environment, 'root 密码', environment.rootPassword, 'rootPassword')
      + credentialDetail(environment, '业务面账号', environment.businessPlaneUser, 'businessPlaneUser')
      + credentialDetail(environment, '业务面密码', environment.businessPlanePassword, 'businessPlanePassword')
      + credentialDetail(environment, '管理面账号', environment.managementPlaneUser, 'managementPlaneUser')
      + credentialDetail(environment, '管理面密码', environment.managementPlanePassword, 'managementPlanePassword')
      + '</div></div>'
  }

  const originalEnvironmentEditor = environmentEditor
  environmentEditor = function () {
    if (state.resourceDrawer?.mode === 'history') state.resourceDrawer = null
    return originalEnvironmentEditor()
  }

  const openEnvironmentRows = new Set()
  const deletingEnvironments = new Set()
  environmentTable = function () {
    const items = visibleEnvironments()
    const locked = selectedReleaseVersion().locked
    if (!items.length) {
      return '<div class="environment-empty"><h2>没有匹配的环境</h2><p style="margin-top:5px">' + (locked ? '历史版本为只读，可调整筛选条件查看已有环境。' : '调整筛选条件，或在当前发布版本下新增环境。') + '</p></div>'
    }
    const container = state.resourceType === 'container'
    const build = state.resourceType === 'build'
    const rowClass = 'environment-row env-compact' + (build ? ' only-ssh' : '')
    const disabled = locked || state.batch || testTokens.size ? ' disabled' : ''
    const head = '<div class="' + rowClass + ' head"><span>环境 / SSH</span><span>工作路径</span>'
      + (build ? '' : '<span>业务面</span><span>管理面</span>') + '<span>探测状态</span><span style="text-align:right">操作</span></div>'
    const rootSelections = new Map(Array.from(document.querySelectorAll('[data-test-user]'))
      .filter(select => select.value === 'ROOT').map(select => [select.dataset.testUser, select.dataset.testTarget]))
    const rows = items.map(item => {
      const open = openEnvironmentRows.has(item.id)
      const name = '<div class="environment-row-name"><strong title="' + escapeHtml(item.name) + '">' + escapeHtml(item.name)
        + '</strong><span class="mono">' + escapeHtml(item.ip) + ':' + escapeHtml(item.port) + '</span></div>'
      const probes = '<div class="env-probes" data-env-probes="' + item._apiId + '" data-kind="' + item.type + '"></div>'
      const path = '<div class="el-path"><span class="mono">' + escapeHtml(item.workdir || '—') + '</span><small>' + architectureLabel(item.architecture) + ' · ' + escapeHtml(item.user) + '</small></div>'
      const entries = build ? '' : '<div class="el-entry">' + compactServiceEntry(item, 'businessPlane', '业务面') + '</div><div class="el-entry">' + compactServiceEntry(item, 'managementPlane', '管理面') + '</div>'
      const manual = '<div><span>SSH 测试　</span>' + environmentStatus(item)
        + '<span class="environment-cell-copy">' + escapeHtml(item.lastTest) + ' · ' + escapeHtml(item.latency) + '</span></div>'
      const target = item.ip + ':' + item.port
      const rootOption = !item.rootPasswordConfigured ? ' disabled' : rootSelections.get(item.id) === target ? ' selected' : ''
      const userSelector = container
        ? '<select class="environment-filter compact" data-test-user="' + item.id + '" data-test-target="' + escapeHtml(target) + '" aria-label="测试账号"' + disabled + '>'
          + '<option value="SOPUSER">sopuser</option><option value="ROOT"' + rootOption + '>root'
          + (item.rootPasswordConfigured ? '' : '（未配置）') + '</option></select>'
        : ''
      const credentials = container || build ? '<button class="button small ghost" data-toggle-container-details="' + item.id + '" aria-expanded="false">查看账号</button>' : ''
      const actions = '<div class="env-quick">' + userSelector
        + '<button type="button" class="el-test" data-test-environment="' + item.id + '"' + disabled + '>' + (testTokens.has(item.id) ? '测试中…' : '测试连接') + '</button>'
        + '<span class="el-actions"><button type="button" data-edit-environment="' + item.id + '"' + disabled + '>编辑</button>'
        + '<button type="button" data-env-expand="' + item.id + '" aria-controls="extra-' + item.id + '" aria-expanded="' + open + '">' + (open ? '收起' : '详情') + '</button>'
        + '<button type="button" data-delete-environment="' + item.id + '"' + (deletingEnvironments.has(item.id) ? ' disabled' : disabled) + '>删除</button></span></div>'
      const tools = '<div class="environment-actions">' + credentials
        + '<button type="button" class="button small ghost" data-copy-environment="' + item.id + '"' + disabled + '>复制 SSH 命令</button></div>'
      const extra = '<div class="env-extra" id="extra-' + item.id + '"' + (open ? '' : ' hidden') + '>' + manual + tools + '</div>'
      return '<div class="' + rowClass + '">' + name + path + entries + probes + actions + extra + '</div>'
    }).join('')
    return '<div class="environment-table">' + head + rows + '</div>'
  }

  function toggleCredentials(button, show) {
    const panel = button.closest('.env-extra')
    const item = environments.find(env => env.id === button.dataset.toggleContainerDetails)
    if (!item) return
    panel.querySelector('.container-detail-row')?.remove()
    if (show) {
      const details = item.type === 'build'
        ? '<div class="container-detail-row"><div class="container-detail-grid">' + credentialDetail(item, 'huawei 密码', item.password, 'password') + '</div></div>'
        : containerDetails(item)
      panel.insertAdjacentHTML('beforeend', details)
    }
    button.setAttribute('aria-expanded', String(show))
    button.textContent = show ? '隐藏账号' : '查看账号'
  }

  async function loadResources(initial = false) {
    try {
      const result = await Promise.all([request('/api/release-versions'), request('/api/environments')])
      releaseVersions.splice(0, releaseVersions.length, ...result[0].map(item => ({id: 'dbv-' + item.id, _apiId: item.id, code: item.code, name: item.name, locked: item.locked === true})))
      environments.splice(0, environments.length, ...result[1].map(mapEnvironment))
      if (releaseVersions.length && !releaseVersions.some(item => item.id === state.resourceVersion)) state.resourceVersion = releaseVersions[0].id
      if (initial && releaseVersions.length && state.platformDomain === 'environments' && state.resourceType !== 'build') {
        const url = new URL(location.href)
        if (url.searchParams.get('addEnvironment') === '1') {
          url.searchParams.delete('addEnvironment')
          history.replaceState(history.state, '', url)
          state.resourceDrawer = {mode: 'create', type: state.resourceType}
        }
      }
      render(false)
      if (state.platformDomain === 'container' && state.page === 'build') loadBuildStorage()
    } catch (error) {
      releaseVersions.splice(0, releaseVersions.length)
      environments.splice(0, environments.length)
      state.resourceVersion = ''
      render(false)
      showToast((error.message || '资源中心加载失败') + '，请确认后端已启动')
    }
  }

  testEnvironment = async function (id) {
    const environment = environments.find(item => item.id === id)
    if (!environment || environment._apiId == null || testTokens.has(id)) {
      showToast('环境数据尚未从后端加载')
      return
    }
    const token = Symbol(id)
    const user = selectedSshUser(environment)
    testTokens.set(id, token)
    render(false)
    try {
      const result = await request('/api/environments/' + environment._apiId + '/connection-test', {method: 'POST', body: JSON.stringify({user})})
      environment.architecture = (result.architecture || '').toLowerCase()
      environment._version = result.version ?? environment._version
      environment.status = statusMap[result.status]
      environment.lastTest = '刚刚'
      environment.latency = result.latencyMs != null ? result.latencyMs + ' ms' : result.error || '—'
      showToast(result.status === 'REACHABLE' ? environment.name + '（' + (user === 'VM' ? environment.user : username(user)) + '）可以连接' : result.error || environment.name + ' 连接失败')
    } catch (error) {
      showToast(error.message || '连接测试失败')
    } finally {
      testTokens.delete(id)
      render(false)
    }
  }

  testAllEnvironments = async function () {
    const targets = versionEnvironments(state.resourceType).filter(item => item._apiId != null)
    if (!targets.length) {
      showToast('当前范围没有可测试的环境')
      return
    }
    targets.forEach(item => testTokens.set(item.id, Symbol(item.id)))
    render(false)
    const results = await Promise.all(targets.map(async environment => {
      try {
        const user = selectedSshUser(environment)
        const result = await request('/api/environments/' + environment._apiId + '/connection-test', {method: 'POST', body: JSON.stringify({user})})
        environment.architecture = (result.architecture || '').toLowerCase()
        environment._version = result.version ?? environment._version
        environment.status = statusMap[result.status]
        environment.lastTest = '刚刚'
        environment.latency = result.latencyMs != null ? result.latencyMs + ' ms' : result.error || '—'
        return result.status === 'REACHABLE'
      } catch (error) {
        environment.status = 'error'
        environment.latency = error.message || '连接失败'
        return false
      } finally {
        testTokens.delete(environment.id)
      }
    }))
    render(false)
    showToast('测试完成：' + results.filter(Boolean).length + ' 个成功，' + results.filter(item => !item).length + ' 个失败')
  }

  function sameOrigin(address, previous) {
    try {
      return new URL(address).origin === new URL(previous).origin
    } catch {
      return false
    }
  }

  function readPlane(form, existing, prefix, label) {
    const url = prefix + 'Url', user = prefix + 'User', password = prefix + 'Password'
    const names = [url, user, password]
    if (form.dataset.environmentType === 'build') return {[url]: '', [user]: '', [password]: ''}
    const values = Object.fromEntries(names.map(name => [name, form.elements[name].value.trim()]))
    names.forEach(name => form.elements[name].setCustomValidity(''))
    if (form.dataset.environmentType === 'vm' && existing?.[password] && values[url] && values[user] && !values[password]) {
      if (values[user] !== existing[user] || !sameOrigin(values[url], existing[url])) {
        form.elements[password].setCustomValidity(label + '地址或账号已变更，请重新输入密码')
        return values
      }
      values[password] = existing[password]
    }
    const missing = names.find(name => !values[name])
    if (missing && names.some(name => values[name])) {
      form.elements[missing].setCustomValidity(label + '地址、账号和密码需要同时填写')
    } else if (values[url] && !/^https?:\/\//i.test(values[url])) {
      form.elements[url].setCustomValidity(label + '地址需使用 HTTP 或 HTTPS')
    }
    return values
  }

  saveEnvironment = async function () {
    const form = document.querySelector('#environment-form')
    if (!form) return
    const existing = environments.find(item => item.id === form.dataset.environmentId)
    const type = form.dataset.environmentType
    const planes = {
      ...readPlane(form, existing, 'businessPlane', '业务面'),
      ...readPlane(form, existing, 'managementPlane', '管理面')
    }
    if (!form.reportValidity()) return
    const values = Object.fromEntries(new FormData(form))
    const selectedVersion = releaseVersions.find(item => item.id === values.version)
    if (!selectedVersion || selectedVersion._apiId == null) {
      showToast('发布版本数据尚未从后端加载')
      return
    }
    const body = {
      releaseVersionId: selectedVersion._apiId,
      type: type.toUpperCase(),
      sshUser: values.sshUser,
      name: values.name,
      host: values.ip,
      sshPort: Number(values.port),
      password: values.password || existing?.password || '',
      rootPassword: type === 'container' ? values.rootPassword || existing?.rootPassword || '' : null,
      workDirectory: values.workdir || '',
      architecture: form.dataset.detectedConnection === JSON.stringify([values.ip, Number(values.port), values.sshUser]) ? form.dataset.detectedArchitecture || null : null,
      ...planes,
      version: existing ? existing._version : null
    }
    try {
      await request(existing ? '/api/environments/' + existing._apiId : '/api/environments', {method: existing ? 'PUT' : 'POST', body: JSON.stringify(body)})
      state.resourceDrawer = null
      state.resourceVersion = values.version
      if (state.resourceType !== type) navigateApp('environments', type)
      await loadResources()
      showToast(existing ? '环境配置已保存' : '环境已新增')
    } catch (error) {
      showToast(error.message || '保存失败')
    }
  }

  deleteEnvironment = async function (environment) {
    if (!environment || environment._apiId == null || testTokens.has(environment.id)) {
      showToast('环境数据尚未从后端加载')
      return
    }
    const id = environment.id
    if (deletingEnvironments.has(id) || selectedReleaseVersion()?.locked) return
    const deleteButton = () => document.querySelector('[data-delete-environment="' + id + '"]')
    deletingEnvironments.add(id)
    try {
      if (!(await studioConfirm('确定删除“' + environment.name + '”吗？删除后无法恢复。'))) return
      const button = deleteButton()
      if (!button || !environments.includes(environment) || testTokens.size || state.batch || selectedReleaseVersion()?.locked) return
      button.disabled = true
      await request('/api/environments/' + environment._apiId, {method: 'DELETE'})
      openEnvironmentRows.delete(id)
      await loadResources()
      showToast('环境已删除')
    } catch (error) {
      showToast(error.message || '删除失败')
    } finally {
      deletingEnvironments.delete(id)
      const button = deleteButton()
      if (button) button.disabled = Boolean(selectedReleaseVersion()?.locked || state.batch || testTokens.size)
    }
  }

  async function previewConnection() {
    const form = document.querySelector('#environment-form')
    if (!form) return
    const values = Object.fromEntries(new FormData(form))
    const existing = environments.find(item => item.id === form.dataset.environmentId)
    const result = document.querySelector('#drawer-test-result')
    const button = document.querySelector('[data-drawer-test]')
    if (form.elements.sshUser && !form.elements.sshUser.reportValidity()) return
    const user = form.dataset.environmentType === 'vm' ? 'VM' : form.dataset.environmentType === 'build' ? 'HUAWEI' : values.sshTestUser || 'SOPUSER'
    const password = user === 'ROOT' ? values.rootPassword || existing?.rootPassword || '' : values.password || existing?.password || ''
    const body = {user, sshUser: values.sshUser, host: values.ip, sshPort: Number(values.port), password}
    const passwordField = user === 'ROOT' ? form.elements.rootPassword : form.elements.password
    passwordField.setCustomValidity('')
    if (!body.host || !body.password) {
      passwordField.setCustomValidity('请输入 ' + (values.sshUser || username(user)) + ' 密码')
      passwordField.reportValidity()
      return
    }
    result.className = 'drawer-test-result visible testing'
    result.textContent = '正在检查 ssh ' + (values.sshUser || username(user)) + '@' + body.host + ' 的真实连接…'
    button.disabled = true
    try {
      const response = await request('/api/connection-tests/preview', {method: 'POST', body: JSON.stringify(body)})
      result.className = 'drawer-test-result visible ' + (response.status === 'REACHABLE' ? 'success' : 'error')
      form.dataset.detectedArchitecture = response.architecture || ''
      form.dataset.detectedConnection = JSON.stringify([values.ip, Number(values.port), values.sshUser])
      form.querySelector('[data-detected-architecture]').textContent = architectureLabel(response.architecture)
      result.textContent = response.status === 'REACHABLE' ? 'SSH 连接成功 · ' + (response.architectureError || architectureLabel(response.architecture)) : response.error || 'SSH 连接失败'
    } catch (error) {
      result.className = 'drawer-test-result visible error'
      result.textContent = error.message || 'SSH 连接失败'
    } finally {
      button.disabled = false
    }
  }

  function patchEnvironmentForm() {
    const form = document.querySelector('#environment-form')
    if (!form || form.dataset.runtimePatched) return
    form.dataset.runtimePatched = 'true'
    const architectureField = form.elements.architecture?.closest('.field')
    if (architectureField) architectureField.innerHTML = '<label>系统架构</label><div class="readonly-value" data-detected-architecture>测试连接时自动识别</div>'
    const existing = environments.find(item => item.id === form.dataset.environmentId)
    form.addEventListener('input', event => event.target.setCustomValidity?.(''))
    const planeFields = [
      ['mae', 'businessPlaneUrl', '业务面地址', 'https://141.71.43.65:31943'],
      ['maeUser', 'businessPlaneUser', '业务面账号', '请输入账号'],
      ['maePassword', 'businessPlanePassword', '业务面密码', '请输入密码'],
      ['osmu', 'managementPlaneUrl', '管理面地址', 'https://141.71.43.62:31945'],
      ['osmuUser', 'managementPlaneUser', '管理面账号', '请输入账号'],
      ['osmuPassword', 'managementPlanePassword', '管理面密码', '请输入密码']
    ]
    for (const [legacyName, name, label, placeholder] of planeFields) {
      const input = form.elements[legacyName]
      if (!input) continue
      input.name = name
      input.placeholder = placeholder
      input.closest('.field').querySelector('label').textContent = label
      if (name.endsWith('Url')) input.type = 'url'
      if (existing && !name.endsWith('Password')) input.value = existing[name] || ''
    }
    for (const name of ['password', 'businessPlanePassword', 'managementPlanePassword']) {
      const input = form.elements[name]
      if (!input) continue
      if (form.dataset.environmentType === 'vm') {
        if (existing?.[name]) input.placeholder = '已配置；留空表示不修改'
      } else {
        input.type = 'text'
        if (existing) input.value = existing[name] || ''
      }
    }
    if (form.dataset.environmentType !== 'container') return
    const passwordField = form.elements.password.closest('.field')
    const rootUserField = document.createElement('div')
    rootUserField.className = 'field'
    rootUserField.innerHTML = '<label>固定用户</label><div class="readonly-value mono">root</div>'
    const rootPasswordField = document.createElement('div')
    rootPasswordField.className = 'field'
    rootPasswordField.innerHTML = '<label>密码</label><input name="rootPassword" type="text" required placeholder="请输入 root 密码">'
    passwordField.after(rootUserField, rootPasswordField)
    form.elements.rootPassword.value = existing?.rootPassword || ''
    const selector = document.createElement('select')
    selector.name = 'sshTestUser'
    selector.className = 'environment-filter'
    selector.setAttribute('aria-label', '测试账号')
    selector.innerHTML = '<option value="SOPUSER">测试 sopuser</option><option value="ROOT">测试 root</option>'
    document.querySelector('[data-drawer-test]')?.before(selector)
    const headerCopy = document.querySelector('.environment-drawer .drawer-header p')
    if (headerCopy) headerCopy.textContent = 'sopuser 与 root 使用同一 OM 节点地址，分别维护登录密码。'
  }

  async function copyText(value, message) {
    try {
      await copyToClipboard(value)
      showToast(message)
    } catch {
      showToast('复制失败，请手动复制：' + value, true)
    }
  }

  copySshCommand = function (environment) {
    const user = selectedSshUser(environment)
    const command = 'ssh ' + (user === 'VM' ? environment.user : username(user)) + '@' + environment.ip + ' -p ' + environment.port
    copyText(command, '已复制：' + command)
  }

  const buildRuntime = {
    configuration: null,
    task: null,
    history: [],
    storage: null,
    storageEnvironmentId: null,
    storageLoading: false,
    logs: [],
    logQuery: '',
    eventSource: null,
    selection: 0,
    reconnecting: false,
    starting: false,
    latestMessage: '尚未开始构建'
  }

  const buildResults = createBuildResults({request,render:reset=>render(reset),toast:message=>showToast(message),escapeHtml})

  const baseRender = render
  render = function (resetScroll = true) {
    const previousTask = document.querySelector('[data-build-execution]')?.dataset.buildExecution
    const previousTerminal = previousTask === buildRuntime.task?.id && document.querySelector('#build-log-terminal')
    const previousDeploymentTerminal = document.querySelector('#deployment-log-terminal')
    const directoryDetailsOpen = document.querySelector('.build-directories')?.open || false
    const previousScrollTop = previousTerminal?.scrollTop || 0
    const followedLatest = previousTerminal
      ? previousTerminal.scrollHeight - previousTerminal.clientHeight - previousTerminal.scrollTop < 36
      : true
    const previousDeploymentScrollTop = previousDeploymentTerminal?.scrollTop || 0
    const followedLatestDeployment = previousDeploymentTerminal
      ? previousDeploymentTerminal.scrollHeight - previousDeploymentTerminal.clientHeight - previousDeploymentTerminal.scrollTop < 8
      : true
    baseRender(resetScroll)
    for(const form of document.querySelectorAll('#single-build-form,#compare-build-form'))for(const [name,value] of Object.entries(buildFormDraft[form.id]||{})){const input=form.elements.namedItem(name);if(input)input.value=value}
    const nextTerminal = document.querySelector('#build-log-terminal')
    if (nextTerminal) nextTerminal.scrollTop = followedLatest ? nextTerminal.scrollHeight : previousScrollTop
    const nextDeploymentTerminal = document.querySelector('#deployment-log-terminal')
    if (nextDeploymentTerminal) nextDeploymentTerminal.scrollTop = followedLatestDeployment
      ? nextDeploymentTerminal.scrollHeight
      : previousDeploymentScrollTop
    const nextDirectoryDetails = document.querySelector('.build-directories')
    if (nextDirectoryDetails) nextDirectoryDetails.open = directoryDetailsOpen
  }

  buildTabs = function () {
    return '<div class="build-navigation"><div><strong>构建工作区</strong><span>创建任务、查看结果与维护配置</span></div><div class="workspace-tabs"><button data-build-tab="single" class="' + (state.buildTab === 'single' ? 'active' : '') + '">单分支构建</button><button data-build-tab="compare" class="' + (state.buildTab === 'compare' ? 'active' : '') + '">双分支对比</button><button data-build-tab="history" class="' + (state.buildTab === 'history' ? 'active' : '') + '">历史任务</button><button data-build-tab="config" class="' + (state.buildTab === 'config' ? 'active' : '') + '">构建配置</button></div></div>'
  }

  function buildBranchField(repositoryLabel, repository, branchName, branchValue = '') {
    return '<div class="field"><label>' + repositoryLabel + '</label><input class="mono" value="' + escapeHtml(repository || '正在加载…') + '" readonly></div>'
      + '<div class="field"><label>分支</label><input name="' + branchName + '" value="' + escapeHtml(branchValue) + '" maxlength="200" required pattern="[A-Za-z0-9][A-Za-z0-9._/-]{0,199}"></div>'
  }

  function buildModuleField(configuration) {
    const modules = configuration?.modules || []
    return '<div class="field" style="grid-column:1/-1"><label>构建模块</label><select name="module" required>'
      + modules.map(item => '<option value="' + escapeHtml(item.name) + '">' + escapeHtml(item.name) + '</option>').join('')
      + '</select></div>'
  }

  const businessDraft={single:[],baseline:[],candidate:[]}
  const buildFormDraft={}
  function businessFields(side){
    return '<div class="repo-list" data-business-side="'+side+'"><p class="br-sub">业务仓（可不填，按列表顺序在 chart 目录构建）</p>'+businessDraft[side].map((repo,i)=>'<div class="repo-row" data-business-row="'+i+'"><div><div class="repo-row-title"><span>业务仓地址</span><button type="button" class="button small ghost" data-business-remove="'+i+'">移除</button></div><input aria-label="业务仓地址" data-business-field="repository" value="'+escapeHtml(repo.repository)+'" placeholder="https://…/Service.git" maxlength="500" required></div><div><span>业务分支</span><input aria-label="业务分支" data-business-field="branch" value="'+escapeHtml(repo.branch)+'" placeholder="master" maxlength="200"></div></div>').join('')+'<button type="button" class="button small ghost" data-business-add>＋ 添加业务仓</button></div>'
  }
  document.addEventListener('input',event=>{
    const input=event.target,section=input.closest?.('[data-business-side]');
    const form=input.closest?.('#single-build-form,#compare-build-form');if(form&&input.name)(buildFormDraft[form.id]??={})[input.name]=input.value
    if(section&&input.dataset.businessField){const row=input.closest('[data-business-row]');businessDraft[section.dataset.businessSide][Number(row.dataset.businessRow)][input.dataset.businessField]=input.value}
  })
  document.addEventListener('click',event=>{
    const button=event.target.closest?.('[data-business-add],[data-business-remove]');if(!button)return;
    const side=button.closest('[data-business-side]').dataset.businessSide;
    if(button.hasAttribute('data-business-add')){if(businessDraft[side].length>=100){showToast('最多添加 100 个业务仓');return}businessDraft[side].push({repository:'',branch:'master'})}
    else businessDraft[side].splice(Number(button.dataset.businessRemove),1)
    render(false)
  })
  document.addEventListener('change',event=>{const input=event.target,form=input.closest?.('#single-build-form,#compare-build-form');if(form&&input.name)(buildFormDraft[form.id]??={})[input.name]=input.value})
  const businessPayload=side=>businessDraft[side].map(repo=>({repository:repo.repository.trim(),branch:repo.branch.trim()||'master'}))

  singleBuildForm = function () {
    const configuration = buildRuntime.configuration
    return '<section class="panel build-input-panel"><div class="panel-head"><div><h2>创建构建</h2><p style="color:var(--muted);margin-top:3px;font-size:12px">构建顺序：CBB-Web-Dev → 业务仓 → ArchDesign</p></div><span class="badge green">按顺序构建</span></div><div class="panel-body"><form id="single-build-form"><div class="form-grid">'
      + buildModuleField(configuration)
      + buildBranchField('CBB-Web-Dev 仓库', configuration?.cbbWebDevRepository, 'cbbWebDevBranch', configuration?.defaultBranch)
      + buildBranchField('ArchDesign 仓库', configuration?.archDesignRepository, 'archDesignBranch', configuration?.defaultBranch)
      + '</div>' + businessFields('single') + '<div style="display:flex;justify-content:flex-end;align-items:center;margin-top:15px"><button type="button" class="button primary" data-create-build-task="single" ' + (buildRuntime.starting || !configuration ? 'disabled' : '') + '>开始构建</button></div></form></div></section>'
  }

  compareBuildForm = function () {
    const configuration = buildRuntime.configuration
    return '<form id="compare-build-form"><section class="panel" style="margin-bottom:16px"><div class="panel-head"><h2>公共构建配置</h2><span class="badge">A / B 共用</span></div><div class="panel-body"><div class="form-grid">'
      + buildModuleField(configuration)
      + '</div></div></section><div class="resource-grid"><section class="panel"><div class="panel-head"><h2>基准版本 A</h2><span class="badge violet">左侧</span></div><div class="panel-body"><div class="form-grid">'
      + buildBranchField('CBB-Web-Dev 仓库', configuration?.cbbWebDevRepository, 'baselineCbbWebDevBranch', configuration?.defaultBranch)
      + buildBranchField('ArchDesign 仓库', configuration?.archDesignRepository, 'baselineArchDesignBranch', configuration?.defaultBranch)
      + '</div>' + businessFields('baseline') + '</div></section><section class="panel"><div class="panel-head"><h2>验证版本 B</h2><span class="badge green">右侧</span></div><div class="panel-body"><div class="form-grid">'
      + buildBranchField('CBB-Web-Dev 仓库', configuration?.cbbWebDevRepository, 'candidateCbbWebDevBranch', configuration?.defaultBranch)
      + buildBranchField('ArchDesign 仓库', configuration?.archDesignRepository, 'candidateArchDesignBranch', configuration?.defaultBranch)
      + '</div>' + businessFields('candidate') + '</div></section></div><div style="display:flex;justify-content:flex-end;margin-top:14px"><button type="button" class="button primary" data-create-build-task="compare" ' + (buildRuntime.starting || !configuration ? 'disabled' : '') + '>并发构建并对比</button></div></form>'
  }

  buildConfig = function () {
    const configuration = buildRuntime.configuration
    const environment = environments.find(item => item.id === state.selectedBuildEnvironment) || environments.find(item => item.type === 'build')
    return '<div class="resource-grid"><section class="panel"><div class="panel-head"><h2>仓库与命令</h2><span class="badge green">系统固定</span></div><div class="panel-body"><div class="form-grid"><div class="field"><label>CBB-Web-Dev 仓库</label><input class="mono" value="' + escapeHtml(configuration?.cbbWebDevRepository || '正在加载…') + '" readonly></div><div class="field"><label>默认分支</label><input value="' + escapeHtml(configuration?.defaultBranch || '正在加载…') + '" readonly></div><div class="field"><label>ArchDesign 仓库</label><input class="mono" value="' + escapeHtml(configuration?.archDesignRepository || '正在加载…') + '" readonly></div><div class="field"><label>默认分支</label><input value="' + escapeHtml(configuration?.defaultBranch || '正在加载…') + '" readonly></div><div class="field" style="grid-column:1/-1"><label>构建命令</label><input class="mono" value="' + escapeHtml(configuration?.buildCommand || '正在加载…') + '" readonly></div></div></div></section><section class="panel"><div class="panel-head"><h2>当前构建环境</h2><button class="button small" data-page="resources">打开资源中心</button></div><div class="panel-body">' + (environment ? '<h3>' + escapeHtml(environment.name) + '</h3><p style="margin-top:6px;color:var(--muted)">' + escapeHtml(environment.workdir) + '</p><div class="connection-grid"><div class="connection"><span>SSH</span><strong class="mono">huawei@' + escapeHtml(environment.ip) + '</strong></div><div class="connection"><span>系统架构</span><strong>' + architectureLabel(environment.architecture) + '</strong></div><div class="connection"><span>状态</span><strong class="status ' + statusPresentation[environment.status].className + '">' + statusPresentation[environment.status].label + '</strong></div></div>' : '<p style="color:var(--muted)">请先在资源中心新增构建环境。</p>') + '</div></section></div>'
  }

  function formatBytes(value) {
    if (!Number.isFinite(value) || value < 1) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB', 'TB']
    const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
    return (value / Math.pow(1024, index)).toFixed(index > 2 ? 1 : 2).replace(/\.00$/, '') + ' ' + units[index]
  }

  function buildStorageSummary() {
    const storage = buildRuntime.storage
    const environment = environments.find(item => item.id === state.selectedBuildEnvironment) || environments.find(item => item.type === 'build')
    const configuredPath = environment?.workdir || '未配置'
    if (buildRuntime.storageLoading) return '<section class="build-storage"><span>存储目录</span><strong class="mono">' + escapeHtml(configuredPath) + '</strong><span>正在读取…</span></section>'
    if (!storage) return '<section class="build-storage"><span>存储目录</span><strong class="mono">' + escapeHtml(configuredPath) + '</strong><span>暂不可用</span><button class="button small ghost" data-refresh-build-storage>重试</button></section>'
    return '<section class="build-storage"><span>存储目录</span><strong class="mono">' + escapeHtml(storage.path) + '</strong><span>目录占用 <b>' + formatBytes(storage.usedBytes) + '</b></span><span>文件系统可用 <b>' + formatBytes(storage.availableBytes) + '</b></span><span>使用率 <b>' + escapeHtml(storage.filesystemUsage) + '</b></span><button class="button small ghost" data-refresh-build-storage>刷新</button></section>'
  }

  function buildDirectoryActions(task) {
    if (!task?.workspaceRoot) return ''
    const items = [{label: '任务根目录', path: task.workspaceRoot}].concat(task.directories || [])
    return '<details class="panel build-directories"><summary><span><strong>编译目录与操作</strong></span><span class="build-directory-toggle">展开</span></summary><div class="panel-body"><p class="build-directory-help">可复制路径或 cd 命令后在 SSH 终端中操作</p><div class="build-directory-list">' + items.map(item => '<div class="build-directory-row"><span>' + escapeHtml(item.label) + '</span><code>' + escapeHtml(item.path) + '</code><button class="button small ghost" data-copy-build-path="' + escapeHtml(item.path) + '">复制路径</button><button class="button small ghost" data-copy-build-cd="' + escapeHtml(item.path) + '">复制 cd 命令</button></div>').join('') + '</div></div></details>'
  }

  function taskPresentation(status) {
    return {
      PENDING: ['等待中', 'brand'], RUNNING: ['执行中', 'brand'],
      SUCCEEDED: ['成功', 'green'], FAILED: ['失败', 'red']
    }[status] || [status || '未知', '']
  }

  function visibleBuildLogs() {
    const query = buildRuntime.logQuery.trim().toLocaleLowerCase()
    if (!query) return buildRuntime.logs
    return buildRuntime.logs.filter(item => (item.time + ' ' + item.message).toLocaleLowerCase().includes(query))
  }

  function buildHistoryContent() {
    const rows = buildRuntime.history.map(task => {
      const status = taskPresentation(task.status)
      const created = task.createdAt ? new Date(task.createdAt).toLocaleString('zh-CN') : '—'
      const running = task.status === 'RUNNING' || task.status === 'PENDING'
      return '<div class="build-history-row"><strong class="mono" title="' + escapeHtml(task.id) + '">' + escapeHtml(task.id.slice(0, 8)) + '</strong><span>' + escapeHtml(task.module) + '</span><span>' + escapeHtml(task.mode === 'COMPARE' ? '双分支' : '单分支') + '</span><span>' + escapeHtml(task.environmentName) + '</span><span class="badge ' + status[1] + '">' + status[0] + '</span><span>' + escapeHtml(created) + '</span><div class="environment-actions"><button class="button small" data-view-build-task="' + escapeHtml(task.id) + '">查看</button><button class="button small ghost" data-copy-build-path="' + escapeHtml(task.workspaceRoot) + '">复制目录</button><button class="button small ghost" data-delete-build-task="' + escapeHtml(task.id) + '" ' + (running ? 'disabled' : '') + '>删除记录</button><button class="button small ghost danger" data-clean-build-task="' + escapeHtml(task.id) + '" ' + (running ? 'disabled' : '') + '>清理目录</button></div></div>'
    }).join('')
    return '<section class="panel"><div class="panel-head"><div><h2>历史构建任务</h2><p style="color:var(--muted);margin-top:3px;font-size:12px">任务摘要持久化保存；清理目录会同时删除远端工作区和本条记录</p></div><button class="button small ghost" data-refresh-build-history>刷新</button></div>' + (rows ? '<div class="build-history-table"><div class="build-history-row head"><span>任务</span><span>模块</span><span>模式</span><span>环境</span><span>状态</span><span>创建时间</span><span>操作</span></div>' + rows + '</div>' : '<div class="panel-body"><p style="color:var(--muted)">暂无历史构建任务。</p></div>') + '</section>'
  }

  function buildExecutionResult() {
    const task = buildRuntime.task
    if (task && (state.buildTab === 'single') !== (task.mode === 'SINGLE')) return ''
    if (!task) {
      return '<div class="summary-stack"><section class="panel"><div class="panel-head"><div><h2>执行状态</h2><p style="color:var(--muted);margin-top:3px;font-size:12px">选择分支后开始构建</p></div><span class="badge">未开始</span></div><div class="panel-body"><div class="progress"><span style="width:0"></span></div></div></section><section class="panel"><div class="panel-head"><h2>实时日志</h2></div><div class="panel-body"><div class="terminal">构建开始后将在这里显示远端输出</div></div></section></div>'
    }
    const presentation = taskPresentation(task.status)
    const active = task.status === 'PENDING' || task.status === 'RUNNING'
    const message = escapeHtml(buildStatusMessage())
    const logs = visibleBuildLogs()
    return buildResults.html(task)
      + '<div class="summary-stack" data-build-execution="' + escapeHtml(task.id) + '">'
      + '<section class="panel br-status' + (active ? ' is-active' : '') + '">'
      + '<div class="panel-head"><div><h2>执行状态</h2><p aria-live="polite" title="' + message + '">' + message + '</p></div>'
      + '<span class="badge ' + presentation[1] + '">' + presentation[0] + ' ' + task.progress + '%</span></div>'
      + '<div class="panel-body"><div class="progress" role="progressbar" aria-label="构建进度" aria-valuenow="' + task.progress + '"><span style="width:' + task.progress + '%"></span></div></div></section>'
      + '<details class="panel br-logs" data-qw-open="build-logs-' + escapeHtml(task.id) + '-' + (active ? 'active' : 'finished') + '" ' + (task.status === 'SUCCEEDED' ? '' : 'open') + '><summary class="panel-head"><h2>执行日志</h2>'
      + '<span class="mono" style="color:var(--muted);font-size:12px" title="' + escapeHtml(task.id) + '">' + escapeHtml(task.id) + '</span></summary>'
      + '<div class="panel-body"><div class="build-log-toolbar"><input id="build-log-search" value="' + escapeHtml(buildRuntime.logQuery) + '" placeholder="搜索日志关键字">'
      + '<span>' + buildLogCount(logs) + '</span><button class="button small ghost" data-copy-build-logs>复制' + (buildRuntime.logQuery ? '搜索结果' : '全部日志') + '</button></div>'
      + '<div id="build-log-terminal" class="terminal build-terminal">' + (logs.length ? logs.slice(-500).map(buildLogLine).join('') : emptyBuildLogs())
      + '</div></div></details>' + buildDirectoryActions(task) + '</div>'
  }

  function buildStatusMessage() {
    return buildRuntime.reconnecting ? '实时日志连接中断，正在重连' : buildRuntime.latestMessage
  }

  function buildLogCount(logs) {
    return (buildRuntime.logQuery ? logs.length + ' / ' : '') + buildRuntime.logs.length + ' 条'
  }

  function buildLogLine(item) {
    return '<div data-log-sequence="' + escapeHtml(item.sequence) + '"><b>' + escapeHtml(item.time) + '</b> ' + escapeHtml(item.message) + '</div>'
  }

  function emptyBuildLogs() {
    return '<div>' + (buildRuntime.logQuery ? '没有匹配的日志' : '等待远端输出…') + '</div>'
  }

  function refreshBuildLogs(root, searchChanged = false) {
    const logs = visibleBuildLogs()
    const terminal = root.querySelector('#build-log-terminal')
    const follow = searchChanged || terminal.scrollHeight - terminal.clientHeight - terminal.scrollTop < 36
    const visible = logs.slice(-500)
    const first = String(visible[0]?.sequence)
    const count = root.querySelector('.build-log-toolbar span')
    const nextCount = buildLogCount(logs)
    if (count.textContent !== nextCount) count.textContent = nextCount
    if (searchChanged) {
      root.querySelector('[data-copy-build-logs]').textContent = buildRuntime.logQuery ? '复制搜索结果' : '复制全部日志'
      terminal.replaceChildren()
    }
    if (!visible.length) {
      if (searchChanged || terminal.firstElementChild?.hasAttribute('data-log-sequence')) terminal.innerHTML = emptyBuildLogs()
      return
    }
    // Keep existing rows in place while the rolling window advances.
    while (terminal.firstElementChild && terminal.firstElementChild.dataset.logSequence !== first) {
      terminal.firstElementChild.remove()
    }
    const added = visible.slice(terminal.childElementCount)
    if (added.length) terminal.insertAdjacentHTML('beforeend', added.map(buildLogLine).join(''))
    if (follow) terminal.scrollTop = terminal.scrollHeight
  }

  function refreshBuildExecution() {
    const task = buildRuntime.task
    const root = document.querySelector('[data-build-execution]')
    if (!root || root.dataset.buildExecution !== task?.id) return
    const status = root.querySelector('.br-status')
    const message = status.querySelector('p')
    const next = buildStatusMessage()
    if (message.textContent !== next) {
      message.title = next
      message.textContent = next
    }
    const progress = status.querySelector('.progress')
    const [label, tone] = taskPresentation(task.status)
    const badge = status.querySelector('.badge')
    const text = label + ' ' + task.progress + '%'
    if (badge.textContent !== text) {
      badge.className = 'badge ' + tone
      badge.textContent = text
      progress.setAttribute('aria-valuenow', String(task.progress))
      progress.firstElementChild.style.width = task.progress + '%'
    }
    refreshBuildLogs(root)
  }

  buildContent = function () {
    const environment = environments.find(item => item.id === state.selectedBuildEnvironment) || environments.find(item => item.type === 'build')
    if (state.buildTab === 'history') return buildTabs() + buildHistoryContent()
    if (!environment) {
      return buildTabs() + '<section class="panel"><div class="panel-body"><h2>尚未配置构建环境</h2><p style="margin-top:6px;color:var(--muted)">请先到资源中心新增构建环境，再返回创建构建任务。</p><button class="button primary" style="margin-top:14px" data-page="resources">打开资源中心</button></div></section>'
    }
    if (!environments.some(item => item.id === state.selectedBuildEnvironment)) state.selectedBuildEnvironment = environment.id
    const body = state.buildTab === 'single' ? singleBuildForm() : state.buildTab === 'compare' ? compareBuildForm() : buildConfig()
    if (state.buildTab === 'config') return environmentBar() + buildStorageSummary() + buildTabs() + body
    const completed = buildRuntime.task?.status === 'SUCCEEDED' && (state.buildTab === 'single') === (buildRuntime.task.mode === 'SINGLE')
    return environmentBar() + buildStorageSummary() + buildTabs() + '<details class="panel br-config" data-qw-open="build-config-' + escapeHtml(state.buildTab + '-' + (buildRuntime.task?.id || 'new') + '-' + (completed ? 'completed' : 'active')) + '" ' + (completed ? '' : 'open') + '><summary>构建配置 <span class="br-sub">· ' + escapeHtml(buildRuntime.task?.module || '选择模块与分支') + '</span></summary><div class="br-config-body">' + body + '</div></details><div style="margin-top:16px">' + buildExecutionResult() + '</div>'
  }

  async function loadBuildConfiguration() {
    try {
      buildRuntime.configuration = await request('/api/build-configuration')
      render(false)
    } catch (error) {
      buildRuntime.configuration = null
      showToast((error.message || '构建配置加载失败') + '，请确认后端已启动')
    }
  }

  async function loadBuildHistory() {
    try {
      buildRuntime.history = await request('/api/build-tasks')
      // Tasks left behind when switching subscriptions may have finished meanwhile.
      for (const task of tasks) {
        if (task.kind !== 'build' || task.status !== 'running' || task._apiId === buildRuntime.task?.id) continue
        const saved = buildRuntime.history.find(item => item.id === task._apiId)
        if (saved && (saved.status === 'SUCCEEDED' || saved.status === 'FAILED')) updateDashboardBuildTask(saved.id, saved.status)
      }
      if (state.platformDomain === 'container' && state.page === 'build' && state.buildTab === 'history') render(false)
    } catch (error) {
      buildRuntime.history = []
      showToast(error.message || '历史构建任务加载失败')
    }
  }

  async function loadBuildStorage(force = false) {
    const environment = environments.find(item => item.id === state.selectedBuildEnvironment) || environments.find(item => item.type === 'build')
    if (!environment?._apiId) return
    if (!force && buildRuntime.storageEnvironmentId === environment._apiId && (buildRuntime.storage || buildRuntime.storageLoading)) return
    buildRuntime.storageLoading = true
    buildRuntime.storageEnvironmentId = environment._apiId
    render(false)
    try {
      buildRuntime.storage = await request('/api/build-environments/' + environment._apiId + '/storage')
    } catch (error) {
      buildRuntime.storage = null
      showToast(error.message || '构建工作目录存储占用读取失败')
    } finally {
      buildRuntime.storageLoading = false
      render(false)
    }
  }

  const activeBuildTaskKey = 'container-ops-kit.active-build-task'

  async function viewBuildTask(id, restoring = false) {
    const selection = ++buildRuntime.selection
    try {
      const task = await request('/api/build-tasks/' + id)
      if (selection !== buildRuntime.selection) return
      selectBuildTask(task)
      if (restoring) state.page = 'build'
      state.buildTab = task.mode === 'COMPARE' ? 'compare' : 'single'
      localStorage.setItem(activeBuildTaskKey, task.id)
      render(!restoring)
    } catch (error) {
      if (selection !== buildRuntime.selection) return
      if (restoring) localStorage.removeItem(activeBuildTaskKey)
      else showToast(error.message || '任务详情加载失败')
    }
  }

  async function deleteBuildTask(id, deleteWorkspace) {
    const copy = deleteWorkspace
      ? '确定清理该任务的远端工作目录并删除历史记录吗？此操作无法恢复。'
      : '确定只删除该任务的历史记录吗？远端工作目录将保留。'
    if (!(await studioConfirm(copy))) return
    try {
      await request('/api/build-tasks/' + id + '?deleteWorkspace=' + deleteWorkspace, {method: 'DELETE'})
      if (buildRuntime.task?.id === id) {
        selectBuildTask(null)
        localStorage.removeItem(activeBuildTaskKey)
      }
      await loadBuildHistory()
      await loadDeploymentArtifacts()
      showToast(deleteWorkspace ? '远端目录和历史记录已清理' : '历史记录已删除')
    } catch (error) {
      showToast(error.message || '历史任务删除失败')
    }
  }

  function restoreActiveBuildTask() {
    const id = localStorage.getItem(activeBuildTaskKey)
    if (id) return viewBuildTask(id, true)
  }

  function branchPayload(values, prefix) {
    return {
      cbbWebDevBranch: values[prefix + 'CbbWebDevBranch'],
      archDesignBranch: values[prefix + 'ArchDesignBranch'],
      businessRepositories: businessPayload(prefix)
    }
  }

  createBuildTask = async function (mode = 'single') {
    const environment = environments.find(item => item.id === state.selectedBuildEnvironment) || environments.find(item => item.type === 'build')
    const form = document.querySelector(mode === 'compare' ? '#compare-build-form' : '#single-build-form')
    if (!environment?._apiId || !form || !form.reportValidity() || buildRuntime.starting) {
      if (!environment?._apiId) showToast('请先配置构建环境')
      return
    }
    const values = Object.fromEntries(new FormData(form))
    const body = mode === 'compare'
      ? {mode: 'COMPARE', environmentId: environment._apiId, module: values.module, baseline: branchPayload(values, 'baseline'), candidate: branchPayload(values, 'candidate')}
      : {mode: 'SINGLE', environmentId: environment._apiId, module: values.module, baseline: {cbbWebDevBranch: values.cbbWebDevBranch, archDesignBranch: values.archDesignBranch, businessRepositories: businessPayload('single')}, candidate: null}
    const selection = ++buildRuntime.selection
    buildRuntime.starting = true
    render(false)
    try {
      const task = await request('/api/build-tasks', {method: 'POST', body: JSON.stringify(body)})
      tasks.unshift({_apiId: task.id, id: 'build-' + task.id.slice(0, 8), kind: 'build', input: mode === 'compare' ? '双分支对比构建' : '单分支构建', environment: environment.name, status: 'running', statusLabel: '执行中', updated: '刚刚'})
      if (selection === buildRuntime.selection) {
        selectBuildTask(task)
        localStorage.setItem(activeBuildTaskKey, task.id)
      }
      loadBuildHistory()
      showToast('构建任务已开始')
    } catch (error) {
      showToast(error.message || '构建任务创建失败')
    } finally {
      buildRuntime.starting = false
      render(false)
    }
  }

  let buildLiveRenderTimer = null
  const buildLogTime = new Intl.DateTimeFormat('zh-CN', {hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false})

  function buildLogEntry(item) {
    return {sequence: item.sequence, time: buildLogTime.format(new Date(item.occurredAt)), message: item.message}
  }

  function selectBuildTask(task) {
    buildRuntime.eventSource?.close()
    buildRuntime.eventSource = null
    clearTimeout(buildLiveRenderTimer)
    buildLiveRenderTimer = null
    buildRuntime.reconnecting = false
    buildRuntime.task = task
    const active = task?.status === 'PENDING' || task?.status === 'RUNNING'
    const events = task?.events || []
    const logs = events.filter(item => item.type === 'LOG')
    buildRuntime.logs = (active ? logs.slice(-1000) : logs).map(buildLogEntry)
    if (!task) return
    updateDashboardBuildTask(task.id, task.status)
    if (!active) {
      buildRuntime.latestMessage = task.error || (task.status === 'SUCCEEDED' ? '构建任务执行成功' : '构建失败')
      return
    }
    const lastStep = events.findLast(item => item.type === 'TASK' || item.type === 'STEP')
    buildRuntime.latestMessage = lastStep?.message || '构建任务已创建'
    subscribeBuildTask(task, events.at(-1)?.sequence ?? 0)
  }

  function scheduleBuildLiveRender() {
    if (buildLiveRenderTimer) return
    buildLiveRenderTimer = setTimeout(() => {
      buildLiveRenderTimer = null
      refreshBuildExecution()
    }, 120)
  }

  function subscribeBuildTask(task, lastSequence) {
    const source = new EventSource('/api/build-tasks/' + task.id + '/events')
    buildRuntime.eventSource = source
    const current = () => buildRuntime.eventSource === source && buildRuntime.task === task
    source.onopen = () => {
      if (!current() || !buildRuntime.reconnecting) return
      buildRuntime.reconnecting = false
      scheduleBuildLiveRender()
    }
    source.onmessage = event => {
      if (!current()) return
      const item = JSON.parse(event.data)
      // A fresh subscription replays the ordered events already in the task snapshot.
      if (item.sequence <= lastSequence) return
      lastSequence = item.sequence
      buildRuntime.reconnecting = false
      if (item.type === 'LOG') {
        buildRuntime.logs.push(buildLogEntry(item))
        if (buildRuntime.logs.length > 1000) buildRuntime.logs.shift()
      } else if (item.type === 'TASK' || item.type === 'STEP') {
        buildRuntime.latestMessage = item.message
        task.progress = item.progress
        task.status = item.taskStatus
        updateDashboardBuildTask(task.id, task.status)
      }
      scheduleBuildLiveRender()
      if (task.status === 'SUCCEEDED' || task.status === 'FAILED') {
        source.close()
        request('/api/build-tasks/' + task.id).then(detail => {
          if (!current()) return
          selectBuildTask(detail)
          loadBuildHistory()
          if (document.querySelector('[data-build-execution]') || state.platformDomain === 'container' && state.page === 'dashboard') render(false)
          showToast(detail.status === 'SUCCEEDED' ? '构建成功' : detail.error || '构建失败')
        }).catch(() => {
          if (current() && document.querySelector('[data-build-execution]')) render(false)
        })
      }
    }
    source.onerror = () => {
      if (current() && (task.status === 'RUNNING' || task.status === 'PENDING')) {
        buildRuntime.reconnecting = true
        scheduleBuildLiveRender()
      }
    }
  }

  function updateDashboardBuildTask(taskId, status) {
    const task = tasks.find(item => item._apiId === taskId)
    if (!task) return
    task.status = status === 'SUCCEEDED' ? 'success' : status === 'FAILED' ? 'failed' : 'running'
    task.statusLabel = status === 'SUCCEEDED' ? '成功' : status === 'FAILED' ? '失败' : '执行中'
    task.updated = '刚刚'
  }

  const deploymentRuntime = {
    artifacts: [],
    artifactId: '',
    candidates: null,
    serviceQuery: '',
    selectedServices: new Set(),
    namespace: '',
    task: null,
    activeService: '',
    logs: [],
    eventSource: null,
    busy: false
  }
  const activeDeploymentTaskKey = 'container-ops-kit.active-deployment-task'
  const deploymentEventSequenceKey = id => 'container-ops-kit.deployment-event-sequence.' + id
  const deploymentEventLogKey = id => 'container-ops-kit.deployment-event-log.' + id

  function saveDeploymentSelection() {
    const environment = environments.find(item => item.id === state.selectedContainerEnvironment) || environments.find(item => item.type === 'container')
    const module = deploymentRuntime.candidates?.module || deploymentRuntime.artifacts.find(item => String(item.id) === String(deploymentRuntime.artifactId))?.module
    if (!environment?._apiId || !module || !deploymentRuntime.namespace) return
    persistDeploymentSelection(localStorage, {
      environmentId: environment._apiId,
      module,
      namespace: deploymentRuntime.namespace,
      services: [...deploymentRuntime.selectedServices]
    })
  }

  function restoreDeploymentServices(namespace) {
    const environment = environments.find(item => item.id === state.selectedContainerEnvironment) || environments.find(item => item.type === 'container')
    const module = deploymentRuntime.artifacts.find(item => String(item.id) === String(deploymentRuntime.artifactId))?.module
    if (deploymentRuntime.task || !environment?._apiId || !module || !namespace) return
    const saved = loadDeploymentSelection(localStorage, environment._apiId, module)
    if (!saved || saved.namespace !== namespace) return
    const deployable = new Set((deploymentRuntime.candidates?.workloads || []).filter(item => item.deployable).map(item => item.name))
    saved.services.filter(item => deployable.has(item)).forEach(item => deploymentRuntime.selectedServices.add(item))
    render(false)
  }

  const stagePresentation = {
    ANALYZED: ['已分析', 'brand'],
    GENERATED: ['已生成', 'violet'],
    RENDERED: ['渲染通过', 'green'],
    DEPLOYING: ['部署中', 'brand'],
    SUCCEEDED: ['成功', 'green'],
    FAILED: ['失败', 'red']
  }
  const deploymentStatusPresentation = {
    PENDING: '等待分析',
    ANALYZING: '分析中',
    AWAITING_REVIEW: '待审阅',
    PREPARING: '准备部署',
    DEPLOYING: '部署中',
    SUCCEEDED: '成功',
    FAILED: '失败'
  }

  function visibleDeploymentWorkloads() {
    const workloads = deploymentRuntime.candidates?.workloads || []
    const query = deploymentRuntime.serviceQuery.trim().toLocaleLowerCase()
    return query ? workloads.filter(item => item.name.toLocaleLowerCase().includes(query)) : workloads
  }

  function deploymentServicePicker() {
    const candidate = deploymentRuntime.candidates
    if (!candidate) return ''
    const visible = visibleDeploymentWorkloads()
    const selected = deploymentRuntime.selectedServices
    const deployable = candidate.workloads.filter(item => item.deployable)
    const selectable = visible.filter(item => item.deployable)
    const rows = visible.map(item => '<label class="deployment-service-option ' + (item.deployable ? '' : 'unavailable') + '"><input type="checkbox" name="deploymentService" value="' + escapeHtml(item.name) + '" ' + (selected.has(item.name) ? 'checked' : '') + ' ' + (item.deployable ? '' : 'disabled') + '><span><strong>' + escapeHtml(item.name) + '</strong><small>' + (item.kind === 'STATEFUL_SET' ? 'StatefulSet' : item.kind === 'DEPLOYMENT' ? 'Deployment' : '工作负载') + (item.deployable ? '' : ' · 不可部署') + '</small></span></label>').join('')
    const empty = candidate.workloads.length ? '没有匹配的工作负载' : '当前命名空间没有 Deployment 或 StatefulSet'
    return '<div class="deployment-service-picker"><div class="deployment-service-toolbar"><input id="deployment-service-search" value="' + escapeHtml(deploymentRuntime.serviceQuery) + '" placeholder="搜索工作负载名称"><span data-deployment-selection-count>已选 ' + selected.size + ' / ' + deployable.length + ' 个可部署服务</span><button type="button" class="button small ghost" data-select-visible-services ' + (!selectable.length ? 'disabled' : '') + '>选择搜索结果</button><button type="button" class="button small ghost" data-clear-deployment-services ' + (!selected.size ? 'disabled' : '') + '>清空</button></div><div class="deployment-service-options">' + (rows || '<div class="environment-empty">' + empty + '</div>') + '</div></div>'
  }

  function updateDeploymentPickerSelection() {
    const selected = deploymentRuntime.selectedServices
    const deployableCount = (deploymentRuntime.candidates?.workloads || []).filter(item => item.deployable).length
    document.querySelectorAll('input[name="deploymentService"]').forEach(input => { input.checked = selected.has(input.value) })
    const count = document.querySelector('[data-deployment-selection-count]')
    if (count) count.textContent = '已选 ' + selected.size + ' / ' + deployableCount + ' 个可部署服务'
    const clear = document.querySelector('[data-clear-deployment-services]')
    if (clear) clear.disabled = !selected.size
    document.querySelectorAll('[data-create-deploy-task]').forEach(button => { button.disabled = deploymentRuntime.busy || !selected.size })
  }

  function deploymentServiceRows(task) {
    if (!task) return ''
    return Object.entries(task.services).map(([name, service]) => {
      const presentation = service ? stagePresentation[service.stage] || ['处理中', 'brand'] : ['分析中', 'brand']
      const errors = service ? [...(service.errors || []), service.stageError].filter(Boolean).join('；') : '正在从构建机和 OM 采集数据'
      const selectable = task.mode === 'REVIEW' && task.status === 'AWAITING_REVIEW'
      const checkbox = selectable ? '<input type="checkbox" name="reviewDeploymentService" value="' + escapeHtml(name) + '" ' + (deploymentRuntime.selectedServices.has(name) ? 'checked' : '') + ' aria-label="选择部署 ' + escapeHtml(name) + '">' : ''
      return '<div class="deployment-service-row ' + (deploymentRuntime.activeService === name ? 'active' : '') + '">' + checkbox + '<button type="button" data-deployment-service="' + escapeHtml(name) + '"><span><strong>' + escapeHtml(name) + '</strong><small>' + escapeHtml(errors || ((service?.replaceItems?.length || 0) + ' 项自动替换')) + '</small></span></button><span class="badge ' + presentation[1] + '">' + presentation[0] + '</span></div>'
    }).join('')
  }

  const deploymentValueDrafts=new Map()
  document.addEventListener('input',event=>{const key=event.target.dataset?.deploymentDraftKey;if(key){deploymentValueDrafts.set(key,event.target.value);if(deploymentValueDrafts.size>200)deploymentValueDrafts.delete(deploymentValueDrafts.keys().next().value)}})

  function deploymentDetails() {
    const task = deploymentRuntime.task
    if (task?.mode === 'QUICK') return ''
    const service = task?.services?.[deploymentRuntime.activeService]
    if (!service) return '<section class="panel deployment-editor-panel"><div class="panel-body"><div class="environment-empty">分析完成后可查看替换项并编辑 values.yaml。</div></div></section>'
    const replaces = (service.replaceItems || []).map(item => '<div class="replacement-row"><span>' + escapeHtml(item.location) + '</span><strong class="mono">' + escapeHtml(item.key) + '</strong><del>' + escapeHtml(item.oldValue) + '</del><ins>' + escapeHtml(item.newValue) + '</ins></div>').join('') || '<div class="environment-empty">没有自动替换项</div>'
    return '<section class="panel deployment-editor-panel"><div class="panel-head deployment-editor-head"><div><h2>' + escapeHtml(service.service) + '</h2><p>values.yaml · 未解析镜像：' + escapeHtml((service.unresolvedImages || []).join('、') || '无') + '</p></div><button class="button primary small" data-deployment-save-values>保存 values.yaml</button></div><div class="panel-body deployment-editor-body"><details class="deployment-replacements" ' + ((service.replaceItems || []).length ? 'open' : '') + '><summary><span>自动替换预览</span><span class="badge">' + (service.replaceItems || []).length + ' 项</span></summary><div class="replacement-list">' + replaces + '</div></details><div class="deployment-code-head"><span>values.yaml</span><small>可直接编辑，保存后会重新校验配置</small></div><textarea id="deployment-values" data-deployment-draft-key="' + escapeHtml(task.id+':'+task.revision+':'+service.service) + '" class="deployment-values mono" spellcheck="false">' + escapeHtml(deploymentValueDrafts.get(task.id+':'+task.revision+':'+service.service) ?? service.values ?? '') + '</textarea></div></section>'
  }

  function deploymentContent() {
    if(deploymentHistory.state.open)return pageTitle('部署','查看与管理已保存的部署任务。')+deploymentHistory.tabs()+deploymentHistory.html()
    const environment = environments.find(item => item.id === state.selectedContainerEnvironment) || environments.find(item => item.type === 'container')
    if (!environment) return pageTitle('部署', '选择成功产物和容器环境，完成校验后部署。') + deploymentHistory.tabs() + '<section class="panel empty"><div><h2>尚未配置容器环境</h2><button class="button primary" style="margin-top:18px" data-page="resources">打开资源中心</button></div></section>'
    if (!environments.some(item => item.id === state.selectedContainerEnvironment)) state.selectedContainerEnvironment = environment.id
    const artifactOptions = deploymentRuntime.artifacts.map(item => '<option value="' + item.id + '" ' + (String(item.id) === String(deploymentRuntime.artifactId) ? 'selected' : '') + '>' + escapeHtml(item.buildTaskId.slice(0, 8)) + ' · ' + escapeHtml(item.module) + ' · ' + escapeHtml(item.archDesignBranch) + ' · ' + new Date(item.createdAt).toLocaleString('zh-CN') + '</option>').join('')
    const candidate = deploymentRuntime.candidates
    const task = deploymentRuntime.task
    const selectedReviewTask = task?.status === 'AWAITING_REVIEW' ? {...task, services: Object.fromEntries(Object.entries(task.services || {}).filter(([name]) => deploymentRuntime.selectedServices.has(name)))} : task
    const reviewBlockers = deploymentReviewBlockers(selectedReviewTask)
    const reviewWarnings = deploymentReviewWarnings(selectedReviewTask)
    const canDeploy = deploymentRuntime.selectedServices.size > 0 && canDeployReviewedTask(selectedReviewTask)
    const progress = deploymentProgress(task, deploymentRuntime.logs)
    const canReviewFailure = canConvertFailedQuickDeploymentToReview(task)
    const namespaces = candidate ? candidate.namespaces.map(item => '<option value="' + escapeHtml(item) + '" ' + (deploymentRuntime.namespace === item ? 'selected' : '') + '>' + escapeHtml(item) + '</option>').join('') : ''
    const serviceSelection = candidate && deploymentRuntime.namespace
      ? deploymentServicePicker() + '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px"><button class="button" data-create-deploy-task="REVIEW" ' + (deploymentRuntime.busy || !deploymentRuntime.selectedServices.size ? 'disabled' : '') + '>分析并审阅</button><button class="button primary" data-create-deploy-task="QUICK" ' + (deploymentRuntime.busy || !deploymentRuntime.selectedServices.size ? 'disabled' : '') + '>快速部署</button></div>'
      : candidate ? '<div class="environment-empty">选择命名空间后读取其中可部署的服务</div>' : ''
    const visibleLogs = deploymentRuntime.logs.slice(-500)
    const logs = visibleLogs.length ? visibleLogs.map(item => '<div class="deployment-log-line"><b>' + escapeHtml(item.time) + '</b><span class="deployment-log-stage">' + escapeHtml(item.stage) + '</span><span>' + escapeHtml((item.service ? item.service + ' · ' : '') + item.message) + '</span></div>').join('') : '<div class="deployment-log-empty">部署阶段日志将在这里显示</div>'
    const inputPanel = '<section class="panel"><div class="panel-head"><div><h2>部署输入</h2><p style="color:var(--muted);margin-top:3px;font-size:12px">先连接当前容器环境，再选择实际命名空间</p></div><span class="badge red">uninstall → install</span></div><div class="panel-body"><div class="form-grid"><div class="field wide"><label>成功构建产物</label><select id="deployment-artifact" ' + (deploymentRuntime.busy ? 'disabled' : '') + '><option value="">请选择</option>' + artifactOptions + '</select></div><div class="field"><label>模块</label><input readonly value="' + escapeHtml(candidate?.module || deploymentRuntime.artifacts.find(item => String(item.id) === String(deploymentRuntime.artifactId))?.module || '—') + '"></div><div class="field"><label>命名空间</label><select id="deployment-namespace" ' + (!candidate ? 'disabled' : '') + '><option value="">请选择命名空间</option>' + namespaces + '</select></div></div><div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="button" data-deployment-candidates ' + (!deploymentRuntime.artifactId || deploymentRuntime.busy ? 'disabled' : '') + '>连接环境并读取命名空间</button></div>' + serviceSelection + '</div></section>'
    return pageTitle('部署', '从成功构建产物生成 Chart，校验后执行覆盖式重装。') + containerEnvironmentBar() + deploymentHistory.tabs()
      + (task ? '' : inputPanel)
      + (task ? '<section class="panel deployment-overview"><div class="panel-head"><div><h2>' + (task.mode === 'QUICK' ? '快速部署' : '审阅部署') + '</h2><p class="mono">任务 ' + escapeHtml(task.id) + '</p></div><span class="badge">' + escapeHtml(deploymentStatusPresentation[task.status] || task.status) + ' · revision ' + task.revision + '</span></div><div class="panel-body"><div class="deployment-progress"><div><strong>' + escapeHtml(progress.label) + '</strong><span>' + progress.percent + '%</span></div><progress max="100" value="' + progress.percent + '"></progress></div><div class="deployment-actions">' + (task.status === 'AWAITING_REVIEW' ? '<button class="button primary" data-deployment-action ' + (!canDeploy || deploymentRuntime.busy ? 'disabled' : '') + '>部署已选服务（' + deploymentRuntime.selectedServices.size + '）</button>' + (reviewBlockers.length ? '<div class="deployment-blockers"><strong>暂不能部署已选服务</strong>' + reviewBlockers.map(item => '<span>' + escapeHtml(item) + '</span>').join('') + '</div>' : '<div class="deployment-ready">已选服务可以部署。未解析的可选版本将在 Helm 渲染阶段继续校验。</div>') + (reviewWarnings.length ? '<div class="deployment-warnings"><strong>提示</strong>' + reviewWarnings.map(item => '<span>' + escapeHtml(item) + '</span>').join('') + '</div>' : '') : '') + (canReviewFailure ? '<button class="button primary" data-review-failed-deployment>转为审阅部署</button>' : '') + (['SUCCEEDED', 'FAILED'].includes(task.status) ? '<button class="button" data-repeat-deployment>使用相同输入重新部署</button>' : '') + '</div></div></section><div class="deployment-workspace ' + (task.mode === 'QUICK' ? 'quick' : '') + '"><section class="panel deployment-services-panel"><div class="panel-head"><h2>服务进度</h2><span>' + (task.status === 'AWAITING_REVIEW' ? '已选 ' + deploymentRuntime.selectedServices.size + ' / ' : '') + Object.keys(task.services).length + ' 个服务</span></div><div class="panel-body"><div class="deployment-service-list">' + deploymentServiceRows(task) + '</div></div></section>' + deploymentDetails() + '</div><details class="panel deployment-log-disclosure" data-qw-open="deployment-logs-' + escapeHtml(task.id) + '"><summary class="deployment-log-summary">执行日志 <small>展开查看原始执行过程</small></summary><section class="panel deployment-log-panel"><div class="panel-head"><div><h2>执行日志</h2><p>持续显示分析、渲染和安装进度</p></div><div class="deployment-log-actions"><span>' + visibleLogs.length + ' 条</span><button class="button small ghost" data-copy-deployment-logs ' + (!visibleLogs.length ? 'disabled' : '') + '>复制日志</button></div></div><div class="panel-body"><div id="deployment-log-terminal" class="terminal deployment-log-terminal">' + logs + '</div></div></section></details>' : '')
  }

  const originalCommonPage = commonPage
  commonPage = function (page) {
    return page === 'deploy' ? deploymentContent() : originalCommonPage(page)
  }

  async function loadDeploymentArtifacts() {
    try {
      deploymentRuntime.artifacts = await request('/api/build-artifacts')
      if (!deploymentRuntime.artifacts.some(item => String(item.id) === String(deploymentRuntime.artifactId))) {
        deploymentRuntime.artifactId = deploymentRuntime.artifacts.length ? String(deploymentRuntime.artifacts[0].id) : ''
        deploymentRuntime.candidates = null
        deploymentRuntime.selectedServices.clear()
        deploymentRuntime.serviceQuery = ''
        deploymentRuntime.namespace = ''
        deploymentRuntime.task = null
      }
      render(false)
    } catch (error) {
      showToast(error.message || '构建产物加载失败')
    }
  }

  async function loadDeploymentCandidates(namespace = '') {
    const environment = environments.find(item => item.id === state.selectedContainerEnvironment) || environments.find(item => item.type === 'container')
    if (!deploymentRuntime.artifactId || !environment?._apiId) return showToast('请选择构建产物和容器环境')
    deploymentRuntime.busy = true
    if (!namespace) deploymentRuntime.candidates = null
    else deploymentRuntime.candidates = {...deploymentRuntime.candidates, workloads: []}
    deploymentRuntime.selectedServices.clear()
    deploymentRuntime.serviceQuery = ''
    deploymentRuntime.namespace = namespace
    render(false)
    try {
      const namespaceParameter = namespace ? '&namespace=' + encodeURIComponent(namespace) : ''
      deploymentRuntime.candidates = await request('/api/deployment-candidates?artifactId=' + encodeURIComponent(deploymentRuntime.artifactId) + '&environmentId=' + encodeURIComponent(environment._apiId) + namespaceParameter)
      if (namespace && !deploymentRuntime.candidates.namespaces.includes(namespace)) deploymentRuntime.namespace = ''
    } catch (error) {
      showToast(error.message || '候选数据读取失败')
    } finally {
      deploymentRuntime.busy = false
      render(false)
    }
  }

  async function startDeployment(mode) {
    const environment = environments.find(item => item.id === state.selectedContainerEnvironment) || environments.find(item => item.type === 'container')
    const services = [...deploymentRuntime.selectedServices]
    const namespace = deploymentRuntime.namespace
    const artifactId = Number(deploymentRuntime.artifactId)
    if (!services.length || !namespace || !environment?._apiId) return showToast('请选择命名空间和至少一个服务')
    if (mode === 'QUICK' && !(await studioConfirm('确认快速部署到 ' + environment.name + ' / ' + namespace + '：' + services.join('、') + '\n\n系统将执行覆盖式重装，开始后无需再次确认。'))) return
    deploymentRuntime.busy = true
    render(false)
    try {
      deploymentRuntime.task = await request('/api/deployment-tasks', {method: 'POST', body: JSON.stringify({mode, artifactId, environmentId: environment._apiId, namespace, services})})
      localStorage.setItem(activeDeploymentTaskKey, deploymentRuntime.task.id)
      localStorage.removeItem(deploymentEventSequenceKey(deploymentRuntime.task.id))
      localStorage.removeItem(deploymentEventLogKey(deploymentRuntime.task.id))
      deploymentRuntime.activeService = services[0]
      deploymentRuntime.logs = []
      subscribeDeployment(deploymentRuntime.task.id)
    } catch (error) {
      showToast(error.message || '部署任务启动失败')
    } finally {
      deploymentRuntime.busy = false
      render(false)
    }
  }

  let deploymentLiveRefreshTimer = null
  let deploymentRefreshInFlight = false
  let deploymentRefreshQueuedId = ''
  let pendingDeploymentEventSequence = ''

  async function refreshDeploymentLive(id) {
    if (deploymentRuntime.task?.id !== id) return
    if (deploymentRefreshInFlight) {
      deploymentRefreshQueuedId = id
      return
    }
    deploymentRefreshInFlight = true
    deploymentRefreshQueuedId = ''
    if (pendingDeploymentEventSequence) localStorage.setItem(deploymentEventSequenceKey(id), pendingDeploymentEventSequence)
    localStorage.setItem(deploymentEventLogKey(id), JSON.stringify(deploymentRuntime.logs))
    try {
      const value = await request('/api/deployment-tasks/' + id)
      if (deploymentRuntime.task?.id === id) deploymentRuntime.task = value
    } catch {
      // SSE 会继续重连；瞬时详情请求失败不覆盖当前任务状态。
    } finally {
      deploymentRefreshInFlight = false
      if (deploymentRuntime.task?.id === id) render(false)
      if (deploymentRefreshQueuedId) scheduleDeploymentLiveRefresh(deploymentRefreshQueuedId)
    }
  }

  function scheduleDeploymentLiveRefresh(id, immediate = false) {
    deploymentRefreshQueuedId = id
    if (immediate && deploymentLiveRefreshTimer) clearTimeout(deploymentLiveRefreshTimer)
    if ((deploymentLiveRefreshTimer && !immediate) || deploymentRefreshInFlight) return
    deploymentLiveRefreshTimer = setTimeout(() => {
      deploymentLiveRefreshTimer = null
      const queuedId = deploymentRefreshQueuedId
      deploymentRefreshQueuedId = ''
      refreshDeploymentLive(queuedId)
    }, immediate ? 0 : 150)
  }

  function subscribeDeployment(id) {
    deploymentRuntime.eventSource?.close()
    if (deploymentLiveRefreshTimer) clearTimeout(deploymentLiveRefreshTimer)
    deploymentLiveRefreshTimer = null
    deploymentRefreshQueuedId = ''
    const afterSequence = localStorage.getItem(deploymentEventSequenceKey(id)) || '0'
    pendingDeploymentEventSequence = afterSequence
    const source = new EventSource('/api/deployment-tasks/' + id + '/events?afterSequence=' + encodeURIComponent(afterSequence))
    deploymentRuntime.eventSource = source
    source.onmessage = event => {
      const item = JSON.parse(event.data)
      if (event.lastEventId) pendingDeploymentEventSequence = event.lastEventId
      deploymentRuntime.logs.push({time: new Date(item.occurredAt).toLocaleTimeString('zh-CN', {hour12: false}), ...item})
      deploymentRuntime.logs = deploymentRuntime.logs.slice(-500)
      scheduleDeploymentLiveRefresh(id)
    }
    source.addEventListener('expired', event => {
      source.close()
      if (deploymentRuntime.task?.id !== id) return
      deploymentRuntime.eventSource = null
      if (deploymentLiveRefreshTimer) clearTimeout(deploymentLiveRefreshTimer)
      deploymentLiveRefreshTimer = null
      deploymentRefreshQueuedId = ''
      deploymentRuntime.task = null
      deploymentRuntime.logs = []
      localStorage.removeItem(activeDeploymentTaskKey)
      localStorage.removeItem(deploymentEventSequenceKey(id))
      localStorage.removeItem(deploymentEventLogKey(id))
      render(false)
      showToast(event.data || '服务已重启，请重新分析')
    })
  }

  async function restoreActiveDeploymentTask() {
    const id = localStorage.getItem(activeDeploymentTaskKey)
    if (!id) return
    try {
      const task = await request('/api/deployment-tasks/' + id)
      deploymentRuntime.task = task
      deploymentRuntime.artifactId = String(task.artifactId)
      deploymentRuntime.namespace = task.namespace
      deploymentRuntime.selectedServices = new Set(Object.keys(task.services))
      deploymentRuntime.activeService = Object.keys(task.services)[0] || ''
      deploymentRuntime.logs = JSON.parse(localStorage.getItem(deploymentEventLogKey(id)) || '[]')
      subscribeDeployment(id)
      render(false)
    } catch {
      localStorage.removeItem(activeDeploymentTaskKey)
    }
  }

  const deploymentHistory=createDeploymentHistory({request,render,escapeHtml,openTask:async id=>{await openDeploymentTask(id)},removed:id=>{
    localStorage.removeItem(deploymentEventSequenceKey(id));localStorage.removeItem(deploymentEventLogKey(id));
    if(localStorage.getItem(activeDeploymentTaskKey)===id)localStorage.removeItem(activeDeploymentTaskKey);
    if(deploymentRuntime.task?.id===id){deploymentRuntime.eventSource?.close();deploymentRuntime.eventSource=null;clearTimeout(deploymentLiveRefreshTimer);deploymentLiveRefreshTimer=null;deploymentRefreshQueuedId='';deploymentRuntime.task=null;deploymentRuntime.logs=[];}
  }})
  async function openDeploymentTask(id){
    try{const task=await request('/api/deployment-tasks/'+id);deploymentRuntime.task=task;const target=environments.find(e=>e._apiId===task.environmentId&&e.type==='container');if(target)state.selectedContainerEnvironment=target.id;deploymentRuntime.artifactId=String(task.artifactId);deploymentRuntime.namespace=task.namespace;deploymentRuntime.selectedServices=new Set(Object.keys(task.services));deploymentRuntime.activeService=Object.keys(task.services)[0]||'';deploymentRuntime.logs=JSON.parse(localStorage.getItem(deploymentEventLogKey(id))||'[]');localStorage.setItem(activeDeploymentTaskKey,id);subscribeDeployment(id);deploymentHistory.state.open=false;render(false)}catch(error){showToast(error.message||'部署任务详情读取失败')}
  }
  // Navigation from the global overview loads an existing task; it never starts or retries one.
  document.addEventListener('platform-open-delivery-task', async event => {
    const {kind,id}=event.detail || {}
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/i.test(id))return
    if(kind==='build')return viewBuildTask(id)
    if(kind!=='deploy')return
    await openDeploymentTask(id)
  })

  createDeployTask = event => startDeployment(event?.currentTarget?.dataset?.createDeployTask || 'REVIEW')

  async function deploymentAction() {
    const task = deploymentRuntime.task
    if (!task || deploymentRuntime.busy) return
    const services = [...deploymentRuntime.selectedServices].filter(name => task.services[name])
    if (!services.length) return showToast('请至少选择一个需要部署的服务')
    if (!(await studioConfirm('确认部署已选服务：' + services.join('、') + '\n\n系统将依次生成 Chart、执行渲染校验和覆盖式重装。确定继续吗？'))) return
    deploymentRuntime.busy = true
    render(false)
    try {
      deploymentRuntime.task = await request('/api/deployment-tasks/' + task.id + '/execution', {method: 'POST', body: JSON.stringify({expectedRevision: task.revision, services})})
      showToast('部署任务已开始，服务将串行执行')
    } catch (error) {
      deploymentRuntime.task = await request('/api/deployment-tasks/' + task.id).catch(() => deploymentRuntime.task)
      showToast(error.message || '阶段执行失败')
    } finally {
      deploymentRuntime.busy = false
      render(false)
    }
  }

  async function saveDeploymentValues() {
    const task = deploymentRuntime.task
    const service = deploymentRuntime.activeService
    const values = document.querySelector('#deployment-values')?.value
    if (!task || !service || values == null) return
    try {
      deploymentRuntime.task = await request('/api/deployment-tasks/' + task.id + '/services/' + encodeURIComponent(service) + '/values', {method: 'PUT', body: JSON.stringify({values})})
      const key=task.id+':'+task.revision+':'+service,draft=deploymentValueDrafts.get(key)
      deploymentValueDrafts.delete(key)
      if(draft!==undefined&&draft!==values)deploymentValueDrafts.set(task.id+':'+deploymentRuntime.task.revision+':'+service,draft)
      render(false)
      const blockers = deploymentReviewBlockers(deploymentRuntime.task)
      const warnings = deploymentReviewWarnings(deploymentRuntime.task)
      showToast(blockers.length ? 'values.yaml 已保存，请处理左侧显示的阻塞项' : warnings.length ? 'values.yaml 已保存；可选版本未解析，但不阻塞审阅部署' : 'values.yaml 已保存，现在可以确认配置并部署')
    } catch (error) {
      showToast(error.message || 'values.yaml 保存失败')
    }
  }

  document.addEventListener('change', function (event) {
    if (event.target.name === 'reviewDeploymentService') {
      if (event.target.checked) deploymentRuntime.selectedServices.add(event.target.value)
      else deploymentRuntime.selectedServices.delete(event.target.value)
      render(false)
      return
    }
    if (event.target.id === 'deployment-artifact') {
      deploymentRuntime.artifactId = event.target.value
      deploymentRuntime.candidates = null
      deploymentRuntime.selectedServices.clear()
      deploymentRuntime.serviceQuery = ''
      deploymentRuntime.namespace = ''
      deploymentRuntime.task = null
      render(false)
      return
    }
    if (event.target.id === 'container-environment-selector') {
      if (deploymentRuntime.task) {
        const taskEnvironment = environments.find(item => item._apiId === deploymentRuntime.task.environmentId)
        if (taskEnvironment) state.selectedContainerEnvironment = taskEnvironment.id
        render(false)
        showToast('请先使用重新部署入口退出当前任务')
        return
      }
      deploymentRuntime.candidates = null
      deploymentRuntime.selectedServices.clear()
      deploymentRuntime.serviceQuery = ''
      deploymentRuntime.namespace = ''
      deploymentRuntime.task = null
      deploymentRuntime.eventSource?.close()
      render(false)
      return
    }
    if (event.target.id === 'deployment-namespace') {
      deploymentRuntime.task = null
      deploymentRuntime.eventSource?.close()
      return loadDeploymentCandidates(event.target.value).then(() => restoreDeploymentServices(event.target.value))
    }
    if (event.target.name === 'deploymentService') {
      if (event.target.checked) deploymentRuntime.selectedServices.add(event.target.value)
      else deploymentRuntime.selectedServices.delete(event.target.value)
      saveDeploymentSelection()
      updateDeploymentPickerSelection()
    }
  })

  document.addEventListener('input', function (event) {
    if (event.target.id === 'deployment-service-search') {
      const cursor = event.target.selectionStart
      deploymentRuntime.serviceQuery = event.target.value
      render(false)
      const search = document.querySelector('#deployment-service-search')
      search?.focus()
      search?.setSelectionRange(cursor, cursor)
      return
    }
    if (event.target.id !== 'build-log-search') return
    buildRuntime.logQuery = event.target.value
    refreshBuildLogs(event.target.closest('[data-build-execution]'), true)
  })

  document.addEventListener('click', function (event) {
    if (event.target.closest?.('[data-select-visible-services]')) {
      visibleDeploymentWorkloads().filter(item => item.deployable).forEach(item => deploymentRuntime.selectedServices.add(item.name))
      saveDeploymentSelection()
      updateDeploymentPickerSelection()
      return
    }
    if (event.target.closest?.('[data-clear-deployment-services]')) {
      deploymentRuntime.selectedServices.clear()
      saveDeploymentSelection()
      updateDeploymentPickerSelection()
      return
    }
    const toggle = event.target.closest?.('[data-env-expand]')
    if (toggle) {
      const id = toggle.dataset.envExpand
      const panel = document.getElementById('extra-' + id)
      const open = panel.hidden
      if (open) openEnvironmentRows.add(id)
      else {
        openEnvironmentRows.delete(id)
        const credentials = panel.querySelector('[data-toggle-container-details]')
        if (credentials) toggleCredentials(credentials, false)
      }
      panel.hidden = !open
      toggle.textContent = open ? '收起' : '详情'
      toggle.setAttribute('aria-expanded', String(open))
      return
    }
    const containerDetailsButton = event.target.closest?.('[data-toggle-container-details]')
    if (containerDetailsButton) {
      toggleCredentials(containerDetailsButton, containerDetailsButton.getAttribute('aria-expanded') !== 'true')
      return
    }
    if (event.target.closest?.('[data-deployment-candidates]')) return loadDeploymentCandidates()
    const service = event.target.closest?.('[data-deployment-service]')
    if (service) {
      deploymentRuntime.activeService = service.dataset.deploymentService
      render(false)
      return
    }
    const action = event.target.closest?.('[data-deployment-action]')
    if (action) return deploymentAction()
    if (event.target.closest?.('[data-review-failed-deployment]')) {
      const id = deploymentRuntime.task?.id
      deploymentRuntime.eventSource?.close()
      deploymentRuntime.task = null
      deploymentRuntime.logs = []
      localStorage.removeItem(activeDeploymentTaskKey)
      if (id) localStorage.removeItem(deploymentEventSequenceKey(id))
      if (id) localStorage.removeItem(deploymentEventLogKey(id))
      render(false)
      return startDeployment('REVIEW')
    }
    if (event.target.closest?.('[data-repeat-deployment]')) {
      const id = deploymentRuntime.task?.id
      deploymentRuntime.eventSource?.close()
      deploymentRuntime.task = null
      deploymentRuntime.logs = []
      localStorage.removeItem(activeDeploymentTaskKey)
      if (id) localStorage.removeItem(deploymentEventSequenceKey(id))
      if (id) localStorage.removeItem(deploymentEventLogKey(id))
      render(false)
      return
    }
    if (event.target.closest?.('[data-copy-deployment-logs]')) {
      const lines = deploymentRuntime.logs.slice(-500)
      if (!lines.length) return showToast('没有可复制的部署日志')
      return copyText(lines.map(item => item.time + ' [' + item.stage + '] ' + (item.service ? item.service + ' · ' : '') + item.message).join('\n'), '部署日志已复制')
    }
    if (event.target.closest?.('[data-deployment-save-values]')) return saveDeploymentValues()
  })

  document.addEventListener('click', function (event) {
    const testButton = event.target.closest?.('[data-drawer-test]')
    if (testButton) {
      event.preventDefault()
      event.stopImmediatePropagation()
      previewConnection()
      return
    }
    const copyButton = event.target.closest?.('[data-copy-credential]')
    if (!copyButton) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const environment = environments.find(item => item.id === copyButton.dataset.environmentId)
    const value = environment?.[copyButton.dataset.copyCredential]
    if (!value) {
      showToast('该凭据尚未配置')
      return
    }
    copyText(value, '已复制')
  }, true)

  document.addEventListener('change', function (event) {
    if (event.target.id === 'build-environment-selector') {
      buildRuntime.storage = null
      buildRuntime.storageEnvironmentId = null
      loadBuildStorage(true)
    }
  })

  document.addEventListener('click', function (event) {
    const pathButton = event.target.closest?.('[data-copy-build-path]')
    if (pathButton) return copyText(pathButton.dataset.copyBuildPath, '编译目录已复制')
    const cdButton = event.target.closest?.('[data-copy-build-cd]')
    if (cdButton) return copyText("cd '" + cdButton.dataset.copyBuildCd.replace(/'/g, "'\\''") + "'", 'cd 命令已复制')
    const viewButton = event.target.closest?.('[data-view-build-task]')
    if (viewButton) return viewBuildTask(viewButton.dataset.viewBuildTask)
    const deleteButton = event.target.closest?.('[data-delete-build-task]')
    if (deleteButton) return deleteBuildTask(deleteButton.dataset.deleteBuildTask, false)
    const cleanButton = event.target.closest?.('[data-clean-build-task]')
    if (cleanButton) return deleteBuildTask(cleanButton.dataset.cleanBuildTask, true)
    if (event.target.closest?.('[data-refresh-build-history]')) return loadBuildHistory()
    if (event.target.closest?.('[data-refresh-build-storage]')) return loadBuildStorage(true)
    if (event.target.closest?.('[data-copy-build-logs]')) {
      const logs = visibleBuildLogs()
      if (!logs.length) return showToast('没有可复制的日志')
      return copyText(logs.map(item => item.time + ' ' + item.message).join('\n'), '日志已复制')
    }
    const tab = event.target.closest?.('[data-build-tab="history"]')
    if (tab) return loadBuildHistory()
  })

  // All navigation paths (sidebar, search, hash and browser history) share the
  // same read-only page entry. Presentation code never simulates a retry click.
  document.addEventListener('studio-page-enter', () => {
    if (state.platformDomain === 'container' && state.page === 'build') void loadBuildStorage()
  })

  const style = document.createElement('style')
  style.textContent = '.environment-row.container-row{grid-template-columns:minmax(190px,1.2fr) minmax(150px,.9fr) minmax(170px,1fr) minmax(170px,1fr) 78px 96px minmax(130px,.8fr) minmax(290px,1.4fr);min-width:1380px}.service-address{display:block;color:var(--brand);text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.service-address:hover{text-decoration:underline}.service-cell{min-width:0}.credential-line{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-top:3px;color:var(--muted);font-size:12px}.credential-line span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.credential-line button{border:0;padding:0;color:var(--brand);background:transparent;font-size:11px}.environment-filter.compact{max-width:100px;padding:5px 7px}.build-terminal{max-height:420px;overflow:auto}.build-terminal div{min-height:20px}.build-log-toolbar{display:flex;align-items:center;gap:8px;margin-bottom:10px}.build-log-toolbar input{min-width:180px;max-width:320px;padding:7px 9px;border:1px solid var(--line);border-radius:7px}.build-log-toolbar span{color:var(--muted);font-size:12px}.build-log-toolbar .button{margin-left:auto}.field input[readonly]{color:var(--muted);cursor:default}.build-storage{display:flex;align-items:center;gap:14px;margin:-8px 0 16px;padding:10px 14px;border:1px solid var(--line);border-radius:9px;background:var(--surface-soft);font-size:12px}.build-storage>span{color:var(--muted)}.build-storage .button{margin-left:auto}.build-directory-list{display:grid;gap:8px}.build-directory-row{display:grid;grid-template-columns:130px minmax(220px,1fr) auto auto;align-items:center;gap:8px}.build-directory-row code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}.build-history-table{overflow-x:auto}.build-history-row{display:grid;grid-template-columns:90px 120px 80px minmax(130px,1fr) 80px 170px minmax(350px,1.4fr);gap:12px;align-items:center;min-width:1060px;min-height:52px;padding:0 16px;border-bottom:1px solid var(--line);font-size:12px}.build-history-row.head{min-height:36px;color:var(--faint);background:var(--surface-soft)}.button.danger{color:var(--red)}.deployment-service-checks{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.deployment-check{display:flex;align-items:center;gap:7px;padding:8px 10px;border:1px solid var(--line);border-radius:8px}.deployment-layout{display:grid;grid-template-columns:340px minmax(0,1fr);gap:16px;margin-top:16px;align-items:start}.deployment-service-list{display:grid;gap:7px}.deployment-service-row{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--surface);text-align:left}.deployment-service-row.active{border-color:var(--brand);box-shadow:0 0 0 1px var(--brand)}.deployment-service-row span:first-child{display:grid;gap:3px;min-width:0}.deployment-service-row small{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.deployment-actions{display:grid;gap:8px;margin-top:14px}.replacement-list{display:grid;gap:7px;max-height:250px;overflow:auto}.replacement-row{display:grid;grid-template-columns:90px minmax(120px,.8fr) minmax(120px,1fr) minmax(120px,1fr);gap:8px;padding:8px;border-bottom:1px solid var(--line);font-size:12px}.replacement-row del{color:var(--red)}.replacement-row ins{color:var(--green);text-decoration:none}.deployment-values{width:100%;min-height:380px;resize:vertical;border:1px solid var(--line);border-radius:8px;padding:12px;background:#1d2b34;color:#c2ccd2;font-size:12px;line-height:1.6}@media(max-width:1000px){.deployment-layout{grid-template-columns:1fr}.build-directory-row{grid-template-columns:1fr auto auto}.build-directory-row span{grid-column:1/-1}}@media(max-width:700px){.environment-row.container-row{min-width:0;grid-template-columns:repeat(2,minmax(0,1fr))}.environment-row.container-row>[data-label]::before{content:attr(data-label);display:block;margin-bottom:4px;color:var(--faint);font-size:12px}.environment-row.container-row>.environment-actions{grid-column:1/-1}.replacement-row{grid-template-columns:1fr}.build-storage{align-items:flex-start;flex-wrap:wrap}.build-storage .button{margin-left:0}.build-directory-row{grid-template-columns:1fr}.build-directory-row span{grid-column:auto}.build-log-toolbar{align-items:stretch;flex-direction:column}.build-log-toolbar input{max-width:none}.build-log-toolbar .button{margin-left:0}}'
  style.textContent += '.build-directories{overflow:hidden}.build-directories>summary{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:13px 16px;cursor:pointer;list-style:none}.build-directories>summary::-webkit-details-marker{display:none}.build-directories>summary span:first-child{display:flex;align-items:center;gap:10px}.build-directories>summary small,.build-directory-help{color:var(--muted);font-size:12px}.build-directories[open] .build-directory-toggle{font-size:0}.build-directories[open] .build-directory-toggle::after{content:"收起";font-size:12px}.build-directory-toggle{color:var(--brand);font-size:12px}.build-directories>.panel-body{border-top:1px solid var(--line)}.build-directory-help{margin-bottom:10px}'
  style.textContent += '.build-navigation{display:flex;align-items:center;justify-content:space-between;gap:18px;margin-bottom:16px;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:var(--surface)}.build-navigation>div:first-child{display:grid;gap:2px}.build-navigation>div:first-child>span{color:var(--muted);font-size:12px}.build-navigation .workspace-tabs{margin:0;padding:3px;border-radius:8px;background:var(--surface-soft)}.build-navigation .workspace-tabs button{padding:7px 11px}.build-input-panel .field{padding:10px;border:1px solid var(--line);border-radius:9px;background:var(--surface-soft)}.build-input-panel .field input,.build-input-panel .field select{background:var(--surface)}.build-input-panel .field[style]{padding:0;border:0;background:transparent}.build-layout{grid-template-columns:minmax(360px,440px) minmax(0,1fr)}.build-storage{margin:0 0 16px;background:var(--surface);box-shadow:0 1px 2px rgba(25,39,48,.03)}@media(max-width:900px){.build-navigation{align-items:stretch;flex-direction:column}.build-navigation .workspace-tabs{overflow:auto}.build-layout{grid-template-columns:1fr}}'
  style.textContent += '.environment-row.container-compact-row{grid-template-columns:minmax(180px,1.1fr) 155px minmax(250px,1.45fr) 100px minmax(130px,.8fr) minmax(390px,1.6fr);min-width:1160px}.container-entry-list{display:grid;gap:5px;min-width:0}.container-entry-list>span{display:grid;grid-template-columns:44px minmax(0,1fr);align-items:center;gap:6px;min-width:0;font-size:12px}.container-entry-list b{color:var(--faint);font-weight:500}.container-entry-list a,.container-entry-list em{overflow:hidden;color:var(--brand);font-style:normal;text-decoration:none;text-overflow:ellipsis;white-space:nowrap}.container-entry-list a:hover{text-decoration:underline}.container-detail-row{min-width:1160px;padding:0 16px 14px;border-bottom:1px solid var(--line);background:var(--surface-soft)}.container-detail-grid{display:grid;grid-template-columns:repeat(4,minmax(180px,1fr));gap:8px 16px;padding:13px;border:1px solid var(--line);border-radius:8px;background:var(--surface)}.container-detail-item{display:grid;grid-template-columns:90px minmax(0,1fr) auto;align-items:center;gap:7px;min-width:0;font-size:12px}.container-detail-item>span{color:var(--muted)}.container-detail-item>strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.container-detail-item>button{border:0;padding:0;color:var(--brand);background:transparent;font-size:11px}@media(max-width:700px){.environment-row.container-compact-row{min-width:0;grid-template-columns:repeat(2,minmax(0,1fr))}.container-compact-row>.container-entry-list,.container-compact-row>.environment-actions{grid-column:1/-1}.container-detail-row{min-width:0}.container-detail-grid{grid-template-columns:1fr}.container-detail-item{grid-template-columns:90px minmax(0,1fr) auto}}'
  style.textContent += '.deployment-service-picker{margin-top:15px;border:1px solid var(--line);border-radius:9px;overflow:hidden}.deployment-service-toolbar{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line);background:var(--surface-soft)}.deployment-service-toolbar input{min-width:200px;max-width:360px;padding:7px 9px;border:1px solid var(--line);border-radius:7px}.deployment-service-toolbar>span{color:var(--muted);font-size:12px}.deployment-service-toolbar .button:first-of-type{margin-left:auto}.deployment-service-options{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:0;max-height:250px;overflow:auto;padding:6px}.deployment-service-option{display:flex;align-items:center;gap:8px;min-width:0;padding:8px 10px;border-radius:7px;font-size:12px}.deployment-service-option:hover{background:var(--surface-soft)}.deployment-service-option span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}@media(max-width:700px){.deployment-service-toolbar{align-items:stretch;flex-direction:column}.deployment-service-toolbar input{max-width:none}.deployment-service-toolbar .button:first-of-type{margin-left:0}.deployment-service-options{grid-template-columns:1fr}}'
  style.textContent += '.deployment-service-option>span{display:grid;gap:2px}.deployment-service-option strong{overflow:hidden;text-overflow:ellipsis}.deployment-service-option small{color:var(--muted);font-size:11px}.deployment-service-option.unavailable{color:var(--muted)}'
  style.textContent += '.deployment-blockers,.deployment-ready,.deployment-warnings{display:grid;gap:4px;padding:9px 10px;border-radius:7px;font-size:12px;line-height:1.45}.deployment-blockers{color:#9b3b3b;background:#fff1f1;border:1px solid #f0caca}.deployment-blockers span,.deployment-warnings span{overflow-wrap:anywhere}.deployment-ready{color:#176a58;background:#edf9f5;border:1px solid #c6e8dd}.deployment-warnings{color:#8a5b10;background:#fff8e8;border:1px solid #efdba8}'
  style.textContent += '.deployment-overview{margin-top:16px}.deployment-overview .panel-head p,.deployment-editor-head p,.deployment-log-panel .panel-head p{margin-top:4px;color:var(--muted);font-size:11px}.deployment-overview .deployment-actions>.button{justify-self:start}.deployment-progress{display:grid;gap:9px;margin-bottom:14px}.deployment-progress div{display:flex;justify-content:space-between;gap:10px;font-size:13px}.deployment-progress span{color:var(--muted)}.deployment-progress progress{width:100%;height:10px;overflow:hidden;border:0;border-radius:99px;accent-color:var(--brand)}.deployment-workspace{display:grid;grid-template-columns:minmax(240px,280px) minmax(0,1fr);gap:16px;margin-top:16px;align-items:start}.deployment-workspace.quick{grid-template-columns:1fr}.deployment-services-panel .panel-head>span{color:var(--muted);font-size:12px}.deployment-services-panel .panel-body{padding:10px}.deployment-service-list{max-height:680px;overflow:auto}.deployment-service-row{border-color:transparent;background:var(--surface-soft)}.deployment-service-row:hover{border-color:var(--line);background:var(--surface)}.deployment-service-row.active{border-color:var(--brand);background:var(--surface);box-shadow:0 0 0 1px var(--brand)}.deployment-service-row>input{flex:0 0 auto}.deployment-service-row>button{display:block;min-width:0;flex:1;border:0;padding:0;color:inherit;background:transparent;text-align:left}.deployment-service-row>button>span{display:grid;gap:3px;min-width:0}.deployment-editor-panel{min-width:0;overflow:hidden}.deployment-editor-head{align-items:center}.deployment-editor-body{padding:0}.deployment-replacements{border-bottom:1px solid var(--line);background:var(--surface-soft)}.deployment-replacements>summary{display:flex;align-items:center;justify-content:space-between;padding:11px 16px;cursor:pointer;list-style:none;font-size:12px;font-weight:600}.deployment-replacements>summary::-webkit-details-marker{display:none}.deployment-replacements .replacement-list{max-height:220px;padding:0 10px 10px}.deployment-code-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 16px;color:var(--muted);font-size:12px}.deployment-code-head>span{color:var(--text);font-weight:600}.deployment-values{display:block;min-height:560px;max-height:72vh;resize:vertical;border:0;border-top:1px solid #31434e;border-radius:0;padding:16px 18px;background:#16232b;color:#d8e2e7;font-size:13px;line-height:1.65;tab-size:2;outline:none}.deployment-values:focus{box-shadow:inset 3px 0 0 var(--brand)}.deployment-log-panel{margin-top:16px}.deployment-log-actions{display:flex;align-items:center;gap:10px;color:var(--muted);font-size:12px}.deployment-log-terminal{min-height:220px;max-height:460px;overflow:auto;padding:12px 14px}.deployment-log-line{display:grid;grid-template-columns:76px 68px minmax(0,1fr);gap:10px;min-height:25px;align-items:start}.deployment-log-line>b{color:#7f96a3;font-weight:500}.deployment-log-stage{color:#63c5a8}.deployment-log-empty{color:#7f96a3}.replacement-row{grid-template-columns:minmax(90px,.7fr) minmax(120px,.8fr) minmax(140px,1fr) minmax(140px,1fr)}@media(max-width:1000px){.deployment-workspace{grid-template-columns:1fr}.deployment-service-list{max-height:300px}.deployment-values{min-height:480px}}@media(max-width:700px){.deployment-log-line{grid-template-columns:66px 55px minmax(0,1fr);gap:6px}.deployment-code-head small{display:none}.deployment-editor-head{align-items:flex-start}.deployment-editor-head .button{white-space:nowrap}.deployment-values{min-height:420px;padding:13px;font-size:12px}}'
  document.head.appendChild(style)

  new MutationObserver(patchEnvironmentForm).observe(document.querySelector('#app'), {childList: true, subtree: true})
  render(false)
  loadResources(true)
  loadBuildConfiguration()
  loadBuildHistory()
  loadDeploymentArtifacts().then(restoreActiveDeploymentTask)
  restoreActiveBuildTask()
})()
