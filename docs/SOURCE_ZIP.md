# 语核酱 Live2D Studio · 单角色源码

解压后在包含 package.json 的目录中打开终端，使用 Node.js 22.18+ 或 24 LTS。

```sh
npm ci
npm run dev
```

打开终端显示的本地网址。运行 `npm run build` 生成可部署的 `dist/`，用 `npm run preview` 预览。

压缩包仅内置语核酱，保留面捕、闪卡、导出和扩展功能。面捕 WASM 从 npm 安装的锁定版本恢复。其他角色、工坊封面、演示视频及依赖这些资源的测试已省略。自行构建的单角色站点不会公开你的源码。

[国内镜像 · EdgeOne](https://live2d.misakamikoto.tech/) · [主站](https://langcore-live2d-studio.togetherconsider.workers.dev/) · [完整仓库及文档](https://github.com/Misakago/langcore-live2d-studio)

代码许可见 [LICENSE](LICENSE)，角色美术和模型使用范围见 [素材协议](docs/ASSETS_LICENSE.md)。

## English

This source edition includes only LangCore. Run the commands above in the extracted folder and open the local URL. Use `npm run build` for production. The locked MediaPipe dependency supplies the WASM files. See the separate code and artwork licenses above.
