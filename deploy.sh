#!/bin/bash
# 你的域名 部署脚本（含 API 后端 + nginx 反向代理）
# 用法: 在服务器上执行 bash deploy.sh
# 前提: nginx + Node.js + PM2 已安装

set -e

echo "=============================="
echo "  你的域名 部署脚本"
echo "  (前端 + API后端 + nginx)"
echo "=============================="

# 配置
SITE_DIR="/var/www/你的项目目录"
NGINX_CONF_DIR="/etc/nginx/conf.d"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# ============ 前置检查 ============

echo "[检查] 验证依赖..."

if ! command -v nginx &> /dev/null; then
    echo "[错误] nginx 未安装，请先安装: apt install nginx"
    exit 1
fi

if ! command -v node &> /dev/null; then
    echo "[错误] Node.js 未安装，请先安装: curl -fsSL https://deb.nodesource.com/setup_18.x | bash - && apt install -y nodejs"
    exit 1
fi

if ! command -v pm2 &> /dev/null; then
    echo "[提示] PM2 未安装，正在安装..."
    npm install -g pm2
fi

echo "  nginx: $(nginx -v 2>&1)"
echo "  node: $(node -v)"
echo "  pm2: $(pm2 --version)"

# ============ 步骤 1: 创建站点目录 ============

echo ""
echo "[步骤 1] 创建站点目录..."
sudo mkdir -p "$SITE_DIR"

# ============ 步骤 2: 复制前端文件 ============

echo "[步骤 2] 复制前端文件..."
sudo rsync -a --exclude='server' --exclude='node_modules' --exclude='.git' \
    "$SCRIPT_DIR"/ "$SITE_DIR"/
sudo chown -R www-data:www-data "$SITE_DIR"
echo "  前端文件已复制到 $SITE_DIR"

# ============ 步骤 3: 部署 API 后端 ============

echo "[步骤 3] 部署 API 后端..."
API_DIR="$SITE_DIR/server"
sudo mkdir -p "$API_DIR/logs"
sudo cp -r "$SCRIPT_DIR/server"/* "$API_DIR"/
cd "$API_DIR"
echo "  安装 Node.js 依赖..."
npm install --production 2>&1 | tail -5
echo "  依赖安装完成"

# ============ 步骤 4: 启动/重启 PM2 ============

echo "[步骤 4] 启动 API 服务..."
if pm2 describe 你的项目目录-api &> /dev/null; then
    pm2 restart 你的项目目录-api --update-env
    echo "  API 服务已重启"
else
    pm2 start ecosystem.config.js
    echo "  API 服务已启动"
fi
pm2 save 2>/dev/null || true

# ============ 步骤 5: 配置 nginx ============

echo "[步骤 5] 配置 nginx..."

# 检查 SSL
HAS_SSL=false
if [ -f "/etc/letsencrypt/live/你的域名/fullchain.pem" ]; then
    HAS_SSL=true
    echo "  [信息] 检测到 SSL 证书，将启用 HTTPS"
fi

if [ "$HAS_SSL" = true ]; then
    # 生成带 SSL 的配置（含 API 代理）
    sudo tee "$NGINX_CONF_DIR/你的项目目录.top.conf" > /dev/null << 'SSLEOF'
server {
    listen 80;
    listen [::]:80;
    server_name 你的域名;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name 你的域名;

    ssl_certificate /etc/letsencrypt/live/你的域名/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/你的域名/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    ssl_prefer_server_ciphers on;

    root /var/www/你的项目目录;
    index index.html;

    access_log /var/log/nginx/你的域名.access.log;
    error_log  /var/log/nginx/你的域名.error.log;

    # API 反向代理 → Node.js 后端 (localhost:3001)
    location /api/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 10s;
        proxy_read_timeout 30s;
    }

    # 管理后台 — /admin 重定向到 /admin/
    location = /admin {
        return 301 /admin/;
    }

    # 管理后台静态文件
    location /admin/ {
        alias /var/www/你的项目目录/admin/;
        index index.html;
        try_files $uri $uri/ /admin/index.html;

        # 管理后台 JS/CSS 不缓存（频繁更新）
        location ~* \.(js|css)$ {
            add_header Cache-Control "no-cache, no-store, must-revalidate";
            add_header Pragma "no-cache";
            add_header Expires "0";
        }
    }

    # 健康检查
    location /health {
        proxy_pass http://127.0.0.1:3001;
    }

    # 静态文件
    location / {
        try_files $uri $uri/ =404;

        # JS/CSS 不缓存（确保用户始终获取最新代码）
        location ~* \.(js|css)$ {
            add_header Cache-Control "no-cache, no-store, must-revalidate";
            add_header Pragma "no-cache";
            add_header Expires "0";
        }
    }

    # 图标缓存（长期不变）
    location /icons/ {
        expires 30d;
        add_header Cache-Control "public, immutable";
        access_log off;
    }

    # 安全头
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;

    # Gzip 压缩
    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_types text/plain text/css application/javascript application/json image/svg+xml;
    gzip_comp_level 6;

    error_page 404 /index.html;
}
SSLEOF
    echo "  nginx SSL 配置已写入"
else
    # 仅 HTTP 配置（含 API 代理）
    sudo tee "$NGINX_CONF_DIR/你的项目目录.top.conf" > /dev/null << 'HTTPEOF'
server {
    listen 80;
    listen [::]:80;
    server_name 你的域名;

    root /var/www/你的项目目录;
    index index.html;

    access_log /var/log/nginx/你的域名.access.log;
    error_log  /var/log/nginx/你的域名.error.log;

    # API 反向代理 → Node.js 后端 (localhost:3001)
    location /api/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 10s;
        proxy_read_timeout 30s;
    }

    # 管理后台 — /admin 重定向到 /admin/
    location = /admin {
        return 301 /admin/;
    }

    # 管理后台静态文件
    location /admin/ {
        alias /var/www/你的项目目录/admin/;
        index index.html;
        try_files $uri $uri/ /admin/index.html;

        location ~* \.(js|css)$ {
            add_header Cache-Control "no-cache, no-store, must-revalidate";
            add_header Pragma "no-cache";
            add_header Expires "0";
        }
    }

    # 健康检查
    location /health {
        proxy_pass http://127.0.0.1:3001;
    }

    # 静态文件
    location / {
        try_files $uri $uri/ =404;

        location ~* \.(js|css)$ {
            add_header Cache-Control "no-cache, no-store, must-revalidate";
            add_header Pragma "no-cache";
            add_header Expires "0";
        }
    }

    # 图标缓存（长期不变）
    location /icons/ {
        expires 30d;
        add_header Cache-Control "public, immutable";
        access_log off;
    }

    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;

    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_types text/plain text/css application/javascript application/json image/svg+xml;
    gzip_comp_level 6;

    error_page 404 /index.html;
}
HTTPEOF
    echo "  nginx HTTP 配置已写入"
    echo "  [提示] 摄像头功能需要 HTTPS，请后续配置 SSL 证书"
fi

# ============ 步骤 6: 测试并重载 nginx ============

echo "[步骤 6] 测试 nginx 配置..."
if sudo nginx -t; then
    echo "  nginx 配置测试通过"
    sudo nginx -s reload
    echo "  nginx 已重载"
else
    echo "[错误] nginx 配置测试失败"
    exit 1
fi

# ============ 步骤 7: 设置 PM2 开机自启 ============

echo "[步骤 7] 设置 PM2 开机自启..."
sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u $(whoami) --hp $HOME 2>/dev/null || true
pm2 save 2>/dev/null || true
echo "  PM2 开机自启已配置"

# ============ 完成 ============

echo ""
echo "=============================="
echo "  部署完成!"
echo "=============================="
echo ""
if [ "$HAS_SSL" = true ]; then
    echo "  用户端: https://你的域名"
    echo "  管理端: https://你的域名/admin"
else
    echo "  用户端: http://你的域名"
    echo "  管理端: http://你的域名/admin"
    echo ""
    echo "  [!] 摄像头功能需要 HTTPS"
    echo "      sudo apt install certbot python3-certbot-nginx"
    echo "      sudo certbot --nginx -d 你的域名"
fi
echo ""
echo "  API 状态: pm2 status"
echo "  API 日志: pm2 logs 你的项目目录-api"
echo "  网站目录: $SITE_DIR"
echo "  nginx配置: $NGINX_CONF_DIR/你的项目目录.top.conf"
echo ""
