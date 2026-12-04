# custom/theme —— 主题：颜色、明暗、统一的按钮样式

每一节是一项功能：做了什么、为什么这样做（带日期的是当时定下来的事）、代码在哪、接在原版的哪里。
新加功能时在最后加一节，并在 [总表](../README.md) 这个模块的那一行补上名字。

## 现代化主题

现代化主题（分层背景、更轻的表格、更快的动效）

- 代码：`theme/modernTheme.ts`
- 接入点：`components/basic/AntdConfig/AntdConfig.tsx`；窗口底色同步改在 `components/basic/Theme/stylesheet.pug` 和 `packages/main/src/custom/windowTuning.mts`

## 颜色统一

颜色统一：主题色可选四个团队色（SII 蓝 `#8fc8eb`、NII 紫 `#af83bb`、HII 橙 `#f49604`、X 绿 `#a9ca27`）和原来的几种。由主题色算出三种用法：本色（按钮、开关、进度条、选中的底色）、写字用的颜色（太浅时自动加深，深色模式下调亮）、主题色底上的字（太浅时用深色字）；放进 antd 主题（链接、「进行中」的标签和进度条、标签页、分页、双色图标也跟着主题色）和根元素的 CSS 变量（`--accent`、`--accent-text`、`--accent-on`、`--team-*`）。类别用团队色的浅底标签区分（直播类型：视频 NII 紫、电台 HII 橙、录屏 SII 蓝、连麦 X 绿），状态用 antd 的语义色（进行中跟着主题色，成功、失败、警告用绿、红、橙）。界面里要颜色时用这些，不另外写死

- 代码：`theme/accent.ts`、`theme/TeamTag.tsx`、`theme/theme.global.sass`
- 接入点：`AntdConfig.tsx`（主题和变量）、`settings/SettingsPage.tsx`（色块）、`common.sass`（`.link`、`.primaryText`）、`LiveType.tsx`、`PlayerWindow/LiveInfo.tsx`、`WeiboLogin/LoginTable.tsx`（团队色标签）、`InLive.tsx`、`WeiboLive.tsx`、`WeiboSuper/Index.tsx`、`ProcessItemRender.tsx`（状态标签）；自定义样式（`shell`、`room`、`home`、`settings`、`player`）里的颜色换成上面的变量

## 统一的「返回」按钮

统一的「返回」按钮

- 代码：`theme/backButton.tsx`
- 接入点：`components/Header/Header.tsx`、`LiveOptions.tsx`、`Agreement.tsx`
