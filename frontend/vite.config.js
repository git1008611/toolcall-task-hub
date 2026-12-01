import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // 该环境 esbuild 的临时文件删除被系统拒绝，故下沉交给 rollup 原生处理：
  // 不做语法降级、不做 esbuild 压缩（生产可换 terser，见 README）
  build: { target: 'esnext', minify: false, sourcemap: false },
  server: {
    port: 5173,
    proxy: {
      // 开发期同源代理，避免 CORS 与硬编码后端地址
      '/api': { target: 'http://127.0.0.1:8080', changeOrigin: true },
      // Agent 服务（FastAPI，默认 8000）：前端只认 /agent，不硬编码后端地址
      '/agent': { target: 'http://127.0.0.1:8000', changeOrigin: true, rewrite: (p) => p.replace(/^\/agent/, '') }
    }
  }
})
