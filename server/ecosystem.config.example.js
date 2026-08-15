/**
 * PM2 进程管理配置 (模板)
 * 复制此文件为 ecosystem.config.js 并填入真实凭据
 *
 * 安全: 管理员密码通过环境变量注入后端，前端不存储明文密码
 */

module.exports = {
  apps: [
    {
      name: 'sky-yjh520-api',
      script: './server.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '256M',
      env: {
        NODE_ENV: 'production',
        PORT: 3001,
        ADMIN_USERNAME: 'your-username',
        ADMIN_PASSWORD: 'your-password',
        JWT_SECRET: 'your-jwt-secret'
      },
      env_dev: {
        NODE_ENV: 'development',
        PORT: 3001,
        ADMIN_USERNAME: 'your-username',
        ADMIN_PASSWORD: 'your-password'
      },
      error_file: './logs/error.log',
      out_file: './logs/out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      merge_logs: true,
      restart_delay: 3000,
      min_uptime: 10000,
      max_restarts: 10,
      kill_timeout: 5000
    }
  ]
};
