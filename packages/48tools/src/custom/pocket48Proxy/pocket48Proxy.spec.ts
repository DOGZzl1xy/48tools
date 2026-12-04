import * as path from 'node:path';
import { localSearchStarts } from './pocket48Proxy';

const REPO: string = '/Users/me/Desktop/48tools';
const APP: string = `${ REPO }/build/48tools-mac-arm64/48tools.app`;

/* 从一个起点往上最多走 8 层（和 findLocalConfigFile 一样）能不能走到仓库根目录 */
function reachesRepo(start: string): boolean {
  let dir: string = start;

  for (let i: number = 0; i < 8; i++) {
    if (dir === REPO) return true;

    dir = path.dirname(dir);
  }

  return false;
}

describe('往上找 local/ 的起点', function(): void {
  test('打包后的 Mac 版界面进程（从「访达」打开，启动目录是 /）：从程序本身走不到仓库，从 .app 所在的目录走得到', function(): void {
    const renderer: string = `${ APP }/Contents/Frameworks/48tools Helper (Renderer).app/Contents/MacOS/48tools Helper (Renderer)`;
    const starts: Array<string> = localSearchStarts('/', renderer);

    expect(starts).toEqual(['/', path.dirname(renderer), `${ REPO }/build/48tools-mac-arm64`]);
    expect(reachesRepo(path.dirname(renderer))).toBe(false); // 以前就是这样找不到的
    expect(starts.some(reachesRepo)).toBe(true);
  });

  test('打包后的 Mac 版主进程：多出来的起点和界面进程一样', function(): void {
    const starts: Array<string> = localSearchStarts('/', `${ APP }/Contents/MacOS/48tools`);

    expect(starts[2]).toBe(`${ REPO }/build/48tools-mac-arm64`);
    expect(starts.some(reachesRepo)).toBe(true);
  });

  test('开发模式（node_modules 里的 Electron.app）：从 .app 往上也能走到仓库', function(): void {
    const renderer: string = `${ REPO }/node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)`;

    expect(localSearchStarts('/', renderer).some(reachesRepo)).toBe(true);
  });

  test('路径里没有 .app（Windows 的 exe）：和原来一样只有两个起点', function(): void {
    const exe: string = `${ REPO }/build/48tools-win64/48tools.exe`;

    expect(localSearchStarts(REPO, exe)).toEqual([REPO, path.dirname(exe)]);
  });
});
