import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {JSDOM} from 'jsdom'

const 页面路径 = new URL('../index.html', import.meta.url)
const 页面 = await readFile(页面路径, 'utf8')
const 项目配置 = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))

function 打开页面(请求, 事件源) {
  return new JSDOM(页面, {
    runScripts: 'dangerously',
    url: 'http://localhost/#/automation',
    beforeParse(窗口) {
      窗口.scrollTo = () => {}
      if (请求) 窗口.fetch = (地址, 配置) => 地址 === '/api/platform/applications' ? Promise.resolve({ok: true, status: 200, json: async () => []}) : 请求(地址, 配置)
      if (事件源) 窗口.EventSource = 事件源
    }
  })
}

function 等待界面更新() {
  return new Promise(完成 => setTimeout(完成, 0))
}

test('左下角展示与项目配置一致的版本号', () => {
  const 页面实例 = 打开页面()
  assert.equal(页面实例.window.document.querySelector('.variant-a-user').textContent.trim(), `V${项目配置.version}`)
  assert.doesNotMatch(页面实例.window.document.querySelector('.variant-a-user').textContent, /林工|本地环境/)
  页面实例.window.close()
})

test('正式页面可以在五个工作空间之间切换', async () => {
  const 页面实例 = 打开页面()
  const 文档 = 页面实例.window.document

  assert.deepEqual(
    [...文档.querySelectorAll('[data-platform-domain]')].map(入口 => 入口.dataset.platformDomain),
    ['automation', 'container', 'virtualization', 'tools', 'applications']
  )
  assert.equal(文档.querySelector('.pr-switch-menu').tagName, 'NAV')
  assert.equal(文档.querySelector('[data-platform-domain="automation"]').getAttribute('aria-current'), 'page')
  assert.equal(页面实例.window.location.hash, '#/automation')
  assert.equal(文档.querySelector('[data-automation-nav="catalog"]').getAttribute('aria-current'), 'page')
  文档.querySelector('[data-platform-domain="container"]').click()
  文档.querySelector('[data-page="resources"]').click()
  const 版本选择 = 文档.querySelector('.environment-toolbar select#release-version')
  assert.equal(版本选择.getAttribute('aria-label'), '版本')
  assert.doesNotMatch(版本选择.textContent, /当前发布版本/)
  assert.equal(文档.querySelector('#env-ssh-tools').hidden, true)
  文档.querySelector('[data-env-tools]').click()
  assert.equal(文档.querySelector('#env-ssh-tools').hidden, false)
  assert.ok(文档.querySelector('#env-ssh-tools [data-test-all]'))
  assert.equal(文档.querySelector('.cc h1').textContent,'配置中心')
  文档.querySelector('.cc [data-portal-page=tools]').click()
  文档.querySelector('[data-portal-space=container]').click()

  文档.querySelector('[data-platform-domain="virtualization"]').click()
  assert.equal(文档.querySelector('.platform-placeholder h1').textContent, '虚机运维')
  assert.equal(文档.querySelector('.variant-a-nav'), null)

  文档.querySelector('[data-platform-domain="automation"]').click()
  文档.querySelector('[data-automation-nav="tools"]').click()
  assert.equal(文档.querySelector('.page-head h1').textContent, '自动化工具')
  assert.equal(文档.querySelector('[data-automation-capability="auto-ut"] h2').textContent, 'UT 治理')

  文档.querySelector('[data-automation-capability="auto-ut"]').click()
  assert.equal(文档.querySelector('.page-head h1').textContent, 'UT 治理')
  assert.equal(文档.querySelector('[data-report-source="csv"]'), null)
  assert.equal(文档.querySelector('#auto-ut-report'), null)

  assert.ok(文档.querySelector('[data-report-fetch]'))
  文档.querySelector('[data-automation-nav="settings"]').click()
  页面实例.window.fetch = async 地址 => ({ok: true, status: 200, json: async () =>
    地址 === '/api/auto-ut/report-settings' ? {config:{username:'',workspaceRoot:'',versions:[]}} : []})
  文档.querySelector('[data-open-shared="shared-execution"]').click()
  assert.equal(文档.querySelector('[data-qw-save]'), null)
  await 等待界面更新()
  assert.equal(文档.querySelector('#sc-employee').value, '')
  assert.equal(文档.querySelector('#auto-ut-ticket'), null)
  assert.equal(文档.querySelector('#sc-employee').getAttribute('pattern'), "[A-Za-z]+[0-9]+")
  assert.ok(文档.querySelector('[data-auto-ut-workspace-picker]'))
  文档.querySelector('[data-qw-close]').click()
  页面实例.window.navigateApp("automation","settings")
  文档.querySelector('[data-automation-nav="tools"]').click()
  文档.querySelector('[data-automation-capability="auto-ut"]').click()
  assert.equal(文档.querySelector('[data-auto-ut-mode-switch]'), null)
  assert.equal(文档.querySelector('.governance-stats'), null)
  assert.doesNotMatch(文档.body.textContent, /报告数据日期/)
  assert.match(文档.body.textContent, /自动获取最新数据/)
  assert.ok(文档.querySelector('[data-schedule-new="auto-ut"]'))
  assert.ok(文档.querySelector('[data-automation-nav="schedules"]'))
  assert.ok(页面.includes('data-auto-ut-directory-dialog'))
  assert.ok(页面.includes('ut-task-progress'))
  assert.ok(页面.includes('data-auto-ut-continue'))
  await 等待界面更新()

  页面实例.window.close()
})

test('切回容器化后恢复离开前的页面', () => {
  const 页面实例 = 打开页面()
  const 文档 = 页面实例.window.document

  文档.querySelector('[data-platform-domain="container"]').click()
  文档.querySelector('[data-page="build"]').click()
  assert.equal(文档.querySelector('.page-head h1').textContent, '构建')

  文档.querySelector('[data-platform-domain="virtualization"]').click()
  文档.querySelector('[data-platform-domain="container"]').click()

  assert.equal(文档.querySelector('.page-head h1').textContent, '构建')
  assert.equal(文档.querySelector('[data-page="build"]').classList.contains('active'), true)

  页面实例.window.close()
})

test('工作目录从此电脑开始在网页内选择', async () => {
  const 请求 = async 地址 => {
    if (地址 === '/api/auto-ut/tasks') return {ok: true, status: 200, json: async () => []}
    if (地址 === '/api/auto-ut/schedule') return {ok: true, status: 204}
    if (地址 === '/api/auto-ut/report-settings') return {ok: true, status: 200, json: async () => ({config:{username:'',workspaceRoot:'',versions:[]}})}
    if (地址.includes('missing')) return {ok: false, status: 400, json: async () => ({message: '目录不存在'})}
    if (地址.includes('?path=')) return {ok: true, status: 200, json: async () => ({current: decodeURIComponent(地址.split('path=')[1]), parent: '', writable: true, directories: []})}
    return {ok: true, status: 200, json: async () => ({current: '', parent: '', writable: false, directories: [{name: '已配置目录', path: '/configured', writable: true}]})}
  }
  const 页面实例 = 打开页面(请求)
  const 文档 = 页面实例.window.document

  文档.querySelector('[data-platform-domain="automation"]').click()
  文档.querySelector('[data-automation-nav="tools"]').click()
  文档.querySelector('[data-automation-capability="auto-ut"]').click()
  await 等待界面更新()
  文档.querySelector('[data-automation-nav="settings"]').click()
  文档.querySelector('[data-open-shared="shared-execution"]').click()
  await 等待界面更新()
  文档.querySelector('[data-auto-ut-workspace-picker]').click()
  await 等待界面更新()

  assert.equal(文档.querySelector('[data-auto-ut-directory-dialog] strong').textContent, '此电脑')
  let 路径输入 = 文档.querySelector('#auto-ut-directory-path-input')
  路径输入.value = 'missing'
  文档.querySelector('[data-auto-ut-directory-go]').dispatchEvent(new 页面实例.window.Event('submit', {bubbles: true, cancelable: true}))
  await 等待界面更新()
  assert.match(文档.querySelector('[role="alert"]').textContent, /目录不存在/)
  路径输入 = 文档.querySelector('#auto-ut-directory-path-input')
  路径输入.value = '/configured/ut'
  文档.querySelector('[data-auto-ut-directory-go]').dispatchEvent(new 页面实例.window.Event('submit', {bubbles: true, cancelable: true}))
  await 等待界面更新()
  assert.equal(文档.querySelector('#auto-ut-directory-title').textContent, '/configured/ut')
  assert.match(文档.querySelector('[data-auto-ut-directory-select]').textContent, /使用当前目录/)
  文档.querySelector('[data-auto-ut-directory-select]').click()
  assert.match(文档.querySelector('#sc-path').value, /configured\/ut/)

  await 页面实例.window.loadNavigationPage()
  页面实例.window.close()
})

test('外部错误任务可以从页面重试当前阶段', async () => {
  const 任务 = {
    id: 'task-1', repository: 'coder', status: 'WAITING_EXTERNAL', nextStage: 'BASELINE', progress: 25,
    message: '无法执行 mvn', repairBranch: 'master_test_user_ticket', workspaceRoot: '/configured/ut', history: []
  }
  const 请求 = async 地址 => {
    if (地址 === '/api/auto-ut/tasks') return {ok: true, status: 200, json: async () => [任务]}
    if (地址 === '/api/auto-ut/schedule') return {ok: true, status: 204}
    return {ok: true, status: 200, json: async () => ({})}
  }
  const 页面实例 = 打开页面(请求)
  const 文档 = 页面实例.window.document

  文档.querySelector('[data-platform-domain="automation"]').click()
  文档.querySelector('[data-automation-nav="tools"]').click()
  文档.querySelector('[data-automation-capability="auto-ut"]').click()
  await 等待界面更新()

  文档.querySelector('[data-automation-nav="tasks"]').click()
  文档.querySelector('[data-governance-detail="task-1"]').click()
  assert.match(文档.querySelector('[data-auto-ut-continue="task-1"]').textContent, /重试/)

  await 页面实例.window.loadNavigationPage()
  页面实例.window.close()
})

test('在线报告使用默认CodeHub仓库且修改后保存映射', async () => {
  let 保存请求
  const 默认地址 = 'ssh://git@szv-y.codehub.huawei.com:2222/MAE-M/Access/FMInsightService.git'
  const 修改地址 = 'ssh://git@szv-y.codehub.huawei.com:2222/MAE-M/Special/FMInsightService.git'
  const 配置 = {versions: [{version: 'R27C10', baseBranch: 'develop'}], dateMode: 'yesterday', username: 'user', ticket: 'DTS1', workspaceRoot: '/configured/ut', schedule: {enabled: false, frequency: 'weekdays', weekday: 1, time: '09:00', timezone: 'Asia/Shanghai', action: 'FETCH'}}
  const 运行 = {id: 'r1', jobId: 'q1', status: 'READY', createdAt: 'now', config: 配置, trigger: 'MANUAL', messages: [], claimed: [], taskIds: [], plan: [{version: 'R27C10', repository: 'FMInsightService', failedTests: 2, lineCoverage: .75, lineGoal: .8, branchCoverage: .6, branchGoal: .7, baseBranch: 'develop', configured: true, repositoryUrl: 默认地址, repositoryCustomized: false, repairBranch: 'develop_user_DTS1_R27C10'}]}
  const 请求 = async (地址, 选项 = {}) => {
    if (地址 === '/api/auto-ut/tasks') return {ok: true, status: 200, json: async () => []}
    if (地址 === '/api/auto-ut/report-settings') return {ok: true, status: 200, json: async () => 选项.method === 'PUT' ? {config: JSON.parse(选项.body), nextRunAt: null} : {config: 配置, nextRunAt: null}}
    if (地址 === '/api/auto-ut/reports') return {ok: true, status: 200, json: async () => 选项.method === 'POST' ? 运行 : []}
    if (地址.includes('/api/auto-ut/repositories/')) {
      保存请求 = JSON.parse(选项.body)
      return {ok: true, status: 200, json: async () => ({repository: 'FMInsightService', url: 保存请求.url, customized: true})}
    }
    return {ok: true, status: 200, json: async () => []}
  }
  const 页面实例 = 打开页面(请求)
  const 文档 = 页面实例.window.document
  文档.querySelector('[data-platform-domain="automation"]').click()
  文档.querySelector('[data-automation-nav="tools"]').click()
  文档.querySelector('[data-automation-capability="auto-ut"]').click()
  await 等待界面更新()
  await 等待界面更新()
  文档.querySelector('[data-qw-auto-tab="plan"]')?.click()
  文档.querySelector('[data-report-fetch]').click()
  await 等待界面更新()
  await 等待界面更新()

  文档.querySelector('[data-qw-repository]').click()
  const 仓库输入 = 文档.querySelector('[data-auto-ut-repository-url="FMInsightService"]')
  assert.equal(仓库输入.value, 默认地址)
  assert.match(文档.querySelector('[data-auto-ut-repository-save="FMInsightService"]').parentElement.parentElement.textContent, /默认仓库/)
  仓库输入.value = 修改地址
  文档.querySelector('[data-auto-ut-repository-save="FMInsightService"]').click()
  await 等待界面更新()

  assert.equal(保存请求.url, 修改地址)
  assert.match(文档.querySelector('[data-auto-ut-repository-save="FMInsightService"]').parentElement.parentElement.textContent, /已保存/)
  await 页面实例.window.loadNavigationPage()
  页面实例.window.close()
})

test('执行记录保留历史任务，打开详情只显示所选任务', async () => {
  const 最新任务 = {
    id: 'new-task', repository: 'coder', status: 'REPAIRING', nextStage: 'REPAIR', progress: 45,
    message: '正在执行 Pi 修复。', repairBranch: 'master_test_user_ticket', workspaceRoot: '/configured/ut',
    createdAt: '2026-09-11T00:08:00Z', history: [{message: '不应显示的历史信息'}]
  }
  const 旧任务 = {...最新任务, id: 'old-task', message: '旧任务错误', createdAt: '2026-09-10T00:08:00Z'}
  const 请求 = async 地址 => {
    if (地址 === '/api/auto-ut/tasks') return {ok: true, status: 200, json: async () => [最新任务, 旧任务]}
    if (地址 === '/api/auto-ut/schedule') return {ok: true, status: 204}
    return {ok: true, status: 200, json: async () => ({})}
  }
  const 页面实例 = 打开页面(请求)
  const 文档 = 页面实例.window.document

  文档.querySelector('[data-platform-domain="automation"]').click()
  文档.querySelector('[data-automation-nav="tools"]').click()
  文档.querySelector('[data-automation-capability="auto-ut"]').click()
  await 等待界面更新()

  文档.querySelector('[data-automation-nav="tasks"]').click()
  assert.equal(文档.querySelectorAll('[data-auto-ut-task]').length, 2)
  文档.querySelector('[data-governance-detail="new-task"]').click()
  assert.match(文档.querySelector('.ut-task-detail').textContent, /正在执行 Agent 修复/)
  assert.doesNotMatch(文档.querySelector('.ut-task-detail').textContent, /旧任务错误|不应显示的历史信息/)

  await 页面实例.window.loadNavigationPage()
  页面实例.window.close()
})

test('Agent过程合并增量并在回复到达时保留用户展开选择', async () => {
  const 任务 = {
    id: 'task-live', repository: 'coder', status: 'REPAIRING', nextStage: 'REPAIR', progress: 45,
    message: '正在执行 Pi 修复。', repairBranch: 'repair', workspaceRoot: '/configured/ut', createdAt: '2026-09-11T00:08:00Z'
  }
  class 模拟事件源 {
    static instances = []
    constructor(url) { this.url = url; 模拟事件源.instances.push(this) }
    close() {}
    emit(event) { this.onmessage?.({data: JSON.stringify(event)}) }
  }
  const 请求 = async 地址 => {
    if (地址 === '/api/auto-ut/tasks') return {ok: true, status: 200, json: async () => [任务]}
    if (地址 === '/api/auto-ut/schedule') return {ok: true, status: 204}
    return {ok: true, status: 200, json: async () => ({})}
  }
  const 页面实例 = 打开页面(请求, 模拟事件源)
  const 文档 = 页面实例.window.document

  文档.querySelector('[data-platform-domain="automation"]').click()
  文档.querySelector('[data-automation-nav="tools"]').click()
  文档.querySelector('[data-automation-capability="auto-ut"]').click()
  await new Promise(完成 => setTimeout(完成, 10))
  文档.querySelector('[data-automation-nav="tasks"]').click()
  文档.querySelector('[data-governance-detail="task-live"]').click()
  await 等待界面更新()
  assert.match(模拟事件源.instances[0].url, /task-live\/events/)

  模拟事件源.instances[0].emit({sequence: 1, type: 'prompt', content: '只修改测试代码并修复失败用例', toolCallId: 'attempt-1'})
  模拟事件源.instances[0].emit({sequence: 2, type: 'thinking_start'})
  模拟事件源.instances[0].emit({sequence: 3, type: 'thinking_delta', content: '正在定位失败用例'})
  await new Promise(完成 => setTimeout(完成, 160))
  assert.match(文档.querySelector('[data-auto-ut-live="task-live"]').textContent, /任务输入/)
  assert.match(文档.querySelector('[data-auto-ut-live="task-live"]').textContent, /只修改测试代码并修复失败用例/)
  assert.equal(文档.querySelector('[data-ut-entry="entry-2"]').open, false)
  assert.match(文档.querySelector('[data-ut-entry="entry-2"]').textContent, /正在定位失败用例/)
  文档.querySelector('[data-ut-entry="entry-1"] summary').click()
  文档.querySelector('[data-ut-entry="entry-2"] summary').click()
  assert.equal(文档.querySelector('[data-ut-entry="entry-1"]').open, true)
  const 页面标题=文档.querySelector('.page-head')

  模拟事件源.instances[0].emit({sequence: 4, type: 'message_start'})
  模拟事件源.instances[0].emit({sequence: 5, type: 'message_delta', content: '已修复测试'})
  await new Promise(完成 => setTimeout(完成, 160))
  assert.equal(文档.querySelector('[data-ut-entry="entry-2"]').open, true)
  assert.equal(文档.querySelector('[data-ut-entry="entry-1"]').open, true)
  assert.equal(文档.querySelector('.page-head'),页面标题)
  assert.match(文档.querySelector('[data-auto-ut-live="task-live"]').textContent, /已修复测试/)

  await 页面实例.window.loadNavigationPage()
  页面实例.window.close()
})

test('历史任务的状态和原始日志显示 Agent，保留原有提示词、文件名和命令', async () => {
  const 任务 = {
    id: 'task-history', repository: 'coder', status: 'RESOLVED', nextStage: 'DONE', progress: 100,
    message: 'Pi 修复已完成。', repairBranch: 'repair', workspaceRoot: '/configured/ut',
    history: [{message: 'Pi CLI 正在分析', status: 'REPAIRING'}],
    liveEvents: [
      {sequence: 1, type: 'prompt', content: '修复两个失败用例，保留 Pi 常量及 pi --help', toolCallId: 'attempt-1'},
      {sequence: 2, type: 'thinking_delta', content: '检查失败堆栈'},
      {sequence: 3, type: 'message_delta', content: '修复完成并通过验证'},
      {sequence: 4, type: 'status', content: 'Pi 已检查 src/Pi.java 的 API'}
    ]
  }
  const 请求 = async 地址 => 地址 === '/api/auto-ut/tasks'
    ? {ok: true, status: 200, json: async () => [任务]}
    : {ok: true, status: 200, json: async () => ({})}
  const 页面实例 = 打开页面(请求)
  const 文档 = 页面实例.window.document
  文档.querySelector('[data-platform-domain="automation"]').click()
  文档.querySelector('[data-automation-nav="tools"]').click()
  文档.querySelector('[data-automation-capability="auto-ut"]').click()
  await new Promise(完成 => setTimeout(完成, 160))
  文档.querySelector('[data-automation-nav="tasks"]').click()
  文档.querySelector('[data-governance-detail="task-history"]').click()
  const 面板 = 文档.querySelector('[data-auto-ut-live="task-history"]')
  assert.match(面板.textContent, /修复两个失败用例/)
  assert.match(面板.textContent, /检查失败堆栈/)
  assert.match(面板.textContent, /修复完成并通过验证/)
  assert.match(面板.textContent, /Agent 已检查 src\/Pi\.java 的 API/)
  assert.match(面板.textContent, /Agent 修复已完成/)
  assert.equal(面板.querySelectorAll('.auto-ut-conversation').length, 1)
  文档.querySelector('[data-auto-ut-detail-tab="history"]').click()
  const 日志 = 文档.querySelector('[data-auto-ut-live="task-history"]').textContent
  assert.match(日志, /Agent 正在分析/)
  assert.match(日志, /Agent 已检查 src\/Pi\.java 的 API/)
  assert.match(日志, /保留 Pi 常量及 pi --help/)
  assert.doesNotMatch(日志, /Pi CLI|Agent CLI|Pi 修复|Pi 已检查/)
  await 页面实例.window.loadNavigationPage()
  页面实例.window.close()
})

test('基线阶段展示细分流程且不提前显示Pi等待内容', async () => {
  const 任务 = {
    id: 'task-baseline', repository: 'FMInsightService', status: 'BASELINE_RUNNING', nextStage: 'BASELINE', progress: 25,
    message: '正在执行基线 UT。', repairBranch: 'master_user_ticket', workspaceRoot: '/configured/ut'
  }
  class 模拟事件源 {
    static instances = []
    constructor() { 模拟事件源.instances.push(this) }
    close() {}
    emit(event) { this.onmessage?.({data: JSON.stringify(event)}) }
  }
  const 请求 = async 地址 => {
    if (地址 === '/api/auto-ut/tasks') return {ok: true, status: 200, json: async () => [任务]}
    if (地址 === '/api/auto-ut/schedule') return {ok: true, status: 204}
    return {ok: true, status: 200, json: async () => ({})}
  }
  const 页面实例 = 打开页面(请求, 模拟事件源)
  const 文档 = 页面实例.window.document

  文档.querySelector('[data-platform-domain="automation"]').click()
  文档.querySelector('[data-automation-nav="tools"]').click()
  文档.querySelector('[data-automation-capability="auto-ut"]').click()
  await new Promise(完成 => setTimeout(完成, 10))
  文档.querySelector('[data-automation-nav="tasks"]').click()
  文档.querySelector('[data-governance-detail="task-baseline"]').click()
  await 等待界面更新()
  模拟事件源.instances[0].emit({
    sequence: 1, type: 'operation_start', content: '基线测试', toolCallId: 'operation-1', toolName: 'mvn -B -ntp clean test'
  })
  await new Promise(完成 => setTimeout(完成, 160))

  const 实时面板 = 文档.querySelector('[data-auto-ut-live="task-baseline"]')
  assert.match(实时面板.textContent, /基线测试.*执行中/)
  assert.match(实时面板.textContent, /mvn -B -ntp clean test/)
  assert.doesNotMatch(实时面板.textContent, /等待 Agent 输出|等待 Agent 回复|等待模型/)

  await 页面实例.window.loadNavigationPage()
  页面实例.window.close()
})

test('工作台使用知识中心叠层图标，分组不伪装成按钮，入口跳转且不展示示例任务', () => {
 const dom=打开页面();
 try {
  const d=dom.window.document;
  d.querySelector('[data-platform-domain="container"]').click();
  d.querySelector('[data-page="dashboard"]').click();
  assert.ok(d.querySelector('.pr-brand .studio-mark[aria-hidden="true"] svg path'));
  assert.equal(d.querySelector('.pr-brand strong').textContent,'Ops Studio');
  assert.equal(d.querySelectorAll('.home-shortcut').length,4);
  assert.ok(d.querySelector('.home-empty'));
  assert.doesNotMatch(d.querySelector('.home-workbench').textContent,/build-1048|release-0828|production-mae/);
  for(const label of d.querySelectorAll('.variant-a-nav .nav-section'))assert.equal(label.closest('button'),null);
  d.querySelector('.home-shortcut[data-page="build"]').click();
  assert.equal(d.querySelector('.variant-a-nav [aria-current="page"]').dataset.page,'build');
  assert.equal(d.querySelector('.page-head h1').textContent,'构建');
  d.querySelector('.variant-a-nav [data-page="dashboard"]').click();
  d.querySelector('.home-shortcut[data-page="deploy"]').click();
  assert.equal(d.querySelector('.variant-a-nav [aria-current="page"]').dataset.page,'deploy');
 } finally {dom.window.close();}
})
