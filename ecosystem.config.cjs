// PM2: pm2 start ecosystem.config.cjs
// Las variables sensibles se leen del .env del proyecto (--env-file-if-exists).
module.exports = {
  apps: [
    {
      name: 'dashboard',
      script: 'server.js',
      cwd: __dirname,
      node_args: '--env-file-if-exists=.env',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '250M',
      env: {
        NODE_ENV: 'production',
        PORT: 4500,
        HOST: '127.0.0.1',
      },
    },
  ],
};
