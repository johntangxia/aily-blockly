import { Injectable } from '@angular/core';

@Injectable({
  providedIn: 'root',
})
export class ElectronService {
  isElectron = false;
  electron: any = window['electronAPI'];
  webBridgeAvailable = false;
  private readonly webBridgeUrl = 'http://127.0.0.1:4210';

  constructor() { }

  async init() {
    if (this.electron && typeof this.electron.versions() == 'object') {
      console.log('Running in electron', this.electron.versions());
      this.isElectron = true;
      // 在这里把 相关nodejs内容 挂载到 window 上
      // 调用前先判断isElectron
      for (let key in this.electron) {
        // console.log('load ' + key);
        window[key] = this.electron[key];
      }
    } else {
      console.log('Running in browser');
      await this.ensureWebBridge();
    }
  }

  async ensureWebBridge(): Promise<boolean> {
    if (this.isElectron) {
      return true;
    }

    if (this.webBridgeAvailable && window['webBridge']) {
      return true;
    }

    try {
      const response = await fetch(`${this.webBridgeUrl}/health`, { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`${response.status} ${response.statusText}`);
      }

      const info = await response.json();
      this.installWebBridge(info);
      this.webBridgeAvailable = true;
      console.log('[WebBridge] connected', info);
      return true;
    } catch (error) {
      this.webBridgeAvailable = false;
      console.warn('[WebBridge] unavailable:', error);
      return false;
    }
  }

  private installWebBridge(info: any) {
    const baseUrl = this.webBridgeUrl;

    const post = async (endpoint: string, body: any = {}) => {
      const response = await fetch(`${baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result?.error || `${response.status} ${response.statusText}`);
      }
      return result;
    };

    const syncPost = (endpoint: string, body: any = {}) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${baseUrl}${endpoint}`, false);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.send(JSON.stringify(body));
      const result = JSON.parse(xhr.responseText || '{}');
      if (xhr.status < 200 || xhr.status >= 300 || !result.ok) {
        throw new Error(result?.error || `WebBridge request failed: ${xhr.status}`);
      }
      return result;
    };

    const fsCall = (method: string, args: any[] = []) => syncPost('/api/fs/call', { method, args });
    const pathCall = (method: string, args: any[] = []) => syncPost('/api/path/call', { method, args }).value;

    const encodeFileData = (data: any) => {
      if (typeof data === 'string') {
        return data;
      }

      if (data instanceof ArrayBuffer) {
        return { __base64: this.arrayBufferToBase64(data) };
      }

      if (ArrayBuffer.isView(data)) {
        return { __base64: this.arrayBufferToBase64(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)) };
      }

      return String(data ?? '');
    };

    const decodeBase64ToUint8Array = (base64: string) => {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) {
        bytes[index] = binary.charCodeAt(index);
      }
      return bytes;
    };

    window['fs'] = {
      readFileSync: (filePath: string, encoding: any = 'utf8') => {
        const result = fsCall('readFileSync', [filePath, encoding]);
        return result.base64 ? decodeBase64ToUint8Array(result.base64) : result.value;
      },
      readFileAsBase64: (filePath: string) => fsCall('readFileAsBase64', [filePath]).value,
      readDirSync: (dirPath: string) => fsCall('readDirSync', [dirPath]).value,
      readdirSync: (dirPath: string) => fsCall('readdirSync', [dirPath]).value,
      writeFileSync: (filePath: string, data: any, encoding?: string) => fsCall('writeFileSync', [filePath, encodeFileData(data), encoding]).value,
      writeBase64File: (filePath: string, base64Data: string) => fsCall('writeBase64File', [filePath, base64Data]).value,
      mkdirSync: (dirPath: string, options?: any) => fsCall('mkdirSync', [dirPath, options]).value,
      copySync: (source: string, destination: string) => fsCall('copySync', [source, destination]).value,
      existsSync: (filePath: string) => fsCall('existsSync', [filePath]).value,
      exists: async (filePath: string) => fsCall('existsSync', [filePath]).value,
      statSync: (filePath: string) => fsCall('statSync', [filePath]).value,
      stat: async (filePath: string) => fsCall('statSync', [filePath]).value,
      isDirectory: (filePath: string) => fsCall('isDirectory', [filePath]).value,
      isFile: (filePath: string) => fsCall('isFile', [filePath]).value,
      unlinkSync: (filePath: string) => fsCall('unlinkSync', [filePath]).value,
      rmdirSync: (dirPath: string) => fsCall('rmdirSync', [dirPath]).value,
      rmSync: (filePath: string, options?: any) => fsCall('rmSync', [filePath, options]).value,
      renameSync: (oldPath: string, newPath: string) => fsCall('renameSync', [oldPath, newPath]).value,
      linkSync: (existingPath: string, newPath: string) => fsCall('linkSync', [existingPath, newPath]).value,
      chmodSync: (filePath: string, mode: number) => fsCall('chmodSync', [filePath, mode]).value,
      appendFileSync: (filePath: string, data: string) => fsCall('appendFileSync', [filePath, data]).value,
      watch: () => () => undefined,
      clearCache: () => undefined,
    };

    window['path'] = {
      getUserHome: () => pathCall('getUserHome'),
      getAilyChildPath: () => pathCall('getAilyChildPath'),
      getAppDataPath: () => pathCall('getAppDataPath'),
      getAilyBuilderPath: () => pathCall('getAilyBuilderPath'),
      getAilyBuilderBuildPath: () => pathCall('getAilyBuilderBuildPath'),
      getUserDocuments: () => pathCall('getUserDocuments'),
      isExists: (filePath: string) => pathCall('isExists', [filePath]),
      getElectronPath: () => pathCall('getElectronPath'),
      isDir: (filePath: string) => pathCall('isDir', [filePath]),
      join: (...args: string[]) => pathCall('join', args),
      dirname: (filePath: string) => pathCall('dirname', [filePath]),
      extname: (filePath: string) => pathCall('extname', [filePath]),
      normalize: (filePath: string) => pathCall('normalize', [filePath]),
      resolve: (...args: string[]) => pathCall('resolve', args),
      relative: (from: string, to: string) => pathCall('relative', [from, to]),
      basename: (filePath: string, suffix?: string) => pathCall('basename', [filePath, suffix]),
      isAbsolute: (filePath: string) => pathCall('isAbsolute', [filePath]),
    };

    window['platform'] = {
      type: info.platform,
      pt: info.pathSeparator,
      isWindows: info.platform === 'win32',
      isMacOS: info.platform === 'darwin',
      isLinux: info.platform === 'linux',
      lang: info.lang || navigator.language || 'zh-CN',
    };

    window['os'] = {
      tmpdir: () => info.tmpDir,
    };

    window['env'] = {
      get: async (key: string) => (await post('/api/env/get', { key })).value,
      set: async (data: any) => {
        if (typeof data === 'object' && data !== null) {
          const key = Object.keys(data)[0];
          return (await post('/api/env/set', { key, value: data[key] })).value;
        }
        return false;
      },
    };

    const cmdListeners = new Map<string, (data: any) => void>();
    window['cmd'] = {
      onData: (streamId: string, callback: (data: any) => void) => {
        cmdListeners.set(streamId, callback);
        return () => cmdListeners.delete(streamId);
      },
      run: async (options: any) => {
        const result = await post('/api/cmd/run', options);
        const callback = cmdListeners.get(options.streamId);
        if (callback) {
          for (const event of result.events || []) {
            callback({ ...event, streamId: options.streamId });
          }
        }
        return { success: true, streamId: options.streamId };
      },
      kill: async () => ({ success: false }),
      killByName: async () => ({ success: false }),
      input: async () => ({ success: false }),
    };

    (window as any)['electronAPI'] = {
      ...(window['electronAPI'] || {}),
      path: window['path'],
      fs: window['fs'],
      env: window['env'],
      cmd: window['cmd'],
      platform: window['platform'],
      os: window['os'],
      log: {
        error: (message: string, error: any) => console.error(message, error),
        warn: (message: string) => console.warn(message),
        info: (message: string) => console.log(message),
      },
    };

    window['webBridge'] = {
      baseUrl,
      info,
      importExample: async (payload: any) => {
        const result = await post('/api/examples/import', payload);
        return result.data;
      }
    };
  }

  private arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let index = 0; index < bytes.byteLength; index++) {
      binary += String.fromCharCode(bytes[index]);
    }
    return btoa(binary);
  }

  /**
  * 读取文件内容
  */
  readFile(filePath: string) {
    return window['fs'].readFileSync(filePath, 'utf8');
  }

  /**
   * 读取目录内容
   */
  readDir(dirPath: string) {
    return window['fs'].readDirSync(dirPath);
  }

  /**
   * 写文件
   */
  writeFile(filePath: string, content: string) {
    window['fs'].writeFileSync(filePath, content);
  }

  /**
   * 删除文件
   */
  deleteFile(filePath: string) {
    return window['fs'].unlinkSync(filePath);
  }

  /**
   * 删除目录
   * @param dirPath 目录路径
   * @param recursive 是否递归删除（默认为 true）
   */
  deleteDir(dirPath: string) {
    return window['fs'].rmdirSync(dirPath);
  }

  /**
   * 删除文件或目录（自动判断类型）
   * @param path 文件或目录路径
   */
  delete(path: string) {
    if (this.isDirectory(path)) {
      return this.deleteDir(path);
    } else {
      return this.deleteFile(path);
    }
  }

  /**
 * 判断路径是否存在
 */
  exists(path: string): boolean {
    return window['fs'].existsSync(path)
  }

  /**
   * 判断是否为目录
   */
  isDirectory(path: string) {
    return window['fs'].isDirectory(path);
  }

  isFile(path: string) {
    return window['fs'].isFile(path);
  }

  // join路径
  pathJoin(...paths: string[]) {
    return window['path'].join(...paths);
  }

  // 写入系统剪贴板
  async clipboardWriteText(text: string): Promise<void> {
    if (window['clipboard']?.writeText) {
      window['clipboard'].writeText(text);
      return;
    }

    if (navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }

    this.writeTextWithTextarea(text);
  }

  // 读取系统剪贴板
  async clipboardReadText(): Promise<string> {
    if (window['clipboard']?.readText) {
      return window['clipboard'].readText() || '';
    }

    if (navigator.clipboard?.readText && window.isSecureContext) {
      return await navigator.clipboard.readText();
    }

    return '';
  }

  private writeTextWithTextarea(text: string) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();

    try {
      document.execCommand('copy');
    } finally {
      document.body.removeChild(textarea);
    }
  }

  // 调用浏览器打开url
  openUrl(url) {
    window['other'].openByBrowser(url);
  }

  // 改变窗口title
  setTitle(title: string) {
    document.title = title;
  }

  // 打开一个新的实例窗口
  openNewInStance(route, queryParams = null) {
    let target = {
      route
    }
    if (queryParams) {
      target['queryParams'] = queryParams
    }
    window['ipcRenderer'].invoke('open-new-instance', target);
    // 基本用法 - 只传递路由
    // await window.electronAPI.ipcRenderer.invoke('open-new-instance', {
    //   route: 'main/blockly-editor'
    // });

    // // 高级用法 - 传递路由和查询参数
    // await window.electronAPI.ipcRenderer.invoke('open-new-instance', {
    //   route: 'main/blockly-editor',
    //   queryParams: {
    //     path: '/path/to/project',
    //     mode: 'edit',
    //     theme: 'dark'
    //   }
    // });

    // // 处理返回结果
    // const result = await window.electronAPI.ipcRenderer.invoke('open-new-instance', {
    //   route: 'main/settings',
    //   queryParams: { tab: 'general' }
    // });

    // if (result.success) {
    //   console.log('新实例已启动，PID:', result.pid);
    // } else {
    //   console.error('启动失败:', result.error);
    // }
  }

  /**
   * 显示系统通知
   * @param title 通知标题
   * @param body 通知内容
   * @param options 可选配置
   * @returns Promise<{success: boolean, result?: any, error?: string}>
   */
  async notify(title: string, body: string, options?: {
    icon?: string;
    silent?: boolean;
    timeoutType?: 'default' | 'never';
    urgency?: 'normal' | 'critical' | 'low';
  }) {
    if (!this.isElectron) {
      console.warn('Not in Electron environment, notification not supported');
      return { success: false, error: 'Not in Electron environment' };
    }

    try {
      const notificationOptions = {
        title,
        body,
        ...options
      };

      const result = await window['notification'].show(notificationOptions);
      return result;
    } catch (error) {
      console.warn('Show notification error:', error);
      return { success: false, error: error.message };
    }
  }

  /**
   * 请求用户注意当前窗口：Windows 任务栏闪烁、macOS Dock 弹跳与角标等（需在后台时使用）。
   * 与系统通知互补，避免仅依赖短时气泡。
   */
  async requestWindowAttention(): Promise<{ success: boolean; error?: string }> {
    if (!this.isElectron) {
      return { success: false, error: 'Not in Electron environment' };
    }
    try {
      const w = window['iWindow'] as { requestAttention?: () => Promise<{ success: boolean; error?: string }> } | undefined;
      if (w?.requestAttention) {
        return await w.requestAttention();
      }
      return { success: false, error: 'requestAttention unavailable' };
    } catch (error: any) {
      console.warn('requestWindowAttention error:', error);
      return { success: false, error: error?.message };
    }
  }

  /**
   * 检查是否支持通知
   * @returns Promise<boolean>
   */
  async isNotificationSupported(): Promise<boolean> {
    if (!this.isElectron) {
      return false;
    }

    try {
      return await window['notification'].isSupported();
    } catch (error) {
      console.error('Check notification support error:', error);
      return false;
    }
  }

  /**
   * 检查当前窗口是否为活动窗口（是否获得焦点）
   * @returns boolean
   */
  isWindowFocused(): boolean {
    if (!this.isElectron) {
      // 在浏览器环境中使用 document.hasFocus()
      return document.hasFocus();
    }

    try {
      return window['iWindow'].isFocused();
    } catch (error) {
      console.error('Check window focus error:', error);
      return false;
    }
  }

  /**
   * 检查当前窗口是否最小化
   * @returns boolean
   */
  isWindowMinimized(): boolean {
    if (!this.isElectron) {
      return false;
    }

    try {
      return window['iWindow'].isMinimized();
    } catch (error) {
      console.error('Check window minimized error:', error);
      return false;
    }
  }

  /**
   * 监听窗口获得焦点事件
   * @param callback 回调函数
   * @returns 取消监听的函数
   */
  onWindowFocus(callback: () => void): () => void {
    if (!this.isElectron) {
      // 在浏览器环境中使用原生事件
      const handler = () => callback();
      window.addEventListener('focus', handler);
      return () => window.removeEventListener('focus', handler);
    }

    try {
      return window['iWindow'].onFocus(callback);
    } catch (error) {
      console.error('Listen window focus error:', error);
      return () => {};
    }
  }

  /**
   * 监听窗口失去焦点事件
   * @param callback 回调函数
   * @returns 取消监听的函数
   */
  onWindowBlur(callback: () => void): () => void {
    if (!this.isElectron) {
      // 在浏览器环境中使用原生事件
      const handler = () => callback();
      window.addEventListener('blur', handler);
      return () => window.removeEventListener('blur', handler);
    }

    try {
      return window['iWindow'].onBlur(callback);
    } catch (error) {
      console.error('Listen window blur error:', error);
      return () => {};
    }
  }

  /**
   * 检查窗口是否最大化
   * @returns boolean
   */
  isWindowMaximized(): boolean {
    if (!this.isElectron) {
      return false;
    }

    try {
      return window['iWindow'].isMaximized();
    } catch (error) {
      console.error('Check window maximized error:', error);
      return false;
    }
  }

  /**
   * 检查窗口是否最大化（同步方法，用于模板绑定）
   * 注意：这里实际检测的是窗口最大化状态，而非全屏状态
   * @returns boolean
   */
  isWindowFullScreen(): boolean {
    if (!this.isElectron) {
      return false;
    }

    try {
      return window['iWindow'].isMaximized();
    } catch (error) {
      console.error('Check window maximized error:', error);
      return false;
    }
  }

  /**
   * 监听窗口全屏状态变化事件
   * @param callback 回调函数，参数为是否全屏
   * @returns 取消监听的函数
   */
  onWindowFullScreenChanged(callback: (isFullScreen: boolean) => void): () => void {
    if (!this.isElectron) {
      return () => {};
    }

    try {
      return window['iWindow'].onFullScreenChanged(callback);
    } catch (error) {
      console.error('Listen window full screen changed error:', error);
      return () => {};
    }
  }

  /**
   * 监听窗口最大化状态变化事件
   * @param callback 回调函数，参数为是否最大化
   * @returns 取消监听的函数
   */
  onWindowMaximizeChanged(callback: (isMaximized: boolean) => void): () => void {
    if (!this.isElectron) {
      return () => {};
    }

    try {
      return window['iWindow'].onMaximizeChanged(callback);
    } catch (error) {
      console.error('Listen window maximize changed error:', error);
      return () => {};
    }
  }

  openByExplorer(path){
    window['other'].openByExplorer(path);
  }

  /**
   * 发送渲染进程就绪信号
   */
  sendRendererReady() {
    if (this.isElectron) {
      window['ipcRenderer'].send('renderer-ready');
    }
  }

  /**
   * 获取当前区域（异步方法）
   */
  async currentRegion(): Promise<string> {
    if (!this.isElectron) {
      return '';
    }
    try {
      return await window['env'].get('AILY_REGION') || '';
    } catch (error) {
      console.error('Get current region error:', error);
      return '';
    }
  }

  /**
   * 计算字符串内容的 SHA256 哈希值
   * @param content 要计算哈希的字符串内容
   * @returns SHA256 哈希值（十六进制字符串）
   */
  async calculateHash(content: string): Promise<string> {
    const encoder = new TextEncoder();
    const data = encoder.encode(content);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * 计算文件的 SHA256 哈希值
   * @param filePath 文件路径
   * @returns SHA256 哈希值（十六进制字符串）
   */
  async calculateFileHash(filePath: string): Promise<string> {
    try {
      const content = this.readFile(filePath);
      return await this.calculateHash(content);
    } catch (error) {
      console.error('计算文件哈希值失败:', error);
      throw error;
    }
  }
}
