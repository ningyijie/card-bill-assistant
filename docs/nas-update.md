# NAS 页面升级

## 发布与下载量

推送到 GitHub 的 `nas-custom` 分支后，CI 完成应用测试、数据库认证及 Compose 检查，再调用 NAS 发布流程。只构建一份 linux/amd64 镜像，验证网页、Prisma、离线识别和升级回滚。验证通过才上传到阿里云 ACR，先校验 `sha-短提交号`，再更新 `nas-custom`。现有项目无需修改镜像地址。

GitHub Actions 的任务摘要列出与上个稳定镜像相比需新增的压缩层和配置大小。app 与 updater 使用同一镜像，本地缓存可共用。首次构建、缓存失效、基础镜像或依赖更新、每月系统包刷新都会增加下载量。

## NAS 配置

适用于阿里云 ACR 公开仓库的 linux/amd64 定制镜像，基础服务名为 app 和 db。本功能需要 Docker Engine、默认 Compose 网络和项目原有的 MySQL 8.4 标准配置。首次在原项目中更新，不要新建数据库卷。保持原 MySQL 密码、加密密钥、端口、数据库连接和皮肤卷不变。先保留独立备份。

1. 在 app 原有 volumes 下增加一项 `- update-control:/app/data/update:ro`。
2. 在 services 下增加以下服务，将 image 替换成与 app 完全相同的阿里云地址，使用 nas-custom 标签。
3. 在顶层 volumes 中添加 update-control 和 update-state 两个命名卷。首次需将 app 与 updater 一起更新到支持页面升级的镜像。

```yaml
  updater:
    image: ${NAS_IMAGE:?请使用 app 的 ACR 完整镜像名和 nas-custom 标签}
    user: "0:0"
    command: ["node", "nas-update/main.mjs"]
    restart: unless-stopped
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - update-control:/app/data/update
      - update-state:/var/lib/nas-updater
```

只有 updater 访问高权限 Docker 套接字。它不暴露端口，app 通过只读共享卷上的本地套接字发起检查或确认固定摘要。不信任镜像时不要授权。请勿将 Docker 套接字挂载至 app，不要将共享卷提供给其他应用。取消此能力可以移除 updater 服务和 app 的控制卷挂载，保留数据卷。

设置 → 关于系统 → 系统更新。每日检查与原提醒时刻一致，启用 Bark 时每个渠道每个镜像摘要提醒一次。配置了明细访问地址才能从 Bark 跳转。只有手动确认才会升级。基础版本或迁移目录变化时仍需在绿联升级。更新器自身需要升级时也由原 Compose 项目更新。

更新前通过 db 内置的 mysqldump 导出数据库，保存在 update-state 卷的 backup-时间戳.sql.gz 文件，轮换保留 3 份。这些文件含敏感数据，请限制访问。备份不包含皮肤、Compose 配置和密钥。数据库备份失败时停止升级。新版未通过健康检查时尝试恢复旧容器，不会导入备份覆盖数据库。异常断电后更新器根据本地记录尝试恢复。若提示手动检查，先停止 updater，核对原容器和带 -nas-previous 后缀的容器，保留数据库卷与备份，不要同时运行两个 app。

## 单独备份数据库

从 0.9.5-0.7 开始，同时更新 app 和 updater 后，管理员可在「设置 → 关于系统 → 系统更新 → 立即备份数据库」确认导出。操作不拉取镜像、停机或覆盖现库。只支持上述原项目的标准 MySQL 服务。

已登录的管理端提交 `POST /api/nas-update/backup`，JSON 请求体为 `{"confirm":true}`。HTTP 202 表示受理。读取 `GET /api/nas-update` 的 `databaseBackup`，核对本次 `started`、`phase`、`completed` 与 `file`。只有本次进入 `done` 才代表成功。失败时保留上一次成功的时间和文件名。请求超时后先查状态，避免重复提交。备份、检查与安装互斥。旧版 updater 需要在原项目中更新。

导出后回读 gzip 并检查 SQL 文件结束标记。手动副本在 updater 的 `/var/lib/nas-updater/manual-时间戳.sql.gz`，与自动升级副本在同一私有 update-state 卷，各轮换保留 3 份。仅返回状态和文件名，不提供 SQL 下载或覆盖数据库的 HTTP 接口。文件只做压缩，请将需要长期保存的副本另存到受保护的异机存储，另存原配置和密钥。在原 Compose 项目目录，可用 `docker compose cp updater:/var/lib/nas-updater/文件名 私有目录/` 复制指定文件。恢复前请按部署文档在独立的空库试恢复并核对数据。

## 页面检查更新时找不到容器

更新器先从自身的系统挂载信息读取完整容器 ID。若系统隐藏该信息，则通过本机网卡的 IP、MAC、主机名和 Compose 服务标签核对身份。不会按容器名称猜测项目。只允许同一项目中唯一的 app 和 db，跳过升级时保留的旧应用容器。

查找过程中遇到容器重建、服务未运行或 Docker 返回 404 时，分别等待 1 秒、3 秒再重新查询。只重试只读检查，不重复执行安装。若仍失败，页面会标明查找阶段。请在绿联 Docker 原项目中核对对应服务及其状态，不要删除数据库卷。

旧版 updater 无法通过应用页面更新自身。首次应用这项修复时，在原项目中一并更新 updater 和 app，保留现有配置与数据卷。容器运行后进入「设置 → 关于系统 → 检查更新」重新检查。
