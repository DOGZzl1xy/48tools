import { platform } from 'node:process';
import { Menu, type MenuItemConstructorOptions } from 'electron';

/**
 * 顶部菜单。
 * Windows / Linux：和原来一样去掉菜单（界面自己画了侧边栏和标题栏，用不上菜单）。
 * macOS：不能整个去掉。macOS 上的 ⌘C / ⌘V / ⌘X / ⌘A / ⌘Z 是挂在「编辑」菜单上的，没有菜单时输入框里复制粘贴都不能用；
 * ⌘Q 退出、⌘H 隐藏、⌘W 关窗口、⌘M 最小化也一样。所以留一个最小的菜单，只放这几项系统操作。
 * ⌘W / 点左上角红色按钮关窗口时，开着「关闭窗口后留在后台」的话只是把窗口藏起来（见 ./backgroundTray）。
 * 接入点：ProcessWindow.mts（原来的 Menu.setApplicationMenu(null) 换成 setupAppMenu()）。
 */
function macTemplate(): Array<MenuItemConstructorOptions> {
  return [
    {
      label: '48tools',
      submenu: [
        { role: 'about', label: '关于 48tools' },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 48tools' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: '退出 48tools' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'selectAll', label: '全选' }
      ]
    },
    {
      label: '窗口',
      role: 'window',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { role: 'togglefullscreen', label: '进入 / 退出全屏' },
        { type: 'separator' },
        { role: 'close', label: '关闭窗口' }
      ]
    }
  ];
}

export function setupAppMenu(): void {
  Menu.setApplicationMenu(platform === 'darwin' ? Menu.buildFromTemplate(macTemplate()) : null);
}
