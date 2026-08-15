# 光遇身高测量工具

完整复刻 majiangla.space 的扫码身高测量功能，并增加管理后台统计系统。

## 功能列表

### 用户端
- 摄像头实时扫码（支持前置/后置切换）
- 上传图片扫码
- 二维码解码（Base64url → LZ解压 → UTF-8 → JSON）
- 身高计算（当前/最高/最矮）
- 穿搭外观提取（10个槽位 + 染色颜色）
- 穿搭中文名翻译（结合光遇游戏内名称）
- 历史记录（localStorage 持久化）

### 管理端（/admin）
- JWT 登录认证（密码仅存后端，前端不存储明文）
- 总览统计（总访问/今日访问/扫码总数/独立IP）
- 访问趋势图表（自定义CSS柱状图，近14天）
- 地理分布统计（ip-api.com，方案A）
- 访问记录表格（分页，IP/路径/地区/城市/ISP/时间）
- 扫码记录表格（分页，IP/身高数据/时间）
- 数据导出（CSV / JSON）
- 数据保留期：30天自动清理

## 技术栈

| 组件 | 技术 | 说明 |
|------|------|------|
| 前端框架 | Vue 3 + Quasar 2 | UMD/CDN 模式 |
| 图表 | 自定义CSS柱状图 | 轻量无依赖 |
| 扫码 | jsQR | 摄像头 + 图片上传 |
| 后端 | Node.js + Express | API 服务，端口 3001 |
| 数据库 | SQLite | 轻量级，零配置 |
| 认证 | JWT + bcrypt | 24小时有效期 |
| IP定位 | ip-api.com | 30天缓存 |
| 进程管理 | PM2 | 自动重启 + 开机自启 |
| Web服务器 | nginx | 反向代理 + 静态文件 |

## 文件结构

```
sky-height/
├── index.html              # 用户端主页面（Quasar UI）
├── app.js                  # 应用逻辑（扫码+解码+计算+穿搭提取）
├── style.css               # 用户端样式
├── jsQR.js                 # QR码识别库
├── items.js                # 物品数据库（1631条）
├── dyes.js                 # 染色数据库（73种）
├── names_cn.js             # 穿搭中文名映射
├── ls.html                 # localStorage 查看器
├── _shared/
│   └── tracking.js         # 访问/扫码统计上报
├── admin/
│   ├── index.html          # 管理后台页面（Quasar UI）
│   ├── admin.js            # 管理后台逻辑（登录+统计+图表+表格）
│   └── admin.css           # 管理后台样式
├── server/
│   ├── server.js           # API 服务主文件
│   ├── db.js               # SQLite 数据库模块（含30天清理）
│   ├── auth.js             # JWT 认证模块
│   ├── geo.js              # IP 地理位置查询（ip-api.com）
│   ├── ecosystem.config.js # PM2 配置（含管理员凭据环境变量）
│   ├── Dockerfile          # Docker 容器构建文件
│   ├── package.json        # Node.js 依赖
│   └── .gitignore          # 排除 db/logs/node_modules
├── icons/                  # 物品图标（1324个PNG）
├── deploy.sh               # 一键部署脚本（前端+后端+nginx）
└── README.md
```

## 部署步骤

### 1. 上传文件到服务器

```bash
scp -r sky-height/ root@你的服务器IP:/root/
```

### 2. 配置 DNS 解析

添加 A 记录：`sky` → 你的服务器IP

### 3. 在服务器上执行部署脚本

```bash
ssh root@你的服务器IP
cd /root/sky-height
bash deploy.sh
```

部署脚本会自动完成：
- 复制前端文件到 `/var/www/sky-height`
- 安装后端依赖并启动 PM2 进程
- 配置 nginx（含 API 反向代理 + 管理后台路由）
- 设置 PM2 开机自启

### 4. 配置 SSL 证书（摄像头需要 HTTPS）

```bash
apt install certbot python3-certbot-nginx
certbot --nginx -d 你的域名
```

### 5. 访问

| 地址 | 说明 |
|------|------|
| https://你的域名 | 用户端（身高测量） |
| https://你的域名/admin | 管理后台（需登录） |

## 管理员登录

- 用户名和密码通过环境变量 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 设置
- 密码使用 bcrypt 哈希存储，明文不入库
- 前端不包含任何明文密码

## 安全说明

- 管理员密码使用 bcrypt 哈希存储，明文不入库
- 管理端接口需 JWT 认证（24小时有效期）
- 所有 SQL 查询使用参数化查询
- 全局限流：每 IP 每 15 分钟 100 次请求
- 数据自动清理：超过 30 天的记录自动删除
