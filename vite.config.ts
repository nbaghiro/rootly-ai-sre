import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const apiPort = Number(process.env.API_PORT ?? 8141);

export default defineConfig({
    root: "src/web",
    plugins: [react()],
    server: {
        port: 8140,
        strictPort: true,
        proxy: { "/api/": { target: `http://localhost:${apiPort}`, changeOrigin: false } },
    },
    build: { outDir: "../../dist", emptyOutDir: true },
});
