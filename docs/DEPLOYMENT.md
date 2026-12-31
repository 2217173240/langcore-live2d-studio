# 双站生产部署

两个平台独立部署。检查发布结果时，请核对两边的提交 SHA 和触发条件。

| 站点 | 自动触发方式 | 查看记录 |
| --- | --- | --- |
| [Cloudflare 公益站](https://langcore-live2d-studio.togetherconsider.workers.dev/) | GitHub Actions 的 [deploy.yml](../.github/workflows/deploy.yml) | [Actions](https://github.com/Misakago/langcore-live2d-studio/actions/workflows/deploy.yml) |
| [国内站](https://live2d.misakamikoto.tech/) | EdgeOne 关联 GitHub 仓库，生产分支为 `main`，开启自动部署 | [腾讯云控制台](https://console.cloud.tencent.com/edgeone/pages) 中的「构建部署」 |

## Cloudflare 部署

[工作流](../.github/workflows/deploy.yml)只允许从 `main` 分支部署，推送时按 `paths-ignore` 过滤变更。手动发布请在 **Actions → Deploy Cloudflare Workers → Run workflow** 选择 `main`。发布 Release 不会触发部署。工作流使用 `production` 环境的保护规则及 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`，通过审批后构建、优化纹理并调用 Wrangler Action。

从本机发布需另行安装 Wrangler CLI 并登录目标账户。请先核对[配置中的 Worker 名称与绑定](../config/wrangler.jsonc)。在仓库根目录运行 `pnpm run build` 生成最新的 `dist/`，确认目标后再运行 `pnpm run deploy`。该脚本直接调用 PATH 中的 `wrangler`，使用现有产物。

只托管 `dist/` 时，内置模型和面捕仍可使用。在线人数需要 `/api/presence`。缺少 `/api/github-ref` 时，浮动分支会直接从远程源加载。

## 国内站构建设置

在 EdgeOne 的 `langcore-live2d-studio` 项目中使用 Vite 预设、Node.js 22、根目录 `./` 和输出目录 `dist`。

- 安装命令为 `npx --yes pnpm@12.8.1 install --frozen-lockfile --ignore-scripts`。
- 编译命令为 `npm run build`，只调用项目定义的构建脚本。
- 升级 [package.json](../package.json) 中的 `packageManager` 时，同步更新控制台安装命令。仓库使用 `pnpm-lock.yaml`，用 `npm ci` 会因缺少 npm 锁文件而失败。

## 验证与重试

1. 在两个平台查看对应提交的生产部署记录。若某一侧失败，先检查安装、编译和上传日志，再在该平台重试最新的 `main` 提交。
2. 分别打开两个站点，检查工坊最新条目和图片。确认 `model/rig.json` 能解析，再按其中的 `parts[].src` 从站点根目录加载图层并确认能解码。单页应用回退到 HTML 也可能返回 HTTP 200。
3. Cloudflare 另有 Worker 接口和无损 WebP 优化步骤。国内站发布静态页面，验证时应比对提交和实际内容，两个平台的构建文件名可能不同。
