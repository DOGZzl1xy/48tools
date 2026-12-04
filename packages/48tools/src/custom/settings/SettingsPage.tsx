import { ipcRenderer } from 'electron';
import { use, type ReactElement, type MouseEvent } from 'react';
import { Button, Input, Segmented, Space, Switch, Tooltip, Typography } from 'antd';
import {
  FolderOpenOutlined as IconFolderOpenOutlined,
  FileSyncOutlined as IconFileSyncOutlined,
  ToolTwoTone as IconToolTwoTone,
  BugTwoTone as IconBugTwoTone,
  CheckOutlined as IconCheckOutlined
} from '@ant-design/icons';
import { WinIpcChannel } from '@48tools/main/src/channelEnum';
import './settings.global.sass';
import ButtonLink from '../../components/ButtonLink/ButtonLink';
import FFmpegOption from '../../pages/Index/FFmpegOption/FFmpegOption';
import ExecutablePath from '../../pages/Index/ExecutablePath/ExecutablePath';
import Pocket48Login from '../../functionalComponents/Pocket48Login/Pocket48Login';
import ThemeContext, { type Theme } from '../../components/basic/Theme/ThemeContext';
import { useAppDataDir, type UseAppDataDirReturnType } from '../../functionalComponents/Pocket48Login/useAppDataDir/useAppDataDir';
import { showOpenDialog } from '../../utils/remote/dialog';
import Pocket48ProxyOption from '../pocket48Proxy/Pocket48ProxyOption';
import BackgroundOption from './BackgroundOption';
import Row from './SettingsRow';
import TranscribeOption from '../transcribe/TranscribeOption';
import HighlightOption from '../highlight/HighlightOption';
import TimeZoneOption from '../time/TimeZoneOption';
import PackStatusRow from '../sync/PackStatusRow';
import { safeOpenExternal } from '../security/safeOpenExternal';
import { resolveLocalDir } from '../download/defaultSaveDir';
import { isMac, SYSTEM_NAME } from '../common/platform';
import {
  useSettingOverrides,
  resolveSetting,
  setSetting,
  type CustomSettings,
  type LiveRecordFormat
} from './settingsStore';
import { accentColors, textOnColor, type AccentColor } from '../theme/accent';

/**
 * 设置页面：账号、保存位置、直播录制格式、自动抓取、代理、后台运行、语音转文字、录播切片、时间、外观、工具路径、关于。
 * 入口在侧边栏底部的「设置」。账号、FFmpeg、代理等沿用原来的组件（只是集中放到这里）。
 * 页面比较长，最上面有一排分区的名字（滚动时一直停在顶部），点一下跳到那一部分。
 * 接入点：router/Routers.tsx 的 Settings 路由。
 */
/* 选择文件夹的输入框 */
function DirField(props: { settingKey: 'downloadDir' | 'liveRecordDir'; placeholder: string }): ReactElement {
  const { settingKey, placeholder }: { settingKey: 'downloadDir' | 'liveRecordDir'; placeholder: string } = props;
  const overrides: CustomSettings = useSettingOverrides();
  const value: string = resolveSetting(overrides, settingKey) ?? '';
  const invalid: boolean = value !== '' && resolveLocalDir(value) === undefined;

  async function handleChooseClick(): Promise<void> {
    const result: { canceled: boolean; filePaths?: Array<string> } = await showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: resolveLocalDir(value)
    });

    if (result.canceled || !result.filePaths?.length) return;

    setSetting(settingKey, result.filePaths[0]);
  }

  return (
    <div>
      <Space.Compact className="w-full">
        <Input readOnly={ true } value={ value } placeholder={ placeholder } status={ invalid ? 'error' : undefined } />
        <Button icon={ <IconFolderOpenOutlined /> } onClick={ handleChooseClick }>选择</Button>
        { overrides[settingKey] ? <Button onClick={ (): void => setSetting(settingKey, undefined) }>恢复默认</Button> : null }
      </Space.Compact>
      { invalid ? <Typography.Text className="text-[12px]" type="danger">这个文件夹不存在，保存时会按系统默认位置处理</Typography.Text> : null }
    </div>
  );
}

const sections: Array<{ id: string; title: string }> = [
  { id: 'account', title: '账号' },
  { id: 'save', title: '保存位置' },
  { id: 'live', title: '直播抓取' },
  { id: 'network', title: '网络' },
  { id: 'background', title: '后台运行' },
  { id: 'stt', title: '语音转文字' },
  { id: 'highlight', title: '录播切片' },
  { id: 'time', title: '时间' },
  { id: 'look', title: '外观' },
  { id: 'tools', title: '工具路径' },
  { id: 'about', title: '关于' }
];

type ThemeValue = 'light' | 'dark' | 'system';

const themeOptions: Array<{ label: string; value: ThemeValue }> = [
  { label: '跟随系统', value: 'system' },
  { label: '浅色', value: 'light' },
  { label: '深色', value: 'dark' }
];

function scrollToSection(id: string): void {
  document.getElementById(`settings-${ id }`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

const formatOptions: Array<{ label: string; value: LiveRecordFormat }> = [
  { label: '保持 flv', value: 'flv' },
  { label: '转成 mp4（无损）', value: 'mp4' },
  { label: '压缩成 mp4', value: 'mp4-compress' }
];

const formatHints: Record<LiveRecordFormat, string> = {
  flv: '不转换。',
  mp4: '录完后重新封装成 mp4，不重新编码，很快，大小基本不变。',
  'mp4-compress': '录完后重新编码压缩，一般能小一半以上，画质略有损失；核对时长一致后才删除原来的 flv。'
};

function SettingsPage(props: {}): ReactElement {
  const { theme, changeTheme, isDark }: Theme = use(ThemeContext);
  const { buttonRender, modalRender }: UseAppDataDirReturnType = useAppDataDir();
  const overrides: CustomSettings = useSettingOverrides();
  const format: LiveRecordFormat = resolveSetting(overrides, 'liveRecordFormat') ?? 'flv';
  const accentName: string = overrides.accentColor ?? accentColors[0].name;

  return (
    <div className="settings">
      <h1>设置</h1>
      <nav className="settings-nav" aria-label="设置的各个部分">
        {
          sections.map((item: { id: string; title: string }): ReactElement => (
            <button key={ item.id } type="button" onClick={ (): void => scrollToSection(item.id) }>{ item.title }</button>
          ))
        }
      </nav>

      <section id="settings-account">
        <h2>账号</h2>
        <Row label="口袋48账号" hint="登录后才能用房间消息、房间电台等功能。点开可以切换账号、复制 Token、退出登录。">
          <Pocket48Login />
        </Row>
      </section>

      <section id="settings-save">
        <h2>保存位置</h2>
        <Row label="默认保存文件夹" hint="下载视频、音频时，保存对话框默认打开这里。">
          <DirField settingKey="downloadDir" placeholder={ `没有设置（由 ${ isMac ? 'macOS' : 'Windows' } 决定）` } />
        </Row>
        <Row label="直播自动录制文件夹" hint="自动抓取的录像保存在这里，优先于「自动抓取配置」里填的目录。不设置时用上面的默认保存文件夹。">
          <DirField settingKey="liveRecordDir" placeholder="没有设置（用默认保存文件夹）" />
        </Row>
        <Row label="直播录完后的格式" hint={ formatHints[format] }>
          <Segmented options={ formatOptions }
            value={ format }
            onChange={ (value: LiveRecordFormat): void => setSetting('liveRecordFormat', value) }
          />
        </Row>
      </section>

      <section id="settings-live">
        <h2>直播抓取</h2>
        <Row label="启动后自动开始自动抓取"
          hint="程序启动几秒后自动开始监听并录制（要先在自动抓取配置里选好成员）。录制方式用上次手动开始时选的，没选过就用 flv。"
        >
          <Space wrap={ true }>
            <Switch checked={ resolveSetting(overrides, 'autoGrabAutoStart') !== false }
              onChange={ (checked: boolean): void => setSetting('autoGrabAutoStart', checked ? undefined : false) }
            />
            <ButtonLink linkProps={{ to: '/48/LiveOptions' }} buttonProps={{}}>自动抓取配置</ButtonLink>
          </Space>
        </Row>
        <Row label="B 站公演自动录制并切片"
          hint={ '程序开着时，在北京时间 13:30、18:30 前后看口袋48 的 SNH48 公演有没有开播。要切的场次（在「公演排期」里定）开播了，'
            + '就录 B 站 SNH48 直播间的视频和弹幕（要先在 B 站下载里登录才能录原画），录完自动找爆点（MC 爆点、失误、组合特别的歌），等你在「切片」页面挑好再切；'
            + '不切的场次只抓弹幕，以后可以用口袋48 的录播补。'
            + '录像放在直播录制文件夹下面的「B站公演」里，切片在每一场的「切片」文件夹里。' }
        >
          <Space wrap={ true }>
            <Switch checked={ resolveSetting(overrides, 'gongyanAuto') !== false }
              onChange={ (checked: boolean): void => setSetting('gongyanAuto', checked ? undefined : false) }
            />
            <ButtonLink linkProps={{ to: '/48/Gongyan' }} buttonProps={{}}>公演排期</ButtonLink>
          </Space>
        </Row>
      </section>

      <section id="settings-network">
        <h2>网络</h2>
        <Row label="口袋48代理" hint="只有口袋48接口走这个代理，其他请求直连。圆点表示代理是否在运行。">
          <Pocket48ProxyOption />
        </Row>
        <Row label="个性化设置同步" hint="切片的提示词、排版和几项配置可以放在自己的服务器上，各台设备启动时同步下来；这里是现在用的那一版和签名的状态。">
          <PackStatusRow />
        </Row>
      </section>

      <section id="settings-background">
        <h2>后台运行</h2>
        <BackgroundOption />
      </section>

      <section id="settings-stt">
        <h2>语音转文字</h2>
        <TranscribeOption />
      </section>

      <section id="settings-highlight">
        <h2>录播切片</h2>
        <HighlightOption />
      </section>

      <section id="settings-time">
        <h2>时间</h2>
        <TimeZoneOption />
      </section>

      <section id="settings-look">
        <h2>外观</h2>
        <Row label="明暗主题" hint={ `浅色、深色，或者跟随 ${ SYSTEM_NAME } 的设置。` }>
          <Segmented options={ themeOptions } value={ theme ?? 'system' } onChange={ (value: ThemeValue): void => changeTheme?.(value) } />
        </Row>
        <Row label="主题色" hint="按钮、选中状态、链接、进行中的颜色。SII 蓝、NII 紫、HII 橙、X 绿是团队色。">
          <div className="settings-colors">
            {
              accentColors.map((accent: AccentColor): ReactElement => (
                <Tooltip key={ accent.name } title={ accent.name }>
                  <button className={ `settings-color${ accent.name === accentName ? ' is-active' : '' }` }
                    type="button"
                    aria-label={ `主题色：${ accent.name }` }
                    aria-pressed={ accent.name === accentName }
                    style={{ background: isDark ? accent.dark : accent.light, color: textOnColor(isDark ? accent.dark : accent.light) }}
                    onClick={ (): void => setSetting('accentColor', accent.name === accentColors[0].name ? undefined : accent.name) }
                  >
                    { accent.name === accentName ? <IconCheckOutlined /> : null }
                  </button>
                </Tooltip>
              ))
            }
          </div>
        </Row>
      </section>

      <section id="settings-tools">
        <h2>工具路径</h2>
        <Row label="FFmpeg" hint="下载、录制、转码都要用到。">
          <div className="settings-ffmpeg"><FFmpegOption /></div>
        </Row>
        <Row label="口袋48 App Data 目录" hint="房间消息等功能使用的数据目录。">
          { buttonRender() }
        </Row>
        <Row label="无头浏览器" hint="部分平台的功能需要用浏览器取数据。">
          <ExecutablePath />
        </Row>
      </section>

      <section id="settings-about">
        <h2>关于</h2>
        <Row label={ document.title }>
          <Space wrap={ true }>
            <Button icon={ <IconFileSyncOutlined /> }
              onClick={ (): void => safeOpenExternal('https://yzb1g5r02h.feishu.cn/docx/MxfydWlNaovZ5sxsbJ5crnAlnVb') }
            >
              使用手册
            </Button>
            <ButtonLink linkProps={{ to: '/Agreement/Agreement' }} buttonProps={{}}>License</ButtonLink>
            <Tooltip title="开发者工具">
              <Button icon={ <IconToolTwoTone /> }
                onClick={ (event: MouseEvent): void => ipcRenderer.send(WinIpcChannel.DeveloperTools) }
              />
            </Tooltip>
            <Tooltip title="问题反馈（原版仓库）">
              <Button icon={ <IconBugTwoTone /> }
                onClick={ (): void => safeOpenExternal('https://github.com/duan602728596/48tools/issues') }
              />
            </Tooltip>
          </Space>
        </Row>
      </section>
      { modalRender() }
    </div>
  );
}

export default SettingsPage;
