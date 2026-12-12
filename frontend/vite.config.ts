import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const backendUrl = env.API_PROXY_TARGET || 'http://127.0.0.1:18080';
  return {
    plugins: [react()],
    server: {
      strictPort: true,
      proxy: {
        '^/weibo/login/(?:status|qr|qr/image)(?:\\?.*)?$': {
          target: backendUrl,
        },
        '^/weibo/release/(?:current|latest)(?:\\?.*)?$': {
          target: backendUrl,
        },
        '^/post/(?:bloggers|calendar|list|like|comments|commentReplies|commentLike|image|video|videoCover|range)(?:\\?.*)?$':
          {
            target: backendUrl,
          },
        '^/chat/(?:groups(?:/autoCapture)?|attitudes|since|analyses(?:/(?:stream|\\d+))?|qa(?:/(?:agents(?:/(?:models|[^/?]+(?:/models)?))?|sessions(?:/[^/?]+)?|stream|stop))?|messages(?:/(?:brief|cursor|weiboText|send|sendImage|sendVideo))?|media|image)(?:\\?.*)?$':
          {
            target: backendUrl,
          },
      },
    },
    build: {
      rolldownOptions: {
        input: {
          post: fileURLToPath(new URL('./post/index.html', import.meta.url)),
          chat: fileURLToPath(new URL('./chat/index.html', import.meta.url)),
        },
      },
    },
  };
});
