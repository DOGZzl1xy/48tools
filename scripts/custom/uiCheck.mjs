/**
 * 界面检查：启动一个测试窗口，把自定义的几个页面走一遍，确认关键的东西都在、没有报错，并给每个页面截一张图。
 * 以前每次改完界面都是临时写脚本来看，这里留一份放在仓库里。
 *
 * 用法（在仓库根目录）：
 *   1. 先构建：packages/main 里运行 `node --run dev`，packages/48tools 里运行 `node --run build`
 *   2. `node scripts/custom/uiCheck.mjs`
 * 截图保存在系统临时目录的 48tools-ui-check 文件夹里（运行结束时会打印路径）。
 *
 * 注意：
 *   - 用的是测试窗口自己的一份数据（Windows 是 %APPDATA%\Electron，Mac 是 ~/Library/Application Support/Electron），不是平时用的 48tools 的数据；
 *     里面没有登录、没有关注成员时，房间相关的检查会标成「跳过」；登录失效了的话，自动切片的对话框也标成「跳过」
 *   - 主进程的报错这里收不到：要收的话把 UI_CHECK_MAIN 指到一个先接住报错、再启动 packages/main/lib/main.mjs 的包装脚本
 *   - 只看不改：不保存任何设置，不开始下载，不调用语音转文字的接口
 *   - 配置了在线状态服务时，测试窗口会去取成员的在线状态（只读），不会增删服务端的名单；舆情监测也照常拉（只读），不弹系统通知
 *   - 测试窗口也会按设置自动开始「自动抓取」；测试用的那份数据里配置了成员的话，检查期间可能会开始录制
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = path.join(os.tmpdir(), '48tools-ui-check');
const require = createRequire(path.join(REPO, 'package.json'));
const { _electron } = require('playwright-core');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const errors = [];
const expectedErrors = []; // 已经知道原因、不算问题的报错（比如测试窗口的登录失效时接口说「非法授权」）
const results = [];
const localConfig = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(REPO, 'local/pocket48.json'), 'utf8'));
  } catch {
    return {};
  }
})();

function check(name, ok, extra = '') {
  results.push({ name, ok });
  console.log(ok === null ? 'SKIP' : (ok ? 'PASS' : 'FAIL'), name, extra);
}

for (const file of ['packages/main/lib/main.mjs', 'packages/48tools/dist/index.html']) {
  if (!fs.existsSync(path.join(REPO, file))) {
    console.error(`找不到 ${ file }，先按文件开头的说明构建。`);
    process.exit(1);
  }
}

fs.mkdirSync(SHOTS, { recursive: true });

const app = await _electron.launch({
  executablePath: require('electron'),
  args: [process.env.UI_CHECK_MAIN || path.join(REPO, 'packages/main/lib/main.mjs')], // UI_CHECK_MAIN：换一个入口（比如先接住主进程报错再启动的包装脚本）
  // Mac 上从「访达」、程序坞打开时启动目录是 /，这里也从 / 启动，界面找 local/ 的那段逻辑才测得到（见 pocket48Proxy.ts 的 localSearchStarts）
  cwd: process.platform === 'darwin' ? '/' : REPO,
  env: { ...process.env, NODE_ENV: 'development', TEST: 'true' }
});
const win = await app.firstWindow();

// 资源加载失败时，报错里只有原因没有地址：把地址也带上，方便看是哪个文件
win.on('console', (message) => message.type() === 'error'
  && errors.push(`${ message.text() }${ message.location()?.url ? ` (${ message.location().url })` : '' }`.slice(0, 300)));
const started = Date.now();

win.on('pageerror', (error) => errors.push(`页面报错（第 ${ Math.round((Date.now() - started) / 1000) } 秒）：${ String(error).slice(0, 300) }`));

async function go(hash, name, wait = 1500) {
  await win.evaluate((value) => (location.hash = value), hash);
  await sleep(wait);
  await win.screenshot({ path: path.join(SHOTS, `${ name }.png`) });
}

try {
  await win.waitForLoadState('load');
  await sleep(1500);

  // 首页
  await go('#/', 'home', 3000);
  check('首页：常用功能', (await win.locator('.home-card').count()) === 3);
  check('首页：正在直播这一块', (await win.locator('.home-live-status').count()) === 1);

  // 房间消息
  await go('#/48/RoomMessage', 'room', 4000);

  const messages = await win.locator('.room-message').count();

  if (messages === 0) {
    check('房间消息（没有登录或没有打开的房间）', null);
  } else {
    check('房间：打开时在最下面', (await win.locator('.room-scroll').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)) < 5);
    check('房间：一次最多画 150 条', messages <= 150, `${ messages } 条`);
    check('房间：没有浏览器自带的播放条', (await win.locator('audio[controls]').count()) === 0);
    await win.locator('.room-scroll').evaluate((el) => (el.scrollTop -= 2500));
    await sleep(700);
    check('房间：往上翻后出现「回到底部」', (await win.locator('.room-jump.is-bottom').count()) === 1);
    await win.locator('.room-jump.is-bottom').click();
    await sleep(800);
    check('房间：点「回到底部」回到最下面', (await win.locator('.room-scroll').evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)) < 5);
    await win.locator('.room-chat-header button[aria-label="查找"]').click();
    await sleep(600);
    check('房间：查找面板', (await win.locator('.room-find').count()) === 1);
    await win.screenshot({ path: path.join(SHOTS, 'room-find.png') });
    await win.locator('.ant-drawer-close').last().click();
    // 面板还在动画中时点关闭偶尔没关上，遮罩会挡住后面所有的点击：等它真的关上，关不上就按 Esc
    if (!(await win.locator('.ant-drawer-open').waitFor({ state: 'detached', timeout: 3000 }).then(() => true, () => false))) {
      await win.keyboard.press('Escape');
    }
    await sleep(400);
  }

  // Ctrl+K
  await win.keyboard.press('Control+k');
  await sleep(500);
  await win.keyboard.type('设置');
  await sleep(400);
  check('Ctrl+K：能搜到设置', (await win.locator('.shell-palette-item.is-active').textContent())?.includes('设置') === true);
  await win.keyboard.press('Enter');
  await sleep(900);
  check('Ctrl+K：回车进入设置', (await win.evaluate(() => location.hash)).includes('Settings'));

  // 设置
  await win.screenshot({ path: path.join(SHOTS, 'settings.png') });
  check('设置：分区导航', (await win.locator('.settings-nav button').count()) >= 8);
  check('设置：明暗主题可以直接选', (await win.locator('#settings-look .ant-segmented-item').count()) >= 3);
  check('设置：录播切片', (await win.locator('#settings-highlight .settings-row').count()) === 6);
  check('设置：B 站公演自动录制并切片的开关', (await win.locator('#settings-live .settings-row', { hasText: 'B 站公演自动录制并切片' }).locator('.ant-switch').count()) === 1);
  check('设置：主题色里有四个团队色', (await win.locator('#settings-look .settings-color').count()) === 11
    && (await Promise.all(['SII 蓝', 'NII 紫', 'HII 橙', 'X 绿'].map((name) => win.locator(`.settings-color[aria-label="主题色：${ name }"]`).count())))
      .every((count) => count === 1));
  check('设置：主题色放进了 CSS 变量', /^#[0-9a-f]{6}$/i.test(await win.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent-text').trim())));

  // 状态面板：本机能力（启动后 2 秒就开始探测，走到这里早就探完了）。只看探出来了没有，不要求每项都绿（看这台电脑装了什么）
  await win.locator('.shell-footer button.shell-item').last().click();
  await sleep(800);
  check('状态面板：能打开', (await win.locator('.ant-drawer-open .status-headline').count()) === 1);

  const capabilityRows = win.locator('.ant-drawer-open .status-section-head + .status-list .status-row');
  const capabilityText = (await capabilityRows.allTextContents()).map((text) => text.replace(/\s+/g, ' ').slice(0, 60)).join(' | ');

  check('状态面板：本机能力探测出来了（5 项）', (await capabilityRows.count()) === 5, capabilityText);

  // local/pocket48.json 里配了代理、服务器时，界面要找得到它（2026-12-04：打包后的 Mac 版界面进程在 .app 里很深，以前找不到）
  const rowText = async (title) => ((await win.locator('.ant-drawer-open .status-row', { has: win.locator('.status-row-title', { hasText: title }) })
    .first().locator('.status-row-text').textContent().catch(() => '')) ?? '').trim();

  if (localConfig.proxy) {
    const text = await rowText(/^口袋48 代理$/);

    check('状态面板：用上了 local/ 里配的口袋48 代理', text !== '' && !/没有配置/.test(text), text);
  }

  if (localConfig.serverUrl || localConfig.presenceUrl) {
    const text = await rowText(/^服务器$/);

    check('状态面板：用上了 local/ 里配的服务器', text !== '' && !/没有配置/.test(text), text);
  }
  await win.screenshot({ path: path.join(SHOTS, 'status.png') });
  await win.keyboard.press('Escape');
  await sleep(500);

  // 自动抓取配置
  await go('#/48/LiveOptions', 'auto-grab');
  check('自动抓取配置：选成员的控件', (await win.locator('.settings .ant-select').count()) === 1);

  // 录播下载：进入时自己加载
  await go('#/48/Pocket48Record', 'record', 6000);
  check('录播下载：进入后自动加载列表', (await win.locator('.ant-table-tbody tr.ant-table-row').count()) > 0);
  check('录播下载：没有「加载列表」按钮（翻到最后一页自动加载）', (await win.getByRole('button', { name: /加载列表/ }).count()) === 0);

  // 翻到最后一页：自动加载下一批，列表变长
  const loadedBefore = await win.evaluate(() => document.querySelector('.ant-pagination-total-text')?.textContent ?? '');
  const lastPage = win.locator('.ant-pagination-item').last();

  await lastPage.click();
  await sleep(5000);

  const loadedAfter = await win.evaluate(() => document.querySelector('.ant-pagination-total-text')?.textContent ?? '');

  check('录播下载：翻到最后一页会自动加载更多', /已加载 \d+ 条/.test(loadedBefore) && loadedAfter !== loadedBefore, `${ loadedBefore } → ${ loadedAfter }`);
  await win.locator('.ant-pagination-item').first().click(); // 回到第一页，下面的自动切片检查从第一页找视频直播
  await sleep(500);

  // 公演录播：进来时提示先选队伍，选了就自动加载
  await go('#/48/InVideo', 'in-video', 1500);
  check('公演录播：提示先选择队伍', (await win.locator('.ant-select-selection-placeholder', { hasText: '先选择队伍' }).count()) === 1
    && (await win.getByText('先在右上角选择队伍').count()) > 0);
  await win.locator('.ant-select').first().click();
  await sleep(400);
  await win.locator('.ant-select-item-option', { hasText: 'SNH48' }).first().click();
  await sleep(6000);
  check('公演录播：选了队伍就自动加载', (await win.locator('.ant-table-tbody tr.ant-table-row').count()) > 0);
  await win.screenshot({ path: path.join(SHOTS, 'in-video.png') });

  // 公演排期：规矩（必须切的队、特殊公演）和两张清单；只看不点（开关会改这一场切不切）
  await go('#/48/Gongyan', 'gongyan', 6000);
  check('公演排期：必须切的队伍可以勾', (await win.locator('.gongyan .settings-row', { hasText: '必须切的队伍' }).locator('.ant-checkbox-wrapper').count()) === 4);
  check('公演排期：特殊公演也切的开关', (await win.locator('.gongyan .settings-row', { hasText: '特殊公演也切' }).locator('.ant-switch').count()) === 1);
  check('公演排期：最近演完的场次列出来了', (await win.locator('.gongyan-list').last().locator('.gongyan-row').count()) > 0);
  check('公演排期：接下来的每一场都有开关', (await win.locator('.gongyan-list').first().locator('.gongyan-row').count())
    === (await win.locator('.gongyan-list').first().locator('.ant-switch').count()));

  // 舆情监测：没配置服务时页面上写着没启用，配置了就有「刷新」和事件清单。只看不点（接口只读，测试窗口不弹系统通知）
  await go('#/48/Opinion', 'opinion', 2500);
  check('舆情监测：侧边栏有入口，页面能打开', (await win.locator('.shell-nav .shell-item.is-active', { hasText: '舆情监测' }).count()) === 1
    && (await win.locator('.opinion').count()) === 1);
  check('舆情监测：配置了服务就有「刷新」，没配置就写着没启用', (await win.locator('.opinion-refresh').count()) === 1
    || (await win.locator('.opinion-unconfigured', { hasText: '没有启用' }).count()) === 1);
  await go('#/48/Pocket48Record', 'record-again', 2000); // 回到录播下载，下面检查自动切片

  // 自动切片：只打开对话框看一眼就取消，不开始任务。列表里可能全是电台（没有这一项），所以多试几行
  let highlightDialog = null;

  for (const button of (await win.locator('.ant-table-tbody button[aria-label="更多操作"]').all()).slice(0, 12)) {
    await button.click();
    await sleep(350);

    const item = win.locator('.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item', { hasText: '自动切片' });

    if ((await item.count()) > 0) {
      await item.first().click();
      await sleep(700);
      highlightDialog = win.locator('.ant-modal', { hasText: '默认推荐切几个' });
      break;
    }

    await win.keyboard.press('Escape');
    await sleep(200);
  }

  // 测试窗口那份数据里的口袋48 登录失效了（页面顶上有提示）：取不到录播的信息，对话框打不开，这几项看不了
  const loginExpired = (await win.locator('.status-login-banner').count()) > 0;

  if (loginExpired) {
    check('自动切片（测试窗口的口袋48 登录失效了，取不到录播信息）', null);
    await win.keyboard.press('Escape');
    expectedErrors.push('非法授权');
  } else if (highlightDialog === null) {
    check('自动切片（列表前几行没有视频直播）', null);
  } else {
    check('自动切片：对话框', (await highlightDialog.count()) === 1);
    check('自动切片：可以选数量', (await highlightDialog.locator('.ant-segmented-item').count()) === 6);
    await win.screenshot({ path: path.join(SHOTS, 'highlight-dialog.png') });
    await highlightDialog.locator('.ant-modal-footer button').first().click(); // 取消
    await sleep(500);
    check('自动切片：取消后没有开始任务', (await win.locator('.ant-modal-wrap:visible').count()) === 0);
  }

  // 直播抓取
  await go('#/48/Pocket48Live', 'live', 2500);
  check('直播抓取：页面能打开', (await win.locator('.ant-table').count()) === 1);

  // 下载队列
  await win.locator('.shell-footer button.shell-item').first().click();
  await sleep(700);
  check('下载队列：能打开', (await win.locator('.ant-drawer-open').count()) > 0);
  check('下载队列：有「清除记录」', (await win.locator('.ant-drawer-open .ant-drawer-extra button', { hasText: '清除记录' }).count()) === 1);
  await win.screenshot({ path: path.join(SHOTS, 'queue.png') });

  // 隐藏系统标题栏时，最上面一条是拖动窗口的区域，面板的关闭按钮落在那里就点不动（点了没反应），要在它下面
  const titleBarBottom = await win.locator('.shell-titlebar').evaluate((el) => el.getBoundingClientRect().bottom).catch(() => 0);
  const closeTop = await win.locator('.ant-drawer-open .ant-drawer-close').evaluate((el) => el.getBoundingClientRect().top);

  check('下载队列：关闭按钮不在标题栏里', closeTop >= titleBarBottom, `关闭按钮 ${ Math.round(closeTop) }px，标题栏到 ${ Math.round(titleBarBottom) }px`);
  await win.locator('.ant-drawer-open .ant-drawer-close').click();
  await sleep(500);
  check('下载队列：点关闭按钮能关上', (await win.locator('.ant-drawer-open').count()) === 0);

} catch (error) {
  check(`检查中途出错：${ String(error?.message ?? error).slice(0, 300) }`, false);
  await win.screenshot({ path: path.join(SHOTS, 'error.png') }).catch(() => undefined);
}

const unexpected = errors.filter((text) => !expectedErrors.some((known) => text.includes(known)));

check('界面没有报错', unexpected.length === 0, unexpected.slice(0, 5).join(' | '));
await app.close();

const failed = results.filter((item) => item.ok === false).length;

console.log(`\n共 ${ results.length } 项，失败 ${ failed } 项，跳过 ${ results.filter((item) => item.ok === null).length } 项。截图在 ${ SHOTS }`);
process.exit(failed > 0 ? 1 : 0);
