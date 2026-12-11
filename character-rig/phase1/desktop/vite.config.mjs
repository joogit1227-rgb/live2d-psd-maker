import { fileURLToPath } from 'node:url';
import { localPoseEndpoint } from '../../phase4/poseEndpoint.mjs';

export default {
  plugins: [localPoseEndpoint()],
  build: {
    rolldownOptions: {
      input: {
        preview: fileURLToPath(new URL('index.html', import.meta.url)),
        editor: fileURLToPath(new URL('editor.html', import.meta.url)),
      },
    },
  },
  server: {
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('../../', import.meta.url))] },
  },
};
