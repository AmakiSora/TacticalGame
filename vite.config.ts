import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  root: 'public',

  // root 即源码目录（含 icons/、data/ 等纯静态资源）。Vite 不会把 root 本身拷进产物，
  // 这些资源由 script/copy-static.mjs 在构建后补拷，保证 dev 与生产 URL 一致。
  publicDir: false,

  build: {
    outDir: '../dist-public',
    emptyOutDir: true,
    // 沿用 Vite 5 时代 'modules' 的浏览器下限，不随 Vite 8 默认值抬到 Chrome 111 / Safari 16.4：
    // Lightning CSS 在默认目标下会把 @media (max-width: N) 压成区间语法 (width <= N)，
    // Safari < 16.4、Chrome < 104 不识别，旧设备上的响应式样式会整体失效。
    target: ['es2020', 'edge88', 'firefox78', 'chrome87', 'safari14'],
    // Vite 8 起打包器为 Rolldown，rollupOptions 更名为 rolldownOptions；
    // 入口路径用 import.meta.dirname（未来的 configLoader: 'native' 不再注入 __dirname）。
    rolldownOptions: {
      input: {
        index: resolve(import.meta.dirname, 'public/index.html'),
        play: resolve(import.meta.dirname, 'public/play.html'),
        'play-m': resolve(import.meta.dirname, 'public/play-m.html'),
        spectator: resolve(import.meta.dirname, 'public/spectator.html'),
        'spectator-m': resolve(import.meta.dirname, 'public/spectator-m.html'),
        'map-editor': resolve(import.meta.dirname, 'public/map-editor.html'),
        stats: resolve(import.meta.dirname, 'public/stats.html'),
        entertainment: resolve(import.meta.dirname, 'public/entertainment.html'),
        arena: resolve(import.meta.dirname, 'public/arena.html'),
      },
    },
    minify: 'terser',
    terserOptions: {
      compress: {
        drop_console: false, // 保留 console，生产环境可改为 true
        drop_debugger: true,
      },
    },
    sourcemap: true, // 开发阶段保留 sourcemap
    chunkSizeWarningLimit: 1000,
  },

  server: {
    port: 5173, // Vite 默认端口，避免与后端冲突
    strictPort: false,
    open: '/index.html',
    proxy: {
      // 代理 API 请求到后端服务器
      '/api': {
        target: 'http://localhost:3100',
        changeOrigin: true,
      },
      '/data': {
        target: 'http://localhost:3100',
        changeOrigin: true,
      },
      '/events': {
        target: 'http://localhost:3100',
        changeOrigin: true,
        ws: true, // 支持 WebSocket/SSE
      },
    },
  },

  preview: {
    port: 4173,
    strictPort: false,
  },
});
