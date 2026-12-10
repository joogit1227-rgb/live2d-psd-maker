import { fileURLToPath } from 'node:url';

export default {
  server: {
    host: '127.0.0.1',
    fs: { allow: [fileURLToPath(new URL('../../', import.meta.url))] },
  },
};
